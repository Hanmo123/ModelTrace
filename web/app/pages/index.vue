<script setup lang="ts">
import { Github, Moon, PenLine, Sun, Zap } from "lucide-vue-next";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

const MODE_STORAGE_KEY = "modeltrace.mode.v1";
const mode = ref<"auto" | "manual">("manual");
const manualTab = ref<InstanceType<typeof TabsTrigger> | null>(null);
const autoTab = ref<InstanceType<typeof TabsTrigger> | null>(null);
const autoBusy = ref(false);
const { isDark, toggle } = useTheme();
const { unlocked, disable: disableDegradation } = useDegradationUnlock(
  () => {
    void openAuto();
  },
  () => !autoBusy.value,
);

function closeDegradation() {
  if (disableDegradation()) void openAuto();
}

// 首次访问默认手动模式；之后恢复当前浏览器记住的模式。
onMounted(() => {
  try {
    const saved = localStorage.getItem(MODE_STORAGE_KEY);
    if (saved === "auto" || saved === "manual") mode.value = saved;
  } catch {
    // 浏览器禁用存储时仍保留当前会话内的模式切换。
  }
});

watch(mode, (value) => {
  try {
    localStorage.setItem(MODE_STORAGE_KEY, value);
  } catch {
    // 存储不可写不影响测试。
  }
});

async function openAuto() {
  mode.value = "auto";
  await nextTick();
  const trigger = autoTab.value?.$el;
  if (trigger instanceof HTMLElement) trigger.focus();
}

async function openManual() {
  mode.value = "manual";
  await nextTick();
  const trigger = manualTab.value?.$el;
  if (trigger instanceof HTMLElement) trigger.focus();
}
</script>

<template>
  <main class="flex min-h-0 flex-1 flex-col">
    <Tabs v-model="mode" class="flex min-h-0 flex-1 flex-col">
      <!-- 模式切换仍位于大框架外，不引入导航栏或 Logo。 -->
      <div class="flex shrink-0 flex-wrap items-center justify-between gap-3">
        <TabsList
          class="h-auto min-w-0 flex-wrap justify-start gap-3 bg-transparent p-0"
          aria-label="测试模式"
        >
          <TabsTrigger
            ref="autoTab"
            value="auto"
            class="border bg-secondary px-3 py-2 data-[state=active]:bg-primary data-[state=active]:text-primary-foreground"
          >
            <span class="flex items-center gap-1.5"
              ><Zap class="size-4 stroke-[1.5px]" />自动测试</span
            >
          </TabsTrigger>
          <TabsTrigger
            ref="manualTab"
            value="manual"
            class="border bg-secondary px-3 py-2 data-[state=active]:bg-primary data-[state=active]:text-primary-foreground"
          >
            <span class="flex items-center gap-1.5"
              ><PenLine class="size-4 stroke-[1.5px]" />手动测试</span
            >
          </TabsTrigger>
        </TabsList>
        <div class="ml-auto flex items-center gap-2">
          <Button
            variant="outline"
            size="icon"
            aria-label="切换主题"
            :aria-pressed="isDark"
            :title="isDark ? '切换为浅色模式' : '切换为深色模式'"
            @click="toggle()"
          >
            <Transition name="theme-icon" mode="out-in">
              <Sun v-if="isDark" /><Moon v-else />
            </Transition>
          </Button>
          <Button variant="outline" size="icon" as-child>
            <a
              href="https://github.com/Hanmo123/ModelTrace"
              target="_blank"
              rel="noopener noreferrer"
              aria-label="GitHub 项目仓库"
              ><Github
            /></a>
          </Button>
        </div>
      </div>
      <!-- 保留面板实例，切换模式不清空输入，也不中断自动测试。 -->
      <TabsContent
        v-show="mode === 'manual'"
        value="manual"
        force-mount
        class="mt-0 flex min-h-0 flex-1 flex-col"
      >
        <ManualSection />
      </TabsContent>
      <TabsContent
        v-show="mode === 'auto'"
        value="auto"
        force-mount
        class="mt-0 flex min-h-0 flex-1 flex-col"
      >
        <AutoSection
          :juice="unlocked"
          @manual="openManual"
          @busy="autoBusy = $event"
          @close-juice="closeDegradation"
        />
      </TabsContent>
    </Tabs>
  </main>
</template>
