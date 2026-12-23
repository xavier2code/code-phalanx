import type { WorkerRuntimeSettings } from "./platform-settings";

export function configuredTimeoutMs(settings: Pick<WorkerRuntimeSettings, "runTimeoutEnabled" | "runTimeoutSec">): number | null {
  return settings.runTimeoutEnabled ? settings.runTimeoutSec * 1000 : null;
}

export function budgetExceededDetail(
  usage: { costUsd: number; totalTokens: number; turnCount: number },
  settings: Pick<WorkerRuntimeSettings, "runMaxTokensEnabled" | "runMaxTokens">,
  maxCostUsd: number,
  maxTurns: number,
): string | null {
  if (usage.costUsd > maxCostUsd) return `单次运行费用超过 $${maxCostUsd} 上限`;
  if (settings.runMaxTokensEnabled && usage.totalTokens > settings.runMaxTokens) {
    return `单次运行 token 消耗超过 ${settings.runMaxTokens} 上限`;
  }
  if (usage.turnCount > maxTurns) return `单次运行轮次超过 ${maxTurns} 上限`;
  return null;
}
