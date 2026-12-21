/**
 * 站点门禁（site-gate.ts evaluateSiteFiles）的纯函数测试。
 *
 *   pnpm --filter @phalanx/worker test:unit
 */
import assert from "node:assert/strict";
import { evaluateSiteFiles, type SiteIssue } from "../src/site-gate";

const GOOD = [
  { path: "index.html", content: '<html lang="zh-CN"><body><div id="root"></div></body></html>' },
  { path: "vite.config.ts", content: 'export default defineConfig({ base: "./", build: { outDir: "dist" } })' },
  { path: "package.json", content: JSON.stringify({ scripts: { build: "vite build" } }) },
  { path: "src/App.tsx", content: 'export default function App(){ const [n,setN]=useState(0); return <button onClick={()=>setN(n+1}>计数 {n} 次</button> }' },
  { path: "src/index.css", content: "body { color: #191712; }" },
];

function ids(files: Array<{ path: string; content: string }>): string[] {
  return evaluateSiteFiles(files).map((i: SiteIssue) => i.ruleId);
}

assert.deepEqual(ids(GOOD), [], `合格站点不应有违规: ${JSON.stringify(evaluateSiteFiles(GOOD))}`);
console.log("✓ 合格站点通过（中文 lang、base、build 脚本、交互、无外链）");

// 外部 URL / 网络请求
assert.ok(ids([...GOOD, { path: "src/Bad.tsx", content: 'const img = "https://cdn.example.com/a.png";' }]).includes("external-url"));
assert.ok(ids([...GOOD, { path: "src/Bad.tsx", content: 'fetch("/api/tickets");' }]).includes("network-call"));
assert.ok(ids([...GOOD, { path: "src/Bad.tsx", content: 'new EventSource("https://evil.example/stream");' }]).includes("external-url"));
console.log("✓ 外链与网络请求会被拦截");

// 注释里的文档链接不误伤
assert.deepEqual(ids([...GOOD, { path: "src/Note.tsx", content: '// 参考 https://react.dev\n/* 文档 https://github.com */\nexport const x=1;' }]), []);
console.log("✓ 注释中的文档链接不误伤");

// 路径路由
assert.ok(ids([...GOOD, { path: "src/Bad.tsx", content: 'import { BrowserRouter } from "react-router-dom";' }]).includes("path-routing"));
assert.ok(ids([...GOOD, { path: "src/Bad.tsx", content: "window.location.pathname = '/detail';" }]).includes("path-routing"));
console.log("✓ 路径路由会被拦截");

// 中文 / 交互
assert.ok(ids(GOOD.map((f) => f.path === "index.html" ? { ...f, content: '<html lang="en"></html>' } : f)).includes("lang"));
assert.ok(ids(GOOD.map((f) => f.path === "src/App.tsx" ? { ...f, content: "export default function App(){ return <p>Hello</p> }" } : f)).includes("chinese"));
assert.ok(ids(GOOD.map((f) => f.path === "src/App.tsx" ? { ...f, content: "export default function App(){ return <p>纯文本</p> }" } : f)).includes("interactive"));
console.log("✓ 中文 lang / 中文文案 / 交互要求各自独立检查");

// 模板契约
assert.ok(ids(GOOD.map((f) => f.path === "vite.config.ts" ? { ...f, content: 'export default { base: "/" }' } : f)).includes("base"));
assert.ok(ids(GOOD.map((f) => f.path === "package.json" ? { ...f, content: JSON.stringify({ scripts: { build: "tsc && vite build" } }) } : f)).includes("build-script"));
console.log("✓ base 与 build 脚本被修改会被拦截");

console.log("ALL PASSED");
