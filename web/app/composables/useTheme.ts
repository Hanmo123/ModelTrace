import { useDark } from "@vueuse/core";
import { onScopeDispose } from "vue";

// 主题切换：class 策略写入 <html>，偏好由 VueUse 持久化到 localStorage。
export function useTheme() {
  const isDark = useDark({
    selector: "html",
    attribute: "class",
    valueDark: "dark",
    valueLight: "",
    storageKey: "modeltrace.theme",
    disableTransition: false,
  });
  let transitionTimeout: ReturnType<typeof setTimeout> | undefined;

  function finishTransition() {
    clearTimeout(transitionTimeout);
    transitionTimeout = undefined;
    if (import.meta.client)
      document.documentElement.classList.remove("theme-transition");
  }

  function toggle() {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      finishTransition();
    } else {
      document.documentElement.classList.add("theme-transition");
      // 先应用过渡规则再改变颜色，保证首次切换也有动效。
      void window.getComputedStyle(document.body).backgroundColor;
      clearTimeout(transitionTimeout);
      transitionTimeout = setTimeout(finishTransition, 350);
    }
    // 不将点击事件透传给 useToggle，否则 MouseEvent 会被当成 truthy 值。
    isDark.value = !isDark.value;
  }

  onScopeDispose(finishTransition);
  return { isDark, toggle };
}
