import type { RunFile, RunFileCategory } from "@phalanx/shared";
import { ChevronDown, File, FileInput, FilePlus2, Pencil, Trash2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";

const categoryLabels: Record<RunFileCategory, string> = {
  source: "运行源码",
  artifact: "Agent 附件",
  input: "本次输入材料",
  build: "构建产物",
};

function FileLink({ file, onSelect }: { file: RunFile; onSelect: (file: RunFile) => void }) {
  const unavailable = file.changeType === "deleted" ? !file.beforeAvailable : !file.available;
  return (
    <button
      type="button"
      disabled={unavailable}
      onClick={() => onSelect(file)}
      className="flex w-full min-w-0 items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs hover:bg-muted/50 disabled:cursor-not-allowed disabled:opacity-50"
      title={unavailable ? "文件已删除或不可用" : `预览 ${file.path}`}
    >
      {file.changeType === "added" ? <FilePlus2 className="size-3.5 shrink-0 text-success" /> :
        file.changeType === "deleted" ? <Trash2 className="size-3.5 shrink-0 text-destructive" /> :
          file.changeType === "modified" ? <Pencil className="size-3.5 shrink-0 text-warning-strong" /> :
            file.category === "input" ? <FileInput className="size-3.5 shrink-0 text-muted-foreground" /> :
              <File className="size-3.5 shrink-0 text-muted-foreground" />}
      <span className="min-w-0 flex-1 truncate font-mono text-[11px]">{file.path}</span>
      {file.changeType !== "unchanged" && (
        <Badge variant={file.changeType === "deleted" ? "destructive" : file.changeType === "added" ? "success" : "warning"} className="px-1.5">
          {file.changeType === "added" ? "新增" : file.changeType === "deleted" ? "删除" : "修改"}
        </Badge>
      )}
      <span className="shrink-0 text-xs text-muted-foreground">{file.sizeBytes > 1024 ? `${(file.sizeBytes / 1024).toFixed(1)} KB` : `${file.sizeBytes} B`}</span>
    </button>
  );
}

function FileGroup({ category, files, onSelect, defaultOpen = false }: { category: RunFileCategory; files: RunFile[]; onSelect: (file: RunFile) => void; defaultOpen?: boolean }) {
  if (files.length === 0) return null;
  return (
    <details open={defaultOpen} className="group rounded-lg bg-muted/60">
      <summary className="flex cursor-pointer list-none items-center gap-2 rounded-lg px-3 py-2 text-xs font-medium hover:bg-muted/80">
        <ChevronDown className="size-3.5 shrink-0 text-muted-foreground transition-transform group-open:rotate-180" />
        {categoryLabels[category]}
        <span className="ml-auto text-xs text-muted-foreground">{files.length} 个文件</span>
      </summary>
      <div className="border-t border-border/70 p-1">
        {files.map((file) => <FileLink key={file.id} file={file} onSelect={onSelect} />)}
      </div>
    </details>
  );
}

export function RunFilesPanel({ files, onSelectFile }: { files: RunFile[]; onSelectFile: (file: RunFile) => void }) {
  const changed = files.filter((file) => ["source", "artifact"].includes(file.category) && file.changeType !== "unchanged");
  if (files.length === 0) return null;
  return (
    <section className="space-y-3 border-t border-border/70 p-4" aria-label="改动与产物">
      <div>
        <h3 className="text-sm font-semibold">改动与产物</h3>
        <p className="mt-0.5 text-xs text-muted-foreground">点击文件在右侧预览；修改文件可查看前后对比。</p>
      </div>
      {changed.length > 0 && (
        <details open className="group rounded-lg bg-muted/60">
          <summary className="flex cursor-pointer list-none items-center gap-2 rounded-lg px-3 py-2 text-xs font-medium hover:bg-muted/80">
            <ChevronDown className="size-3.5 shrink-0 text-muted-foreground transition-transform group-open:rotate-180" />
            本次改动（{changed.length}）
          </summary>
          <div className="border-t border-border/70 p-1">
            {changed.map((file) => <FileLink key={file.id} file={file} onSelect={onSelectFile} />)}
          </div>
        </details>
      )}
      <FileGroup category="artifact" files={files.filter((file) => file.category === "artifact")} onSelect={onSelectFile} defaultOpen />
      <FileGroup category="input" files={files.filter((file) => file.category === "input")} onSelect={onSelectFile} defaultOpen />
      <FileGroup category="source" files={files.filter((file) => file.category === "source" && file.changeType !== "deleted")} onSelect={onSelectFile} />
      <FileGroup category="build" files={files.filter((file) => file.category === "build")} onSelect={onSelectFile} />
    </section>
  );
}
