import { Check, ChevronDown, CircleAlert, FilePenLine, FilePlus2, FolderSearch, Loader2, BookOpen, Search, TerminalSquare } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { DiffView } from "./diff-view";

export interface ToolCallItem {
  id: string;
  tool: string;
  label: string;
  state: "start" | "update" | "end";
  turnSeq: number;
  detail?: string;
  input?: Record<string, unknown>;
  output?: unknown;
  isError?: boolean;
  durationMs?: number;
  inputTruncated?: boolean;
  outputTruncated?: boolean;
}

export function toolOutputText(output: unknown): string {
  if (output === null || output === undefined) return "";
  if (typeof output === "string") return output;
  if (typeof output === "object") {
    const record = output as { truncatedText?: unknown; content?: unknown };
    if (typeof record.truncatedText === "string") return record.truncatedText;
    if (Array.isArray(record.content)) {
      const text = record.content
        .map((block) => {
          if (typeof block === "string") return block;
          const item = block as { type?: unknown; text?: unknown };
          return item?.type === "text" && typeof item.text === "string" ? item.text : "";
        })
        .filter(Boolean)
        .join("\n");
      if (text) return text;
    }
  }
  return JSON.stringify(output, null, 2);
}

function ToolIcon({ tool }: { tool: string }) {
  if (tool === "bash") return <TerminalSquare />;
  if (tool === "edit") return <FilePenLine />;
  if (tool === "write") return <FilePlus2 />;
  if (["grep", "find"].includes(tool)) return <Search />;
  if (tool === "ls") return <FolderSearch />;
  return <BookOpen />;
}

export function ToolCallCard({ item, streaming = false }: { item: ToolCallItem; streaming?: boolean }) {
  const [open, setOpen] = useState(false);
  const manuallyClosed = useRef(false);
  const outputRef = useRef<HTMLPreElement>(null);
  const contentId = useId();
  const running = item.state !== "end";
  const output = toolOutputText(item.output);
  const input = item.input ?? {};
  const command = typeof input.command === "string" ? input.command : "";
  const writeContent = typeof input.content === "string" ? input.content : "";
  const oldText = typeof input.oldText === "string" ? input.oldText : "";
  const newText = typeof input.newText === "string" ? input.newText : "";
  const hasSpecificContent = Boolean(command || writeContent || oldText || newText || Object.keys(input).length > 0);

  useEffect(() => {
    if (streaming && running && !manuallyClosed.current) setOpen(true);
  }, [streaming, running, item.state]);
  useLayoutEffect(() => {
    if (streaming && running && open && outputRef.current) outputRef.current.scrollTop = outputRef.current.scrollHeight;
  }, [output, open, running, streaming]);

  return (
    <article className={cn("overflow-hidden rounded-lg border border-border/70 bg-muted/20", item.isError && "border-destructive/40")}>
      <button
        type="button"
        onClick={() => setOpen((value) => {
          const next = !value;
          manuallyClosed.current = !next;
          return next;
        })}
        aria-expanded={open}
        aria-controls={contentId}
        className="flex w-full min-w-0 items-center gap-2 px-3 py-2 text-left hover:bg-muted/50"
      >
        <span className={cn("shrink-0 text-muted-foreground [&>svg]:size-4", item.isError && "text-destructive")}><ToolIcon tool={item.tool} /></span>
        <span className="shrink-0 text-xs font-medium">{item.label}</span>
        <span className="min-w-0 flex-1 truncate font-mono text-[10px] text-muted-foreground" title={item.detail}>{item.detail}</span>
        {item.durationMs !== undefined && <span className="shrink-0 text-[10px] text-muted-foreground">{item.durationMs < 1000 ? `${item.durationMs}ms` : `${(item.durationMs / 1000).toFixed(1)}s`}</span>}
        {running ? <Loader2 className="size-3.5 shrink-0 animate-spin text-info" /> : item.isError ? <CircleAlert className="size-3.5 shrink-0 text-destructive" /> : <Check className="size-3.5 shrink-0 text-success" />}
        <ChevronDown className={cn("size-3.5 shrink-0 text-muted-foreground transition-transform", open && "rotate-180")} />
      </button>
      {open && (
        <div id={contentId} className="space-y-3 border-t border-border/60 p-3 text-xs">
          {item.tool === "bash" && command && <pre className="overflow-x-auto rounded-md bg-zinc-950 px-3 py-2 font-mono text-[11px] break-words whitespace-pre-wrap text-zinc-100"><span className="mr-2 text-zinc-500">$</span>{command}</pre>}
          {item.turnSeq > 0 && <Badge variant="outline">Turn {item.turnSeq}</Badge>}
          {item.tool === "edit" && (oldText || newText) ? (
            <div><p className="mb-1 font-medium">编辑差异</p><DiffView before={oldText} after={newText} /></div>
          ) : item.tool === "write" && writeContent ? (
            <div><p className="mb-1 font-medium">写入内容</p><pre className="max-h-64 overflow-auto rounded-lg bg-muted p-2 font-mono text-[11px] whitespace-pre-wrap break-words">{writeContent}</pre></div>
          ) : item.tool !== "bash" && Object.keys(input).length > 0 ? (
            <div><p className="mb-1 font-medium">调用参数</p><pre className="max-h-48 overflow-auto rounded-lg bg-muted p-2 font-mono text-[11px] whitespace-pre-wrap break-words">{JSON.stringify(input, null, 2)}</pre></div>
          ) : null}
          {item.inputTruncated && <p className="text-[10px] text-muted-foreground">参数过长，已安全截断。</p>}
          {output && (
            <div>
              <p className="mb-1 font-medium">{item.isError ? "错误结果" : "工具结果"}</p>
              <pre ref={outputRef} className={cn("max-h-72 overflow-auto rounded-lg bg-muted p-2 font-mono text-[11px] whitespace-pre-wrap break-words", item.isError && "bg-destructive/5 text-destructive")}>{output}</pre>
            </div>
          )}
          {item.outputTruncated && <p className="text-[10px] text-muted-foreground">结果过长，已脱敏并截断；完整文件请查看运行产物。</p>}
          {!output && running && <p className="text-muted-foreground">正在等待工具结果…</p>}
          {!output && !running && !hasSpecificContent && (
            <div className="rounded-md bg-muted/50 px-2.5 py-2 text-muted-foreground">
              <p className="font-medium">{item.detail ? `执行摘要：${item.detail}` : "该工具已结束，但未返回详细参数或结果。"}</p>
              <p className="mt-1 text-[10px]">状态：{item.isError ? "执行失败" : "执行完成"}{item.durationMs !== undefined ? ` · 耗时 ${item.durationMs}ms` : ""}</p>
            </div>
          )}
        </div>
      )}
    </article>
  );
}
