import { type RunFile, type VersionTreeNode } from "@phalanx/shared";
import { Download, ExternalLink, FileCode2, GitBranch, Loader2, PackageCheck, RotateCcw, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/empty-state";
import type { Project, Version } from "@/lib/types";
import { FilePreview } from "./file-preview";

interface Props {
  project: Project;
  versions: Version[];
  treeVersions: VersionTreeNode[];
  selectedVersionId: string | null;
  selectedFile: RunFile | null;
  versionFiles: RunFile[];
  activatePending: boolean;
  canEdit: boolean;
  restorePending: boolean;
  onSelectVersion: (versionId: string) => void;
  onCloseFile: () => void;
  onSelectFile: (file: RunFile) => void;
  onContinue: (versionId: string) => void;
  onRestore: (versionId: string) => void;
  onActivate: (versionId: string) => void;
}

export function PreviewPanel({ project, versions, treeVersions, selectedVersionId, selectedFile, versionFiles, activatePending, canEdit, restorePending, onSelectVersion, onCloseFile, onSelectFile, onContinue, onRestore, onActivate }: Props) {
  const version = versions.find((item) => item.id === selectedVersionId) ?? null;
  const treeVersion = treeVersions.find((item) => item.id === selectedVersionId) ?? null;
  // main 的预览入口负责签发当前版本的预览访问凭证。
  const previewUrl = version ? `/api/projects/${project.id}/versions/${version.id}/preview` : "";

  return (
    <section className="flex h-full min-h-0 flex-col" aria-label="预览">
      <header className="shrink-0 border-b border-border/70 px-3 py-3">
        <div className="flex items-center gap-2">
          {selectedFile ? <FileCode2 className="size-4 text-muted-foreground" /> : <PackageCheck className="size-4 text-muted-foreground" />}
          <h2 className="min-w-0 flex-1 truncate text-sm font-semibold">{selectedFile ? selectedFile.path : "项目预览"}</h2>
          {selectedFile && <Button type="button" variant="ghost" size="icon-xs" onClick={onCloseFile} aria-label="关闭文件预览"><X /></Button>}
        </div>
        {!selectedFile && versions.length > 0 && (
          <select
            aria-label="选择预览版本"
            value={version?.id ?? ""}
            onChange={(event) => onSelectVersion(event.target.value)}
            className="mt-2 h-8 w-full rounded-md border border-input bg-background px-2 text-xs outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40"
          >
            {versions.map((item) => <option key={item.id} value={item.id}>v{item.versionNo}{item.id === project.currentVersionId ? "（当前）" : ""}</option>)}
          </select>
        )}
      </header>

      {selectedFile ? (
        <FilePreview key={selectedFile.id} file={selectedFile} />
      ) : version ? (
        <>
          <div className="flex shrink-0 flex-wrap gap-1 border-b border-border/60 p-2">
            <Button asChild type="button" variant="outline" size="xs"><a href={previewUrl} target="_blank" rel="noreferrer"><ExternalLink />新窗口</a></Button>
            <Button asChild type="button" variant="ghost" size="xs"><a href={`/api/projects/${project.id}/versions/${version.id}/source.zip`}><Download />源码</a></Button>
            {canEdit && project.status !== "archived" && version.sourceKey && <Button type="button" variant="ghost" size="xs" disabled={restorePending} onClick={() => onRestore(version.id)}>{restorePending ? <Loader2 className="animate-spin" /> : <RotateCcw />}恢复版本</Button>}
            {canEdit && project.status !== "archived" && treeVersion?.canContinue && <Button type="button" variant="ghost" size="xs" onClick={() => onContinue(version.id)}><GitBranch />分支创作</Button>}
            {canEdit && version.id !== project.currentVersionId && project.status !== "archived" && (
              <Button type="button" variant="ghost" size="xs" disabled={activatePending} onClick={() => onActivate(version.id)}>
                {activatePending && <Loader2 className="animate-spin" />}设为当前预览
              </Button>
            )}
          </div>
          {versionFiles.length > 0 && (
            <details className="max-h-56 shrink-0 overflow-y-auto border-b border-border/60 bg-background">
              <summary className="sticky top-0 cursor-pointer bg-background px-3 py-2 text-xs font-medium hover:bg-muted/50">版本文件（{versionFiles.length}）</summary>
              <div className="grid grid-cols-1 gap-0.5 px-2 pb-2">
                {versionFiles.map((file) => (
                  <button key={file.id} type="button" onClick={() => onSelectFile(file)} className="truncate rounded px-2 py-1 text-left font-mono text-[10px] text-muted-foreground hover:bg-muted hover:text-foreground" title={`${file.category}/${file.path}`}>
                    {file.path}
                  </button>
                ))}
              </div>
            </details>
          )}
          <div className="min-h-0 flex-1 bg-muted/30 p-2">
            <iframe
              key={version.id}
              title={`${project.name} v${version.versionNo}`}
              src={previewUrl}
              sandbox="allow-scripts allow-same-origin allow-forms allow-downloads"
              className="h-full w-full rounded-lg border border-border/70 bg-white"
            />
          </div>
          <footer className="shrink-0 border-t border-border/60 px-3 py-2 text-[10px] text-muted-foreground">
            v{version.versionNo} · {version.fileCount ?? 0} 个构建文件
          </footer>
        </>
      ) : (
        <EmptyState className="m-auto py-16" title="暂无可预览版本" description="描述想构建的应用或工具；生成成功后可预览、继续迭代或下载源码" />
      )}
    </section>
  );
}
