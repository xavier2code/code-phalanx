/**
 * 发布前的站点门禁（B2）：把系统提示词里的交付验收清单变成可执行检查。
 *
 * evaluateSiteFiles 是纯函数，test/site-gate.test.ts 直接喂文件内容；
 * assertSiteGate 负责读取工作区并在违规时抛出可回灌的 SiteGateError。
 * 纪律（Mobius 61 号陷阱 #6）：输出结构化原始违规，不做语义归因。
 */
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

export interface SiteIssue {
  ruleId: string;
  message: string;
  /** 文件名或命中片段，供回灌定位 */
  detail?: string;
}

export class SiteGateError extends Error {
  readonly code = "gate_failed";
  readonly retryable = true;
  readonly issues: SiteIssue[];
  readonly diagnostic: string;

  constructor(issues: SiteIssue[]) {
    super(issues.map((i) => i.message).join("；"));
    this.name = "SiteGateError";
    this.issues = issues;
    this.diagnostic = issues
      .map((i) => `- [${i.ruleId}] ${i.message}${i.detail ? `（${i.detail}）` : ""}`)
      .join("\n");
  }
}

const CODE_EXTENSIONS = new Set([".ts", ".tsx", ".js", ".jsx", ".css", ".html"]);

function stripComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

function firstLineWith(text: string, re: RegExp): string | undefined {
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    if (re.test(lines[i]!)) return lines[i]!.trim().slice(0, 160);
  }
  return undefined;
}

/** 对 site/src 与站点入口文件做静态验收。files 的 path 为相对路径 */
export function evaluateSiteFiles(files: Array<{ path: string; content: string }>): SiteIssue[] {
  const issues: SiteIssue[] = [];
  const byPath = new Map(files.map((f) => [f.path, f.content]));
  const indexHtml = byPath.get("index.html");
  const sourceFiles = files.filter((f) => f.path.startsWith("src/"));

  if (!indexHtml) {
    issues.push({ ruleId: "entry-missing", message: "缺少 index.html 入口" });
  } else {
    if (!/lang=["']zh/i.test(indexHtml)) {
      issues.push({ ruleId: "lang", message: "index.html 必须声明中文 lang（如 lang=\"zh-CN\"）", detail: "index.html" });
    }
  }

  const viteConfig = byPath.get("vite.config.ts");
  if (viteConfig && !/base:\s*["']\.\/["']/.test(viteConfig)) {
    issues.push({ ruleId: "base", message: "vite.config.ts 的 base 必须保持 \"./\"，否则预览子路径会 404", detail: "vite.config.ts" });
  }
  const pkg = byPath.get("package.json");
  if (pkg) {
    try {
      const build = (JSON.parse(pkg) as { scripts?: { build?: string } }).scripts?.build;
      if (build !== "vite build") {
        issues.push({ ruleId: "build-script", message: "package.json 的 build 脚本必须保持 \"vite build\"", detail: `当前为 ${build ?? "(缺失)"}` });
      }
    } catch {
      issues.push({ ruleId: "build-script", message: "package.json 无法解析" });
    }
  }

  if (!sourceFiles.some((f) => /[\u4e00-\u9fff]/.test(f.content))) {
    issues.push({ ruleId: "chinese", message: "界面必须包含中文文案" });
  }

  const interactive = sourceFiles.some((f) => /\b(onClick|onChange|onSubmit|useState)\b/.test(f.content));
  if (!interactive) {
    issues.push({ ruleId: "interactive", message: "至少包含一个可交互模块（按钮/表单/状态切换等）" });
  }

  for (const f of files) {
    if (!CODE_EXTENSIONS.has(path.extname(f.path))) continue;
    const content = stripComments(f.content);

    const external = content.match(/https?:\/\/[^\s"'`<>)]*/i);
    if (external) {
      issues.push({
        ruleId: "external-url",
        message: "不得引用外部 URL（字体、图片、脚本、接口等）",
        detail: `${f.path}: ${external[0].slice(0, 120)}`,
      });
    }

    const networkCall = firstLineWith(content, /\b(fetch\s*\(|XMLHttpRequest|WebSocket\s*\(|EventSource\s*\(|sendBeacon|axios\.)/);
    if (networkCall) {
      issues.push({ ruleId: "network-call", message: "不得发起网络请求，交付页面必须是纯静态自包含应用", detail: `${f.path}: ${networkCall}` });
    }

    const routing = firstLineWith(content, /react-router|BrowserRouter|createBrowserRouter|window\.location\.(?:pathname|href)|location\.pathname|history\.pushState/);
    if (routing) {
      issues.push({ ruleId: "path-routing", message: "不得使用基于路径的路由，多页面请用组件 state 或 URL hash", detail: `${f.path}: ${routing}` });
    }
  }

  return issues;
}

async function collect(dir: string, root: string, out: Array<{ path: string; content: string }>): Promise<void> {
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name === "node_modules" || entry.name === "dist" || entry.name === ".git") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      await collect(full, root, out);
    } else if (entry.isFile() && CODE_EXTENSIONS.has(path.extname(entry.name))) {
      out.push({ path: path.relative(root, full), content: await readFile(full, "utf8") });
    }
  }
}

/** 对任意站点目录执行门禁，供正式工作区与依赖安装暂存区共用。 */
export async function assertSiteGateAt(root: string): Promise<void> {
  const files: Array<{ path: string; content: string }> = [];
  await collect(path.join(root, "src"), root, files);
  for (const name of ["index.html", "vite.config.ts", "package.json"]) {
    try {
      files.push({ path: name, content: await readFile(path.join(root, name), "utf8") });
    } catch {
      // evaluateSiteFiles 会对缺失的入口给出规则
    }
  }
  const issues = evaluateSiteFiles(files);
  if (issues.length > 0) throw new SiteGateError(issues);
}

/** 读取正式工作区并执行门禁；违规抛出 SiteGateError（executor 会回灌修复） */
export async function assertSiteGate(projectId: string): Promise<void> {
  // paths 在加载时解析 process.env；纯函数测试不应触发，所以动态 import
  const { siteDir } = await import("./paths");
  await assertSiteGateAt(siteDir(projectId));
}
