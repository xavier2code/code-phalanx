/** 主题切换瞬间的颜色过渡：临时给 <html> 挂 .theme-transition，避免全局常驻 transition 干扰布局/位移动画。 */

let pending = 0;

export function runThemeTransition(action: () => void, durationMs = 200) {
  const root = document.documentElement;
  pending += 1;
  root.classList.add("theme-transition");
  action();
  window.setTimeout(() => {
    pending -= 1;
    if (pending <= 0) root.classList.remove("theme-transition");
  }, durationMs + 50);
}
