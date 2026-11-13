<script setup lang="ts">
import { ArrowRight, Loader2, Pencil, Zap } from "lucide-vue-next";
import ActionTooltip from "@/components/ActionTooltip.vue";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import type {
  PresetRunState,
  DegradationRunState,
} from "@/composables/useApiTest";
import {
  presetLabel,
  providerTargets,
  targetLabel,
  type ProviderChannel,
  type ModelTarget,
  type ProviderPreset,
} from "@/lib/providers";
import { percent } from "@/lib/format";
import { cn } from "@/lib/utils";

const props = defineProps<{
  preset: ProviderPreset;
  selectedId: string | null;
  runs: Record<string, PresetRunState>;
  juice?: boolean;
  diagnostics?: Record<string, DegradationRunState>;
  queued: ReadonlySet<string>;
  busyModels: ReadonlySet<string>;
  directBlocked: ReadonlySet<string>;
  disabled: boolean;
  locked: boolean;
}>();
const emit = defineEmits<{
  select: [target: ModelTarget];
  testProvider: [];
  testChannel: [channel: ProviderChannel];
  editChannel: [channelId: string];
  edit: [];
}>();
const FAILED_STATUSES = ["失败", "检测失败", "降智"];
// 归因命中的候选是否为未发布（灰度）型号
const predictionUnreleased = (run?: PresetRunState) =>
  !!run?.result?.results.find(
    (item) => item.model === run.result?.prediction,
  )?.unreleased;
const rows = computed(() =>
  providerTargets(props.preset).map((target) => {
    const run = props.runs[target.id];
    const diagnostic = props.diagnostics?.[target.id];
    const activeRun = props.juice ? diagnostic : run;
    const queued = props.queued.has(target.id);
    const busy = props.busyModels.has(target.id);
    return {
      target,
      run,
      hasRun: !!activeRun,
      queued,
      busy,
      status: queued
        ? "排队中"
        : busy
          ? "测试中"
          : activeRun?.status === "success"
            ? props.juice
              ? diagnostic?.verdict === "normal"
                ? "未降智"
                : "降智"
              : "已完成"
            : activeRun?.status === "failed"
              ? props.juice
                ? "检测失败"
                : "失败"
              : "未测试",
    };
  }),
);
const groups = computed(() =>
  props.preset.channels.map((channel) => {
    const channelRows = rows.value.filter(
      (row) => row.target.channelId === channel.id,
    );
    return {
      channel,
      rows: channelRows,
      busy: channelRows.some((row) => row.busy),
    };
  }),
);
const selected = computed(() =>
  rows.value.some((row) => row.target.id === props.selectedId),
);
const busy = computed(() => rows.value.some((row) => row.busy));
const summary = computed(() => {
  const counts = { ok: 0, bad: 0, active: 0, idle: 0 };
  for (const row of rows.value) {
    if (row.status === "排队中" || row.status === "测试中") counts.active++;
    else if (row.status === "已完成" || row.status === "未降智") counts.ok++;
    else if (FAILED_STATUSES.includes(row.status)) counts.bad++;
    else counts.idle++;
  }
  return { ...counts, total: rows.value.length };
});
const summaryText = computed(() => {
  const parts: string[] = [];
  if (summary.value.ok)
    parts.push(`${summary.value.ok} ${props.juice ? "未降智" : "已完成"}`);
  if (summary.value.bad)
    parts.push(
      `${summary.value.bad} ${props.juice ? "降智或检测失败" : "失败"}`,
    );
  if (summary.value.active) parts.push(`${summary.value.active} 进行中`);
  if (summary.value.idle) parts.push(`${summary.value.idle} 未测试`);
  return parts.join(" · ");
});
const connectionLabel = computed(() => {
  try {
    const url = new URL(props.preset.baseUrl);
    // Keep the identity compact; never expose URL credentials or query tokens.
    return url.host + url.pathname.replace(/\/$/, "");
  } catch {
    return "自定义连接";
  }
});
function selectProvider() {
  const row =
    rows.value.find((row) => row.target.id === props.selectedId) ??
    rows.value[0];
  if (row) emit("select", row.target);
}
const unavailableHint = computed(() =>
  props.juice
    ? "暂不可测试，请等待当前任务结束"
    : "暂不可测试，请等待当前任务或指纹库加载完成",
);
function isFailed(row: (typeof rows.value)[number]) {
  return FAILED_STATUSES.includes(row.status);
}
function dotClass(row: (typeof rows.value)[number]) {
  if (row.status === "测试中") return "bg-primary animate-pulse";
  if (row.status === "排队中") return "bg-muted-foreground/50";
  if (isFailed(row)) return "bg-destructive";
  if (row.status === "已完成" || row.status === "未降智") return "bg-primary";
  return "border border-muted-foreground/40";
}
// The channel test action stays out of the way until the row is hovered or
// focused; touch devices without hover always see it. Busy channels too.
// Class names must stay literal so the Tailwind scanner picks them up.
const channelReveal =
  "opacity-0 transition-opacity group-hover/channel:opacity-100 group-focus-within/channel:opacity-100 [@media(hover:none)]:opacity-100";
</script>

<template>
  <article :data-provider-id="preset.id" class="min-w-0 shrink-0">
    <Card
      :class="
        cn(
          'min-w-0 overflow-hidden rounded-md shadow-none',
          selected && 'ring-1 ring-ring',
        )
      "
    >
      <CardHeader class="flex-row items-center gap-2 p-3 pb-2">
        <ActionTooltip
          :text="`查看 ${presetLabel(preset)} 的测试详情 · ${connectionLabel}`"
        >
          <button
            type="button"
            class="flex min-w-0 flex-1 flex-col gap-1 rounded-sm text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            :aria-label="`选择服务商 ${presetLabel(preset)}`"
            :aria-pressed="selected"
            @click="selectProvider"
          >
            <CardTitle class="w-full min-w-0 truncate"
              ><strong>{{ presetLabel(preset) }}</strong></CardTitle
            >
            <CardDescription class="w-full min-w-0 truncate">{{
              connectionLabel
            }}</CardDescription>
          </button>
        </ActionTooltip>
        <div class="flex shrink-0 items-center gap-1">
          <ActionTooltip
            v-if="summary.ok + summary.bad + summary.active > 0"
            :text="summaryText"
          >
            <span
              tabindex="0"
              class="flex cursor-default items-center gap-1.5 rounded-sm px-1 text-xs text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <Loader2
                v-if="summary.active"
                class="size-3 animate-spin"
                aria-hidden="true"
              />
              <span class="tnum">{{ summary.ok }}/{{ summary.total }}</span>
              <span
                v-if="summary.bad"
                class="tnum font-medium text-destructive"
                >{{ summary.bad }} {{ juice ? "异常" : "失败" }}</span
              >
            </span>
          </ActionTooltip>
          <ActionTooltip
            :disabled="disabled || busy"
            :text="
              busy
                ? '此服务商有测试任务，请等待完成'
                : disabled
                  ? unavailableHint
                  : '测试此服务商的全部模型'
            "
          >
            <Button
              type="button"
              variant="default"
              size="icon-sm"
              :disabled="disabled || busy"
              :aria-label="`测试 ${presetLabel(preset)}`"
              @click="emit('testProvider')"
            >
              <Loader2
                v-if="busy"
                class="animate-spin"
                aria-label="此服务商有测试任务"
              />
              <Zap v-else />
            </Button>
          </ActionTooltip>
          <ActionTooltip
            :disabled="locked"
            :text="locked ? '测试期间不能编辑此服务商' : '编辑服务商连接和模型'"
          >
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              :disabled="locked"
              :aria-label="`编辑 ${presetLabel(preset)}`"
              @click="emit('edit')"
              ><Pencil
            /></Button>
          </ActionTooltip>
        </div>
      </CardHeader>
      <CardContent class="flex flex-col gap-3 p-3 pt-0">
        <section
          v-for="group in groups"
          :key="group.channel.id"
          :data-channel-id="group.channel.id"
          class="flex min-w-0 flex-col gap-2"
        >
          <div class="group/channel flex min-w-0 items-center gap-2">
            <ActionTooltip
              :disabled="locked"
              :text="
                locked
                  ? '测试期间不能编辑渠道'
                  : `编辑渠道 ${group.channel.name} · 价格倍率 ${group.channel.multiplier}×`
              "
            >
              <button
                type="button"
                class="min-w-0 flex-1 truncate rounded-sm text-left text-xs font-medium underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50 disabled:no-underline"
                :disabled="locked"
                :aria-label="`编辑渠道 ${presetLabel(preset)} · ${group.channel.name}`"
                @click="emit('editChannel', group.channel.id)"
                >{{ group.channel.name }}</button
              >
            </ActionTooltip>
            <Badge variant="outline">{{ group.channel.multiplier }}×</Badge>
            <div :class="cn('shrink-0', !group.busy && channelReveal)">
              <ActionTooltip
                :disabled="disabled || group.busy"
                :text="
                  group.busy
                    ? '此渠道有测试任务，请等待完成'
                    : disabled
                      ? unavailableHint
                      : `测试 ${group.channel.name} 的全部模型`
                "
              >
                <Button
                  type="button"
                  variant="default"
                  size="icon-sm"
                  :disabled="disabled || group.busy"
                  :aria-label="`测试渠道 ${presetLabel(preset)} · ${group.channel.name}`"
                  @click="emit('testChannel', group.channel)"
                >
                  <Loader2 v-if="group.busy" class="animate-spin" /><Zap
                    v-else
                  />
                </Button>
              </ActionTooltip>
            </div>
          </div>
          <div
            class="grid grid-cols-[repeat(auto-fill,minmax(min(100%,8.5rem),1fr))] gap-2"
            :aria-label="`${presetLabel(preset)} · ${group.channel.name} 的模型`"
          >
            <Card
              v-for="row in group.rows"
              :key="row.target.id"
              :data-model-id="row.target.modelId"
              :data-status="row.status"
              :class="
                cn(
                  'min-w-0 cursor-pointer overflow-hidden rounded-md shadow-none transition-colors hover:border-primary/40',
                  isFailed(row) && 'border-destructive/50 bg-destructive/5',
                  selectedId === row.target.id && 'border-primary bg-accent/50',
                )
              "
              @click="emit('select', row.target)"
            >
              <CardHeader class="p-2">
                <CardTitle class="min-w-0">
                  <ActionTooltip
                    :text="`${row.target.model} · ${row.status} · ${row.target.apiType === 'responses' ? 'Responses API' : 'Chat Completions'}，点击查看详情`"
                  >
                    <button
                      type="button"
                      class="flex w-full min-w-0 items-center gap-1.5 rounded-sm py-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      :aria-label="`选择 ${targetLabel(row.target)}`"
                      :aria-pressed="selectedId === row.target.id"
                      @click.stop="emit('select', row.target)"
                    >
                      <span
                        :class="cn('size-2 shrink-0 rounded-full', dotClass(row))"
                        aria-hidden="true"
                      />
                      <span
                        class="min-w-0 flex-1 truncate text-left font-mono text-xs font-medium"
                        >{{ row.target.model }}</span
                      >
                      <span class="sr-only">{{ row.status }}</span>
                    </button>
                  </ActionTooltip>
                </CardTitle>
              </CardHeader>
              <CardFooter
                v-if="!juice && (row.run?.result || directBlocked.has(row.target.id))"
                class="gap-1.5 px-2 pb-2 pt-0"
              >
                <template v-if="row.run?.result">
                  <ArrowRight
                    class="size-3 shrink-0 text-muted-foreground"
                    aria-hidden="true"
                  />
                  <span
                    class="min-w-0 flex-1 truncate text-xs text-muted-foreground"
                    >{{ row.run.result.prediction_name }}</span
                  >
                  <Badge
                    v-if="predictionUnreleased(row.run)"
                    variant="outline"
                    class="shrink-0 border-amber-500/30 bg-amber-500/10 px-1 py-0 text-[10px] font-normal text-amber-700 dark:text-amber-400"
                    title="尚未正式发布，灰度期间指纹可能不稳定"
                    >未发布</Badge
                  >
                  <span class="tnum shrink-0 text-xs">{{
                    percent(row.run.result.probability)
                  }}</span>
                </template>
                <Badge
                  v-if="directBlocked.has(row.target.id)"
                  variant="outline"
                  class="ml-auto shrink-0"
                  >直连不可用</Badge
                >
              </CardFooter>
            </Card>
          </div>
        </section>
      </CardContent>
    </Card>
  </article>
</template>
