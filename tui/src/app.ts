import { computed, defineComponent, ref, shallowRef, type PropType } from "vue";
import {
  Box,
  Text,
  useApp,
  useInput,
  useLayoutSize,
  type TuiInputEvent,
} from "@vue-tui/runtime";
import { node as h } from "./nodes";
import {
  Viewport as ScrollBox,
  type ViewportHandle as ScrollBoxExpose,
} from "./viewport";
import { spawn } from "node:child_process";
import {
  parseModelIds,
  providerTargets,
  modelRunId,
  API_TYPES,
  type ApiType,
  type ProviderPreset,
  type ProviderChannel,
  type ProviderModel,
  type ModelTarget,
} from "../../web/app/lib/providers";
import {
  createDegradationUnlock,
  DEGRADATION_PROMPT,
} from "../../web/app/lib/degradation";
import { privateExport } from "./store";
import type { Service } from "./service";

type Mode = "auto" | "degradation";
type Row = {
  key: string;
  kind: "provider" | "channel" | "model";
  provider: ProviderPreset;
  channel?: ProviderChannel;
  target?: ModelTarget;
};
type Field = {
  label: string;
  value: string;
  secret?: boolean;
  options?: string[];
  multiline?: boolean;
};
type Form = {
  title: string;
  fields: Field[];
  index: number;
  cursor: number;
  error: string;
  save: (values: string[]) => void;
};
type Confirm = {
  title: string;
  message: string;
  direct?: boolean;
  action: (choice: "yes" | "direct") => void;
};
const pct = (value: number) =>
  Number.isFinite(value) ? `${(value * 100).toFixed(2)}%` : "—";
const newModel = (
  name: string,
  protocol = "chat",
  temperature: number | null = null,
): ProviderModel => ({
  id: crypto.randomUUID(),
  model: name,
  apiType: protocol as ApiType,
  temperature,
});
const parseTemperature = (text: string) => {
  if (!text.trim()) return null;
  const value = Number(text);
  if (!Number.isFinite(value))
    throw new Error("温度必须是有限数字，留空沿用上游默认");
  return value;
};
const channelFields = (channel?: ProviderChannel): Field[] => [
  { label: "渠道名称 *", value: channel?.name ?? "" },
  { label: "价格倍率 *（非质量评分）", value: channel?.multiplier ?? "1" },
  {
    label: "API Key *（隐藏输入）",
    value: channel?.apiKey ?? "",
    secret: true,
  },
];
const modelFields = (model?: ProviderModel): Field[] => [
  {
    label: model ? "模型 ID *" : "模型列表 *（逗号分隔或多行粘贴）",
    value: model?.model ?? "",
    multiline: !model,
  },
  {
    label: "协议（←/→/空格切换）",
    value: model?.apiType ?? "chat",
    options: [...API_TYPES],
  },
  {
    label: "温度（留空使用默认）",
    value:
      model?.temperature === null || model?.temperature === undefined
        ? ""
        : String(model.temperature),
  },
];

export function createController(
  service: Service,
  quit: () => void,
  copy: (text: string) => Promise<void> = clipboard,
) {
  const selectedKey = ref("");
  const collapsed = shallowRef(new Set<string>());
  const search = ref("");
  const searching = ref(false);
  const panel = ref<"tree" | "detail">("tree");
  const mode = ref<Mode>(
    service.data.value.degradationEnabled ? "degradation" : "auto",
  );
  const view = ref(0);
  const question = ref(0);
  const notice = ref("本地计算；API 测试会消耗额度。按 ? 查看快捷键。");
  const form = shallowRef<Form | null>(null);
  const confirmation = shallowRef<Confirm | null>(null);
  const help = ref(false);
  const unlock = createDegradationUnlock();
  const rows = computed<Row[]>(() => {
    const items: Row[] = [];
    const needle = search.value.toLowerCase();
    for (const provider of service.data.value.providers) {
      const targets = providerTargets(provider).filter((target) =>
        `${target.name} ${target.channelName} ${target.model}`
          .toLowerCase()
          .includes(needle),
      );
      if (needle && !targets.length) continue;
      const key = JSON.stringify(["provider", provider.id]);
      items.push({ key, kind: "provider", provider });
      if (!needle && collapsed.value.has(key)) continue;
      for (const channel of provider.channels) {
        const own = targets.filter((t) => t.channelId === channel.id);
        if (needle && !own.length) continue;
        const channelKey = JSON.stringify(["channel", provider.id, channel.id]);
        items.push({ key: channelKey, kind: "channel", provider, channel });
        if (!needle && collapsed.value.has(channelKey)) continue;
        for (const target of own)
          items.push({
            key: target.id,
            kind: "model",
            provider,
            channel,
            target,
          });
      }
    }
    return items;
  });
  const index = computed(() =>
    Math.max(
      0,
      rows.value.findIndex((row) => row.key === selectedKey.value),
    ),
  );
  const selected = computed(() => rows.value[index.value]);
  function attempt(action: () => void) {
    try {
      action();
    } catch (error) {
      notice.value = service.safe(
        error instanceof Error ? error.message : "操作失败",
      );
    }
  }
  function choose(offset: number) {
    const row =
      rows.value[
        Math.max(0, Math.min(rows.value.length - 1, index.value + offset))
      ];
    if (row) selectedKey.value = row.key;
  }
  function toggle(row: Row) {
    const next = new Set(collapsed.value);
    next.has(row.key) ? next.delete(row.key) : next.add(row.key);
    collapsed.value = next;
  }
  function openForm(title: string, fields: Field[], save: Form["save"]) {
    unlock.reset();
    form.value = {
      title,
      fields,
      index: 0,
      cursor: Array.from(fields[0]?.value ?? "").length,
      error: "",
      save,
    };
  }
  function mutate(callback: (providers: ProviderPreset[]) => void) {
    const providers = structuredClone(service.data.value.providers);
    callback(providers);
    service.updateProviders(providers);
    notice.value = "配置已保存；未受影响的结果继续保留";
  }
  function providerEditor(add = false) {
    const row = selected.value;
    if (!add && !row) return;
    if (service.busy()) throw new Error("请等待测试完成后编辑");
    const old = add ? undefined : row!.provider;
    const fields = [
      { label: "服务商名称 *", value: old?.name ?? "" },
      {
        label: "Endpoint *（例如 https://api.example.com/v1）",
        value: old?.baseUrl ?? "",
      },
    ];
    if (!old)
      fields.push(
        ...channelFields({
          name: "默认渠道",
          multiplier: "1",
          apiKey: "",
        } as ProviderChannel),
        ...modelFields(),
      );
    openForm(old ? "编辑服务商" : "添加服务商和首个渠道", fields, (values) =>
      mutate((providers) => {
        if (old) {
          const p = providers.find((p) => p.id === old.id)!;
          p.name = values[0]!;
          p.baseUrl = values[1]!;
        } else
          providers.push({
            id: crypto.randomUUID(),
            name: values[0]!,
            baseUrl: values[1]!,
            channels: [
              {
                id: crypto.randomUUID(),
                name: values[2]!,
                multiplier: values[3]!,
                apiKey: values[4]!,
                models: parseModelIds(values[5]!).map((name) =>
                  newModel(name, values[6], parseTemperature(values[7]!)),
                ),
              },
            ],
          });
      }),
    );
  }
  function channelEditor(add = false) {
    const row = selected.value;
    if (!row) throw new Error("先选择服务商");
    if (service.busy()) throw new Error("请等待测试完成后编辑");
    const old = add ? undefined : row.channel;
    if (!add && !old) throw new Error("先选择渠道");
    openForm(
      add ? "添加渠道" : "编辑渠道（模型列表保持不变）",
      [...channelFields(old), ...(add ? modelFields() : [])],
      (values) =>
        mutate((providers) => {
          const p = providers.find((p) => p.id === row.provider.id)!;
          if (old)
            Object.assign(p.channels.find((c) => c.id === old.id)!, {
              name: values[0],
              multiplier: values[1],
              apiKey: values[2],
            });
          else
            p.channels.push({
              id: crypto.randomUUID(),
              name: values[0]!,
              multiplier: values[1]!,
              apiKey: values[2]!,
              models: parseModelIds(values[3]!).map((name) =>
                newModel(name, values[4], parseTemperature(values[5]!)),
              ),
            });
        }),
    );
  }
  function modelEditor(add = false) {
    const row = selected.value;
    if (!row?.channel) throw new Error("先选择渠道或模型");
    if (service.busy()) throw new Error("请等待测试完成后编辑");
    const old = add
      ? undefined
      : row.channel.models.find((m) => m.id === row.target?.modelId);
    if (!add && !old) throw new Error("先选择模型");
    openForm(
      add ? "批量添加模型（仅在当前渠道去重）" : "编辑模型",
      modelFields(old),
      (values) =>
        mutate((providers) => {
          const channel = providers
            .find((p) => p.id === row.provider.id)!
            .channels.find((c) => c.id === row.channel!.id)!;
          const temperature = parseTemperature(values[2]!);
          if (old)
            Object.assign(channel.models.find((m) => m.id === old.id)!, {
              model: values[0]!,
              apiType: values[1],
              temperature,
            });
          else
            for (const name of parseModelIds(values[0]!))
              if (!channel.models.some((m) => m.model === name))
                channel.models.push(newModel(name, values[1], temperature));
        }),
    );
  }
  function remove() {
    const row = selected.value;
    if (!row) return;
    if (service.busy()) throw new Error("请等待测试完成后删除");
    confirmation.value = {
      title: "确认删除",
      message: `删除 ${label(row)} 及其下属配置、结果和路由标记？不能撤销。`,
      action: () =>
        mutate((providers) => {
          if (row.kind === "provider")
            providers.splice(
              providers.findIndex((p) => p.id === row.provider.id),
              1,
            );
          else {
            const p = providers.find((p) => p.id === row.provider.id)!;
            if (row.kind === "channel")
              p.channels.splice(
                p.channels.findIndex((c) => c.id === row.channel!.id),
                1,
              );
            else {
              const c = p.channels.find((c) => c.id === row.channel!.id)!;
              c.models.splice(
                c.models.findIndex((m) => m.id === row.target!.modelId),
                1,
              );
            }
          }
        }),
    };
  }
  function scope(kind: "model" | "channel" | "provider" | "all") {
    const row = selected.value;
    return service
      .allTargets()
      .filter(
        (t) =>
          kind === "all" ||
          (t.providerId === row?.provider.id &&
            (kind === "provider" ||
              (t.channelId === row.channel?.id &&
                (kind === "channel" || t.id === row.target?.id)))),
      );
  }
  function test(kind: "model" | "channel" | "provider" | "all") {
    if (mode.value === "auto" && !service.bank)
      throw new Error("指纹库不可用，请重新构建后再进行自动测试");
    if (mode.value === "degradation" && kind !== "model")
      throw new Error("隐藏检测只对所选模型发送一次固定问题，请按 T");
    const targets = scope(kind).filter((t) => !service.engine.isBusy(t.id));
    if (!targets.length)
      throw new Error("没有可用目标，请选中模型或等待任务完成");
    if (service.engine.batchRunning.value)
      throw new Error("请等待当前批量测试完成");
    const proxy = service.workerProxyEnabled
      ? service.data.value.proxy
      : { url: "", origin: "", consent: null };
    const needsConsent = !!proxy.url && !service.proxyAllowed();
    const batches = kind !== "model";
    const requestMode = mode.value;
    const endpoints = [...new Set(targets.map((t) => t.baseUrl))].join("\n");
    confirmation.value = {
      title: needsConsent
        ? "代理授权与测试确认"
        : "确认开始测试（会消耗 API 额度）",
      message: `${targets.length} 个目标；全局并发 2；${requestMode === "degradation" ? "固定单题、不重试" : "最多 3 题/模型，达到 99% 提前停止；SDK 重试可能额外消耗额度"}。\nEndpoint:\n${endpoints}\n${proxy.url ? `代理 ${proxy.url}\nOrigin ${proxy.origin}\n${batches ? "批量先直连，仅网络失败才经已授权代理回退。" : "单模型使用已授权代理。"}代理会收到渠道 API Key、模型 ID 和问题。${needsConsent ? "Y 明确授权并开始，D 仅本次直连。" : "现有授权会被复用；D 可强制本次直连。"}${proxy.url.startsWith("http:") ? "\n警告：此代理使用明文 HTTP。" : ""}` : "本次浏览器之外的 Node 直连，不受 CORS 限制。"}`,
      direct: !!proxy.url,
      action: (choice) => {
        if (needsConsent && choice === "yes") service.authorizeProxy();
        const promise = service.launch(
          targets,
          requestMode,
          batches,
          choice === "direct",
        );
        notice.value = "任务已提交；可继续选择目标查看进度，S 取消全部";
        void promise.then(
          () => {
            notice.value = "测试结束；选择模型查看独立结果";
          },
          (error) => {
            notice.value = service.safe(
              error instanceof Error ? error.message : "测试失败",
            );
          },
        );
      },
    };
  }
  function proxyForm() {
    if (service.busy()) throw new Error("任务期间不能修改代理");
    openForm(
      "配置应用层代理（修改后须重新授权）",
      [
        {
          label: "代理 URL（留空禁用，例如 https://worker.example/v1）",
          value: service.data.value.proxy.url,
        },
        {
          label: "Worker 允许的 SITE_ORIGIN（例如 https://iq.nullatoms.com）",
          value: service.data.value.proxy.origin,
        },
      ],
      (values) => {
        service.configureProxy(values[0]!, values[1]!);
        notice.value = "代理配置已保存，尚未授权";
      },
    );
  }
  function quitRequest() {
    if (!service.busy()) {
      quit();
      return;
    }
    confirmation.value = {
      title: "取消任务并退出？",
      message:
        "将取消本地请求和排队任务。上游可能已经处理请求，取消不保证免计费。",
      action: () => {
        void service.stop().then(quit);
      },
    };
  }
  function label(row: Row) {
    return service.safe(
      row.kind === "provider"
        ? row.provider.name
        : row.kind === "channel"
          ? `${row.channel!.name} · ${row.channel!.multiplier}×`
          : row.target!.model,
    );
  }
  function status(target: ModelTarget) {
    if (service.engine.queuedIds.value.includes(target.id)) return "排队中";
    if (service.engine.isBusy(target.id)) return "测试中";
    const run =
      mode.value === "auto"
        ? service.engine.runStates.value[target.id]
        : service.engine.degradationRuns.value[target.id];
    if (!run) return "未测试";
    if (run.status === "failed")
      return mode.value === "auto" ? "失败" : "检测失败";
    if ("verdict" in run) return run.verdict === "normal" ? "未降智" : "降智";
    return "已完成";
  }
  function details(): string[] {
    const row = selected.value;
    if (!row)
      return [
        "暂无服务商",
        "",
        "按 N 添加服务商、渠道和多个模型。",
        "按 I 导入 Web v1/v2/v3 配置文件。",
        "配置仅保存在本机，API Key 不上传统计服务。",
      ];
    const header = [
      service.safe(row.provider.name),
      service.safe(row.provider.baseUrl),
    ];
    if (row.channel)
      header.push(
        service.safe(
          `${row.channel.name} · 价格倍率 ${row.channel.multiplier}×（不参与质量判定）`,
        ),
      );
    if (!row.target)
      return [
        ...header,
        "",
        row.kind === "provider"
          ? "Enter 折叠/展开 · P 测试此服务商 · C 添加渠道"
          : "Enter 折叠/展开 · B 测试此渠道 · M 添加模型",
        "E 编辑当前项 · Delete 删除（有确认）",
        "",
        "模型的密钥、状态和结果按服务商 / 渠道 / 模型隔离。",
        "",
        "当前组结果：",
        ...scope(row.kind).map((target) => {
          const result = service.engine.runStates.value[target.id]?.result;
          const summary =
            mode.value === "auto" && result
              ? ` · ${result.prediction_name} ${pct(result.probability)}`
              : "";
          return service.safe(
            `${target.channelName} / ${target.model}  [${status(target)}]${summary}`,
          );
        }),
      ];
    const target = row.target;
    header.push(
      service.safe(`${target.model} · ${target.apiType} · ${status(target)}`),
    );
    if (mode.value === "degradation") {
      const result = service.diagnosticResult(target.id);
      return [
        ...header,
        "",
        "固定问题：",
        DEGRADATION_PROMPT,
        "",
        result?.status === "failed"
          ? `检测失败：${result.error}`
          : status(target),
        "",
        "自定义关键词规则，仅供参考；不推断模型，不显示概率。",
        "不保存或展示原始回复。T 检测当前模型，X 关闭隐藏模式。",
      ];
    }
    const run = service.engine.runStates.value[target.id];
    if (service.routing.isDirectBlocked(target))
      header.push(
        service.workerProxyEnabled
          ? "直连不可用（R 重置；不代表已授权代理）"
          : "直连不可用（R 重置；下次测试仍将尝试直连）",
      );
    if (!run)
      return [
        ...header,
        "",
        "尚未测试。T 测试当前模型，B 当前渠道，P 整个服务商，A 全部。",
      ];
    header.push(
      `${service.workerProxyEnabled && run.transport === "proxy" ? (run.directNetworkFailed ? "直连失败后转代理" : "已授权代理") : "直连"} · ${run.validCount}/3 份有效回答`,
      service.safe(run.message),
    );
    if (view.value === 2) {
      const i = question.value;
      return [
        ...header,
        "",
        `挑战 ${i + 1} / 3 · ${run.steps[i]} · 有效数字 ${run.parsedCounts[i] ?? 0}`,
        service.safe(run.stepErrors[i]),
        "",
        "提示词（Y 复制）：",
        service.safe(run.challenges[i]?.prompt),
        "",
        "模型回答（y 复制）：",
        service.safe(run.outputs[i]).slice(0, 30000),
        ...(run.outputs[i]!.length > 30000
          ? ["[屏幕仅显示前 30000 字符；导出报告可查看完整内容]"]
          : []),
      ];
    }
    if (!run.result)
      return [
        ...header,
        "",
        ...run.errors.map(service.safe),
        "V 切换到题目/回答查看失败详情。",
      ];
    const result = run.result;
    const candidates =
      view.value === 0 ? result.results.slice(0, 6) : result.results;
    return [
      ...header,
      "",
      `归因：${service.safe(result.prediction_name)}  ${pct(result.probability)}`,
      `家族：${service.safe(result.family_prediction_name)}  ${pct(result.family_probability)}`,
      "",
      ...result.family_probabilities.map(
        (f) => `${service.safe(f.display_name)}  ${pct(f.probability)}`,
      ),
      "",
      view.value === 0
        ? "前 6 名候选（V 查看全部）"
        : "全部候选（概率 / 相似度 / 家族内概率）",
      ...candidates.map(
        (c) =>
          `${"█".repeat(Math.max(1, Math.round(c.probability * 16)))} ${service.safe(c.display_name)}  ${pct(c.probability)} | ${pct(c.profile_similarity)} | ${pct(c.conditional_probability)}`,
      ),
      "",
      `校准 ${result.calibration.queries} 份 · CV ${pct(result.calibration.cv_accuracy)} · ${service.safe(result.method)}`,
      ...result.diagnostics.map(
        (d) =>
          `挑战 ${d.index + 1}: ${d.parsed_numbers}/${d.minimum_numbers} ${d.accepted ? "有效" : "未计入"}`,
      ),
      "",
      "归因概率不是模型能力分数；结果仅针对当前回答。",
    ];
  }
  function editorInput(event: TuiInputEvent) {
    const current = form.value!;
    const field = current.fields[current.index]!;
    const key =
      event.type === "key" || event.type === "text" ? event.key : undefined;
    if (key?.name === "escape") {
      form.value = null;
      return;
    }
    if (key?.ctrl && key.character === "s") {
      try {
        current.save(current.fields.map((f) => f.value));
        form.value = null;
      } catch (error) {
        form.value = {
          ...current,
          error: service.safe(
            error instanceof Error ? error.message : "保存失败",
          ),
        };
      }
      return;
    }
    if (key?.name === "tab" || key?.name === "enter") {
      const next =
        (current.index + (key.shift ? -1 : 1) + current.fields.length) %
        current.fields.length;
      form.value = {
        ...current,
        index: next,
        cursor: Array.from(current.fields[next]!.value).length,
      };
      return;
    }
    const values = Array.from(field.value);
    let cursor = current.cursor;
    if (field.options) {
      if (
        ["left", "right"].includes(key?.name ?? "") ||
        (event.type === "text" && event.text === " ")
      )
        field.value =
          field.options[
            (field.options.indexOf(field.value) + 1) % field.options.length
          ]!;
    } else if (key?.ctrl && key.character === "u") {
      values.length = 0;
      cursor = 0;
    } else if (key?.name === "left") cursor = Math.max(0, cursor - 1);
    else if (key?.name === "right")
      cursor = Math.min(values.length, cursor + 1);
    else if (key?.name === "home") cursor = 0;
    else if (key?.name === "end") cursor = values.length;
    else if (key?.name === "backspace") {
      if (cursor) values.splice(--cursor, 1);
    } else if (key?.name === "delete") values.splice(cursor, 1);
    else if (
      (event.type === "text" || event.type === "paste") &&
      !key?.ctrl &&
      !key?.alt &&
      !key?.meta
    ) {
      const text = event.text
        .replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, "")
        .replace(
          field.multiline ? /\r/g : /[\r\n]/g,
          field.multiline ? "" : " ",
        );
      if (values.length + text.length > 20000) {
        form.value = { ...current, error: "单个输入最多 20000 字符" };
        return;
      }
      const insert = Array.from(text);
      values.splice(cursor, 0, ...insert);
      cursor += insert.length;
    }
    if (!field.options) field.value = values.join("");
    form.value = { ...current, cursor, fields: [...current.fields] };
  }
  function input(event: TuiInputEvent, scroll?: ScrollBoxExpose | null) {
    if (event.type === "key" && event.key.ctrl && event.key.character === "c") {
      form.value = null;
      confirmation.value = null;
      help.value = false;
      searching.value = false;
      unlock.reset();
      quitRequest();
      return;
    }
    if (form.value) {
      unlock.reset();
      editorInput(event);
      return;
    }
    const key =
      event.type === "key" || event.type === "text" ? event.key : undefined;
    const typed = event.type === "text" ? event.text : (key?.character ?? "");
    const char = ["E", "M", "Y"].includes(typed) ? typed : typed.toLowerCase();
    if (confirmation.value) {
      unlock.reset();
      if (event.type === "paste") return;
      if (["up", "down", "page-up", "page-down"].includes(key?.name ?? ""))
        scroll?.scrollByLines(
          key?.name === "up"
            ? -1
            : key?.name === "down"
              ? 1
              : key?.name === "page-up"
                ? -8
                : 8,
        );
      if (key?.name === "escape" || char === "n") {
        confirmation.value = null;
        return;
      }
      if (
        char.toLowerCase() === "y" ||
        (char === "d" && confirmation.value.direct)
      ) {
        const current = confirmation.value;
        confirmation.value = null;
        attempt(() => current.action(char === "d" ? "direct" : "yes"));
      }
      return;
    }
    if (help.value) {
      unlock.reset();
      if (key?.name === "escape" || char === "?" || char === "q")
        help.value = false;
      else if (["up", "down", "page-up", "page-down"].includes(key?.name ?? ""))
        scroll?.scrollByLines(
          key?.name === "up"
            ? -1
            : key?.name === "down"
              ? 1
              : key?.name === "page-up"
                ? -8
                : 8,
        );
      return;
    }
    if (searching.value) {
      unlock.reset();
      if (key?.name === "escape") {
        search.value = "";
        searching.value = false;
      } else if (key?.name === "enter") searching.value = false;
      else if (key?.name === "backspace")
        search.value = Array.from(search.value).slice(0, -1).join("");
      else if (event.type === "text" || event.type === "paste")
        search.value = (
          search.value + service.safe(event.text).replace(/\s+/g, " ")
        ).slice(0, 120);
      return;
    }
    if (key?.ctrl && key.character === "c") {
      unlock.reset();
      quitRequest();
      return;
    }
    if (
      event.type === "paste" ||
      key?.ctrl ||
      key?.alt ||
      key?.meta ||
      key?.super ||
      key?.hyper
    ) {
      unlock.reset();
      return;
    }
    const name = key?.name;
    if (
      unlock.push(
        ["up", "down", "left", "right"].includes(name ?? "")
          ? `arrow${name}`
          : char,
      )
    ) {
      attempt(() => {
        service.setHidden(true);
        mode.value = "degradation";
        notice.value = "隐藏检测已开启并持久保存；M 切换模式，X 显式关闭";
      });
      return;
    }
    // The ninth key is b, also a batch shortcut: don't open a confirmation
    // before the final a can complete the hidden-mode sequence.
    if (unlock.pendingLength === 9) return;
    attempt(() => {
      if (char === "q") quitRequest();
      else if (char === "?") help.value = true;
      else if (char === "/") {
        searching.value = true;
        unlock.reset();
      } else if (name === "escape") {
        search.value = "";
        panel.value = "tree";
      } else if (name === "tab")
        panel.value = panel.value === "tree" ? "detail" : "tree";
      else if (
        ["up", "down", "page-up", "page-down", "home", "end"].includes(
          name ?? "",
        ) ||
        char === "j" ||
        char === "k"
      ) {
        const amount =
          name === "up" || char === "k"
            ? -1
            : name === "page-up"
              ? -8
              : name === "page-down"
                ? 8
                : name === "home"
                  ? -100000
                  : name === "end"
                    ? 100000
                    : 1;
        if (panel.value === "tree") {
          choose(amount);
          scroll?.scrollToTop();
        } else scroll?.scrollByLines(amount);
      } else if (name === "enter" || name === "right" || name === "left") {
        const row = selected.value;
        if (!row) return;
        if (row.kind !== "model") toggle(row);
        else if (name === "left")
          selectedKey.value = JSON.stringify([
            "channel",
            row.provider.id,
            row.channel!.id,
          ]);
        else panel.value = "detail";
      } else if (char === "n") providerEditor(true);
      else if (char === "c") channelEditor(true);
      else if (char === "m") modelEditor(true);
      else if (char === "e") {
        if (selected.value?.kind === "provider") providerEditor();
        else if (selected.value?.kind === "channel") channelEditor();
        else modelEditor();
      } else if (name === "delete") remove();
      else if (char === "t") test("model");
      else if (char === "b") test("channel");
      else if (char === "p") test("provider");
      else if (char === "a") test("all");
      else if (char === "s")
        confirmation.value = {
          title: "取消全部任务？",
          message:
            "排队任务将跳过，本地请求将中止；已被上游处理的调用可能仍计费。",
          action: () => {
            void service
              .stop()
              .then(() => (notice.value = "所有任务已结束或取消"));
          },
        };
      else if (char === "r") {
        if (service.busy()) throw new Error("请等待任务结束");
        const ids = scope(selected.value?.kind ?? "all").map((t) => t.id);
        service.routing.clearDirectFailures(ids);
        notice.value = "已重置所选范围的直连标记";
      } else if (char === "o" && service.workerProxyEnabled) proxyForm();
      else if (char === "u" && service.workerProxyEnabled) {
        service.revokeProxy();
        notice.value = "代理授权已撤销；配置地址仍保留";
      } else if (char === "v") {
        view.value = (view.value + 1) % 3;
        panel.value = "detail";
        scroll?.scrollToTop();
      } else if (["1", "2", "3"].includes(char)) {
        view.value = 2;
        question.value = Number(char) - 1;
        panel.value = "detail";
        scroll?.scrollToTop();
      } else if (char === "M" && service.data.value.degradationEnabled)
        mode.value = mode.value === "auto" ? "degradation" : "auto";
      else if (char === "x" && service.data.value.degradationEnabled) {
        service.setHidden(false);
        mode.value = "auto";
      } else if (char === "h") service.theme();
      else if (char === "i") {
        if (service.busy()) throw new Error("请等待测试完成");
        openForm(
          "导入 Web 配置 JSON",
          [{ label: "文件路径（v1/v2/v3，不读取浏览器密钥）", value: "" }],
          (values) => {
            confirmation.value = {
              title: "替换服务商配置？",
              message: service.workerProxyEnabled
                ? "导入会替换全部服务商配置，保留未变化目标的结果。不导入浏览器的代理授权或路由标记。文件含明文密钥，请妥善保管。"
                : "导入会替换全部服务商配置，保留未变化目标的结果。不导入浏览器的运行状态。文件含明文密钥，请妥善保管。",
              action: () => {
                service.importFile(values[0]!);
                notice.value = "配置已导入";
              },
            };
          },
        );
      } else if (char === "f")
        openForm(
          "导出配置",
          [
            { label: "新文件路径（不会覆盖现有文件）", value: "" },
            {
              label: "包含 API Key？（←/→切换）",
              value: "no",
              options: ["no", "yes"],
            },
          ],
          (values) => {
            confirmation.value = {
              title:
                values[1] === "yes"
                  ? "确认导出明文密钥？"
                  : "确认导出脱敏配置？",
              message:
                values[1] === "yes"
                  ? "文件包含所有渠道的明文密钥，权限 600；不要提交到 Git 或发给他人。"
                  : "API Key 会替换为 [REDACTED]，重新导入前需要填回密钥。",
              action: () => {
                service.exportConfig(values[0]!, values[1] === "yes");
                notice.value = "配置已导出";
              },
            };
          },
        );
      else if (char === "E") {
        const target = selected.value?.target;
        if (!target) throw new Error("先选择模型");
        openForm(
          "导出当前结果",
          [{ label: "新 JSON 文件路径", value: "" }],
          (values) => {
            privateExport(
              values[0]!,
              service.report(target, mode.value) + "\n",
            );
            notice.value = "结果已导出（密钥与控制序列已过滤）";
          },
        );
      } else if (char === "y" || char === "Y") {
        const target = selected.value?.target;
        if (!target) throw new Error("先选择模型");
        const run = service.engine.runStates.value[target.id];
        const text =
          mode.value === "degradation"
            ? status(target)
            : view.value === 2
              ? char === "Y"
                ? run?.challenges[question.value]?.prompt
                : run?.outputs[question.value]
              : details().join("\n");
        void copy(service.safe(text)).then(
          () => (notice.value = "已复制"),
          () => (notice.value = "没有可用剪贴板工具；请用 E 导出结果文件"),
        );
      }
    });
  }
  return {
    selectedKey,
    collapsed,
    search,
    searching,
    panel,
    mode,
    view,
    question,
    notice,
    form,
    confirmation,
    help,
    rows,
    index,
    selected,
    label,
    status,
    details,
    input,
    quitRequest,
  };
}
export type Controller = ReturnType<typeof createController>;

async function clipboard(text: string) {
  const candidates: [string, string[]][] =
    process.platform === "darwin"
      ? [["pbcopy", []]]
      : process.platform === "win32"
        ? [["clip.exe", []]]
        : [
            ["wl-copy", []],
            ["xclip", ["-selection", "clipboard"]],
          ];
  for (const [command, args] of candidates) {
    try {
      await new Promise<void>((resolve, reject) => {
        const child = spawn(command, args, {
          stdio: ["pipe", "ignore", "ignore"],
          shell: false,
          timeout: 2500,
        });
        child.on("error", reject);
        child.on("exit", (code) =>
          code === 0 ? resolve() : reject(new Error("clipboard unavailable")),
        );
        child.stdin.on("error", reject);
        child.stdin.end(text);
      });
      return;
    } catch {
      /* Try the next native clipboard adapter; never emit OSC 52. */
    }
  }
  throw new Error("剪贴板不可用");
}
const helpLines = (workerProxyEnabled: boolean) => [
  "导航：↑↓ / J K 移动；Enter 折叠/展开；Tab 切换左树/右详情；PgUp/PgDn/Home/End 滚动",
  "/ 搜索服务商/渠道/型号；Esc 清除搜索；小窗口通过 Tab 在列表与详情间切换",
  "N 添加服务商；C 添加渠道；M（小写 m）批量添加模型；E（小写 e）编辑所选项；Delete 删除",
  "表单：Tab/Enter 下一项；Shift+Tab 上一项；Ctrl+U 清空；Ctrl+S 保存；Esc 取消",
  "协议/开关字段用 ←/→/空格切换；支持中文、粘贴、渠道内模型去重；API Key 始终遮蔽",
  "T 当前模型；B 当前渠道；P 当前服务商；A 全部；均须确认，可能产生 API 费用",
  "S 取消运行及排队任务（不保证上游免计费）；全局并发 2，同目标去重，不同模式互斥",
  "V 切换结果总览/全部候选/题目回答；1/2/3 选择题目；y 复制回答/结果；Y 复制提示词",
  "大写 E 导出当前结果（不含密钥）；F（小写 f）导出配置，默认不含密钥；I 导入 Web JSON",
  ...(workerProxyEnabled
    ? [
        "O 配置代理 URL + Worker 的 SITE_ORIGIN；首次请求明确授权；D 可仅本次直连",
        "U 撤销代理授权；R 清除所选范围的直连失败标记；H 切换配色；Q 退出",
      ]
    : ["R 清除所选范围的直连失败标记；H 切换配色；Q 退出"]),
  "倍率只作价格参考；结果仅在内存中保留，重启不会恢复原始回复。无遥测。",
  "此终端版本使用键盘，不提供鼠标悬浮、原生屏幕阅读器语义或 Web 手动测试模式。",
  "Esc / ? 返回",
];

export const App = defineComponent({
  props: { service: { type: Object as PropType<Service>, required: true } },
  setup(props) {
    const { exit } = useApp();
    const layout = useLayoutSize();
    const scroll = shallowRef<ScrollBoxExpose | null>(null);
    const c = createController(props.service, () => exit());
    const height = computed(() =>
      Math.min(
        80,
        Number.isFinite(layout.height.value) ? layout.height.value : 24,
      ),
    );
    useInput((event) => {
      if (layout.width.value < 60 || height.value < 18) {
        if (
          (event.type === "text" && event.text === "q") ||
          (event.type === "key" &&
            event.key.ctrl &&
            event.key.character === "c")
        )
          void props.service.stop().then(() => exit());
        return;
      }
      c.input(event, scroll.value);
    });
    const text = (value: unknown, color?: string, bold = false) =>
      h(
        Text,
        { ...(color ? { color: color as any } : {}), bold, wrap: "wrap" },
        props.service.safe(value),
      );
    return () => {
      const width = Math.min(220, layout.width.value);
      const tall = height.value;
      const accent =
        props.service.data.value.theme === "dark" ? "cyan" : "blue";
      if (width < 60 || tall < 18)
        return h(Box, { flexDirection: "column" }, [
          text("ModelTrace：终端至少需要 60×18"),
          text("调整窗口大小；Q 取消任务并退出"),
        ]);
      const bodyHeight = tall - 6;
      const header = h(
        Text,
        { color: accent, bold: true, wrap: "truncate" },
        `ModelTrace TUI · ${c.mode.value === "auto" ? "自动测试" : "降智检测"} · ${props.service.proxyAllowed() ? "代理已授权" : "直连"} · 排队 ${props.service.engine.queuedIds.value.length}`,
      );
      let body;
      if (c.form.value) {
        const form = c.form.value;
        const visibleCount = Math.max(1, Math.floor((bodyHeight - 5) / 3));
        const start = Math.max(0, form.index - visibleCount + 1);
        const fields = form.fields
          .slice(start, start + visibleCount)
          .map((field, i) => {
            const active = start + i === form.index;
            const chars = Array.from(
              field.secret
                ? "•".repeat(Array.from(field.value).length)
                : props.service.safe(field.value).replace(/\n/g, "↵"),
            );
            if (active && !field.options) chars.splice(form.cursor, 0, "┃");
            const from = active
              ? Math.max(
                  0,
                  form.cursor - Math.max(8, Math.floor((width - 12) / 2)),
                )
              : 0;
            const value = chars
              .slice(from, from + Math.max(8, Math.floor((width - 10) / 2)))
              .join("");
            return h(
              Box,
              {
                key: i,
                flexDirection: "column",
                flexShrink: 0,
                marginBottom: 1,
              },
              [
                text(
                  `${active ? "›" : " "} ${start + i + 1}. ${field.label}`,
                  active ? accent : undefined,
                ),
                text(value || "(空)", active ? accent : undefined),
              ],
            );
          });
        body = h(
          Box,
          {
            height: bodyHeight,
            borderStyle: "round",
            borderColor: accent,
            flexDirection: "column",
            paddingX: 1,
            overflow: "hidden",
          },
          [
            text(
              `${form.title}  ${form.index + 1}/${form.fields.length}`,
              accent,
              true,
            ),
            ...fields,
            text(
              form.error ||
                "Ctrl+S 保存 · Tab/Enter 下一项 · Ctrl+U 清空 · Esc 取消",
              form.error ? "red" : undefined,
            ),
          ],
        );
      } else if (c.confirmation.value) {
        body = h(
          Box,
          {
            height: bodyHeight,
            borderStyle: "double",
            borderColor: "yellow",
            flexDirection: "column",
            paddingX: 1,
          },
          [
            text(c.confirmation.value.title, "yellow", true),
            h(Box, { flexGrow: 1, minHeight: 0, overflow: "hidden" }, [
              h(ScrollBox, { ref: scroll }, () =>
                text(c.confirmation.value!.message),
              ),
            ]),
            text(
              `y 确认${c.confirmation.value.direct ? " · d 仅本次直连" : ""} · n/Esc 取消（括号粘贴不批准）`,
              "yellow",
            ),
          ],
        );
      } else if (c.help.value) {
        body = h(
          Box,
          { height: bodyHeight, flexDirection: "column", overflow: "hidden" },
          [
            h(ScrollBox, { ref: scroll }, () =>
              text(helpLines(props.service.workerProxyEnabled).join("\n\n")),
            ),
          ],
        );
      } else {
        const narrow = width < 95;
        const showTree = !narrow || c.panel.value === "tree";
        const visibleRows = Math.max(1, bodyHeight - 3);
        const start = Math.max(
          0,
          Math.min(
            c.index.value - Math.floor(visibleRows / 2),
            c.rows.value.length - visibleRows,
          ),
        );
        const tree = h(
          Box,
          {
            width: narrow ? width : Math.floor(width * 0.4),
            height: bodyHeight,
            flexDirection: "column",
            borderStyle: "round",
            borderColor: c.panel.value === "tree" ? accent : "gray",
            overflow: "hidden",
            paddingX: 1,
          },
          [
            text(
              c.searching.value
                ? `搜索：${c.search.value}┃`
                : c.search.value
                  ? `过滤：${c.search.value}`
                  : "服务商 / 渠道 / 模型",
              accent,
              true,
            ),
            ...c.rows.value.slice(start, start + visibleRows).map((row) =>
              h(
                Text,
                {
                  key: row.key,
                  wrap: "truncate",
                  ...(row.key === c.selected.value?.key
                    ? { color: accent as any, bold: true }
                    : {}),
                },
                `${row.key === c.selected.value?.key ? "›" : " "} ${row.kind === "provider" ? "◆ " : row.kind === "channel" ? "  ◇ " : "    "}${row.target ? `[${c.status(row.target)}${props.service.routing.isDirectBlocked(row.target) ? "·直连×" : ""}] ` : ""}${c.label(row)}`,
              ),
            ),
            ...(!c.rows.value.length
              ? [text("N 添加服务商 · I 导入配置")]
              : []),
          ],
        );
        const detail = h(
          Box,
          {
            key:
              (c.selected.value?.key ?? "") +
              ":" +
              c.mode.value +
              ":" +
              c.view.value +
              ":" +
              c.question.value,
            width: narrow ? width : width - Math.floor(width * 0.4),
            height: bodyHeight,
            flexDirection: "column",
            borderStyle: "round",
            borderColor: c.panel.value === "detail" ? accent : "gray",
            paddingX: 1,
            overflow: "hidden",
          },
          [h(ScrollBox, { ref: scroll }, () => text(c.details().join("\n")))],
        );
        body = h(
          Box,
          { flexDirection: "row", height: bodyHeight },
          narrow ? [showTree ? tree : detail] : [tree, detail],
        );
      }
      return h(
        Box,
        { width, height: tall, flexDirection: "column", overflow: "hidden" },
        [
          header,
          body,
          h(
            Text,
            {
              wrap: "truncate",
              color: props.service.warning.value ? "red" : undefined,
            },
            props.service.safe(props.service.warning.value || c.notice.value),
          ),
          h(
            Text,
            { wrap: "truncate" },
            "N/C/m 新建 · e 编辑 · T/B/P/A 测试 · Tab 切换 · ? 帮助 · Q 退出",
          ),
          h(
            Text,
            { wrap: "truncate" },
            c.mode.value === "degradation"
              ? "M 切回自动 · X 关闭隐藏模式 · 本模式不展示原始回复"
              : props.service.workerProxyEnabled
                ? "V 结果视图 · 1/2/3 回答 · O 代理 · U 撤销 · R 重置 · / 搜索"
                : "V 结果视图 · 1/2/3 回答 · R 重置 · / 搜索",
          ),
        ],
      );
    };
  },
});
