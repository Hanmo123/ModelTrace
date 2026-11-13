import { h, type Component, type VNodeChild } from "vue";
/** All terminal hosts are Vue components, not DOM elements: use function slots. */
export function node(
  component: Component,
  props: Record<string, unknown> | null,
  children: VNodeChild | (() => VNodeChild),
) {
  return h(component, props, {
    default: typeof children === "function" ? children : () => children,
  });
}
