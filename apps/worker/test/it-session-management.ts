
import { startPi, mkWorkspace, check, } from "./it-harness";

export async function scenarioSessionManagement(): Promise<void> {
  console.log("\n[F] 会话管理：get_session_stats / 手动 compact / new_session");
  const ws = await mkWorkspace("session-management", {
    defaultProvider: "fake",
    defaultModel: "fake-1",
    defaultProjectTrust: "never",
    enableAnalytics: false,
    quietStartup: true,
    retry: { enabled: false },
    compaction: { keepRecentTokens: 1 },
  });
  const originalSessionId = crypto.randomUUID();
  const h = startPi(ws, { sessionId: originalSessionId, scenario: "happy" });
  try {
    await h.rpc.prompt("做一个演示站");
    await Promise.race([
      h.settled,
      h.rpc.closed.then(() => {
        throw new Error(`pi 提前退出\n${h.stderr()}`);
      }),
    ]);
    const statsResponse = await h.rpc.getSessionStats();
    check(statsResponse.success === true, "get_session_stats 成功", statsResponse);
    const stats = statsResponse.data as Record<string, any>;
    check(stats.sessionId === originalSessionId, "统计对应当前项目会话", stats.sessionId);
    check(Number(stats.totalMessages) > 0, "统计包含消息数", stats.totalMessages);
    const context = stats.contextUsage as Record<string, unknown> | undefined;
    check(context?.contextWindow === 200000, "统计包含模型上下文窗口", context);

    const compact = await h.rpc.compact("保留页面结构与关键需求");
    check(compact.success === true, "手动 compact 成功", compact.error ?? compact.data);
    const compactData = compact.data as Record<string, unknown>;
    check(
      Number.isFinite(Number(compactData.tokensBefore)) && Number.isFinite(Number(compactData.estimatedTokensAfter)),
      "compact 返回前后 token 规模（短会话估算值可能反而变大，不能假设一定下降）",
      compactData,
    );

    const beforeClone = await h.rpc.getEntries();
    const cloned = await h.rpc.clone();
    check(cloned.success === true, "clone 成功", cloned.error ?? cloned.data);
    const clonedStatsResponse = await h.rpc.getSessionStats();
    const clonedStats = clonedStatsResponse.data as Record<string, any>;
    check(
      typeof clonedStats.sessionId === "string" && clonedStats.sessionId !== originalSessionId,
      "clone 生成独立的新会话 ID",
      { before: originalSessionId, after: clonedStats.sessionId },
    );
    check(Number(clonedStats.totalMessages) > 0, "clone 保留来源会话消息", clonedStats.totalMessages);
    const clonedEntries = await h.rpc.getEntries();
    check(clonedEntries.leafId === beforeClone.leafId, "clone 保留来源活跃分支 leaf", { before: beforeClone.leafId, after: clonedEntries.leafId });

    const fresh = await h.rpc.newSession();
    check(fresh.success === true, "new_session 成功", fresh.error ?? fresh.data);
    const freshStatsResponse = await h.rpc.getSessionStats();
    const freshStats = freshStatsResponse.data as Record<string, any>;
    check(freshStatsResponse.success === true, "重置后能读取统计", freshStatsResponse);
    check(
      typeof freshStats.sessionId === "string" && freshStats.sessionId !== originalSessionId,
      "new_session 返回不同的新会话 ID（worker 据此更新 projects.agent_session_id）",
      { before: originalSessionId, after: freshStats.sessionId },
    );
    check(Number(freshStats.totalMessages) === 0, "新会话消息数归零", freshStats.totalMessages);
  } finally {
    await h.close();
  }
}
