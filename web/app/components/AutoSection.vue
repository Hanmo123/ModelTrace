<script setup lang="ts">
import { Loader2, PenLine, Plus, Server, X, Zap } from "lucide-vue-next";
import { toast } from "vue-sonner";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import ActionTooltip from "@/components/ActionTooltip.vue";
import { CONCURRENCY_OPTIONS } from "@/composables/useApiTest";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  invalidatedModelRuns,
  channelTargets,
  targetLabel,
  type ProviderChannel,
  presetLabel,
  providerTargets,
  type ModelTarget,
  type ProviderInput,
  type ProviderPreset,
} from "@/lib/providers";

const props = withDefaults(defineProps<{ juice?: boolean }>(), {
  juice: false,
});
const emit = defineEmits<{
  manual: [];
  closeJuice: [];
  busy: [value: boolean];
}>();

const { presets, storageError, addPreset, updatePreset, removePreset } =
  usePresets();
const { error: bankError, load: loadBank } = useBank();
const preparingBank = ref(false);
const {
  runStates,
  degradationRuns,
  runDegradation,
  runDegradationBatch,
  batchRunning,
  queuedIds,
  isBusy,
  runPreset,
  runBatch,
  clearRun,
} = useApiTest();
const { concurrency, setConcurrency } = useTestConcurrency();
const concurrencyValue = computed({
  get: () => String(concurrency.value),
  set: (value: string) => setConcurrency(Number(value)),
});
const { enabled: parallelChallenges, setEnabled: setParallelChallenges } =
  useParallelChallenges();
const challengeMode = computed({
  get: () => (parallelChallenges.value ? "parallel" : "sequential"),
  set: (value: string) => setParallelChallenges(value === "parallel"),
});
const CHALLENGE_MODES = {
  sequential: "挑战逐题发送",
  parallel: "挑战同时发送",
} as const;
const targets = computed(() => presets.value.flatMap(providerTargets));
const testReady = computed(() => !preparingBank.value);
const {
  isDirectBlocked,
  clearDirectFailures,
  storageError: routingStorageError,
} = useDirectRouting();
const directBlocked = computed(
  () =>
    new Set(targets.value.filter(isDirectBlocked).map((target) => target.id)),
);
const queued = computed(() => new Set(queuedIds.value));
const busyModels = computed(
  () =>
    new Set(
      targets.value
        .filter((target) => isBusy(target.id))
        .map((target) => target.id),
    ),
);
const busyProviders = computed(
  () =>
    new Set(
      targets.value
        .filter((target) => isBusy(target.id))
        .map((target) => target.providerId),
    ),
);
const selectedId = ref<string | null>(null);
const detailPane = ref<HTMLElement | null>(null);
const selected = computed(
  () => targets.value.find((target) => target.id === selectedId.value) ?? null,
);
const selectedProvider = computed(
  () =>
    presets.value.find((preset) => preset.id === selected.value?.providerId) ??
    null,
);
const detailOpen = ref(false);
const dialogOpen = ref(false);
const editing = ref<ProviderPreset | null>(null);
const editingChannelId = ref<string>();
const deleting = ref<ProviderPreset | null>(null);
const deleteOpen = ref(false);
const proxyBaseURL = useRuntimeConfig().public.proxyUrl as string;
const terminalEnabled = false;
const proxyOpen = ref(false);
const {
  allowed: proxyAllowed,
  allow: allowProxy,
  revoke: revokeProxy,
} = useProxyConsent(proxyBaseURL);
const pendingTest = ref<{
  targets: ModelTarget[];
  batch: boolean;
  juice: boolean;
} | null>(null);
const pendingProviderCount = computed(
  () =>
    new Set(pendingTest.value?.targets.map((target) => target.providerId)).size,
);
const pendingChannelCount = computed(
  () =>
    new Set(
      pendingTest.value?.targets.map((target) =>
        JSON.stringify([target.providerId, target.channelId]),
      ),
    ).size,
);
const terminalOpen = ref(false);
const terminalPreset = ref<ModelTarget | null>(null);
const { sessions: terminalSessions, clear: clearTerminal } = useTerminalTest();
const modeBusy = computed(
  () =>
    preparingBank.value ||
    batchRunning.value ||
    !!busyModels.value.size ||
    proxyOpen.value ||
    dialogOpen.value ||
    deleteOpen.value ||
    terminalOpen.value,
);
watch(modeBusy, (value) => emit("busy", value), {
  immediate: true,
  flush: "sync",
});
watch(
  () => props.juice,
  (enabled) => {
    // Keep fingerprint results for restoring the ordinary automatic view.
    if (!enabled) degradationRuns.value = {};
    void nextTick(() => detailPane.value?.scrollTo({ top: 0 }));
  },
);

watch(
  () => targets.value.map((target) => target.id),
  (ids) => {
    if (!selectedId.value || !ids.includes(selectedId.value))
      selectedId.value = ids[0] ?? null;
  },
  { immediate: true },
);
watch(proxyOpen, (open) => {
  if (!open) pendingTest.value = null;
});
watch(selectedId, async () => {
  await nextTick();
  detailPane.value?.scrollTo({ top: 0 });
});

function selectTarget(target: ModelTarget) {
  selectedId.value = target.id;
}

// 卡片只给出每个模型的结论，挑战、回答和归因细节在弹窗里查看。
function openProvider(provider: ProviderPreset, model?: ModelTarget) {
  // 点模型行直接打开该模型；点服务商时保留同一服务商下已选的模型。
  const target =
    model ??
    (selected.value?.providerId === provider.id
      ? selected.value
      : providerTargets(provider)[0]);
  if (!target) return;
  selectTarget(target);
  detailOpen.value = true;
}

function locked(providerId: string) {
  return (
    preparingBank.value ||
    proxyOpen.value ||
    batchRunning.value ||
    busyProviders.value.has(providerId)
  );
}
function configure(preset: ProviderPreset | null = null, channelId?: string) {
  if (proxyOpen.value || (preset && locked(preset.id))) return;
  detailOpen.value = false;
  editing.value = preset;
  editingChannelId.value = channelId;
  dialogOpen.value = true;
}
function clearResult(id: string) {
  clearRun(id);
  clearTerminal(id);
}
function resetDirect(target: ModelTarget) {
  if (isBusy(target.id) || batchRunning.value || proxyOpen.value) return;
  clearDirectFailures([target.id]);
  toast.info("已重置直连标记，下次批量测试将重新尝试直连。");
}
function save(input: ProviderInput) {
  if (editing.value) {
    if (locked(editing.value.id)) return;
    invalidatedModelRuns(editing.value, input).forEach(clearResult);
    updatePreset(editing.value.id, input);
    const updated = presets.value.find(
      (preset) => preset.id === editing.value!.id,
    )!;
    const nextTargets = providerTargets(updated);
    if (!nextTargets.some((target) => target.id === selectedId.value))
      selectedId.value = nextTargets[0]?.id ?? null;
  } else {
    selectedId.value = providerTargets(addPreset(input))[0]?.id ?? null;
  }
  toast.success("服务商配置已保存", { id: "provider-saved", duration: 1800 });
}
function requestDelete() {
  if (!editing.value || locked(editing.value.id)) return;
  deleting.value = editing.value;
  dialogOpen.value = false;
  deleteOpen.value = true;
}
function confirmDelete() {
  if (!deleting.value || locked(deleting.value.id)) return;
  providerTargets(deleting.value).forEach((target) => clearResult(target.id));
  removePreset(deleting.value.id);
  deleting.value = null;
  deleteOpen.value = false;
  toast.success("服务商及其渠道、模型已删除");
}

function requestTests(input: ModelTarget[], batch: boolean) {
  if (!testReady.value || proxyOpen.value || batchRunning.value) return;
  const list = input
    .filter((target) => !isBusy(target.id))
    .map((target) => ({ ...target }));
  if (!list.length) return;
  selectedId.value = list[0]!.id;
  if (proxyBaseURL && !proxyAllowed.value) {
    pendingTest.value = { targets: list, batch, juice: props.juice };
    proxyOpen.value = true;
    return;
  }
  void executeTests(
    list,
    batch,
    proxyAllowed.value ? proxyBaseURL : undefined,
    props.juice,
  );
}
function test(target: ModelTarget) {
  requestTests([target], false);
}
function testProvider(provider: ProviderPreset) {
  const list = providerTargets(provider);
  requestTests(list, true);
}
function testChannel(provider: ProviderPreset, channel: ProviderChannel) {
  requestTests(channelTargets(provider, channel), true);
}
function testAll() {
  requestTests(targets.value, true);
}
function consentProxy() {
  const pending = pendingTest.value;
  pendingTest.value = null;
  proxyOpen.value = false;
  if (!pending || !proxyBaseURL) return;
  allowProxy();
  void executeTests(
    pending.targets,
    pending.batch,
    proxyBaseURL,
    pending.juice,
  );
}
function declineProxy() {
  const pending = pendingTest.value;
  pendingTest.value = null;
  proxyOpen.value = false;
  if (pending)
    void executeTests(pending.targets, pending.batch, undefined, pending.juice);
}
function isNetworkFailure(id: string) {
  const state = runStates.value[id];
  return (
    state?.status === "failed" &&
    state.transport === "direct" &&
    state.directNetworkFailed
  );
}
function openTerminal(target: ModelTarget) {
  selectedId.value = target.id;
  terminalPreset.value = target;
  terminalOpen.value = true;
}
async function executeTests(
  list: ModelTarget[],
  batch: boolean,
  proxyURL?: string,
  juice = props.juice,
) {
  try {
    if (!juice) {
      preparingBank.value = true;
      try {
        if (!(await loadBank())) {
          throw new Error(bankError.value || "指纹库加载失败，请重试。");
        }
      } finally {
        preparingBank.value = false;
      }
    }
    list.forEach((target) => clearTerminal(target.id));
    if (juice) {
      if (batch) {
        const states = await runDegradationBatch(list, proxyURL);
        const normal = states.filter(
          (state) => state.verdict === "normal",
        ).length;
        const degraded = states.filter(
          (state) => state.verdict === "degraded",
        ).length;
        toast.success(
          `Juice 检测完成：未降智 ${normal}，降智 ${degraded}，检测失败 ${states.length - normal - degraded}`,
        );
      } else {
        const target = list[0]!;
        const state = await runDegradation(target, proxyURL);
        if (state.status === "failed")
          toast.error(`「${targetLabel(target)}」检测失败，请查看详情`);
      }
    } else if (batch) {
      const states = await runBatch(list, proxyURL);
      const success = states.filter(
        (state) => state.status === "success",
      ).length;
      toast.success(
        `批量测试完成：成功 ${success} 个模型，失败 ${states.length - success} 个模型`,
      );
    } else {
      const target = list[0]!;
      const state = await runPreset(target, proxyURL);
      if (state.status === "failed")
        toast.error(`「${targetLabel(target)}」测试失败，请查看详情`);
    }
  } catch (error) {
    toast.error(error instanceof Error ? error.message : "无法开始测试");
  }
}
</script>

<template>
  <div
    class="mt-3 flex min-h-0 flex-1 flex-col gap-3 overflow-hidden rounded-md bg-card p-3 lg:mt-4 lg:p-4"
  >
    <div
      class="flex shrink-0 flex-wrap items-center justify-between gap-3 px-1"
    >
      <div class="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <h1 class="text-sm font-semibold">自动测试</h1>
        <Badge v-if="juice" variant="secondary" data-juice-enabled
          >Juice 检测已启用</Badge
        >
        <span class="text-xs text-muted-foreground"
          >{{ presets.length }} 个服务商</span
        >
        <span class="text-xs text-muted-foreground">{{
          proxyAllowed ? "服务端代理已授权" : "浏览器直连"
        }}</span>
      </div>
      <div class="flex flex-wrap items-center gap-2">
        <ActionTooltip
          v-if="juice"
          :disabled="modeBusy"
          :text="
            modeBusy
              ? '请等待任务结束并关闭弹窗后再切换'
              : '关闭 Juice 检测，恢复原来的自动测试题目'
          "
        >
          <Button
            size="sm"
            variant="outline"
            :disabled="modeBusy"
            @click="emit('closeJuice')"
            ><X data-icon="inline-start" />关闭 Juice 检测</Button
          >
        </ActionTooltip>
        <Button
          v-if="proxyAllowed"
          :disabled="preparingBank || batchRunning || !!busyProviders.size"
          title="测试结束后可撤销代理授权"
          size="sm"
          variant="ghost"
          @click="revokeProxy"
          >撤销代理授权</Button
        >
        <Button
          size="sm"
          variant="outline"
          :disabled="proxyOpen || preparingBank"
          @click="configure()"
          ><Plus data-icon="inline-start" />添加服务商</Button
        >
        <Select v-model="challengeMode">
          <SelectTrigger
            id="challenge-mode"
            class="h-8 w-auto min-w-0 gap-2 text-xs"
            aria-label="每个模型的挑战发送方式"
            title="逐题发送：达到 99% 即停止，通常 1 次请求即可。同时发送：3 道挑战一起发出，更快；达到 99% 后只能取消仍在进行的请求，已发出的请求服务商可能照常计费。设置在测试开始排队时生效。"
            ><SelectValue>{{
              CHALLENGE_MODES[challengeMode as keyof typeof CHALLENGE_MODES]
            }}</SelectValue></SelectTrigger
          >
          <SelectContent
            ><SelectGroup
              ><SelectItem
                v-for="(label, mode) in CHALLENGE_MODES"
                :key="mode"
                :value="mode"
                >{{ label }}</SelectItem
              ></SelectGroup
            ></SelectContent
          >
        </Select>
        <Select v-model="concurrencyValue">
          <SelectTrigger
            id="test-concurrency"
            class="h-8 w-auto min-w-0 gap-2 text-xs"
            aria-label="同时测试的模型数"
            title="同时测试的模型数（单个模型内的挑战仍逐个发送，达到 99% 即提前停止）。调低后，已开始的测试会继续完成。"
            ><SelectValue>同时测 {{ concurrency }} 个</SelectValue></SelectTrigger
          >
          <SelectContent
            ><SelectGroup
              ><SelectItem
                v-for="option in CONCURRENCY_OPTIONS"
                :key="option"
                :value="String(option)"
                >同时测 {{ option }} 个</SelectItem
              ></SelectGroup
            ></SelectContent
          >
        </Select>
        <Button
          size="sm"
          :disabled="
            !testReady ||
            !targets.length ||
            batchRunning ||
            proxyOpen ||
            targets.every((target) => isBusy(target.id))
          "
          :title="`测试全部 ${targets.length} 个模型，同时测试 ${concurrency} 个`"
          @click="testAll"
        >
          <Loader2
            v-if="batchRunning || preparingBank"
            class="animate-spin"
            data-icon="inline-start"
          /><Zap v-else data-icon="inline-start" />
          {{ preparingBank ? "加载指纹库…" : batchRunning ? "批量测试中…" : "一键测全部" }}
        </Button>
      </div>
    </div>
    <Alert
      v-if="storageError || (!juice && bankError) || routingStorageError"
      :variant="
        storageError || (!juice && bankError) ? 'destructive' : 'default'
      "
      ><AlertDescription>{{
        storageError || (!juice && bankError) || routingStorageError
      }}</AlertDescription></Alert
    >
    <section
      aria-label="服务商列表"
      class="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-0.5"
    >
      <Empty v-if="!presets.length" class="min-h-60 rounded-md border">
        <EmptyHeader>
          <EmptyMedia variant="icon"><Server /></EmptyMedia>
          <EmptyTitle>一个服务商，一张卡片</EmptyTitle>
          <EmptyDescription
            >每个服务商可以包含多个渠道和模型。卡片上按渠道列出每个模型的结论，点模型可查看详细过程。</EmptyDescription
          >
        </EmptyHeader>
        <EmptyContent class="flex-row flex-wrap justify-center gap-2">
          <Button size="sm" @click="configure()"
            ><Plus data-icon="inline-start" />添加第一个服务商</Button
          >
          <Button
            type="button"
            size="sm"
            variant="outline"
            @click="emit('manual')"
            ><PenLine data-icon="inline-start" />手动测试</Button
          >
        </EmptyContent>
      </Empty>
      <div
        v-else
        class="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4"
      >
        <ProviderCard
          v-for="preset in presets"
          :key="preset.id"
          :preset="preset"
          :runs="runStates"
          :juice="juice"
          :diagnostics="degradationRuns"
          :queued="queued"
          :busy-models="busyModels"
          :disabled="!testReady || proxyOpen || batchRunning"
          :locked="locked(preset.id)"
          @open="openProvider(preset, $event)"
          @test-provider="testProvider(preset)"
          @edit="configure(preset)"
        />
      </div>
      <p
        v-if="juice"
        class="mt-auto px-1 text-xs leading-relaxed text-muted-foreground"
      >
        Juice
        检测已替换原来的自动测试：每个模型仅请求一次固定提示词，不自动重试或回退通道；全局并发仍为
        2。失败只显示检测失败，不做二元判定。测试会消耗 API 额度。
      </p>
      <p
        v-else
        class="mt-auto px-1 text-xs leading-relaxed text-muted-foreground"
      >
        {{
          parallelChallenges
            ? "每个模型的 3 题同时发出，归因概率达到 99% 即取消仍在进行的请求（已发出的请求可能照常计费）。"
            : "每个模型最多 3 题，逐题发送，归因概率达到 99% 即停止后续调用。"
        }}单个与批量测试共用 {{ concurrency }} 个并发名额，其他模型自动排队。批量测试优先直连；网络/CORS
        失败会按模型记住，并在已授权时回退代理。重试同一道题可能额外消耗 API
        额度。
      </p>
    </section>
    <Dialog v-model:open="detailOpen">
      <!-- 关闭时不把焦点还给卡片按钮，否则会弹出提示并吞掉下一次点击。 -->
      <DialogContent
        class="flex max-h-[90vh] w-[calc(100vw-2rem)] flex-col gap-4 p-0 sm:max-w-4xl"
        @close-auto-focus.prevent
      >
        <DialogHeader class="px-5 pt-5 pr-12">
          <DialogTitle class="truncate">{{
            selectedProvider ? presetLabel(selectedProvider) : "测试详情"
          }}</DialogTitle>
          <DialogDescription class="truncate">{{
            juice ? "Juice 降智检测详情" : "各模型的挑战、回答与归因结果"
          }}</DialogDescription>
        </DialogHeader>
        <section
          ref="detailPane"
          aria-label="服务商测试详情"
          class="flex min-h-0 min-w-0 flex-col gap-4 overflow-y-auto overflow-x-hidden px-5 pb-5"
        >
          <ProviderModelPicker
            v-if="selectedProvider"
            :preset="selectedProvider"
            :selected-id="selectedId"
            :runs="runStates"
            :juice="juice"
            :diagnostics="degradationRuns"
            :queued="queued"
            :busy-models="busyModels"
            :direct-blocked="directBlocked"
            :disabled="!testReady || proxyOpen || batchRunning"
            :locked="locked(selectedProvider.id)"
            @select="selectTarget"
            @test-channel="testChannel(selectedProvider, $event)"
            @edit-channel="configure(selectedProvider, $event)"
          />
          <DegradationResultDetail
            v-if="selected && juice"
            :preset="selected"
            :run="degradationRuns[selected.id]"
            :queued="queued.has(selected.id)"
            :busy="isBusy(selected.id)"
            :disabled="proxyOpen || batchRunning || isBusy(selected.id)"
            @test="test(selected)"
          />
          <ProviderTestDetail
            v-else-if="selected"
            :preset="selected"
            :run="runStates[selected.id]"
            :terminal="
              terminalEnabled ? terminalSessions[selected.id] : undefined
            "
            :terminal-available="terminalEnabled"
            :proxy-available="
              !!proxyBaseURL && !proxyAllowed && isNetworkFailure(selected.id)
            "
            :queued="queued.has(selected.id)"
            :direct-blocked="directBlocked.has(selected.id)"
            :disabled="
              !testReady || proxyOpen || batchRunning || isBusy(selected.id)
            "
            @reset-direct="resetDirect(selected)"
            @test="test(selected)"
            @terminal="openTerminal(selected)"
            @proxy="test(selected)"
          />
        </section>
      </DialogContent>
    </Dialog>
    <AlertDialog v-model:open="proxyOpen">
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{{
            pendingTest?.juice
              ? "是否通过 Cloudflare 代理进行 Juice 检测？"
              : pendingTest?.batch
                ? "是否允许直连失败后使用代理？"
                : "是否通过 Cloudflare 代理测试？"
          }}</AlertDialogTitle>
          <AlertDialogDescription>
            即将{{ pendingTest?.batch ? "批量测试" : "测试" }}
            {{ pendingTest?.targets.length || 0 }} 个模型（{{
              pendingProviderCount
            }}
            个服务商、{{ pendingChannelCount }} 个渠道）。
            <template v-if="pendingTest?.juice"
              >每个模型只发送一次固定提示词，不自动重试或切换通道。</template
            >
            <template v-else-if="pendingTest?.batch">
              批量测试优先直连每个模型；发生网络/CORS
              错误，或已有直连失败标记时，才会使用代理。
            </template>
            使用代理时，你的 API Key、模型 ID 和挑战提示词将发送到
            {{ proxyBaseURL }}，再由该服务器请求服务商。
            <template v-if="pendingTest?.juice"
              >授权会在此浏览器记住，后续 Juice
              检测（含批量）直接使用已授权代理；可在测试结束后撤销授权。</template
            >
            <template v-else
              >授权会在此浏览器记住，后续单模型测试直接使用代理，批量测试仍优先直连，不再询问；可在测试结束后撤销授权。</template
            >
            请仅在信任代理运营方时继续。
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter
          ><AlertDialogCancel @click="declineProxy"
            >仅本次直连</AlertDialogCancel
          ><AlertDialogAction @click="consentProxy">{{
            pendingTest?.juice
              ? "同意并通过代理检测"
              : pendingTest?.batch
                ? "同意并允许代理回退"
                : "同意并通过代理测试"
          }}</AlertDialogAction></AlertDialogFooter
        >
      </AlertDialogContent>
    </AlertDialog>
    <LazyTerminalTestDialog
      v-if="terminalEnabled && terminalOpen"
      v-model:open="terminalOpen"
      :preset="terminalPreset"
    />
    <LazyPresetFormDialog
      v-if="dialogOpen"
      v-model:open="dialogOpen"
      :preset="editing"
      :initial-channel-id="editingChannelId"
      :disabled="!!editing && locked(editing.id)"
      @save="save"
      @remove="requestDelete"
    />
    <AlertDialog v-model:open="deleteOpen">
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>删除服务商</AlertDialogTitle>
          <AlertDialogDescription
            >确定删除「{{ deleting ? presetLabel(deleting) : "" }}」的全部
            {{ deleting ? providerTargets(deleting).length : 0 }}
            个模型、全部渠道及其测试结果吗？此操作不可撤销。</AlertDialogDescription
          >
        </AlertDialogHeader>
        <AlertDialogFooter
          ><AlertDialogCancel>取消</AlertDialogCancel
          ><AlertDialogAction @click="confirmDelete"
            >删除</AlertDialogAction
          ></AlertDialogFooter
        >
      </AlertDialogContent>
    </AlertDialog>
  </div>
</template>
