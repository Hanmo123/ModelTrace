<script setup lang="ts">
import { ArrowRight, Loader2, Settings2, Zap } from "lucide-vue-next";
import ActionTooltip from "@/components/ActionTooltip.vue";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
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

// 选中服务商后，在右侧详情区按渠道列出模型；左侧卡片只保留服务商本身。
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
  testChannel: [channel: ProviderChannel];
  editChannel: [channelId: string];
}>();
const FAILED_STATUSES = ["失败", "检测失败", "降智"];
// 归因命中的候选是否为未发布（灰度）型号
const predictionUnreleased = (run?: PresetRunState) =>
  !!run?.result?.results.find((item) => item.model === run.result?.prediction)
    ?.unreleased;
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
</script>

<template>
  <div
    aria-label="模型列表"
    :data-provider-models="preset.id"
    class="flex flex-col gap-3 rounded-md border p-3"
  >
    <section
      v-for="group in groups"
      :key="group.channel.id"
      :data-channel-id="group.channel.id"
      class="flex min-w-0 flex-col gap-2"
    >
      <div class="flex min-w-0 items-center gap-2">
        <span class="min-w-0 truncate text-xs font-medium">{{
          group.channel.name
        }}</span>
        <Badge variant="outline">{{ group.channel.multiplier }}×</Badge>
        <div class="ml-auto flex shrink-0 items-center gap-1">
          <ActionTooltip
            :disabled="locked"
            :text="locked ? '测试期间不能编辑渠道' : '编辑渠道密钥、倍率和模型'"
          >
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              :disabled="locked"
              :aria-label="`编辑渠道 ${presetLabel(preset)} · ${group.channel.name}`"
              @click="emit('editChannel', group.channel.id)"
              ><Settings2
            /></Button>
          </ActionTooltip>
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
              variant="outline"
              size="icon-sm"
              :disabled="disabled || group.busy"
              :aria-label="`测试渠道 ${presetLabel(preset)} · ${group.channel.name}`"
              @click="emit('testChannel', group.channel)"
            >
              <Loader2 v-if="group.busy" class="animate-spin" /><Zap v-else />
            </Button>
          </ActionTooltip>
        </div>
      </div>
      <div
        class="grid grid-cols-[repeat(auto-fill,minmax(min(100%,8.5rem),1fr))] gap-2"
        :aria-label="`${presetLabel(preset)} · ${group.channel.name} 的模型`"
      >
        <div
          v-for="row in group.rows"
          :key="row.target.id"
          :data-model-id="row.target.modelId"
          :data-status="row.status"
          :class="
            cn(
              'flex min-w-0 cursor-pointer flex-col gap-1 rounded-md border px-2 py-1.5 transition-colors hover:border-primary/40',
              isFailed(row) && 'border-destructive/50 bg-destructive/5',
              selectedId === row.target.id && 'border-primary bg-accent/50',
            )
          "
          @click="emit('select', row.target)"
        >
          <ActionTooltip
            :text="`${row.target.model} · ${row.status} · ${row.target.apiType === 'responses' ? 'Responses API' : 'Chat Completions'}，点击查看详情`"
          >
            <button
              type="button"
              class="flex w-full min-w-0 items-center gap-1.5 rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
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
          <div
            v-if="
              !juice && (row.run?.result || directBlocked.has(row.target.id))
            "
            class="flex min-w-0 items-center gap-1.5"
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
          </div>
        </div>
      </div>
    </section>
  </div>
</template>
