import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const repo = path.resolve(import.meta.dirname, "../../..");
const dockerfile = (await readFile(path.join(repo, "deploy/Dockerfile.worker"), "utf8")).replace(/\r\n/g, "\n");
assert.match(
  dockerfile,
  /apt-get install[^\n]*\biptables\b/,
  "Worker 镜像必须安装 iptables，否则同步依赖安装会报 spawn iptables ENOENT",
);

const compose = (await readFile(path.join(repo, "docker-compose.yml"), "utf8")).replace(/\r\n/g, "\n");
const worker = compose.match(/^ {2}worker:\n([\s\S]*)$/m)?.[1] ?? "";
assert.match(worker, /^\s+network_mode:\s*host$/m, "Worker 必须使用 host 网络才能维护宿主机 DOCKER-USER 链");
assert.match(worker, /^\s+cap_add:\s*\n\s*-\s*NET_ADMIN$/m, "Worker 必须具备 NET_ADMIN 才能写入 iptables");
assert.match(compose, /^\s+- "127\.0\.0\.1:15432:5432"$/m, "Postgres 必须通过宿主机回环端口供 host 网络的 Worker 连接");
assert.match(
  worker,
  /DATABASE_URL=postgres:\/\/\$\{POSTGRES_USER\}:\$\{POSTGRES_PASSWORD\}@127\.0\.0\.1:15432\/\$\{POSTGRES_DB\}/,
  "Worker 在 host 网络下必须通过回环端口连接 Postgres，不能解析 compose 服务名",
);
console.log("✓ Worker 运行环境具备宿主机 iptables 权限与可用的数据库连接");

const runnerDockerfile = (await readFile(path.join(repo, "runner/Dockerfile"), "utf8")).replace(/\r\n/g, "\n");
assert.match(runnerDockerfile, /normalize-template-lock\.mjs/, "runner 镜像必须规范化模板 package-lock");
const temp = await mkdtemp(path.join(os.tmpdir(), "phalanx-template-lock-"));
try {
  const lockFile = path.join(temp, "package-lock.json");
  await writeFile(
    lockFile,
    JSON.stringify({
      packages: {
        "node_modules/react": {
          resolved: "https://registry.npmmirror.com/react/-/react-19.0.0.tgz",
          integrity: "sha512-react",
        },
      },
    }),
  );
  execFileSync(process.execPath, [path.join(repo, "runner/normalize-template-lock.mjs"), lockFile], {
    env: { ...process.env, NPM_CONFIG_REGISTRY: "https://registry.npmmirror.com" },
    stdio: "pipe",
  });
  const normalized = JSON.parse(await readFile(lockFile, "utf8"));
  assert.equal(
    normalized.packages["node_modules/react"].resolved,
    "https://registry.npmjs.org/react/-/react-19.0.0.tgz",
    "模板 lockfile 构建后必须只保留官方 npm 下载地址",
  );
  assert.equal(normalized.packages["node_modules/react"].integrity, "sha512-react");
} finally {
  await rm(temp, { recursive: true, force: true });
}
console.log("✓ 模板 lockfile 归一化脚本保留 integrity 并清除镜像源主机");
console.log("ALL PASSED");
