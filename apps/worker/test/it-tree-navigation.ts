
import { startPi, mkWorkspace, check, } from "./it-harness";

export async function scenarioTreeNavigation(): Promise<void> {
  console.log("\n[F] tree：官方 navigateTree 形成真实新分支，旧分支保留");
  const ws = await mkWorkspace("tree", {
    defaultProvider: "fake",
    defaultModel: "fake-1",
    defaultProjectTrust: "never",
    enableAnalytics: false,
    quietStartup: true,
    retry: { enabled: false },
  });
  const h = startPi(ws, { sessionId: "it-tree", scenario: "stream" });
  const nextSettled = () => new Promise<{ aborted: boolean }>((resolve) => {
    h.normalizer.onSettled = resolve;
  });
  try {
    await h.rpc.prompt("第一条任务");
    await h.settled;
    const first = await h.rpc.getEntries();
    const branchPoint = first.leafId;
    check(Boolean(branchPoint), "第一次成功 Run 的结束助手节点已持久化");
    if (!branchPoint) return;

    const second = nextSettled();
    await h.rpc.prompt("第二条任务");
    await second;
    const before = await h.rpc.getEntries();
    const abandonedLeaf = before.leafId;

    await h.rpc.navigateTree(branchPoint);
    const navigated = await h.rpc.getEntries();
    check(navigated.leafId === branchPoint, "navigateTree 精确恢复到第一次 Run 的终点", navigated.leafId);
    const cursor = navigated.entries.at(-1)?.id;

    const third = nextSettled();
    await h.rpc.prompt("从历史成功终点创建另一个分支");
    await third;
    const appended = await h.rpc.getEntries(cursor);
    const newUser = appended.entries.filter((entry) => {
      const message = entry.message as { role?: unknown } | undefined;
      return entry.type === "message" && message?.role === "user";
    }).at(-1);
    check(newUser?.parentId === branchPoint, "新用户消息 parentId 指向历史成功终点", newUser);
    const all = await h.rpc.getEntries();
    check(all.entries.length === before.entries.length + appended.entries.length, "since 只返回新增条目，旧分支未删除");
    check(Boolean(abandonedLeaf && all.entries.some((entry) => entry.id === abandonedLeaf)), "第二条任务所在旧分支仍保留");
    const tree = await h.rpc.send({ type: "get_tree" });
    check(tree.success, "get_tree 可读取分支后的完整树");
  } finally {
    await h.close();
  }
}
