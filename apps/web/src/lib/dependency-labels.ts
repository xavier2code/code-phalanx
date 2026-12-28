const TRUST_MODE_LABELS: Record<string, string> = {
  source_only: "仅信任来源",
  allow_all: "仓库内放行",
  namespace_only: "限定命名空间",
};

export function dependencyTrustModeLabel(value: string): string {
  return TRUST_MODE_LABELS[value] ?? value;
}
