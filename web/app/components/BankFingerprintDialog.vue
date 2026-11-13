<script setup lang="ts">
import { Database } from "lucide-vue-next";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Badge } from "@/components/ui/badge";
import type { BankModel } from "@/lib/fingerprint";
import { familyTone } from "@/lib/family";
import { cn } from "@/lib/utils";

const props = defineProps<{ open: boolean }>();
const emit = defineEmits<{ "update:open": [value: boolean] }>();

const { bank, modelCount, fingerprintCount, load: loadBank } = useBank();

watch(
  () => props.open,
  (open) => {
    if (open) void loadBank();
  },
);

interface FamilyGroup {
  family: string;
  family_name: string;
  models: BankModel[];
}

// 按家族分组，保持指纹库中的原始排序
const groups = computed<FamilyGroup[]>(() => {
  const order: FamilyGroup[] = [];
  const byFamily = new Map<string, FamilyGroup>();
  for (const model of bank.value?.models ?? []) {
    const family = model.family || "models";
    let group = byFamily.get(family);
    if (!group) {
      group = {
        family,
        family_name: model.family_name || family,
        models: [],
      };
      byFamily.set(family, group);
      order.push(group);
    }
    group.models.push(model);
  }
  return order;
});

const builtAt = computed(() => {
  const value = bank.value?.built_at;
  if (!value) return "";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
});
</script>

<template>
  <Dialog :open="open" @update:open="emit('update:open', $event)">
    <DialogContent class="flex max-h-[85vh] flex-col sm:max-w-lg">
      <DialogHeader>
        <DialogTitle class="flex items-center gap-2">
          <Database class="size-4 stroke-[1.5px]" />
          当前指纹库
        </DialogTitle>
        <DialogDescription>
          <template v-if="bank">
            共 {{ modelCount }} 个模型 · {{ fingerprintCount }} 条指纹<template
              v-if="builtAt"
            >
              · 构建于 {{ builtAt }}</template
            >
          </template>
          <template v-else>指纹库加载中…</template>
        </DialogDescription>
      </DialogHeader>

      <div class="min-h-0 flex-1 overflow-y-auto pr-1">
        <div
          v-for="group in groups"
          :key="group.family"
          class="mb-4 last:mb-0"
        >
          <div class="mb-2 flex items-center gap-2">
            <Badge
              variant="outline"
              :class="cn('font-normal', familyTone(group.family).chip)"
            >
              {{ group.family_name }}
            </Badge>
            <span class="tnum text-xs text-muted-foreground">
              {{ group.models.length }} 个模型
            </span>
          </div>
          <ul class="flex flex-col gap-1">
            <li
              v-for="model in group.models"
              :key="model.id"
              class="flex items-center justify-between gap-3 rounded-sm border bg-card px-3 py-1.5"
            >
              <span class="flex min-w-0 items-center gap-2">
                <span
                  :class="
                    cn('size-1.5 shrink-0 rounded-full', familyTone(group.family).dot)
                  "
                  aria-hidden="true"
                />
                <span class="truncate font-mono text-xs">{{
                  model.display_name || model.id
                }}</span>
                <Badge
                  v-if="model.unreleased"
                  variant="outline"
                  class="shrink-0 border-amber-500/30 bg-amber-500/10 px-1 py-0 text-[10px] font-normal text-amber-700 dark:text-amber-400"
                  title="尚未正式发布，灰度期间指纹可能不稳定"
                  >未发布</Badge
                >
              </span>
              <span class="tnum shrink-0 text-[11px] text-muted-foreground">
                {{ model.response_count }} 条
              </span>
            </li>
          </ul>
        </div>
      </div>
    </DialogContent>
  </Dialog>
</template>
