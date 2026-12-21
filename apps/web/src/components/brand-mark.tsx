/** 品牌标：2×2 方阵矩阵（Code Phalanx 意象），对角实心、副对角半透明。 */
export function BrandMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden className={className}>
      <rect x="2" y="2" width="8.5" height="8.5" rx="2.5" fill="currentColor" />
      <rect x="13.5" y="2" width="8.5" height="8.5" rx="2.5" fill="currentColor" opacity="0.55" />
      <rect x="2" y="13.5" width="8.5" height="8.5" rx="2.5" fill="currentColor" opacity="0.55" />
      <rect x="13.5" y="13.5" width="8.5" height="8.5" rx="2.5" fill="currentColor" />
    </svg>
  );
}

/** 带底板的品牌标（顶栏/登录面板用）。 */
export function BrandBadge({ className }: { className?: string }) {
  return (
    <span
      className={`flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary text-primary-foreground ${className ?? ""}`}
    >
      <BrandMark className="size-4" />
    </span>
  );
}
