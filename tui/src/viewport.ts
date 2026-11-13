import { computed, defineComponent, shallowRef, watch } from "vue";
import { node as h } from "./nodes";
import { Box, useBoxMetrics } from "@vue-tui/runtime";

export interface ViewportHandle {
  scrollToTop(): boolean;
  scrollToBottom(): boolean;
  scrollByLines(delta: number): boolean;
  scrollToLine(line: number): boolean;
}
/** Reports start at the top, unlike the first-party log-oriented bottom-following ScrollBox. */
export const Viewport = defineComponent({
  setup(_, { slots, expose }) {
    const viewport = shallowRef<InstanceType<typeof Box> | null>(null);
    const content = shallowRef<InstanceType<typeof Box> | null>(null);
    const outer = useBoxMetrics(viewport);
    const inner = useBoxMetrics(content);
    const offset = shallowRef(0);
    const maximum = computed(() =>
      Math.max(0, Math.ceil(inner.height.value - outer.height.value)),
    );
    function scrollToLine(line: number) {
      const next = Math.max(0, Math.min(maximum.value, Math.floor(line)));
      const changed = next !== offset.value;
      offset.value = next;
      return changed;
    }
    watch(maximum, () => scrollToLine(offset.value));
    expose({
      scrollToLine,
      scrollToTop: () => scrollToLine(0),
      scrollToBottom: () => scrollToLine(maximum.value),
      scrollByLines: (delta: number) => scrollToLine(offset.value + delta),
    } satisfies ViewportHandle);
    return () =>
      h(
        Box,
        {
          ref: viewport,
          flexDirection: "column",
          flexGrow: 1,
          flexShrink: 1,
          flexBasis: 0,
          minHeight: 0,
          overflowY: "hidden",
          width: "100%",
        },
        [
          h(
            Box,
            {
              ref: content,
              flexDirection: "column",
              flexShrink: 0,
              marginTop: -offset.value,
              width: "100%",
            },
            slots.default?.(),
          ),
        ],
      );
  },
});
