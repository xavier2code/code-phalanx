/**
 * 技能仓库导入错误归一化（apps/worker/src/skill-import-errors.ts）的纯函数测试。
 *
 *   pnpm --filter @phalanx/worker test:unit
 */
import assert from "node:assert/strict";
import {
  isTransientCloneError,
  SKILL_IMPORT_ATTEMPT_TIMEOUT_MS,
  SKILL_IMPORT_MAX_ATTEMPTS,
  SKILL_IMPORT_RETRY_DELAYS_MS,
  summarizeImportFailure,
} from "../src/skill-import-errors";

// 线上真实报错（execFile 的 ExecFileException）：message 含整条 docker 命令行，stderr 只有 CLI 输出
const real = Object.assign(
  new Error(
    "Command failed: docker run --rm --name phalanx-skill-import-4f3bba50 --network code-phalanx_default --ip 172.18.251.10 -v /srv/code-phalanx/data/skill-imports/4f3bba50:/workspace phalanx/pi-runner:local node /opt/skills-cli/import.mjs discover https://github.com/anthropics/skills.git\n" +
      "Failed to clone https://github.com/anthropics/skills.git: Cloning into '/tmp/skills-fx6O40'... error: RPC failed; curl 16 Error in the HTTP2 framing layer fatal: expected flush after ref listing",
  ),
  {
    code: 1,
    killed: false,
    stderr:
      "Failed to clone https://github.com/anthropics/skills.git: Cloning into '/tmp/skills-fx6O40'... error: RPC failed; curl 16 Error in the HTTP2 framing layer fatal: expected flush after ref listing\n",
  },
);

// 瞬态网络错误要能识别：HTTP/2 framing、curl 错误码、连接重置、DNS、超时、Empty reply
assert.equal(isTransientCloneError(real), true, "HTTP2 framing 错误应判为瞬态");
for (const detail of [
  "error: RPC failed; curl 56 Recv failure: Connection was reset",
  "fatal: expected flush after ref listing",
  "fatal: unable to access 'https://github.com/a/b.git/': Could not resolve host: github.com",
  "fatal: unable to access 'https://github.com/anthropics/skills.git/': Empty reply from server",
  "fatal: remote error: upload-pack: unexpected disconnect while reading sideband packet",
  "error: RPC failed; curl 18 transfer closed with outstanding read data remaining",
  "fatal: early EOF",
  "Clone timed out after 120s. Common causes:\n  - Large repository: raise the timeout with SKILLS_CLONE_TIMEOUT_MS=600000 (10m)",
]) {
  assert.equal(isTransientCloneError({ message: "Command failed: docker run …", stderr: detail, killed: false }), true, detail);
}

// 非网络错误不重试：仓库不存在、认证失败、CLI 自身的用法 / 校验错误
for (const detail of [
  "Failed to clone https://github.com/a/not-exist.git: remote: Repository not found.",
  "Failed to clone https://github.com/a/b.git: fatal: Authentication failed for 'https://github.com/a/b.git/'",
  "usage: import.mjs discover|install <source> [skillName]",
  "技能安装失败",
]) {
  assert.equal(isTransientCloneError({ message: "Command failed: docker run …", stderr: detail, killed: false }), false, detail);
}
// worker 自己的超时把 docker 客户端杀掉了（收包中途卡死，CLI 的 block timeout 没能中止）：同样要重试，
// 文案是「克隆超时」而不是「未知错误」
const killed = Object.assign(new Error("Command failed: docker run --rm --name phalanx-skill-import-x …"), { killed: true, signal: "SIGTERM", stderr: "" });
assert.equal(isTransientCloneError(killed), true, "容器超时应判为瞬态");
const killedSeconds = Math.round(SKILL_IMPORT_ATTEMPT_TIMEOUT_MS / 1000);
assert.equal(
  summarizeImportFailure(killed, 1),
  `仓库克隆超时（${killedSeconds} 秒内未完成，到 GitHub 的链路太慢或中断）`,
);
assert.ok(summarizeImportFailure(killed, SKILL_IMPORT_MAX_ATTEMPTS).startsWith(`仓库克隆超时（已重试 ${SKILL_IMPORT_MAX_ATTEMPTS - 1} 次，每次 ${killedSeconds} 秒内都没能完成`));
// 没有 stderr 时退回 message；完全没有信息也不抛
assert.equal(isTransientCloneError(new Error("x: curl 16 whatever")), true);
assert.equal(isTransientCloneError(undefined), false);
assert.equal(isTransientCloneError(null), false);

// 摘要：去掉整条命令行（含容器名 / IP / 宿主机路径），保留 git 的 fatal，带中文前缀
const first = summarizeImportFailure(real, 1);
assert.ok(!first.includes("docker run"), "不应泄露 docker 命令行");
assert.ok(!first.includes("172.18.251"), "不应泄露容器 IP");
assert.ok(!first.includes("/srv/code-phalanx"), "不应泄露宿主机路径");
assert.ok(first.startsWith("仓库克隆失败（到 GitHub 的网络波动）："), first);
assert.ok(first.includes("curl 16 Error in the HTTP2 framing layer"), first);
assert.ok(first.includes("expected flush after ref listing"), first);

// 重试后仍失败：前缀说明已重试次数
const retried = summarizeImportFailure(real, SKILL_IMPORT_MAX_ATTEMPTS);
assert.ok(retried.startsWith(`仓库克隆失败（已重试 ${SKILL_IMPORT_MAX_ATTEMPTS - 1} 次，到 GitHub 的网络仍不稳定）：`), retried);

// 非瞬态错误用通用前缀，不提网络
assert.ok(summarizeImportFailure({ stderr: "remote: Repository not found." }).startsWith("仓库导入失败："));

// 过长时保留开头 + 结尾（fatal 在最后一行），且不超过上限太多
const long = { stderr: `${"x".repeat(900)}\nfatal: expected flush after ref listing`, killed: false };
const summarized = summarizeImportFailure(long);
assert.ok(summarized.length < 700, String(summarized.length));
assert.ok(summarized.includes(" … "), "应有省略标记");
assert.ok(summarized.endsWith("expected flush after ref listing"), "结尾的 fatal 要保留");

// 没有 stderr 的普通 Error：退回 message，同样去掉 Command failed 行
assert.equal(
  summarizeImportFailure(new Error("Command failed: docker run …\nSomething else happened")),
  "仓库导入失败：Something else happened",
);
// Buffer 形式的 stderr（execFile 未指定编码时）也能处理
assert.ok(
  summarizeImportFailure({ stderr: Buffer.from("error: RPC failed; curl 16"), killed: false }).startsWith("仓库克隆失败"),
);
assert.equal(summarizeImportFailure(undefined), "仓库导入失败：未知错误");

// 重试参数自洽：退避表覆盖「最大次数 - 1」次重试
assert.equal(SKILL_IMPORT_MAX_ATTEMPTS, 3);
assert.equal(SKILL_IMPORT_RETRY_DELAYS_MS.length, SKILL_IMPORT_MAX_ATTEMPTS - 1);

console.log("skill-import-errors: ok");
