import { readFile, writeFile } from "node:fs/promises";

const file = process.argv[2] ?? "package-lock.json";
const configuredRegistry = process.env.NPM_CONFIG_REGISTRY;
let sourceHost = "registry.npmmirror.com";
if (configuredRegistry) {
  try {
    const url = new URL(configuredRegistry);
    if (url.protocol === "https:" && url.pathname === "/" && !url.port) sourceHost = url.hostname;
  } catch {
    // 非法构建参数时保留默认镜像源主机名
  }
}

const lock = JSON.parse(await readFile(file, "utf8"));
let rewritten = 0;

function normalizeEntry(entry) {
  if (!entry || typeof entry !== "object" || typeof entry.resolved !== "string") return;
  let url;
  try {
    url = new URL(entry.resolved);
  } catch {
    return;
  }
  if (url.protocol !== "https:" || url.hostname !== sourceHost || url.port) return;
  if (url.hostname === "registry.npmjs.org") return;
  url.hostname = "registry.npmjs.org";
  entry.resolved = url.href;
  rewritten += 1;
}

for (const entry of Object.values(lock.packages ?? {})) normalizeEntry(entry);
if (rewritten > 0) await writeFile(file, `${JSON.stringify(lock, null, 2)}\n`);
console.log(`[template] normalized ${rewritten} mirror lockfile URL(s) to https://registry.npmjs.org`);
