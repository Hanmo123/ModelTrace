import { anthropicHeaders, requestBaseUrl, type ApiType } from "./providers";

/** Anthropic paginates /v1/models; OpenAI-compatible APIs return one page. */
const ANTHROPIC_PAGE_LIMIT = 1000;
const MAX_PAGES = 10;
const MAX_MODELS = 5000;
const REQUEST_TIMEOUT = 30_000;
const MODEL_ID = /^[^\s,，;；]{1,200}$/u;

export interface ListModelsOptions {
  baseUrl: string;
  apiKey: string;
  /** Selects the auth headers and pagination: OpenAI-style or Anthropic. */
  apiType: ApiType;
  /** An already-consented Worker relay (`…/v1`); omitted for direct requests. */
  proxyURL?: string;
  signal?: AbortSignal;
  fetch?: typeof fetch;
}

/** Carries `statusCode` so classifyRequestError treats it as an HTTP error. */
export class ModelListError extends Error {
  constructor(
    message: string,
    readonly statusCode?: number,
  ) {
    super(message);
    this.name = "ModelListError";
  }
}

const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

function hide(text: string, apiKey: string) {
  return (apiKey ? text.split(apiKey).join("[已隐藏密钥]") : text).slice(0, 300);
}

function upstreamMessage(payload: unknown): string {
  if (!record(payload)) return "";
  const error = payload.error;
  if (typeof error === "string") return error;
  if (record(error) && typeof error.message === "string") return error.message;
  return typeof payload.message === "string" ? payload.message : "";
}

/** Accepts `{data: [{id}]}`, `{data: ["id"]}`, a bare array, or `{models: [...]}`. */
export function extractModelIds(payload: unknown): string[] {
  const list = Array.isArray(payload)
    ? payload
    : record(payload)
      ? Array.isArray(payload.data)
        ? payload.data
        : Array.isArray(payload.models)
          ? payload.models
          : null
      : null;
  if (!list) throw new ModelListError("上游返回的不是模型列表格式");
  const ids: string[] = [];
  for (const item of list) {
    const id =
      typeof item === "string"
        ? item
        : record(item) && typeof item.id === "string"
          ? item.id
          : null;
    if (id && MODEL_ID.test(id.trim())) ids.push(id.trim());
  }
  return ids;
}

export async function listUpstreamModels(
  options: ListModelsOptions,
): Promise<string[]> {
  const { apiKey, apiType, proxyURL } = options;
  const request = options.fetch ?? fetch;
  const baseUrl = requestBaseUrl(options.baseUrl, apiType);
  const root = (proxyURL || baseUrl).replace(/\/+$/, "");
  const anthropic = apiType === "anthropic";
  const headers: Record<string, string> = anthropic
    ? anthropicHeaders(baseUrl, apiKey, { direct: !proxyURL })
    : { Authorization: `Bearer ${apiKey}` };
  headers.Accept = "application/json";
  if (proxyURL) headers["X-ModelTrace-Endpoint"] = baseUrl;
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT);
  const signal =
    options.signal && typeof AbortSignal.any === "function"
      ? AbortSignal.any([options.signal, timeout])
      : (options.signal ?? timeout);

  const ids = new Set<string>();
  let after: string | null = null;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const url = new URL(`${root}/models`);
    if (anthropic) {
      url.searchParams.set("limit", String(ANTHROPIC_PAGE_LIMIT));
      if (after) url.searchParams.set("after_id", after);
    }
    const response = await request(url, { headers, signal });
    const text = await response.text();
    let payload: unknown = null;
    try {
      payload = JSON.parse(text);
    } catch {
      if (response.ok)
        throw new ModelListError("上游返回了非 JSON 响应", response.status);
    }
    if (!response.ok) {
      const detail = hide(upstreamMessage(payload), apiKey);
      throw new ModelListError(
        `服务商返回 HTTP ${response.status}${detail ? `：${detail}` : ""}`,
        response.status,
      );
    }
    for (const id of extractModelIds(payload)) ids.add(id);
    if (ids.size > MAX_MODELS)
      throw new ModelListError(`上游模型超过 ${MAX_MODELS} 个，请手动填写`);
    const next =
      anthropic && record(payload) && payload.has_more === true
        ? payload.last_id
        : null;
    if (typeof next !== "string" || !next || next === after) break;
    after = next;
  }
  return [...ids].sort((a, b) => a.localeCompare(b, "en"));
}
