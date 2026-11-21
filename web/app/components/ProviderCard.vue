<script setup lang="ts">
import { Loader2, Pencil, Zap } from "lucide-vue-next";
import ActionTooltip from "@/components/ActionTooltip.vue";
import { Button } from "@/components/ui/button";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import type {
  PresetRunState,
  DegradationRunState,
} from "@/composables/useApiTest";
import {
  presetLabel,
  providerTargets,
  targetLabel,
  type ModelTarget,
  type ProviderPreset,
} from "@/lib/providers";
import { cn } from "@/lib/utils";

// 一个服务商一张卡片：按渠道列出模型和每个模型的结论；
// 挑战、回答和归因概率等过程细节留在详情弹窗里。
const props = defineProps<{
  preset: ProviderPreset;
  runs: Record<string, PresetRunState>;
  juice?: boolean;
  diagnostics?: Record<string, DegradationRunState>;
  queued: ReadonlySet<string>;
  busyModels: ReadonlySet<string>;
  disabled: boolean;
  locked: boolean;
}>();
const emit = defineEmits<{
  open: [target?: ModelTarget];
  testProvider: [];
  edit: [];
}>();
type Tone = "idle" | "active" | "ok" | "bad";
const rows = computed(() =>
  providerTargets(props.preset).map((target) => {
    const queued = props.queued.has(target.id);
    const busy = props.busyModels.has(target.id);
    let status = "未测试";
    let tone: Tone = "idle";
    if (busy) {
      status = queued ? "排队中" : "测试中";
      tone = "active";
    } else if (props.juice) {
      const run = props.diagnostics?.[target.id];
      if (run?.status === "success") {
        status = run.verdict === "normal" ? "未降智" : "降智";
        tone = run.verdict === "normal" ? "ok" : "bad";
      } else if (run?.status === "failed") {
        status = "检测失败";
        tone = "bad";
      }
    } else {
      const run = props.runs[target.id];
      if (run?.status === "success") {
        status = "已完成";
        tone = "ok";
      } else if (run?.status === "failed") {
        status = "失败";
        tone = "bad";
      }
    }
    return { target, status, tone };
  }),
);
const groups = computed(() =>
  props.preset.channels.map((channel) => ({
    channel,
    rows: rows.value.filter((row) => row.target.channelId === channel.id),
  })),
);
const busy = computed(() => rows.value.some((row) => row.tone === "active"));
const progress = computed(() => {
  const active = rows.value.filter((row) => row.tone === "active");
  const waiting = active.filter((row) => row.status === "排队中").length;
  const running = active.length - waiting;
  return {
    value: ((rows.value.length - active.length) / rows.value.length) * 100,
    text: [running && `${running} 测试中`, waiting && `${waiting} 排队中`]
      .filter(Boolean)
      .join(" · "),
  };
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
const unavailableHint = computed(() =>
  props.juice
    ? "暂不可测试，请等待当前任务结束"
    : "暂不可测试，请等待当前任务或指纹库加载完成",
);
const toneClass: Record<Tone, string> = {
  idle: "text-muted-foreground",
  active: "text-muted-foreground",
  ok: "text-emerald-700 dark:text-emerald-400",
  bad: "font-medium text-destructive",
};
const dotClass: Record<Tone, string> = {
  idle: "border border-muted-foreground/40",
  active: "bg-primary animate-pulse",
  ok: "bg-emerald-500",
  bad: "bg-destructive",
};
</script>

<template>
  <article :data-provider-id="preset.id" class="min-w-0">
    <Card class="flex h-full min-w-0 flex-col gap-3 rounded-lg p-4 shadow-none">
      <div class="flex min-w-0 items-start gap-2">
        <ActionTooltip :text="`查看 ${presetLabel(preset)} 的测试详情`">
          <button
            type="button"
            class="flex min-w-0 flex-1 flex-col gap-1 rounded-sm text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            :aria-label="`查看服务商 ${presetLabel(preset)}`"
            @click="emit('open')"
          >
            <CardTitle class="w-full min-w-0 truncate text-base"
              ><strong>{{ presetLabel(preset) }}</strong></CardTitle
            >
            <CardDescription class="w-full min-w-0 truncate text-xs">{{
              connectionLabel
            }}</CardDescription>
          </button>
        </ActionTooltip>
        <ActionTooltip
          :disabled="locked"
          :text="locked ? '测试期间不能编辑此服务商' : '编辑服务商连接和模型'"
        >
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            class="-mr-1 -mt-1 shrink-0"
            :disabled="locked"
            :aria-label="`编辑 ${presetLabel(preset)}`"
            @click="emit('edit')"
            ><Pencil
          /></Button>
        </ActionTooltip>
      </div>
      <section
        v-for="group in groups"
        :key="group.channel.id"
        :data-channel-id="group.channel.id"
        class="flex min-w-0 flex-col gap-1"
      >
        <h3
          class="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground"
        >
          <span class="truncate font-medium text-foreground">{{
            group.channel.name
          }}</span>
          <span class="tnum shrink-0">{{ group.channel.multiplier }}×</span>
        </h3>
        <ul class="flex min-w-0 flex-col">
          <li
            v-for="row in group.rows"
            :key="row.target.id"
            :data-card-model-id="row.target.modelId"
            :data-status="row.status"
          >
            <ActionTooltip :text="`查看 ${row.target.model} 的测试详情`">
              <button
                type="button"
                class="-mx-1.5 flex w-[calc(100%+0.75rem)] min-w-0 items-center gap-2 rounded-sm px-1.5 py-1 text-left transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                :aria-label="`查看 ${targetLabel(row.target)}`"
                @click="emit('open', row.target)"
              >
                <span
                  :class="
                    cn('size-1.5 shrink-0 rounded-full', dotClass[row.tone])
                  "
                  aria-hidden="true"
                />
                <span class="min-w-0 flex-1 truncate font-mono text-xs">{{
                  row.target.model
                }}</span>
                <span :class="cn('shrink-0 text-xs', toneClass[row.tone])">{{
                  row.status
                }}</span>
              </button>
            </ActionTooltip>
          </li>
        </ul>
      </section>
      <div class="mt-auto flex min-w-0 items-center gap-3 pt-1">
        <div
          class="flex min-w-0 flex-1 flex-col gap-1.5"
          role="status"
          aria-live="polite"
        >
          <template v-if="busy">
            <span
              class="tnum flex items-center gap-1.5 truncate text-xs text-muted-foreground"
              ><Loader2
                class="size-3 shrink-0 animate-spin"
                aria-hidden="true"
              />{{ progress.text }}</span
            >
            <Progress :model-value="progress.value" class="h-1" />
          </template>
        </div>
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
            size="sm"
            class="shrink-0"
            :disabled="disabled || busy"
            :aria-label="`测试 ${presetLabel(preset)}`"
            @click="emit('testProvider')"
          >
            <Loader2
              v-if="busy"
              class="animate-spin"
              data-icon="inline-start"
              aria-label="此服务商有测试任务"
            />
            <Zap v-else data-icon="inline-start" />测试
          </Button>
        </ActionTooltip>
      </div>
    </Card>
  </article>
</template>
