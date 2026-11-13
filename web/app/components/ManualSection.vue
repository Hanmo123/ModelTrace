<script setup lang="ts">
import {
  Copy,
  RefreshCw,
  ScanSearch,
} from "lucide-vue-next";
import { toast } from "vue-sonner";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { Textarea } from "@/components/ui/textarea";
import { generateChallenges, type Challenge } from "@/lib/challenge";
import {
  analyzeGlobalOutputs,
  parseNumbers,
  type AnalysisResult,
} from "@/lib/fingerprint";
import { cn } from "@/lib/utils";

const { manifest, manifestError, modelCount, fingerprintCount, loadManifest, load: loadBank } = useBank();

const bankDialogOpen = ref(false);
const challenges = ref<Challenge[]>([]);
const outputs = ref<string[]>([]);
const analyzing = ref(false);
const errorMessage = ref("");
const result = ref<AnalysisResult | null>(null);

const minimums = computed(() =>
  challenges.value.map((challenge) =>
    Math.max(80, Math.ceil(challenge.expected_count * 0.55)),
  ),
);
// 展示用：实际解析出的数字个数；重算签名同时包含正文，确保同数量替换也会更新结果。
const parsedCounts = computed(() =>
  outputs.value.map((text) => parseNumbers(text || "").length),
);
const signature = computed(() =>
  outputs.value
    .map((text, index) =>
      `${Math.min(parsedCounts.value[index] ?? 0, minimums.value[index] ?? 80)}:${text}`,
    )
    .join("\0"),
);
// 任意一份回答达到长度阈值即可开始计算；后续回答达标后会自动重算
const hasAnyComplete = computed(
  () =>
    challenges.value.length > 0 &&
    parsedCounts.value.some(
      (count, index) => count >= (minimums.value[index] ?? 80),
    ),
);

let autoTimer: ReturnType<typeof setTimeout> | undefined;
let revision = 0;
const retryAnalysis = () => void compute(revision);
watch(signature, () => {
  const current = ++revision;
  if (autoTimer) clearTimeout(autoTimer);
  analyzing.value = false;
  errorMessage.value = "";
  result.value = null;
  if (!hasAnyComplete.value) return;
  // 输入停顿后才加载向量、重算；不让较早的异步计算覆盖新输入。
  autoTimer = setTimeout(() => void compute(current), 700);
}, { flush: "sync" });
onUnmounted(() => {
  revision++;
  if (autoTimer) clearTimeout(autoTimer);
});

function regenerate() {
  challenges.value = generateChallenges(3);
  outputs.value = challenges.value.map(() => "");
  result.value = null;
  errorMessage.value = "";
}

async function copyPrompt(prompt: string) {
  try {
    await navigator.clipboard.writeText(prompt);
    toast.success("提示词已复制");
  } catch {
    toast.error("复制失败，请手动选择文本复制");
  }
}

async function compute(current: number) {
  if (current !== revision || !hasAnyComplete.value) return;
  analyzing.value = true;
  errorMessage.value = "";
  try {
    const bank = await loadBank();
    if (current !== revision) return;
    if (!bank) throw new Error("指纹库加载失败，请重试。");
    result.value = analyzeGlobalOutputs(
      challenges.value.map((challenge, index) => ({
        text: outputs.value[index] || "",
        expected_count: challenge.expected_count,
      })),
      bank,
    );
  } catch (error) {
    if (current !== revision) return;
    result.value = null;
    errorMessage.value = error instanceof Error ? error.message : "无法完成归因。";
  } finally {
    if (current === revision) analyzing.value = false;
  }
}

onMounted(() => {
  regenerate();
  void loadManifest();
});
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col">
    <!-- 白色大框架：左 61.8% 题目 / 右 38.2% 结果 -->
    <div
      class="mt-3 flex min-h-0 flex-1 flex-col gap-2 overflow-hidden rounded-md bg-card p-3 lg:mt-4 lg:p-4"
    >
      <div class="-mt-1.5 flex shrink-0 items-center justify-between px-1">
        <div class="flex items-baseline gap-2">
          <h1 class="text-sm font-semibold tracking-tight">数值挑战</h1>
          <button
            v-if="manifest"
            type="button"
            class="tnum cursor-pointer rounded-sm text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
            title="查看当前指纹库收录的模型"
            @click="bankDialogOpen = true"
          >
            指纹库 {{ modelCount }} 模型 · {{ fingerprintCount }} 条
          </button>
          <Button v-else-if="manifestError" variant="ghost" size="sm" @click="loadManifest">
            重试加载指纹清单
          </Button>
          <span v-else class="text-xs text-muted-foreground">指纹清单加载中…</span>
        </div>
        <Button variant="ghost" size="sm" @click="regenerate">
          <RefreshCw data-icon="inline-start" />
          换一组
        </Button>
      </div>

      <BankFingerprintDialog v-model:open="bankDialogOpen" />

      <div
        class="flex min-h-0 flex-1 flex-col gap-3 rounded-2xl lg:grid lg:grid-cols-[61.8fr_38.2fr] lg:grid-rows-[minmax(0,1fr)] lg:gap-6"
      >
        <section class="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto">
          <div class="flex min-h-0 flex-1 flex-col gap-4">
            <div
              v-for="(challenge, index) in challenges"
              :key="challenge.id"
              class="group relative flex flex-1 flex-col rounded-md border bg-card p-3.5"
            >
              <!-- hover 浮现的复制按钮 -->
              <Button
                type="button"
                class="absolute right-3 top-3 z-10 inline-flex items-center gap-2 border opacity-0 bg-white text-gray-800 hover:bg-gray-50 rounded-sm group-hover:opacity-100 transition-opacity"
                @click="copyPrompt(challenge.prompt)"
              >
                <Copy class="size-3.5" />
                复制
              </Button>

              <div
                class="mb-1 flex shrink-0 items-center gap-2 text-[11px] text-muted-foreground"
              >
                <span class="font-semibold text-foreground/70"
                  >题目 {{ index + 1 }}</span
                >
                <span aria-hidden="true">·</span>
                <span class="tnum">{{ challenge.expected_count }} 个数字</span>
                <template v-if="parsedCounts[index]">
                  <span aria-hidden="true">·</span>
                  <span
                    :class="
                      cn(
                        'tnum',
                        (parsedCounts[index] ?? 0) >= (minimums[index] ?? 80)
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : '',
                      )
                    "
                  >
                    已识别 {{ parsedCounts[index] }}/{{ minimums[index] }}
                  </span>
                </template>
              </div>

              <!-- 纯文本题目：13 号灰色、无装饰 -->
              <div class="min-h-0 flex-1 pr-1">
                <p class="text-xs leading-[18px] text-muted-foreground">
                  {{ challenge.prompt }}
                </p>
              </div>

              <Textarea
                v-model="outputs[index]"
                spellcheck="false"
                placeholder="把模型的完整回答粘贴到这里"
                class="mt-2 -mb-0.5 h-24 shrink-0 resize-none rounded-sm font-mono text-xs"
              />
            </div>
          </div>

          <div v-if="errorMessage" class="flex shrink-0 items-center gap-2 px-1">
            <p role="alert" class="text-xs text-destructive">{{ errorMessage }}</p>
            <Button variant="ghost" size="sm" @click="retryAnalysis">重试归因</Button>
          </div>
        </section>

        <!-- 右侧：结果区 -->
        <aside class="min-h-0 overflow-y-auto">
          <ResultPanel v-if="result && !analyzing" :result="result" />

          <div
            v-else
            class="flex min-h-[360px] flex-col rounded-2xl border bg-card p-5 lg:h-full"
          >
            <div
              class="flex flex-1 flex-col items-center justify-center gap-3 py-10 text-center"
            >
              <span
                class="flex size-12 items-center justify-center rounded-full border bg-muted/60 text-muted-foreground"
              >
                <ScanSearch class="size-5" />
              </span>
              <div class="flex flex-col gap-1">
                <p class="text-sm font-medium">{{ analyzing ? "正在准备归因…" : "等待回答" }}</p>
                <p
                  v-if="!analyzing"
                  class="max-w-[260px] text-xs leading-relaxed text-muted-foreground"
                >
                  把模型的完整输出粘贴到左侧任意输入框，满足长度后自动开始归因分析
                </p>
              </div>
            </div>

            <!-- 实时解析进度 -->
            <div class="flex shrink-0 flex-col gap-2.5 border-t pt-4">
              <div
                v-for="(challenge, index) in challenges"
                :key="challenge.id"
                class="flex items-center gap-3"
              >
                <span class="w-12 shrink-0 text-xs text-muted-foreground"
                  >回答 {{ index + 1 }}</span
                >
                <Progress
                  :model-value="
                    Math.min(((parsedCounts[index] ?? 0) / (minimums[index] ?? 80)) * 100, 100)
                  "
                  class="h-1 flex-1"
                />
                <span
                  :class="
                    cn(
                      'tnum w-16 shrink-0 text-right text-[11px]',
                      (parsedCounts[index] ?? 0) >= (minimums[index] ?? 80)
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : 'text-muted-foreground',
                    )
                  "
                >
                  {{ parsedCounts[index] }}/{{ minimums[index] }}
                </span>
              </div>
            </div>
          </div>
        </aside>
      </div>
    </div>
  </div>
</template>
