import type { RunFile } from "@phalanx/shared";
import { Download, FileQuestion, Loader2 } from "lucide-react";
import { useEffect, useState, lazy, Suspense } from "react";
import { Markdown } from "@/components/markdown";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { DiffView } from "./diff-view";

const CodeBlock = lazy(() => import("./code-block").then((module) => ({ default: module.CodeBlock })));

function fileUrl(file: RunFile, revision: string, download = false): string {
  return `/api/files/${file.id}?revision=${revision}${download ? "&download=1" : ""}`;
}

async function fetchText(file: RunFile, revision: string): Promise<string> {
  const response = await fetch(fileUrl(file, revision), { credentials: "include" });
  if (!response.ok) {
    const body = await response.json().catch(() => null) as { message?: string } | null;
    throw new Error(body?.message ?? `文件读取失败 (${response.status})`);
  }
  return response.text();
}

export function FilePreview({ file }: { file: RunFile }) {
  const initialRevision = file.changeType === "deleted" ? "before" : "after";
  const [revision, setRevision] = useState(initialRevision);
  const [mode, setMode] = useState<"preview" | "source" | "diff">("preview");
  const [text, setText] = useState("");
  const [beforeText, setBeforeText] = useState("");
  const [afterText, setAfterText] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const hasConverted = file.previewKind !== "office" || file.convertedAvailable;
  const textual = ["code", "markdown", "json"].includes(file.previewKind) || (file.previewKind === "office" && file.convertedAvailable);
  const canDiff = file.previewKind !== "office" && textual && file.beforeAvailable && file.available;
  const revisionAvailable = revision === "before" ? file.beforeAvailable : file.available;

  useEffect(() => {
    setRevision(file.changeType === "deleted" ? "before" : "after");
    setMode("preview");
    setText("");
    setError("");
  }, [file.id]);

  useEffect(() => {
    if (!textual) return;
    let stopped = false;
    setLoading(true);
    setError("");
    const load = async () => {
      try {
        if (mode === "diff" && file.beforeAvailable && file.available) {
          const [before, after] = await Promise.all([fetchText(file, "before"), fetchText(file, "after")]);
          if (!stopped) { setBeforeText(before); setAfterText(after); }
        } else {
          const actualRevision = file.previewKind === "office" ? "converted" : revision;
          const value = await fetchText(file, actualRevision);
          if (!stopped) setText(value);
        }
      } catch (err) {
        if (!stopped) setError(err instanceof Error ? err.message : String(err));
      } finally {
        if (!stopped) setLoading(false);
      }
    };
    void load();
    return () => { stopped = true; };
  }, [file, revision, mode, textual]);

  const downloadRevision = revision === "before" && file.beforeAvailable ? "before" : file.available ? "after" : "before";
  const prettyJson = (() => {
    if (file.previewKind !== "json" || !text) return text;
    try { return JSON.stringify(JSON.parse(text), null, 2); } catch { return text; }
  })();

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-1 border-b border-border/70 px-3 py-2">
        {file.available && <Button type="button" size="xs" variant={mode !== "diff" && revision === "after" ? "secondary" : "ghost"} onClick={() => { setMode("preview"); setRevision("after"); }}>当前</Button>}
        {canDiff && <Button type="button" size="xs" variant={mode === "diff" ? "secondary" : "ghost"} onClick={() => setMode("diff")}>对比</Button>}
        {file.beforeAvailable && <Button type="button" size="xs" variant={mode !== "diff" && revision === "before" ? "secondary" : "ghost"} onClick={() => { setMode("preview"); setRevision("before"); }}>修改前</Button>}
        {file.previewKind === "markdown" && mode !== "diff" && (
          <Button type="button" size="xs" variant="ghost" onClick={() => setMode((value) => value === "source" ? "preview" : "source")}>{mode === "source" ? "渲染" : "源码"}</Button>
        )}
        <span className="ml-auto text-xs text-muted-foreground">{(file.sizeBytes / 1024).toFixed(1)} KB</span>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button asChild type="button" size="icon-xs" variant="ghost" aria-label="下载文件"><a href={fileUrl(file, downloadRevision, true)}><Download /></a></Button>
          </TooltipTrigger>
          <TooltipContent>下载文件</TooltipContent>
        </Tooltip>
      </div>
      <div className="min-h-0 flex-1 overflow-auto p-3">
        {loading ? (
          <div className="grid h-40 place-items-center text-xs text-muted-foreground"><Loader2 className="mr-2 size-4 animate-spin" />读取文件…</div>
        ) : error ? (
          <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-xs text-destructive">{error}</div>
        ) : mode === "diff" ? (
          <DiffView before={beforeText} after={afterText} />
        ) : file.previewKind === "image" && revisionAvailable ? (
          <img src={fileUrl(file, revision)} alt={file.path} className="mx-auto max-h-full max-w-full object-contain" />
        ) : file.previewKind === "pdf" && revisionAvailable ? (
          <iframe src={fileUrl(file, revision)} title={file.path} className="h-full min-h-[420px] w-full rounded-lg border" />
        ) : file.previewKind === "html" && revisionAvailable ? (
          <iframe src={fileUrl(file, revision)} title={file.path} sandbox="allow-scripts" className="h-full min-h-[420px] w-full rounded-lg border bg-white" />
        ) : file.previewKind === "audio" && revisionAvailable ? (
          <>
            {/* biome-ignore lint/a11y/useMediaCaption: 用户上传的音频没有可用字幕轨 */}
            <audio controls src={fileUrl(file, revision)} className="w-full" />
          </>
        ) : file.previewKind === "video" && revisionAvailable ? (
          <>
            {/* biome-ignore lint/a11y/useMediaCaption: 用户上传的视频没有可用字幕轨 */}
            <video controls src={fileUrl(file, revision)} className="max-h-full w-full" />
          </>
        ) : file.previewKind === "binary" || !hasConverted ? (
          <div className="grid h-40 place-items-center text-center text-xs text-muted-foreground"><FileQuestion className="mx-auto mb-2 size-6" />此格式不支持内嵌预览，请下载查看。</div>
        ) : textual ? (
          file.previewKind === "markdown" || file.previewKind === "office" ? (
            mode === "source" ? (
              <Suspense fallback={<pre className="min-h-full whitespace-pre font-mono text-[11px]">{text}</pre>}>
                <CodeBlock code={text} filePath={file.path} />
              </Suspense>
            ) : <div className="text-xs"><Markdown>{text}</Markdown></div>
          ) : (
            <Suspense fallback={<pre className="min-h-full whitespace-pre-wrap break-words rounded-lg bg-muted p-3 font-mono text-[11px] leading-relaxed"><code>{prettyJson}</code></pre>}>
              <CodeBlock code={prettyJson} filePath={file.path} />
            </Suspense>
          )
        ) : (
          <div className="grid h-40 place-items-center text-xs text-muted-foreground">文件不可用</div>
        )}
      </div>
    </div>
  );
}
