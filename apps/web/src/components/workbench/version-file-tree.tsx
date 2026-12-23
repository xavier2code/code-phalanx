import type { RunFile, RunFileCategory, RunFilePreviewKind } from "@phalanx/shared";
import { Braces, ChevronDown, ChevronRight, FileCode2, FileImage, FileText, FileVideo, Folder, FolderOpen } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";

interface FileTreeNode {
  name: string;
  path: string;
  kind: "folder" | "file";
  file?: RunFile;
  children: FileTreeNode[];
}

const CATEGORY_LABELS: Record<RunFileCategory, string> = {
  source: "源码",
  artifact: "Agent 附件",
  input: "输入材料",
  build: "构建产物",
};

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
    const path = segments.slice(0, index + 1).join("/");
    let folder = current.children.find((child) => child.kind === "folder" && child.name === name && child.path === path);
    if (!folder) {
      folder = { name, path, kind: "folder", children: [] };
      current.children.push(folder);
    }
    current = folder;
  }
}

function buildFileTree(files: RunFile[]): FileTreeNode[] {
  const roots: FileTreeNode[] = (["source", "artifact", "input", "build"] as RunFileCategory[]).map((category) => ({
    name: CATEGORY_LABELS[category],
    path: category,
    kind: "folder",
    children: [],
  }));
  for (const file of [...files].sort((a, b) => a.path.localeCompare(b.path, "zh-CN"))) {
    const root = roots.find((node) => node.path === file.category) ?? roots[0]!;
    insertFile(root, file);
  }
  const sortNodes = (nodes: FileTreeNode[]): FileTreeNode[] => nodes
    .sort((a, b) => a.kind === b.kind ? a.name.localeCompare(b.name, "zh-CN") : a.kind === "folder" ? -1 : 1)
    .map((node) => ({ ...node, children: sortNodes(node.children) }));
  return sortNodes(roots.filter((node) => node.children.length > 0));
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
            selected && "bg-primary/10 text-foreground",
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

export function VersionFileTree({ files, selectedId, onSelect }: { files: RunFile[]; selectedId: string | null; onSelect: (file: RunFile) => void }): ReactNode {
  const roots = useMemo(() => buildFileTree(files), [files]);
  const [open, setOpen] = useState(true);
  if (files.length === 0) return null;
  return (
    <section className="shrink-0 border-b border-border/60 bg-background" aria-label="版本文件">
      <button type="button" onClick={() => setOpen((value) => !value)} aria-expanded={open} className="flex w-full items-center gap-1.5 px-3 py-2 text-left text-xs font-medium hover:bg-muted/50">
        {open ? <ChevronDown className="size-3.5 text-muted-foreground" /> : <ChevronRight className="size-3.5 text-muted-foreground" />}
        <FolderOpen className="size-3.5 text-amber-500 dark:text-amber-400" />
        版本文件（{files.length}）
      </button>
      {open && (
        <ul className="max-h-72 space-y-0.5 overflow-y-auto px-2 pb-2">
          {roots.map((node) => <FileRow key={node.path} node={node} depth={0} selectedId={selectedId} onSelect={onSelect} />)}
        </ul>
      )}
    </section>
  );
}
