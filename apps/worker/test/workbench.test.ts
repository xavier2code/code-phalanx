import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const root = await mkdtemp(path.join(os.tmpdir(), "phalanx-workbench-"));
process.env.DATA_DIR = root;
process.env.DATABASE_URL = "postgresql://test:test@localhost:5432/test";
process.env.CREDENTIALS_ENC_KEY = "0".repeat(64);

const { projectSessionEntry } = await import("../src/run-session");
const { createRunBaseline, persistRunFileSnapshots } = await import("../src/file-snapshots");
const { writeAgentDir } = await import("../src/workspace");
const { encryptSecret } = await import("@phalanx/shared/crypto");

const projected = projectSessionEntry({
  id: "entry-1",
  parentId: null,
  type: "message",
  timestamp: new Date().toISOString(),
  message: { role: "user", content: "key=sk-abcdefghijklmnopqrstuvwxyz0123456789" },
});
assert.ok(!JSON.stringify(projected).includes("sk-abcdefghijklmnopqrstuvwxyz0123456789"), "会话投影必须脱敏");
const system = projectSessionEntry({
  id: "entry-2", parentId: null, type: "message", message: { role: "system", content: "hidden" },
});
assert.deepEqual(system.payload, {}, "system 内容不进入 UI 投影");
console.log("✓ Pi 会话条目安全投影与 DLP");

const projectId = "p1";
const runId = "r1";
const site = path.join(root, "workspaces", projectId, "site");
const artifacts = path.join(root, "workspaces", projectId, "artifacts");
await mkdir(path.join(site, "src"), { recursive: true });
await mkdir(path.join(site, "node_modules", "pkg"), { recursive: true });
await mkdir(artifacts, { recursive: true });
await writeFile(path.join(site, "src/same.txt"), "same");
await writeFile(path.join(site, "src/mod.txt"), "before");
await writeFile(path.join(site, "src/delete.txt"), "delete me");
await writeFile(path.join(site, "node_modules/pkg/index.js"), "ignored");
await writeFile(path.join(artifacts, "old.md"), "old");

const run = {
  id: runId,
  projectId,
  userId: "u1",
  conversationId: "c1",
  prompt: "test",
  materialIds: [],
  agentSessionId: "s1",
  startEntryId: null,
  endEntryId: "entry-1",
  executionSeq: 1,
  resumeDependencyRequestId: null,
  initialOutputHash: null,
  provider: "fake",
  model: "fake-1",
  thinkingLevel: null,
  credentialId: null,
};
await createRunBaseline(run);
await writeFile(path.join(site, "src/mod.txt"), "after");
await writeFile(path.join(site, "src/new.md"), "# new");
await rm(path.join(site, "src/delete.txt"));
await writeFile(path.join(artifacts, "report.md"), "# report");
const preview = path.join(root, "previews", projectId, runId);
await mkdir(preview, { recursive: true });
await writeFile(path.join(preview, "index.html"), "<html lang=\"zh-CN\"></html>");

const rows = await persistRunFileSnapshots(run, preview);
const source = rows.filter((row) => row.category === "source");
assert.equal(source.find((row) => row.path === "src/same.txt")?.changeType, "unchanged");
assert.equal(source.find((row) => row.path === "src/mod.txt")?.changeType, "modified");
assert.equal(source.find((row) => row.path === "src/new.md")?.changeType, "added");
assert.equal(source.find((row) => row.path === "src/delete.txt")?.changeType, "deleted");
assert.ok(!source.some((row) => row.path.includes("node_modules")), "依赖目录不进快照");
const modified = source.find((row) => row.path === "src/mod.txt")!;
const deleted = source.find((row) => row.path === "src/delete.txt")!;
assert.equal(await readFile(path.join(root, modified.beforeStorageKey!), "utf8"), "before");
assert.equal(await readFile(path.join(root, deleted.beforeStorageKey!), "utf8"), "delete me");
assert.equal(deleted.storageKey, null);
assert.ok(rows.some((row) => row.category === "artifact" && row.path === "report.md" && row.changeType === "added"));
assert.ok(rows.some((row) => row.category === "build" && row.path === "index.html"));
console.log("✓ 运行基线、增删改 Diff、before 快照、附件与构建清单");

await writeAgentDir(run, {
  id: "cred-1",
  provider: "fake",
  baseUrl: null,
  apiKind: null,
  apiKeyEnc: encryptSecret("fake-key", process.env.CREDENTIALS_ENC_KEY!),
  defaultModel: null,
});
const mcpConfig = JSON.parse(await readFile(path.join(root, "workspaces", projectId, ".pi-run/agent/mcp.json"), "utf8"));
assert.equal(
  mcpConfig.mcpServers.phalanx_dependencies.timeout,
  30 * 60,
  "同步依赖 MCP 使用 30 分钟超时，避免沿用 Pi 默认 60 秒或在依赖处理上无上限等待",
);
console.log("✓ 同步依赖 MCP 请求超时覆盖完整依赖处理周期");

await rm(root, { recursive: true, force: true });
console.log("ALL PASSED");
