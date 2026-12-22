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
    const match = /^\/p\/([0-9a-f-]+)\/([0-9a-f-]+)\/?(.*)$/.exec(pathname);
    if (!match) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("预览不存在");
      return;
    }
    const [, projectId, versionId, relative = "index.html"] = match;
    const versionRoot = await realpath(path.join(ROOT, projectId, versionId));
    let target = await realpath(path.join(versionRoot, relative || "index.html"));
    if ((await stat(target)).isDirectory()) target = await realpath(path.join(target, "index.html"));
    if (target !== versionRoot && !target.startsWith(`${versionRoot}${path.sep}`)) throw new Error("unsafe path");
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
