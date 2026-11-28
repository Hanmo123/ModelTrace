import type { Ref } from "vue";
import { createAnthropic } from "@ai-sdk/anthropic";
import { createOpenAI } from "@ai-sdk/openai";
import { generateText } from "ai";
import { generateChallenges, type Challenge } from "@/lib/challenge";
import {
  analyzeGlobalOutputs,
  parseNumbers,
  type AnalysisResult,
  type UnifiedBank,
} from "@/lib/fingerprint";
import {
  ANTHROPIC_MAX_OUTPUT_TOKENS,
  anthropicHeaders,
  requestBaseUrl,
  type EndpointPreset,
} from "./providers";
import { createTaskQueue } from "./task-queue";
import { randomId } from "./id";
import { classifyRequestError } from "./direct-routing";
import {
  classifyDegradation,
  DEGRADATION_PROMPT,
  type DegradationVerdict,
} from "./degradation";

export type StepState =
  "pending" | "working" | "done" | "invalid" | "error" | "skipped";
export type RunStatus = "running" | "success" | "failed";

export interface PresetRunState {
  status: RunStatus;
  transport: "direct" | "proxy";
  directNetworkFailed: boolean;
  earlyStopped: boolean;
  /** All challenges were sent at once instead of one after another. */
  parallel: boolean;
  steps: StepState[];
  challenges: Challenge[];
  outputs: string[];
  parsedCounts: number[];
  stepErrors: string[];
  validCount: number;
  errors: string[];
  result: AnalysisResult | null;
  message: string;
  startedAt: number;
  finishedAt: number | null;
}

export interface DegradationRunState {
  status: RunStatus;
  transport: "direct" | "proxy";
  verdict: DegradationVerdict | null;
  error: string | null;
}

type TestMode = "fingerprint" | "degradation";
export type ModelRunState = PresetRunState | DegradationRunState;

const TARGET_VALID = 3;
const MAX_ATTEMPTS = 3;
const SUCCESS_PROBABILITY = 0.99;
const BATCH_CONCURRENCY = 2;
const queueControllers = new WeakMap<object, Map<string, AbortController>>();

function modelForPreset(preset: EndpointPreset, proxyURL?: string) {
  const baseUrl = requestBaseUrl(preset.baseUrl, preset.apiType);
  const routing = proxyURL ? { "X-ModelTrace-Endpoint": baseUrl } : undefined;
  if (preset.apiType === "anthropic")
    return createAnthropic({
      baseURL: proxyURL || baseUrl,
      apiKey: preset.apiKey,
      headers: {
        ...anthropicHeaders(baseUrl, preset.apiKey, { direct: !proxyURL }),
        ...routing,
      },
    })(preset.model);
  const openai = createOpenAI({
    baseURL: proxyURL || preset.baseUrl,
    apiKey: preset.apiKey,
    ...(routing ? { headers: routing } : {}),
  });
  return preset.apiType === "responses"
    ? openai.responses(preset.model)
    : openai.chat(preset.model);
}

function outputLimit(preset: EndpointPreset) {
  // OpenAI-compatible requests keep the upstream default output limit.
  return preset.apiType === "anthropic"
    ? { maxOutputTokens: ANTHROPIC_MAX_OUTPUT_TOKENS }
    : {};
}

function requestSignal(signal: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(180_000);
  // Older browsers without any() retain the original timeout behavior;
  // the terminal client requires Node 22+, where cancellation is supported.
  return typeof AbortSignal.any === "function"
    ? AbortSignal.any([signal, timeout])
    : timeout;
}

function describeError(error: unknown, apiKey: string): string {
  const message = error instanceof Error ? error.message : String(error);
  // 不把服务端可能回显的密钥展示到错误区域。
  return (apiKey ? message.split(apiKey).join("[已隐藏密钥]") : message).slice(
    0,
    600,
  );
}

export interface RunnerEnvironment {
  bank: { value: UnifiedBank | null };
  state: <T>(key: string, init: () => T) => Ref<T>;
  reactive: <T extends object>(value: T) => T;
  routing: {
    isDirectBlocked: (target: EndpointPreset) => boolean;
    markDirectFailure: (target: EndpointPreset) => void;
    clearDirectFailures: (ids: string[]) => void;
  };
  queue?: ReturnType<typeof createTaskQueue<ModelRunState>>;
  createModel?: typeof modelForPreset;
  request?: typeof generateText;
  /** Read when a test is enqueued: send a model's challenges concurrently. */
  parallelChallenges?: { readonly value: boolean };
}

/** Shared Web/TUI engine: hosts own state, persistence, consent and presentation. */
export function createApiRunner(environment: RunnerEnvironment) {
  const { bank, state: useState, reactive } = environment;
  const { isDirectBlocked, markDirectFailure, clearDirectFailures } =
    environment.routing;
  const testQueue =
    environment.queue ?? createTaskQueue<ModelRunState>(BATCH_CONCURRENCY);
  const createModel = environment.createModel ?? modelForPreset;
  const request = environment.request ?? generateText;
  const controllers =
    queueControllers.get(testQueue) ?? new Map<string, AbortController>();
  queueControllers.set(testQueue, controllers);
  const runStates = useState<Record<string, PresetRunState>>(
    "modeltrace:run-states",
    () => ({}),
  );
  const degradationRuns = useState<Record<string, DegradationRunState>>(
    "modeltrace:degradation-runs",
    () => ({}),
  );
  const jobs = useState<Record<string, { mode: TestMode; token: string }>>(
    "modeltrace:model-jobs",
    () => ({}),
  );
  const batchRunning = useState<boolean>(
    "modeltrace:batch-running",
    () => false,
  );
  const queuedIds = useState<string[]>("modeltrace:queued-presets", () => []);

  function isRunning(presetId: string): boolean {
    return isBusy(presetId) && !queuedIds.value.includes(presetId);
  }

  function clearRun(presetId: string) {
    if (isBusy(presetId)) return;
    const rest = { ...runStates.value };
    delete rest[presetId];
    runStates.value = rest;
    const diagnostics = { ...degradationRuns.value };
    delete diagnostics[presetId];
    degradationRuns.value = diagnostics;
  }

  function isBusy(id: string) {
    return Object.hasOwn(jobs.value, id);
  }

  function hasDegradationJobs() {
    return Object.values(jobs.value).some((job) => job.mode === "degradation");
  }

  function schedule<T extends ModelRunState>(
    id: string,
    mode: TestMode,
    task: (signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    // Join duplicate clicks only within the same mode, never return a
    // fingerprint result to a diagnostic caller (or vice versa).
    if (testQueue.has(id)) {
      if (jobs.value[id]?.mode !== mode)
        return Promise.reject(
          new Error("此模型正在执行其他测试，请等待完成。"),
        );
      return testQueue.enqueue(id, () =>
        task(new AbortController().signal),
      ) as Promise<T>;
    }
    const token = randomId();
    const controller = new AbortController();
    controllers.set(id, controller);
    jobs.value = { ...jobs.value, [id]: { mode, token } };
    queuedIds.value = [...queuedIds.value, id];
    const promise = testQueue.enqueue(id, () => {
      queuedIds.value = queuedIds.value.filter((queued) => queued !== id);
      return task(controller.signal);
    }) as Promise<T>;
    const release = () => {
      if (jobs.value[id]?.token !== token) return;
      controllers.delete(id);
      const rest = { ...jobs.value };
      delete rest[id];
      jobs.value = rest;
    };
    void promise.then(release, release);
    return promise;
  }

  function runPreset(
    input: EndpointPreset,
    proxyBaseURL?: string,
  ): Promise<PresetRunState> {
    // Explicit single-model tests retain their existing selected transport.
    return enqueuePreset(input, proxyBaseURL, false);
  }

  function enqueuePreset(
    input: EndpointPreset,
    proxyBaseURL: string | undefined,
    directFirst: boolean,
  ): Promise<PresetRunState> {
    if (!bank.value) return Promise.reject(new Error("指纹库尚未加载完成"));
    // Freeze connection, model and bank when enqueued, not when a slot opens.
    const preset = { ...input };
    const currentBank = bank.value;
    const parallel = environment.parallelChallenges?.value ?? false;
    return schedule(preset.id, "fingerprint", (signal) =>
      executePreset(
        preset,
        proxyBaseURL,
        currentBank,
        directFirst,
        parallel,
        signal,
      ),
    );
  }

  async function executePreset(
    preset: EndpointPreset,
    proxyBaseURL: string | undefined,
    currentBank: NonNullable<typeof bank.value>,
    directFirst: boolean,
    parallel: boolean,
    signal: AbortSignal,
  ): Promise<PresetRunState> {
    const challenges = generateChallenges(MAX_ATTEMPTS);
    // 必须通过代理更新，不能修改放入 useState 前的原始对象。
    const state = reactive<PresetRunState>({
      status: "running",
      // A cached failure never grants proxy permission. A direct-only batch
      // still tries direct, and can clear an old failure after recovery.
      transport:
        proxyBaseURL && (!directFirst || isDirectBlocked(preset))
          ? "proxy"
          : "direct",
      directNetworkFailed: false,
      earlyStopped: false,
      parallel,
      steps: challenges.map(() => "pending"),
      challenges,
      outputs: challenges.map(() => ""),
      parsedCounts: challenges.map(() => 0),
      stepErrors: challenges.map(() => ""),
      validCount: 0,
      errors: [],
      result: null,
      message: "已生成独立挑战，准备调用模型",
      startedAt: Date.now(),
      finishedAt: null,
    });
    runStates.value = { ...runStates.value, [preset.id]: state };

    try {
      let model = createModel(
        preset,
        state.transport === "proxy" ? proxyBaseURL : undefined,
      );

      let markedDirectFailure = false;

      async function requestChallenge(
        challenge: Challenge,
        index: number,
        abort: AbortSignal,
      ) {
        const attempt = (current: typeof model, transport: string) => {
          abort.throwIfAborted();
          return request({
            model: current,
            prompt: challenge.prompt,
            temperature: preset.temperature ?? undefined,
            ...outputLimit(preset),
            // Don't retry a failed direct probe before switching routes. The
            // fallback reuses this exact challenge, inside the same queue slot.
            maxRetries: directFirst && transport === "direct" ? 0 : 1,
            abortSignal: requestSignal(abort),
          });
        };
        // Capture the route per request: with parallel challenges another
        // request may switch the shared route while this one is in flight.
        const usedTransport = state.transport;
        try {
          const response = await attempt(model, usedTransport);
          if (
            directFirst &&
            usedTransport === "direct" &&
            isDirectBlocked(preset)
          )
            clearDirectFailures([preset.id]);
          return response;
        } catch (error) {
          if (!directFirst || usedTransport !== "direct") throw error;
          const { kind } = classifyRequestError(error);
          if (kind === "http" && isDirectBlocked(preset))
            clearDirectFailures([preset.id]);
          if (kind !== "network") throw error;
          state.directNetworkFailed = true;
          if (!markedDirectFailure) {
            markedDirectFailure = true;
            markDirectFailure(preset);
          }
          if (!proxyBaseURL) throw error;
          if (state.transport === "direct") {
            state.transport = "proxy";
            model = createModel(preset, proxyBaseURL);
          }
          state.message = `直连网络失败，已记录标记，正在通过已授权的代理重试挑战 ${index + 1}`;
          return attempt(model, "proxy");
        }
      }

      /** Record an answer; returns true once attribution reaches the threshold. */
      async function accept(index: number, text: string): Promise<boolean> {
        const challenge = challenges[index]!;
        state.outputs[index] = text;
        state.parsedCounts[index] = parseNumbers(text).length;
        const minimum = Math.max(80, Math.ceil(challenge.expected_count * 0.55));
        if (state.parsedCounts[index]! < minimum) {
          state.steps[index] = "invalid";
          state.stepErrors[index] =
            `有效数字 ${state.parsedCounts[index]}/${minimum}，未达到分析长度`;
          state.errors.push(`挑战 ${index + 1}：${state.stepErrors[index]}`);
          return false;
        }
        state.steps[index] = "done";
        state.validCount += 1;
        // 一份有效回答即可先出结果；保留尝试序号以对应诊断。
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
        // Every finished challenge in challenge order (sequentially this is
        // exactly the challenges up to the current one).
        const finished = challenges
          .map((item, step) => ({ item, step }))
          .filter(({ step }) =>
            ["done", "invalid", "error"].includes(state.steps[step]!),
          );
        state.result = analyzeGlobalOutputs(
          finished.map(({ item, step }) => ({
            text: state.outputs[step]!,
            expected_count: item.expected_count,
          })),
          currentBank,
        );
        // 使用未四舍五入的模型概率，而不是展示值或家族概率。
        return state.result.probability >= SUCCESS_PROBABILITY;
      }

      /** Record a failure; returns true when later challenges cannot help. */
      function fail(index: number, error: unknown): boolean {
        state.steps[index] = "error";
        state.stepErrors[index] = describeError(error, preset.apiKey);
        state.errors.push(`挑战 ${index + 1}：${state.stepErrors[index]}`);
        const { kind, statusCode } = classifyRequestError(error);
        if (kind === "network" && state.transport === "direct")
          state.directNetworkFailed = true;
        return (
          statusCode === 401 ||
          statusCode === 403 ||
          kind === "network" ||
          kind === "aborted"
        );
      }

      if (parallel) {
        // All challenges at once: faster, but early stopping can only cancel
        // requests still in flight; upstream may bill those already sent.
        const local = new AbortController();
        const forward = () => local.abort(signal.reason);
        if (signal.aborted) forward();
        else signal.addEventListener("abort", forward, { once: true });
        let stopped = false;
        const stop = () => {
          stopped = true;
          local.abort();
        };
        state.message = `正在同时请求 ${challenges.length} 道挑战`;
        try {
          await Promise.all(
            challenges.map(async (challenge, index) => {
              state.steps[index] = "working";
              try {
                const { text } = await requestChallenge(
                  challenge,
                  index,
                  local.signal,
                );
                if (stopped) {
                  state.steps[index] = "skipped";
                  return;
                }
                if (await accept(index, text)) {
                  state.earlyStopped = state.steps.some(
                    (step) => step === "working",
                  );
                  stop();
                } else if (!stopped)
                  state.message = `已收到 ${state.steps.filter((step) => step !== "working").length}/${challenges.length} 道挑战，已有 ${state.validCount}/${TARGET_VALID} 份有效回答`;
              } catch (error) {
                if (stopped && !signal.aborted) {
                  state.steps[index] = "skipped";
                  return;
                }
                if (fail(index, error)) stop();
              }
            }),
          );
        } finally {
          signal.removeEventListener("abort", forward);
        }
      } else {
        for (
          let index = 0;
          index < challenges.length && state.validCount < TARGET_VALID;
          index += 1
        ) {
          const challenge = challenges[index]!;
          state.steps[index] = "working";
          state.message = `正在请求挑战 ${index + 1}，已有 ${state.validCount}/${TARGET_VALID} 份有效回答`;
          try {
            const { text } = await requestChallenge(challenge, index, signal);
            if (await accept(index, text)) {
              state.earlyStopped = index < challenges.length - 1;
              break;
            }
          } catch (error) {
            if (fail(index, error)) break;
          }
        }
      }
      state.status = state.result ? "success" : "failed";
      state.message = state.result
        ? state.result.probability >= SUCCESS_PROBABILITY
          ? `测试完成：成功检验，归因概率 ≥99%。${state.earlyStopped ? (state.parallel ? "已取消仍在进行的挑战；" : "已停止后续挑战；") : ""}${state.validCount}/${TARGET_VALID} 份有效回答进入归因`
          : `测试完成：${state.validCount}/${TARGET_VALID} 份有效回答进入归因`
        : `没有获得可分析输出。${state.errors[0] || ""}`;
    } catch (error) {
      state.status = "failed";
      state.message = describeError(error, preset.apiKey);
    } finally {
      state.steps = state.steps.map((step) =>
        step === "pending" ? "skipped" : step,
      );
      state.finishedAt = Date.now();
    }
    return state;
  }

  function runDegradation(
    input: EndpointPreset,
    proxyBaseURL?: string,
  ): Promise<DegradationRunState> {
    const preset = { ...input };
    return schedule(preset.id, "degradation", async (signal) => {
      const state = reactive<DegradationRunState>({
        status: "running",
        transport: proxyBaseURL ? "proxy" : "direct",
        verdict: null,
        error: null,
      });
      degradationRuns.value = { ...degradationRuns.value, [preset.id]: state };
      try {
        // Exactly one fixed question and one SDK call. No bank analysis,
        // retries, automatic fallback, raw-answer storage or attribution.
        signal.throwIfAborted();
        const { text } = await request({
          model: createModel(preset, proxyBaseURL),
          prompt: DEGRADATION_PROMPT,
          temperature: preset.temperature ?? undefined,
          ...outputLimit(preset),
          maxRetries: 0,
          abortSignal: requestSignal(signal),
        });
        state.verdict = classifyDegradation(text);
        state.status = "success";
      } catch (error) {
        const { kind, statusCode } = classifyRequestError(error);
        state.status = "failed";
        // Error bodies can contain keys or model output; don't display them.
        state.error =
          kind === "network"
            ? "网络或 CORS 请求失败，可检查连接或授权代理后重试。本次不做判定。"
            : kind === "aborted"
              ? "请求超时或已取消，本次不做判定。"
              : statusCode
                ? `服务商返回 HTTP ${statusCode}，请检查密钥、权限或限流设置。本次不做判定。`
                : "请求未完成，请检查服务商与协议配置。本次不做判定。";
      }
      return state;
    });
  }

  async function runBatch(presets: EndpointPreset[], proxyBaseURL?: string) {
    if (batchRunning.value) return [];
    if (!bank.value) throw new Error("指纹库尚未加载完成");
    const targets: EndpointPreset[] = [];
    const seen = new Set<string>();
    for (const preset of presets) {
      if (testQueue.has(preset.id) || seen.has(preset.id)) continue;
      seen.add(preset.id);
      targets.push({ ...preset });
    }
    batchRunning.value = true;
    try {
      return await Promise.all(
        targets.map((preset) => enqueuePreset(preset, proxyBaseURL, true)),
      );
    } finally {
      batchRunning.value = false;
    }
  }

  async function runDegradationBatch(
    presets: EndpointPreset[],
    proxyBaseURL?: string,
  ) {
    if (batchRunning.value) return [];
    const seen = new Set<string>();
    const targets = presets
      .filter((preset) => {
        if (testQueue.has(preset.id) || seen.has(preset.id)) return false;
        seen.add(preset.id);
        return true;
      })
      .map((preset) => ({ ...preset }));
    batchRunning.value = true;
    try {
      // Each queued model still makes exactly one fixed-question request.
      // No fingerprint bank, retries or automatic transport fallback.
      return await Promise.all(
        targets.map((target) => runDegradation(target, proxyBaseURL)),
      );
    } finally {
      batchRunning.value = false;
    }
  }

  return {
    runStates,
    degradationRuns,
    batchRunning,
    queuedIds,
    isRunning,
    isBusy,
    hasDegradationJobs,
    runPreset,
    runBatch,
    runDegradation,
    runDegradationBatch,
    clearRun,
    cancelAll: () => controllers.forEach((controller) => controller.abort()),
  };
}
