import http from "node:http";
import { realpath, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createReadStream } from "node:fs";

const REPO_ROOT = fileURLToPath(new URL("../", import.meta.url));
const ROOT = path.resolve(process.env.LOCAL_PREVIEW_DATA_DIR ?? path.join(REPO_ROOT, ".local-preview", "data"), "previews");
const MIME = { ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".webp": "image/webp" };

http.createServer(async (req, res) => {
  try {
    const pathname = decodeURIComponent(new URL(req.url || "/", "http://localhost").pathname);
    // 与生产 Caddy 一致：换证、分享和预览鉴权走 API；静态 /p/ 才由本进程直出。
    if (pathname.startsWith("/access/") || pathname.startsWith("/s/") || pathname === "/api/preview/auth") {
      const proxy = http.request({
        hostname: "127.0.0.1",
        port: 3000,
        path: req.url,
        method: req.method,
        headers: { ...req.headers, host: "localhost:8080" },
      }, (upstream) => {
        res.writeHead(upstream.statusCode ?? 502, upstream.headers);
        upstream.pipe(res);
      });
      proxy.on("error", () => {
        if (!res.headersSent) res.writeHead(502, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("本地预览 API 不可用");
      });
      req.pipe(proxy);
      return;
    }
    const match = /^\/p\/([0-9a-f-]+)\/([0-9a-f-]+)\/?(.*)$/.exec(pathname);
    if (!match) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("预览不存在");
      return;
    }
    const [, projectId, runId, relative = "index.html"] = match;
    const previewRoot = await realpath(path.join(ROOT, projectId, runId));
    let target = await realpath(path.join(previewRoot, relative || "index.html"));
    if ((await stat(target)).isDirectory()) target = await realpath(path.join(target, "index.html"));
    if (target !== previewRoot && !target.startsWith(`${previewRoot}${path.sep}`)) throw new Error("unsafe path");
    const info = await stat(target);
    res.writeHead(200, {
      "Content-Type": MIME[path.extname(target)] ?? "application/octet-stream",
      "Content-Length": info.size,
      "Cache-Control": "no-store",
      "Content-Security-Policy": "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:",
    });
    if (req.method === "HEAD") res.end();
    else createReadStream(target).pipe(res);
  } catch {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("预览文件不存在");
  }
}).listen(8080, "127.0.0.1", () => console.log("静态预览：http://localhost:8080"));
