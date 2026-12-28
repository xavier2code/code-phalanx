import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { startPi, mkWorkspace, check, } from "./it-harness";

export async function scenarioSkills(): Promise<void> {
  console.log("\n[G] skills：平台与项目技能按优先级经 --skill 整目录加载");
  const ws = await mkWorkspace("skills", {
    defaultProvider: "fake",
    defaultModel: "fake-1",
    defaultProjectTrust: "never",
    enableAnalytics: false,
    quietStartup: true,
    retry: { enabled: false },
  });
  await mkdir(path.join(ws, "skills/demo-skill"), { recursive: true });
  await writeFile(
    path.join(ws, "skills/demo-skill/SKILL.md"),
    "---\nname: demo-skill\ndescription: 项目版同名技能\n---\n\n# Demo\n\n先读资料再改页面。\n",
  );
  await mkdir(path.join(ws, "platform-skills/demo-skill"), { recursive: true });
  await writeFile(
    path.join(ws, "platform-skills/demo-skill/SKILL.md"),
    "---\nname: demo-skill\ndescription: 平台版同名技能\n---\n\n# Platform\n\n平台规范。\n",
  );
  await mkdir(path.join(ws, "platform-skills/platform-skill"), { recursive: true });
  await writeFile(
    path.join(ws, "platform-skills/platform-skill/SKILL.md"),
    "---\nname: platform-skill\ndescription: 测试平台级技能\n---\n\n全平台通用。\n",
  );
  const h = startPi(ws, { sessionId: "it-skills", scenario: "skills" });
  try {
    const res = await h.rpc.prompt("做一个演示站");
    check(res.success === true, "prompt 被 pi 受理", res);

    const outcome = await Promise.race([
      h.settled,
      h.rpc.closed.then(() => {
        throw new Error(`pi 提前退出\n${h.stderr()}`);
      }),
    ]);
    check(outcome.aborted === false, "agent_settled aborted=false");
    check(h.normalizer.lastStopReason === "stop", "最后一条 assistant stopReason=stop", h.normalizer.lastStopReason);

    const text = h.events
      .filter((e) => e.kind === "text_delta")
      .map((e) => (e.payload as { delta?: string }).delta ?? "")
      .join("");
    check(text.includes("builtin=false"), "系统提示不再注入内置 build-site 技能", text);
    check(text.includes("demo-skill=true"), "项目 /workspace/skills（demo-skill）进入系统提示技能索引", text);
    check(text.includes("platform-skill=true"), "平台 /workspace/platform-skills 进入系统提示技能索引", text);
    check(text.includes("platform-priority=true"), "同名时平台技能优先于项目技能", text);
    check(!h.records.some((r) => r.type === "extension_error"), "没有 extension_error");
  } finally {
    await h.close();
  }
}
