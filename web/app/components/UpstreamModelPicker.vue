<script setup lang="ts">
import { CloudDownload, LoaderCircle, Search } from "lucide-vue-next";
import { Button } from "@/components/ui/button";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { classifyRequestError } from "@/lib/direct-routing";
import {
  API_TYPES,
  API_TYPE_LABELS,
  requestBaseUrl,
  type ApiType,
} from "@/lib/providers";
import { listUpstreamModels } from "@/lib/upstream-models";

const props = defineProps<{
  baseUrl: string;
  apiKey: string;
  /** Model IDs already in this channel; shown as added and never re-added. */
  existing: string[];
  /** How many more models this channel can take. */
  capacity: number;
  defaultApiType: ApiType;
  disabled?: boolean;
}>();
const emit = defineEmits<{ add: [models: string[], apiType: ApiType] }>();

const proxyBaseURL = useRuntimeConfig().public.proxyUrl as string;
const { allowed: proxyAllowed, allow: allowProxy } =
  useProxyConsent(proxyBaseURL);

/**
 * How the list is requested, independent of the protocol models are added as:
 * a relay's OpenAI-style list commonly mixes GPT, Claude and Gemini IDs.
 * Only the chosen style's headers are sent, so strict CORS allowlists (e.g.
 * OpenAI's, without x-api-key/anthropic-version) still pass preflight.
 */
type ListStyle = "openai" | "anthropic";
const LIST_STYLES: Record<ListStyle, string> = {
  openai: "OpenAI 兼容（Bearer）",
  anthropic: "Anthropic（x-api-key）",
};
const isOfficialAnthropic = () => {
  try {
    return new URL(props.baseUrl.trim()).hostname === "api.anthropic.com";
  } catch {
    return false;
  }
};
const listStyle = ref<ListStyle>(
  props.defaultApiType === "anthropic" || isOfficialAnthropic()
    ? "anthropic"
    : "openai",
);
const addAs = ref<ApiType>(
  listStyle.value === "anthropic" ? "anthropic" : props.defaultApiType,
);
// Follow the list style by default; the user can still pick any protocol.
watch(listStyle, (style) => {
  if (style === "anthropic") addAs.value = "anthropic";
  else if (addAs.value === "anthropic") addAs.value = "chat";
});
const listApiType = computed<ApiType>(() =>
  listStyle.value === "anthropic" ? "anthropic" : "chat",
);
/**
 * Optional root used only for the model list, never for tests or saved config.
 * Vendors such as DeepSeek or Kimi serve Anthropic Messages under
 * `/anthropic` but publish their model list only on the OpenAI-style root.
 */
const listEndpoint = ref("");
const listBase = computed(() =>
  (listEndpoint.value.trim() || props.baseUrl.trim()).replace(/\/+$/, ""),
);
/** The URL actually requested (Anthropic roots get /v1 appended). */
const listUrl = computed(() =>
  listBase.value
    ? `${requestBaseUrl(listBase.value, listApiType.value)}/models`
    : "",
);
const loadedFrom = ref("");
const models = ref<string[] | null>(null);
const query = ref("");
const selected = ref(new Set<string>());
const loading = ref(false);
const error = ref("");
const viaProxy = ref(false);
/** Set after a direct network/CORS failure while the proxy is not yet consented. */
const offerProxy = ref(false);
let controller: AbortController | null = null;

const existingSet = computed(() => new Set(props.existing));
const filtered = computed(() => {
  const words = query.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return (models.value ?? []).filter((id) => {
    const name = id.toLowerCase();
    return words.every((word) => name.includes(word));
  });
});
const remaining = computed(() =>
  Math.max(0, props.capacity - selected.value.size),
);
const selectable = (id: string) => !existingSet.value.has(id);

function inputError(): string {
  const custom = !!listEndpoint.value.trim();
  try {
    const url = new URL(listBase.value);
    if (
      !["http:", "https:"].includes(url.protocol) ||
      !url.hostname ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    )
      throw new Error();
    if (custom && /\/models\/?$/.test(url.pathname))
      return "列表地址请填 API 根地址，不要包含 /models";
  } catch {
    return custom
      ? "列表地址需为有效的 HTTP(S) API 根地址，不含凭据、查询参数或锚点"
      : "请先填写有效的 Endpoint";
  }
  return props.apiKey.trim() ? "" : "请先填写此渠道的 API Key";
}

async function load(useProxy = false) {
  const issue = inputError();
  if (issue) {
    error.value = issue;
    return;
  }
  controller?.abort();
  controller = new AbortController();
  const signal = controller.signal;
  loading.value = true;
  error.value = "";
  offerProxy.value = false;
  const options = {
    baseUrl: listBase.value,
    apiKey: props.apiKey.trim(),
    apiType: listApiType.value,
    signal,
  };
  const requested = listUrl.value;
  try {
    let list: string[];
    try {
      list = await listUpstreamModels({
        ...options,
        proxyURL: useProxy ? proxyBaseURL : undefined,
      });
      viaProxy.value = useProxy;
    } catch (failure) {
      // Only a network/CORS failure may fall back, and only to a proxy the
      // user already approved for this browser.
      if (
        useProxy ||
        !proxyBaseURL ||
        classifyRequestError(failure).kind !== "network"
      )
        throw failure;
      if (!proxyAllowed.value) {
        offerProxy.value = true;
        throw failure;
      }
      list = await listUpstreamModels({ ...options, proxyURL: proxyBaseURL });
      viaProxy.value = true;
    }
    if (signal.aborted) return;
    models.value = list;
    loadedFrom.value = requested;
    selected.value = new Set(
      [...selected.value].filter((id) => list.includes(id) && selectable(id)),
    );
    if (!list.length) error.value = "上游没有返回任何模型";
  } catch (failure) {
    if (signal.aborted) return;
    const { kind, statusCode } = classifyRequestError(failure);
    const message = failure instanceof Error ? failure.message : "";
    const other =
      listStyle.value === "anthropic" ? "OpenAI 兼容" : "Anthropic";
    error.value =
      kind === "network"
        ? "无法连接上游模型列表，可能是网络或跨域（CORS）限制。可改为手动填写模型 ID。"
        : kind === "aborted"
          ? "请求超时或已取消"
          : statusCode === 404 || statusCode === 405
            ? `${requested} 不存在：部分服务商（尤其是厂商的 Anthropic 兼容接口）不提供模型列表。可将列表接口切换为「${other}」重试，在「列表地址」填写该服务商 OpenAI 兼容接口的根地址（如 https://api.deepseek.com/v1），或手动填写模型 ID。`
            : statusCode === 401 || statusCode === 403
              ? `${message}。若服务商只接受另一种鉴权方式，可将列表接口切换为「${other}」重试。`
              : message || "获取模型列表失败";
  } finally {
    if (controller?.signal === signal) loading.value = false;
  }
}

function consentAndLoad() {
  allowProxy();
  void load(true);
}

function toggle(id: string, checked: boolean) {
  const next = new Set(selected.value);
  if (checked && remaining.value > 0) next.add(id);
  else next.delete(id);
  selected.value = next;
}
function selectFiltered() {
  const next = new Set(selected.value);
  for (const id of filtered.value) {
    if (next.size >= props.capacity) break;
    if (selectable(id)) next.add(id);
  }
  selected.value = next;
}
function clearFiltered() {
  const shown = new Set(filtered.value);
  selected.value = new Set([...selected.value].filter((id) => !shown.has(id)));
}
const unselectedShown = computed(
  () =>
    filtered.value.filter((id) => selectable(id) && !selected.value.has(id))
      .length,
);
const selectedShown = computed(
  () => filtered.value.filter((id) => selected.value.has(id)).length,
);

function add() {
  // Keep upstream order; the dialog validates limits again on save.
  const ids = (models.value ?? []).filter((id) => selected.value.has(id));
  if (!ids.length) return;
  emit("add", ids, addAs.value);
  selected.value = new Set();
}

onBeforeUnmount(() => controller?.abort());
</script>

<template>
  <div class="flex flex-col gap-3 rounded-md border p-3">
    <div class="flex flex-wrap items-end gap-2">
      <Field class="min-w-0 flex-1 gap-1.5">
        <FieldLabel for="upstream-list-style">列表接口</FieldLabel>
        <Select v-model="listStyle" :disabled="disabled || loading">
          <SelectTrigger id="upstream-list-style" class="min-w-0"
            ><SelectValue>{{ LIST_STYLES[listStyle] }}</SelectValue></SelectTrigger
          >
          <SelectContent
            ><SelectGroup
              ><SelectItem
                v-for="(label, style) in LIST_STYLES"
                :key="style"
                :value="style"
                >{{ label }}</SelectItem
              ></SelectGroup
            ></SelectContent
          >
        </Select>
      </Field>
      <Button
        type="button"
        variant="secondary"
        :disabled="disabled || loading"
        @click="load()"
      >
        <LoaderCircle
          v-if="loading"
          class="animate-spin"
          data-icon="inline-start"
        />
        <CloudDownload v-else data-icon="inline-start" />{{
          models ? "重新获取" : "获取模型列表"
        }}
      </Button>
    </div>
    <Field class="gap-1.5">
      <FieldLabel for="upstream-list-endpoint">列表地址（可选）</FieldLabel>
      <Input
        id="upstream-list-endpoint"
        v-model="listEndpoint"
        type="url"
        :disabled="disabled || loading"
        :placeholder="baseUrl.trim() || '默认使用服务商 Endpoint'"
        autocomplete="off"
        spellcheck="false"
        aria-describedby="upstream-list-hint"
      />
    </Field>
    <p
      id="upstream-list-hint"
      class="text-xs leading-relaxed text-muted-foreground"
    >
      用此渠道的 API Key 请求
      <code class="break-all font-mono">{{ listUrl || "/models" }}</code
      >，不消耗测试额度。中转站一般两种接口都可以；厂商的 Anthropic
      兼容地址（如 …/anthropic）通常不提供列表，可在列表地址填它的 OpenAI
      兼容根地址。列表地址只用于获取列表，不影响测试，也不会保存。
    </p>
    <div
      v-if="error"
      class="flex flex-col gap-2"
      role="alert"
    >
      <FieldError>{{ error }}</FieldError>
      <div
        v-if="offerProxy"
        class="flex flex-col gap-2 rounded-md bg-muted/60 p-2.5 text-xs leading-relaxed"
      >
        <p>
          可改用代理获取：API Key 会发送到
          <span class="break-all font-mono">{{ proxyBaseURL }}</span>，再由该服务器请求服务商的模型列表。授权会在此浏览器记住，之后的测试也会使用此代理。请仅在信任代理运营方时继续。
        </p>
        <Button
          type="button"
          size="sm"
          variant="outline"
          class="self-start"
          :disabled="disabled || loading"
          @click="consentAndLoad"
          >同意并通过代理获取</Button
        >
      </div>
    </div>
    <template v-if="models?.length">
      <div class="flex flex-wrap items-center gap-2">
        <div class="relative min-w-0 flex-1">
          <Search
            class="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            v-model="query"
            type="search"
            class="pl-8"
            placeholder="筛选模型，空格分隔多个关键词"
            aria-label="筛选上游模型"
            autocomplete="off"
            spellcheck="false"
          />
        </div>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          :disabled="!unselectedShown || !remaining"
          @click="selectFiltered"
          >全选{{ query.trim() ? "筛选结果" : "" }}</Button
        >
        <Button
          type="button"
          size="sm"
          variant="ghost"
          :disabled="!selectedShown"
          @click="clearFiltered"
          >取消选择</Button
        >
      </div>
      <ul
        class="flex max-h-60 flex-col overflow-y-auto rounded-md border"
        aria-label="上游模型列表"
      >
        <li
          v-for="id in filtered"
          :key="id"
          class="border-b last:border-b-0"
        >
          <label
            class="flex min-h-9 cursor-pointer items-center gap-2.5 px-3 py-1.5 text-sm hover:bg-accent/60 has-[:disabled]:cursor-default has-[:disabled]:hover:bg-transparent"
          >
            <input
              type="checkbox"
              class="size-4 shrink-0 accent-primary"
              :checked="existingSet.has(id) || selected.has(id)"
              :disabled="
                disabled ||
                existingSet.has(id) ||
                (!selected.has(id) && !remaining)
              "
              @change="toggle(id, ($event.target as HTMLInputElement).checked)"
            />
            <span class="min-w-0 flex-1 break-all font-mono text-xs">{{
              id
            }}</span>
            <span
              v-if="existingSet.has(id)"
              class="shrink-0 text-xs text-muted-foreground"
              >已添加</span
            >
          </label>
        </li>
        <li
          v-if="!filtered.length"
          class="px-3 py-6 text-center text-sm text-muted-foreground"
        >
          没有匹配的模型
        </li>
      </ul>
      <div class="flex flex-wrap items-center justify-between gap-2">
        <span
          class="text-xs tabular-nums text-muted-foreground"
          :title="loadedFrom"
          >共 {{ models.length }} 个{{ viaProxy ? "（经代理获取）" : "" }} ·
          已选 {{ selected.size }} · 还可添加 {{ remaining }}</span
        >
        <div class="flex items-center gap-2">
          <label
            for="upstream-add-as"
            class="shrink-0 text-xs text-muted-foreground"
            >加入为</label
          >
          <Select v-model="addAs" :disabled="disabled">
            <SelectTrigger id="upstream-add-as" class="h-8 w-auto min-w-0 gap-2 text-xs"
              ><SelectValue>{{ API_TYPE_LABELS[addAs] }}</SelectValue></SelectTrigger
            >
            <SelectContent
              ><SelectGroup
                ><SelectItem v-for="type in API_TYPES" :key="type" :value="type">{{
                  API_TYPE_LABELS[type]
                }}</SelectItem></SelectGroup
              ></SelectContent
            >
          </Select>
          <Button
            type="button"
            size="sm"
            :disabled="disabled || !selected.size"
            @click="add"
            >加入所选（{{ selected.size }}）</Button
          >
        </div>
      </div>
    </template>
  </div>
</template>
