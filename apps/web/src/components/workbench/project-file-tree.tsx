import type { RunFile, RunFilePreviewKind } from "@phalanx/shared";
import { Braces, ChevronDown, ChevronRight, FileCode2, FileImage, FileText, FileVideo, Folder, FolderOpen } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import { SegmentedTabs } from "@/components/ui/segmented-tabs";
import { cn } from "@/lib/utils";

interface FileTreeNode {
  name: string;
  path: string;
  kind: "folder" | "file";
  file?: RunFile;
  children: FileTreeNode[];
}

const ICON_COLORS: Record<RunFilePreviewKind, string> = {
  code: "text-sky-500 dark:text-sky-400",
  markdown: "text-emerald-500 dark:text-emerald-400",
  json: "text-amber-500 dark:text-amber-400",
  image: "text-violet-500 dark:text-violet-400",
  pdf: "text-rose-500 dark:text-rose-400",
  html: "text-orange-500 dark:text-orange-400",
  audio: "text-cyan-500 dark:text-cyan-400",
  video: "text-indigo-500 dark:text-indigo-400",
  office: "text-blue-500 dark:text-blue-400",
  binary: "text-muted-foreground",
};

function insertFile(root: FileTreeNode, file: RunFile): void {
  const segments = file.path.split("/").filter(Boolean);
  let current = root;
  for (const [index, name] of segments.entries()) {
    const isFile = index === segments.length - 1;
    if (isFile) {
      current.children.push({ name, path: file.path, kind: "file", file, children: [] });
      return;
    }
    const folderPath = segments.slice(0, index + 1).join("/");
    let folder = current.children.find((child) => child.kind === "folder" && child.path === folderPath);
    if (!folder) {
      folder = { name, path: folderPath, kind: "folder", children: [] };
      current.children.push(folder);
    }
    current = folder;
  }
}

/** 单个分类内部的目录树；分类标题由外层分割线负责，不再伪装成根目录。 */
function buildFileTree(files: RunFile[]): FileTreeNode[] {
  const root: FileTreeNode = { name: "", path: "", kind: "folder", children: [] };
  for (const file of [...files].sort((a, b) => a.path.localeCompare(b.path, "zh-CN"))) insertFile(root, file);
  const sortNodes = (nodes: FileTreeNode[]): FileTreeNode[] => nodes
    .sort((a, b) => a.kind === b.kind ? a.name.localeCompare(b.name, "zh-CN") : a.kind === "folder" ? -1 : 1)
    .map((node) => ({ ...node, children: sortNodes(node.children) }));
  return sortNodes(root.children);
}

function FileIcon({ kind }: { kind: RunFilePreviewKind }) {
  switch (kind) {
    case "json": return <Braces className={ICON_COLORS[kind]} />;
    case "image": return <FileImage className={ICON_COLORS[kind]} />;
    case "video": return <FileVideo className={ICON_COLORS[kind]} />;
    case "code": return <FileCode2 className={ICON_COLORS[kind]} />;
    case "audio": return <FileVideo className={ICON_COLORS[kind]} />;
    default: return <FileText className={ICON_COLORS[kind]} />;
  }
}

function FileRow({ node, depth, selectedId, onSelect }: { node: FileTreeNode; depth: number; selectedId: string | null; onSelect: (file: RunFile) => void }) {
  const [open, setOpen] = useState(depth < 2);
  const isFolder = node.kind === "folder";
  const selected = node.file?.id === selectedId;
  return (
    <li>
      {isFolder ? (
        <button
          type="button"
          onClick={() => setOpen((value) => !value)}
          aria-expanded={open}
          className="flex w-full items-center gap-1.5 rounded-md px-1.5 py-1 text-left text-xs font-medium hover:bg-muted/50"
          style={{ paddingLeft: `${depth * 12 + 4}px` }}
        >
          {open ? <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" /> : <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />}
          {open ? <FolderOpen className="size-3.5 shrink-0 text-amber-500 dark:text-amber-400" /> : <Folder className="size-3.5 shrink-0 text-amber-500 dark:text-amber-400" />}
          <span className="min-w-0 flex-1 truncate">{node.name}</span>
        </button>
      ) : (
        <button
          type="button"
          onClick={() => node.file && onSelect(node.file)}
          aria-current={selected ? "true" : undefined}
          className={cn(
            "group flex w-full items-center gap-1.5 rounded-md px-1.5 py-1 text-left text-xs hover:bg-muted/60",
            selected && "bg-primary/10",
          )}
          style={{ paddingLeft: `${depth * 12 + 4}px` }}
          title={node.file?.path}
        >
          <span className="w-3.5 shrink-0" />
          <span className="shrink-0 [&>svg]:size-3.5"><FileIcon kind={node.file!.previewKind} /></span>
          <span className="min-w-0 flex-1 truncate">{node.name}</span>
          <span className="shrink-0 text-[10px] text-muted-foreground">{node.file!.sizeBytes > 1024 ? `${(node.file!.sizeBytes / 1024).toFixed(1)} KB` : `${node.file!.sizeBytes} B`}</span>
        </button>
      )}
      {isFolder && open && node.children.length > 0 && (
        <ul className="space-y-0.5">
          {node.children.map((child) => <FileRow key={`${child.kind}:${child.path}`} node={child} depth={depth + 1} selectedId={selectedId} onSelect={onSelect} />)}
        </ul>
      )}
    </li>
  );
}

function FileTree({ files, selectedId, onSelect }: { files: RunFile[]; selectedId: string | null; onSelect: (file: RunFile) => void }) {
  const roots = useMemo(() => buildFileTree(files), [files]);
  return (
    <ul className="space-y-0.5">
      {roots.map((node) => <FileRow key={`${node.kind}:${node.path}`} node={node} depth={0} selectedId={selectedId} onSelect={onSelect} />)}
    </ul>
  );
}

function CategorySection({ title, files, selectedId, onSelect }: { title: string; files: RunFile[]; selectedId: string | null; onSelect: (file: RunFile) => void }) {
  return (
    <section aria-label={title}>
      <div className="mb-1.5 flex items-center gap-2 px-1.5">
        <h3 className="shrink-0 text-[11px] font-semibold text-foreground">{title}</h3>
        <span className="shrink-0 text-[10px] text-muted-foreground">{files.length}</span>
        <span aria-hidden="true" className="h-px min-w-4 flex-1 bg-border/80" />
      </div>
      {files.length > 0 ? (
        <FileTree files={files} selectedId={selectedId} onSelect={onSelect} />
      ) : (
        <p className="px-2 py-3 text-xs text-muted-foreground">暂无{title}</p>
      )}
    </section>
  );
}

type ProjectFileTab = "build" | "input" | "source";

export function ProjectFileTree({ files, selectedId, onSelect }: { files: RunFile[]; selectedId: string | null; onSelect: (file: RunFile) => void }): ReactNode {
  const [tab, setTab] = useState<ProjectFileTab>("build");
  const groups = useMemo(() => ({
    build: files.filter((file) => file.category === "build"),
    artifact: files.filter((file) => file.category === "artifact"),
    input: files.filter((file) => file.category === "input"),
    source: files.filter((file) => file.category === "source"),
  }), [files]);

  return (
    <section className="flex min-h-0 flex-1 flex-col bg-background" aria-label="项目文件">
      <div className="shrink-0 border-b border-border/60 p-2">
        <SegmentedTabs
          value={tab}
          onChange={setTab}
          ariaLabel="项目文件分类"
          size="xs"
          className="flex w-full [&>button]:flex-1 [&>button]:justify-center"
          items={[
            { value: "build", label: "构建产物", count: groups.build.length + groups.artifact.length },
            { value: "input", label: "输入材料", count: groups.input.length },
            { value: "source", label: "源码", count: groups.source.length },
          ]}
        />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        {tab === "build" ? (
          <div className="space-y-4">
            <CategorySection title="构建产物" files={groups.build} selectedId={selectedId} onSelect={onSelect} />
            <CategorySection title="Agent 附件" files={groups.artifact} selectedId={selectedId} onSelect={onSelect} />
          </div>
        ) : tab === "input" ? (
          groups.input.length > 0
            ? <FileTree files={groups.input} selectedId={selectedId} onSelect={onSelect} />
            : <p className="py-10 text-center text-xs text-muted-foreground">暂无输入材料</p>
        ) : groups.source.length > 0 ? (
          <FileTree files={groups.source} selectedId={selectedId} onSelect={onSelect} />
        ) : (
          <p className="py-10 text-center text-xs text-muted-foreground">暂无源码文件</p>
        )}
      </div>
    </section>
  );
}
