<script setup lang="ts">
import { Loader2, Play } from "lucide-vue-next";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import type { DegradationRunState } from "@/composables/useApiTest";
import { presetLabel, type ModelTarget } from "@/lib/providers";
import { DEGRADATION_PROMPT } from "@/lib/degradation";
import { cn } from "@/lib/utils";

defineProps<{
  preset: ModelTarget;
  run?: DegradationRunState;
  queued: boolean;
  busy: boolean;
  disabled: boolean;
}>();
defineEmits<{ test: [] }>();
</script>

<template>
  <Card aria-label="Juice 检测详情">
    <CardHeader>
      <CardTitle>Juice 降智检测</CardTitle>
      <div aria-label="服务商信息" class="flex min-w-0 flex-col gap-1.5">
        <h2 class="break-all font-mono text-sm font-semibold">
          {{ preset.model }}
        </h2>
        <p class="break-all text-xs text-muted-foreground">
          {{ presetLabel(preset) }} · {{ preset.channelName }} ·
          {{ preset.multiplier }}×
        </p>
      </div>
      <CardDescription
        >已替换原来的自动测试题目。每个模型仅请求一次，不自动重试，也不展示原始回复。</CardDescription
      >
    </CardHeader>
    <CardContent class="flex flex-col gap-5">
      <div
        aria-label="降智检测结果"
        role="status"
        aria-live="polite"
        class="flex min-h-36 items-center justify-center"
      >
        <span v-if="busy" class="flex items-center gap-2 text-muted-foreground"
          ><Loader2 class="size-5 animate-spin" />{{
            queued ? "排队中…" : "检测中…"
          }}</span
        >
        <span
          v-else-if="run?.status === 'success'"
          :class="
            cn(
              'text-3xl font-semibold',
              run.verdict === 'degraded' && 'text-destructive',
            )
          "
          >{{ run.verdict === "normal" ? "未降智" : "降智" }}</span
        >
        <span v-else class="text-muted-foreground">{{
          run?.status === "failed" ? "检测失败" : "尚未检测"
        }}</span>
      </div>
      <Alert v-if="run?.status === 'failed' && !busy" variant="destructive">
        <AlertTitle>未获得有效响应</AlertTitle>
        <AlertDescription>{{ run.error }}</AlertDescription>
      </Alert>
      <details class="rounded-md border p-3">
        <summary class="cursor-pointer text-xs text-muted-foreground">
          固定提示词
        </summary>
        <p class="mt-2 break-words font-mono text-xs">
          {{ DEGRADATION_PROMPT }}
        </p>
      </details>
    </CardContent>
    <CardFooter class="flex-wrap justify-between gap-3">
      <p class="text-xs text-muted-foreground">
        按自定义关键词规则判定，仅供参考。
      </p>
      <Button :disabled="disabled" @click="$emit('test')">
        <Loader2
          v-if="busy"
          class="animate-spin"
          data-icon="inline-start"
        /><Play v-else data-icon="inline-start" />
        {{ busy ? "等待完成…" : run ? "重新检测" : "开始检测" }}
      </Button>
    </CardFooter>
  </Card>
</template>
