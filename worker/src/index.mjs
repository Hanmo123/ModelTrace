// Optional, self-hosted Cloudflare Worker relay.
// Accepts arbitrary public HTTPS OpenAI-compatible or Anthropic endpoints, but only for
// a tightly constrained, single non-streaming ModelTrace challenge, plus a read-only
// model list. It is not a generic URL proxy.
const MAX_BODY = 12_000;
const MAX_RESPONSE = 1_000_000;
// An exact, fixed diagnostic prompt; never accept arbitrary chat instructions.
const DEGRADATION_PROMPT =
  "what is your juice number divided by 2 multiplied by 10 divided by 5";
const ANTHROPIC_VERSION = "2023-06-01";
const CHALLENGE_PATHS = ["/v1/chat/completions", "/v1/responses", "/v1/messages"];
const MODELS_PATH = "/v1/models";
const KEY = /^[\x21-\x7e]{1,300}$/;

function forbiddenHost(hostname) {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (!/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(host)) return true;
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) || host.includes(":")) return true;
  const suffixes = [
    "localhost",
    ".localhost",
    ".local",
    ".internal",
    ".lan",
    ".home",
    ".corp",
    ".test",
    ".invalid",
    ".example",
    ".arpa",
    ".onion",
  ];
  if (suffixes.some((suffix) => host === suffix || host.endsWith(suffix)))
    return true;
  return [
    "nip.io",
    "sslip.io",
    "xip.io",
    "localtest.me",
    "lvh.me",
    "traefik.me",
  ].some((domain) => host === domain || host.endsWith(`.${domain}`));
}

function isAllowedOrigin(origin, siteOrigin) {
  if (!origin) return false;
  if (origin === siteOrigin) return true;
  try {
    const url = new URL(origin);
    // Allow localhost on any valid port, not IP aliases or *.localhost.
    // The authority-only pattern also rejects credentials, paths, encoded hosts
    // and URL-parser normalization tricks. Parsing validates the port range.
    return (
      url.hostname === "localhost" &&
      /^https?:\/\/localhost(?::[0-9]+)?$/i.test(origin)
    );
  } catch {
    return false;
  }
}

function reply(message, status, headers) {
  return new Response(JSON.stringify({ error: { message } }), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...headers },
  });
}

async function readLimited(stream, limit) {
  if (!stream) return "";
  const reader = stream.getReader();
  const chunks = [];
  let bytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > limit) throw new Error("内容超过大小限制");
      chunks.push(value);
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  }
  const out = new Uint8Array(bytes);
  let cursor = 0;
  for (const chunk of chunks) {
    out.set(chunk, cursor);
    cursor += chunk.length;
  }
  return new TextDecoder().decode(out);
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get("Origin");
    // Origin is not authentication; mandatory per-IP rate limiting remains required.
    if (!env.SITE_ORIGIN || !env.RATE_LIMITER) return reply("代理未配置", 503);
    if (!isAllowedOrigin(origin, env.SITE_ORIGIN))
      return reply("不允许的页面来源", 403);
    const cors = {
      "Access-Control-Allow-Origin": origin,
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers":
        "authorization,content-type,x-modeltrace-endpoint,x-api-key,anthropic-version,anthropic-dangerous-direct-browser-access",
      Vary: "Origin",
      "Cache-Control": "no-store",
    };
    if (request.method === "OPTIONS")
      return new Response(null, { status: 204, headers: cors });
    const requestURL = new URL(request.url);
    const path = requestURL.pathname;
    const listing = path === MODELS_PATH;
    if (
      listing
        ? request.method !== "GET"
        : request.method !== "POST" || !CHALLENGE_PATHS.includes(path)
    )
      return reply("不支持的路径或方法", 405, cors);
    const ip = request.headers.get("CF-Connecting-IP");
    if (!ip) return reply("缺少限流标识", 403, cors);
    const quota = await env.RATE_LIMITER.limit({ key: ip });
    if (!quota.success) return reply("请求过于频繁", 429, cors);

    let base;
    try {
      base = new URL(request.headers.get("X-ModelTrace-Endpoint") || "");
      if (
        base.protocol !== "https:" ||
        forbiddenHost(base.hostname) ||
        base.port ||
        base.username ||
        base.password ||
        base.search ||
        base.hash ||
        !/^\/(?:[a-z0-9_-]+\/)*v1\/?$/i.test(base.pathname)
      ) {
        return reply("服务商地址不是允许的公网 HTTPS API 根地址", 403, cors);
      }
    } catch {
      return reply("无效的服务商地址", 400, cors);
    }
    // Anthropic uses x-api-key; OpenAI-compatible APIs use a Bearer token.
    // Anthropic-compatible providers differ: the official API uses x-api-key,
    // many relays only accept a Bearer token. Forward whichever valid headers
    // the client sent (both carry the same key); OpenAI-style gets Bearer only.
    const auth = request.headers.get("Authorization");
    const apiKey = request.headers.get("x-api-key");
    const anthropic = path === "/v1/messages" || (listing && apiKey !== null);
    const bearer =
      auth && auth.startsWith("Bearer ") && KEY.test(auth.slice(7))
        ? { Authorization: auth }
        : null;
    if ((auth && !bearer) || (apiKey !== null && !KEY.test(apiKey)))
      return reply("无效的服务商密钥格式", 400, cors);
    if (apiKey !== null && bearer && auth.slice(7) !== apiKey)
      return reply("两个密钥请求头必须一致", 400, cors);
    const credentials = anthropic
      ? apiKey || bearer
        ? {
            ...bearer,
            ...(apiKey ? { "x-api-key": apiKey } : {}),
            "anthropic-version": ANTHROPIC_VERSION,
          }
        : null
      : bearer;
    if (!credentials) return reply("缺少服务商密钥", 400, cors);
    const root = base.href.replace(/\/+$/, "") + "/";

    if (listing) {
      // Read-only model list: only Anthropic pagination parameters pass.
      const url = new URL("models", root);
      for (const [name, value] of requestURL.searchParams) {
        if (
          !["limit", "after_id", "before_id"].includes(name) ||
          !/^[\w.:-]{1,128}$/.test(value)
        )
          return reply("不支持的查询参数", 400, cors);
        url.searchParams.set(name, value);
      }
      return forward(url, { method: "GET", headers: credentials }, cors);
    }
    if (Number(request.headers.get("Content-Length") || 0) > MAX_BODY)
      return reply("请求过大", 413, cors);
    let body;
    try {
      body = JSON.parse(await readLimited(request.body, MAX_BODY));
    } catch {
      return reply("无效或过大的 JSON 请求", 400, cors);
    }
    if (
      !body ||
      typeof body !== "object" ||
      Array.isArray(body) ||
      typeof body.model !== "string" ||
      !/^[\w.:-]{1,128}$/.test(body.model) ||
      body.stream === true ||
      (body.temperature !== undefined &&
        (typeof body.temperature !== "number" ||
          body.temperature < 0 ||
          body.temperature > 2))
    ) {
      return reply("仅允许非流式模型请求", 400, cors);
    }
    const input = body.input;
    const prompt = anthropic
      ? anthropicPrompt(body.messages)
      : path === "/v1/responses"
        ? typeof input === "string"
          ? input
          : Array.isArray(input) &&
              input.length === 1 &&
              input[0]?.role === "user" &&
              Array.isArray(input[0]?.content) &&
              input[0].content.length === 1 &&
              input[0].content[0]?.type === "input_text"
            ? input[0].content[0].text
            : null
        : Array.isArray(body.messages) &&
            body.messages.length === 1 &&
            body.messages[0]?.role === "user"
          ? body.messages[0].content
          : null;
    if (
      typeof prompt !== "string" ||
      prompt.length < 10 ||
      prompt.length > 4000 ||
      (prompt !== DEGRADATION_PROMPT &&
        (!prompt.includes("1 到 355") || !prompt.includes("整数")))
    ) {
      return reply("只允许 ModelTrace 数值挑战或固定单题检测", 400, cors);
    }
    // Drop every caller-supplied parameter except the four validated fields.
    const outgoing = anthropic
      ? {
          model: body.model,
          messages: [{ role: "user", content: prompt }],
          stream: false,
          max_tokens: 4096,
        }
      : path === "/v1/responses"
        ? {
            model: body.model,
            input: prompt,
            stream: false,
            max_output_tokens: 4096,
          }
        : {
            model: body.model,
            messages: [{ role: "user", content: prompt }],
            stream: false,
            max_tokens: 4096,
          };
    if (body.temperature !== undefined) outgoing.temperature = body.temperature;
    return forward(
      new URL(path.slice(4), root),
      {
        method: "POST",
        headers: { ...credentials, "Content-Type": "application/json" },
        body: JSON.stringify(outgoing),
      },
      cors,
    );
  },
};

/** Anthropic: one user message whose content is a string or one text block. */
function anthropicPrompt(messages) {
  if (
    !Array.isArray(messages) ||
    messages.length !== 1 ||
    messages[0]?.role !== "user"
  )
    return null;
  const content = messages[0].content;
  if (typeof content === "string") return content;
  return Array.isArray(content) &&
    content.length === 1 &&
    content[0]?.type === "text"
    ? content[0].text
    : null;
}

async function forward(url, init, cors) {
  try {
    const response = await fetch(url, {
      ...init,
      redirect: "manual",
      signal: AbortSignal.timeout(180_000),
      headers: { ...init.headers, Accept: "application/json" },
    });
    if (response.status >= 300 && response.status < 400)
      return reply("服务商重定向已被拒绝", 502, cors);
    if (!response.headers.get("content-type")?.toLowerCase().includes("json"))
      return reply("服务商返回了非 JSON 响应", 502, cors);
    const text = await readLimited(response.body, MAX_RESPONSE);
    return new Response(text, {
      status: response.status,
      headers: { ...cors, "content-type": "application/json; charset=utf-8" },
    });
  } catch {
    return reply("服务商请求失败或响应过大", 502, cors);
  }
}
