/** 纯解析函数：不 import env / db，便于单测直接喂 RPC 响应。 */
export interface SessionStats {
  sessionId: string | null;
  userMessages: number;
  assistantMessages: number;
  toolCalls: number;
  totalMessages: number;
  tokens: {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
    total: number;
  };
  cost: number;
  contextUsage: {
    tokens: number | null;
    contextWindow: number | null;
    percent: number | null;
  } | null;
}

const int = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? Math.round(n) : 0;
};
const float = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : 0;
};
const nullableInt = (v: unknown): number | null =>
  v === null || v === undefined || !Number.isFinite(Number(v)) ? null : int(v);

export function parseSessionStats(value: unknown): SessionStats {
  const d = (value ?? {}) as Record<string, any>;
  const t = (d.tokens ?? {}) as Record<string, unknown>;
  const c = d.contextUsage as Record<string, unknown> | null | undefined;
  return {
    sessionId: typeof d.sessionId === "string" ? d.sessionId : null,
    userMessages: int(d.userMessages),
    assistantMessages: int(d.assistantMessages),
    toolCalls: int(d.toolCalls),
    totalMessages: int(d.totalMessages),
    tokens: {
      input: int(t.input),
      output: int(t.output),
      cacheRead: int(t.cacheRead),
      cacheWrite: int(t.cacheWrite),
      total: int(t.total),
    },
    cost: float(d.cost),
    contextUsage: c
      ? {
          tokens: nullableInt(c.tokens),
          contextWindow: nullableInt(c.contextWindow),
          percent: c.percent == null || !Number.isFinite(Number(c.percent)) ? null : float(c.percent),
        }
      : null,
  };
}

export interface CompactionResult {
  tokensBefore: number;
  estimatedTokensAfter: number;
  usage: {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
    cost: number;
  };
}

export function parseCompactionResult(value: unknown): CompactionResult {
  const d = (value ?? {}) as Record<string, any>;
  const u = (d.usage ?? {}) as Record<string, any>;
  const cost = (u.cost ?? {}) as Record<string, unknown>;
  return {
    tokensBefore: int(d.tokensBefore),
    estimatedTokensAfter: int(d.estimatedTokensAfter),
    usage: {
      input: int(u.input),
      output: int(u.output),
      cacheRead: int(u.cacheRead),
      cacheWrite: int(u.cacheWrite),
      cost: float(cost.total),
    },
  };
}
