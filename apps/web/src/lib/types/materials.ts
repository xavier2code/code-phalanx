export interface DlpHit {
  id: string;
  label: string;
  severity: "high" | "medium";
  count: number;
}

export interface Material {
  id: string;
  filename: string;
  ext: string;
  sizeBytes: string | number;
  status: "pending" | "converting" | "ready" | "failed";
  error: string | null;
  /** 转换时检测并脱敏的疑似密钥；null = 未命中 */
  dlpHits: DlpHit[] | null;
  createdAt: string;
}
