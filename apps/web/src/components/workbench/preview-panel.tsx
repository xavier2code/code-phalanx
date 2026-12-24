import type { RunFile } from "@phalanx/shared";
import { Download, ExternalLink, FileCode2, FolderTree, GitBranch, Loader2, PackageCheck, X } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { SegmentedTabs } from "@/components/ui/segmented-tabs";
import { EmptyState } from "@/components/empty-state";
import type { Project } from "@/lib/types";
import { FilePreview } from "./file-preview";
import { ProjectFileTree } from "./project-file-tree";

interface Props {
  project: Project;
  selectedFile: RunFile | null;
  files: RunFile[];
  canDerive: boolean;
  derivePending: boolean;
  onDerive: () => void;
  onCloseFile: () => void;
  onSelectFile: (file: RunFile) => void;
}

type PreviewView = "preview" | "files";

export function PreviewPanel({ project, selectedFile, files, canDerive, derivePending, onDerive, onCloseFile, onSelectFile }: Props) {
  const [view, setView] = useState<PreviewView>("preview");
  const selectedFileId = selectedFile?.id;
  useEffect(() => {
    if (selectedFileId) setView("files");
  }, [selectedFileId]);
  const hasPreview = Boolean(project.currentPreviewRunId);
  const previewUrl = `/api/projects/${project.id}/preview`;

  return (
    <section className="flex h-full min-h-0 flex-col" aria-label="项目预览与文件">
      <header className="shrink-0 space-y-2 border-b border-border/70 px-3 py-3">
        <div className="flex items-center gap-2">
          {selectedFile ? <FileCode2 className="size-4 text-muted-foreground" /> : view === "files" ? <FolderTree className="size-4 text-muted-foreground" /> : <PackageCheck className="size-4 text-muted-foreground" />}
          <h2 className="min-w-0 flex-1 truncate text-sm font-semibold">
            {selectedFile ? selectedFile.path : view === "files" ? "项目文件" : "项目预览"}
          </h2>
          {selectedFile && <Button type="button" variant="ghost" size="icon-xs" onClick={onCloseFile} aria-label="关闭文件预览"><X /></Button>}
        </div>
        {!selectedFile && (
          <SegmentedTabs
            value={view}
            onChange={setView}
            ariaLabel="项目预览与文件切换"
            size="xs"
            className="flex w-full [&>button]:flex-1 [&>button]:justify-center"
            items={[
              { value: "preview", label: "项目预览" },
              { value: "files", label: "项目文件", count: files.length },
            ]}
          />
        )}
      </header>

      {view === "files" ? (
        selectedFile ? (
          <FilePreview key={selectedFile.id} file={selectedFile} />
        ) : (
          <ProjectFileTree files={files} selectedId={null} onSelect={onSelectFile} />
        )
      ) : hasPreview ? (
        <>
          <div className="flex shrink-0 flex-wrap gap-1 border-b border-border/60 p-2">
            <Button asChild type="button" variant="outline" size="xs"><a href={previewUrl} target="_blank" rel="noreferrer"><ExternalLink />新窗口</a></Button>
            <Button asChild type="button" variant="ghost" size="xs"><a href={`/api/projects/${project.id}/source.zip`}><Download />源码</a></Button>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              disabled={!canDerive || derivePending}
              title={canDerive ? "从当前选中的运行记录派生新会话" : "请先选择一条有上下文终点的运行记录"}
              onClick={onDerive}
            >
              {derivePending ? <Loader2 className="animate-spin" /> : <GitBranch />}分支创作
            </Button>
          </div>
          <div className="min-h-0 flex-1 bg-muted/30 p-2">
            <iframe
              key={project.currentPreviewRunId}
              title={`${project.name} 当前预览`}
              src={previewUrl}
              sandbox="allow-scripts allow-same-origin allow-forms allow-downloads"
              className="h-full w-full rounded-lg border border-border/70 bg-white"
            />
          </div>
          <footer className="shrink-0 border-t border-border/60 px-3 py-2 text-[10px] text-muted-foreground">
            当前预览 · {files.filter((file) => file.category === "build").length} 个构建文件
          </footer>
        </>
      ) : (
        <EmptyState className="m-auto py-16" title="暂无可预览内容" description="在会话中描述想构建的应用或工具；运行成功后会更新当前项目预览" />
      )}
    </section>
  );
}
