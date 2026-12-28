/** API 与 Worker 共用的纯 TS 错误工具；不依赖 Node API，可安全进入 shared 桶。 */
export class HttpError extends Error {
  constructor(
    public status: number,
    public code: string,
    message?: string,
  ) {
    super(message ?? code);
    this.name = "HttpError";
  }
}

/** DrizzleQueryError 把 pg 错误包在 cause 里；唯一冲突等检查不能只看顶层 code。 */
export function pgErrorCode(err: unknown): string | undefined {
  let current = err as { code?: unknown; cause?: unknown } | null;
  for (let depth = 0; current && depth < 5; depth += 1) {
    if (typeof current.code === "string") return current.code;
    current = current.cause as { code?: unknown; cause?: unknown } | null;
  }
  return undefined;
}
