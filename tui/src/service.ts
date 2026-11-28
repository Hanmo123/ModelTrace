import { reactive, shallowRef, type Ref } from "vue";
import { TUI_FEATURES, type TuiFeatures } from "./features";
import { createAnthropic } from "@ai-sdk/anthropic";
import { createOpenAI } from "@ai-sdk/openai";
import stripAnsi from "strip-ansi";
import {
  createApiRunner,
  type RunnerEnvironment,
} from "../../web/app/lib/api-runner";
import {
  anthropicHeaders,
  invalidatedModelRuns,
  isApiType,
  requestBaseUrl,
  normalizeMultiplier,
  providerTargets,
  MAX_CHANNEL_MODELS,
  MAX_PROVIDER_CHANNELS,
  type ProviderPreset,
  type ModelTarget,
  type EndpointPreset,
} from "../../web/app/lib/providers";
import type { UnifiedBank } from "../../web/app/lib/fingerprint";
import {
  type Settings,
  type SettingsStore,
  importProviders,
  readJson,
  privateExport,
} from "./store";

export function safeText(value: unknown, secrets: string[] = []): string {
  let text = String(value ?? "");
  for (const secret of secrets
    .filter(Boolean)
    .sort((a, b) => b.length - a.length))
    text = text.split(secret).join("[已隐藏密钥]");
  return stripAnsi(text)
    .replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, "")
    .replace(/\r/g, "")
    .replace(/\t/g, "    ");
}
export function endpoint(value: string): string {
  const raw = value.trim();
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("请输入有效的 HTTP(S) 根地址");
  }
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    /\/(chat\/completions|responses)\/?$/.test(url.pathname)
  )
    throw new Error("根地址不能含凭据、查询参数或请求路径");
  return raw.replace(/\/+$/, "");
}
export function validateProxy(url: string, origin: string) {
  const proxyUrl = url.trim() ? endpoint(url) : "";
  const originUrl = proxyUrl ? new URL(endpoint(origin)) : null;
  if (originUrl && originUrl.pathname !== "/")
    throw new Error("Origin 不能包含路径");
  return { url: proxyUrl, origin: originUrl?.origin ?? "" };
}
export function validateProvider(provider: ProviderPreset) {
  if (!provider.name.trim()) throw new Error("服务商名称必填");
  provider.name = provider.name.trim();
  provider.baseUrl = endpoint(provider.baseUrl);
  if (
    !provider.channels.length ||
    provider.channels.length > MAX_PROVIDER_CHANNELS
  )
    throw new Error(`每个服务商需要 1–${MAX_PROVIDER_CHANNELS} 个渠道`);
  const names = new Set<string>();
  for (const channel of provider.channels) {
    channel.name = channel.name.trim();
    if (!channel.name || names.has(channel.name))
      throw new Error("渠道名称必填且同一服务商内不能重复");
    names.add(channel.name);
    const ratio = normalizeMultiplier(channel.multiplier);
    if (ratio === null)
      throw new Error("倍率必须为非负十进制数，最多 9 位整数和 6 位小数");
    channel.multiplier = ratio;
    channel.apiKey = channel.apiKey.trim();
    if (!channel.apiKey || channel.apiKey === "[REDACTED]")
      throw new Error("渠道 API Key 必填；脱敏配置需先补入密钥");
    if (!channel.models.length || channel.models.length > MAX_CHANNEL_MODELS)
      throw new Error(`每个渠道需要 1–${MAX_CHANNEL_MODELS} 个模型`);
    const models = new Set<string>();
    for (const model of channel.models) {
      model.model = model.model.trim();
      if (
        !model.model ||
        /[\s,，;；]/u.test(model.model) ||
        models.has(model.model)
      )
        throw new Error("模型 ID 不能为空、含分隔符或在渠道内重复");
      if (
        !isApiType(model.apiType) ||
        (model.temperature !== null && !Number.isFinite(model.temperature))
      )
        throw new Error("模型协议或温度无效");
      models.add(model.model);
    }
  }
}
export function createService(
  initial: Settings,
  store: Pick<SettingsStore, "write">,
  bank: UnifiedBank | null,
  overrides: Partial<Pick<RunnerEnvironment, "request" | "createModel">> = {},
  features: Readonly<TuiFeatures> = TUI_FEATURES,
) {
  const workerProxyEnabled = features.workerProxy;
  initial.providers.forEach(validateProvider);
  if (workerProxyEnabled)
    validateProxy(initial.proxy.url, initial.proxy.origin);
  const data = shallowRef(initial);
  const bankWarning = bank
    ? ""
    : "指纹库不可用：自动测试暂停；配置及隐藏检测仍可用，请重新构建";
  const warning = shallowRef(bankWarning);
  const states = new Map<string, Ref<any>>();
  const state: RunnerEnvironment["state"] = (key, init) => {
    if (!states.has(key)) states.set(key, shallowRef(init()));
    return states.get(key)!;
  };
  const safe = (value: unknown) =>
    safeText(
      value,
      data.value.providers.flatMap((p) => p.channels.map((c) => c.apiKey)),
    );
  function persist(next: Settings) {
    store.write(next);
    data.value = next;
    warning.value = bankWarning;
  }
  function saveRouting(next: Settings) {
    // Failed persistence never converts a successful test to a false failure.
    data.value = next;
    try {
      store.write(next);
      warning.value = bankWarning;
    } catch {
      warning.value = "路由标记仅在本次会话保留：配置写入失败";
    }
  }
  const routing = {
    isDirectBlocked(target: EndpointPreset) {
      const mark = data.value.failures[target.id];
      return (
        !!mark &&
        mark.baseUrl === target.baseUrl &&
        mark.model === target.model &&
        mark.apiType === target.apiType
      );
    },
    markDirectFailure(target: EndpointPreset) {
      saveRouting({
        ...data.value,
        failures: {
          ...data.value.failures,
          [target.id]: {
            baseUrl: target.baseUrl,
            model: target.model,
            apiType: target.apiType,
          },
        },
      });
    },
    clearDirectFailures(ids: string[]) {
      const failures = { ...data.value.failures };
      ids.forEach((id) => delete failures[id]);
      saveRouting({ ...data.value, failures });
    },
  };
  const engine = createApiRunner({
    bank: { value: bank },
    state,
    reactive: (value) => reactive(value) as typeof value,
    routing,
    createModel: (target, proxy) => {
      // Defense in depth for callers using the retained engine API directly.
      if (!workerProxyEnabled) proxy = undefined;
      const baseUrl = requestBaseUrl(target.baseUrl, target.apiType);
      const routing = proxy
        ? {
            "X-ModelTrace-Endpoint": baseUrl,
            Origin: data.value.proxy.origin,
          }
        : undefined;
      if (target.apiType === "anthropic")
        return createAnthropic({
          baseURL: proxy || baseUrl,
          apiKey: target.apiKey,
          // Not a browser: the official CORS opt-in header is never needed.
          headers: {
            ...anthropicHeaders(baseUrl, target.apiKey, { direct: false }),
            ...routing,
          },
        })(target.model);
      const provider = createOpenAI({
        baseURL: proxy || baseUrl,
        apiKey: target.apiKey,
        ...(routing ? { headers: routing } : {}),
      });
      return target.apiType === "responses"
        ? provider.responses(target.model)
        : provider.chat(target.model);
    },
    ...overrides,
  });
  const pending = new Set<Promise<unknown>>();
  const busy = () =>
    pending.size > 0 || allTargets().some((t) => engine.isBusy(t.id));
  function allTargets() {
    return data.value.providers.flatMap(providerTargets);
  }
  function guard() {
    if (busy()) throw new Error("任务运行或排队期间不能修改配置");
  }
  function updateProviders(input: ProviderPreset[]) {
    guard();
    const providers = structuredClone(input);
    providers.forEach(validateProvider);
    const invalid = data.value.providers.flatMap((before) => {
      const after = providers.find((p) => p.id === before.id);
      return after
        ? invalidatedModelRuns(before, after)
        : providerTargets(before).map((t) => t.id);
    });
    const failures = { ...data.value.failures };
    invalid.forEach((id) => delete failures[id]);
    persist({ ...data.value, providers, failures });
    invalid.forEach(engine.clearRun);
  }
  function proxyIdentity() {
    return JSON.stringify([data.value.proxy.url, data.value.proxy.origin]);
  }
  function proxyAllowed() {
    return (
      workerProxyEnabled &&
      !!data.value.proxy.url &&
      data.value.proxy.consent === proxyIdentity()
    );
  }
  function configureProxy(url: string, origin: string) {
    guard();
    const next = validateProxy(url, origin);
    const previous = data.value.proxy;
    persist({
      ...data.value,
      proxy: {
        ...next,
        consent:
          next.url === previous.url && next.origin === previous.origin
            ? previous.consent
            : null,
      },
    });
  }
  function authorizeProxy() {
    if (!data.value.proxy.url) throw new Error("尚未配置代理");
    persist({
      ...data.value,
      proxy: { ...data.value.proxy, consent: proxyIdentity() },
    });
  }
  function revokeProxy() {
    guard();
    persist({ ...data.value, proxy: { ...data.value.proxy, consent: null } });
  }
  function setHidden(enabled: boolean) {
    if (!enabled && engine.hasDegradationJobs())
      throw new Error("请等待检测结束后关闭");
    persist({ ...data.value, degradationEnabled: enabled });
    if (!enabled) engine.degradationRuns.value = {};
  }
  function launch(
    targets: ModelTarget[],
    mode: "auto" | "degradation",
    batch: boolean,
    directOnly = false,
  ) {
    if (!targets.length) throw new Error("没有测试目标");
    if (mode === "degradation" && targets.length !== 1)
      throw new Error("固定单题检测必须选择一个目标");
    if (mode === "degradation" && !data.value.degradationEnabled)
      throw new Error("隐藏模式尚未开启");
    const proxy =
      !directOnly && proxyAllowed() ? data.value.proxy.url : undefined;
    const promise =
      mode === "degradation"
        ? engine.runDegradation(targets[0]!, proxy)
        : batch
          ? engine.runBatch(targets, proxy)
          : engine.runPreset(targets[0]!, proxy);
    pending.add(promise);
    void promise.then(
      () => pending.delete(promise),
      () => pending.delete(promise),
    );
    return promise;
  }
  function importFile(path: string) {
    updateProviders(importProviders(readJson(path)));
  }
  function exportConfig(path: string, withKeys: boolean) {
    const providers = structuredClone(data.value.providers);
    if (!withKeys)
      providers.forEach((p) =>
        p.channels.forEach((c) => (c.apiKey = "[REDACTED]")),
      );
    privateExport(
      path,
      JSON.stringify(
        { version: 3, presets: providers },
        (_key, value) =>
          !withKeys && typeof value === "string" ? safe(value) : value,
        2,
      ) + "\n",
    );
  }
  function diagnosticResult(id: string) {
    const result = engine.degradationRuns.value[id];
    if (workerProxyEnabled || !result?.error) return result;
    // The shared Web runner retains its recovery advice; don't advertise a
    // hidden TUI capability in either the screen or exported diagnostics.
    return {
      ...result,
      error: result.error.replace(
        "网络或 CORS 请求失败，可检查连接或授权代理后重试。",
        "网络请求失败，请检查本机网络与服务商地址后重试。",
      ),
    };
  }
  function report(target: ModelTarget, mode: "auto" | "degradation") {
    return JSON.stringify(
      {
        target: {
          provider: target.name,
          channel: target.channelName,
          model: target.model,
          multiplier: target.multiplier,
        },
        result:
          mode === "auto"
            ? (engine.runStates.value[target.id] ?? null)
            : (diagnosticResult(target.id) ?? null),
      },
      (_key, value) => (typeof value === "string" ? safe(value) : value),
      2,
    );
  }
  return {
    workerProxyEnabled,
    data,
    warning,
    bank,
    engine,
    routing,
    safe,
    busy,
    allTargets,
    updateProviders,
    configureProxy,
    authorizeProxy,
    revokeProxy,
    proxyAllowed,
    diagnosticResult,
    setHidden,
    launch,
    importFile,
    exportConfig,
    report,
    theme: () => {
      persist({
        ...data.value,
        theme: data.value.theme === "dark" ? "light" : "dark",
      });
    },
    async stop() {
      engine.cancelAll();
      await Promise.allSettled([...pending]);
    },
  };
}
export type Service = ReturnType<typeof createService>;
