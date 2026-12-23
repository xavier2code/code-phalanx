import type { ProjectTree, RunTreeNode, VersionTreeNode } from "@phalanx/shared";
import { ChevronDown, ChevronRight, GitBranch, History, PackageCheck } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/empty-state";
import { runStatusMeta } from "@/lib/status";
import { cn, formatRelativeTime } from "@/lib/utils";

interface TreeItem {
  id: string;
  createdAt: string;
}
interface ForestNode<T> { item: T; children: Array<ForestNode<T>> }

function buildForest<T extends TreeItem>(items: T[], parent: (item: T) => string | null): Array<ForestNode<T>> {
  const nodes = new Map(items.map((item) => [item.id, { item, children: [] } as ForestNode<T>]));
  const roots: Array<ForestNode<T>> = [];
  for (const item of items) {
    const node = nodes.get(item.id)!;
    const parentNode = parent(item) ? nodes.get(parent(item)!) : null;
    if (parentNode && parentNode.item.id !== item.id) parentNode.children.push(node);
    else roots.push(node);
  }
  const reachable = new Set<string>();
  const mark = (node: ForestNode<T>) => {
    if (reachable.has(node.item.id)) return;
    reachable.add(node.item.id);
    node.children.forEach(mark);
  };
  roots.forEach(mark);
  for (const node of nodes.values()) if (!reachable.has(node.item.id)) roots.push(node);
  return roots;
}

function TreeRows<T extends TreeItem>(props: {
  nodes: Array<ForestNode<T>>;
  depth?: number;
  selectedId: string | null;
  render: (item: T) => ReactNode;
  onSelect: (item: T) => void;
  onContinue?: (item: T) => void;
  canContinue?: (item: T) => boolean;
  rails?: boolean[];
}) {
  const { nodes, depth = 0, selectedId, render, onSelect, onContinue, canContinue } = props;
  return (
    <ul className="space-y-0.5">
      {nodes.map((node, index) => (
        <TreeRow
          key={node.item.id}
          {...props}
          node={node}
          depth={depth}
          isFirst={index === 0}
          isLast={index === nodes.length - 1}
          rails={props.rails ?? []}
        />
      ))}
    </ul>
  );
}

function TreeRow<T extends TreeItem>(props: {
  node: ForestNode<T>;
  depth: number;
  selectedId: string | null;
  render: (item: T) => ReactNode;
  onSelect: (item: T) => void;
  onContinue?: (item: T) => void;
  canContinue?: (item: T) => boolean;
  isFirst: boolean;
  isLast: boolean;
  rails?: boolean[];
}) {
  const { node, depth, selectedId, render, onSelect, onContinue, canContinue, isFirst, isLast, rails = [] } = props;
  const [open, setOpen] = useState(true);
  const selected = selectedId === node.item.id;
  const hasOpenChildren = open && node.children.length > 0;
  const railX = (level: number) => Math.min(level, 12) * 12 + 14;
  const currentX = railX(depth);
  const parentX = depth > 0 ? railX(depth - 1) : currentX;
  return (
    <li>
      <div
        className={cn(
          "group relative flex min-w-0 items-center gap-0.5 rounded-md text-left text-xs hover:bg-muted/70",
          selected && "bg-primary/10 text-foreground",
        )}
        style={{ paddingLeft: `${Math.min(depth, 12) * 12 + 4}px` }}
      >
        {/* 祖先轨道：父级负责连入当前节点，更老的祖先只在后续仍有兄弟时延续。 */}
        {rails.map((continues, level) => {
          const isParentRail = level === depth - 1;
          if (!isParentRail && !continues) return null;
          return (
            <span key={level} aria-hidden="true" className="pointer-events-none absolute inset-0">
              <span className="absolute top-0 bottom-1/2 w-px bg-border/80" style={{ left: railX(level) }} />
              {(!isParentRail || !isLast || continues) && <span className="absolute top-1/2 bottom-0 w-px bg-border/80" style={{ left: railX(level) }} />}
            </span>
          );
        })}
        {/* 同级节点主线；有展开的子节点或后续兄弟时向下延续。 */}
        {!isFirst && <span aria-hidden="true" className="pointer-events-none absolute top-0 bottom-1/2 w-px bg-border/80" style={{ left: currentX }} />}
        {(hasOpenChildren || !isLast) && <span aria-hidden="true" className="pointer-events-none absolute top-1/2 bottom-0 w-px bg-border/80" style={{ left: currentX }} />}
        {depth > 0 && <span aria-hidden="true" className="pointer-events-none absolute top-1/2 h-px bg-border/80" style={{ left: parentX, width: Math.max(1, currentX - parentX) }} />}

        {node.children.length > 0 ? (
          <button
            type="button"
            className="relative z-10 grid size-5 shrink-0 place-items-center rounded-full"
            onClick={() => setOpen((value) => !value)}
            aria-label={open ? "折叠分支" : "展开分支"}
          >
            <span className={cn(
              "absolute inset-0.5 rounded-full border border-border bg-card text-muted-foreground shadow-xs",
              selected && "border-primary bg-primary text-primary-foreground",
            )} />
            {open ? <ChevronDown className="relative size-2.5" /> : <ChevronRight className="relative size-2.5" />}
          </button>
        ) : (
          <span className="relative z-10 grid size-5 shrink-0 place-items-center" aria-hidden="true">
            <span className={cn(
              "size-2 rounded-full border border-border bg-muted-foreground/45 ring-2 ring-background",
              selected && "size-2.5 border-primary bg-primary ring-primary/20",
            )} />
          </span>
        )}
        <button
          type="button"
          className="min-w-0 flex-1 rounded-md px-1.5 py-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
          onClick={() => onSelect(node.item)}
          aria-current={selected ? "true" : undefined}
        >
          {render(node.item)}
        </button>
        {onContinue && canContinue?.(node.item) && (
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            className="mr-1 shrink-0"
            title="以此处为基线继续创作"
            aria-label="以此处为基线继续创作"
            onClick={() => onContinue(node.item)}
          >
            <GitBranch />
          </Button>
        )}
      </div>
      {open && node.children.length > 0 && (
        <TreeRows
          nodes={node.children}
          depth={depth + 1}
          selectedId={selectedId}
          render={render}
          onSelect={onSelect}
          onContinue={onContinue}
          canContinue={canContinue}
          rails={[...rails, !isLast]}
        />
      )}
    </li>
  );
}

interface Props {
  tree: ProjectTree;
  selectedRunId: string | null;
  selectedVersionId: string | null;
  onSelectRun: (run: RunTreeNode) => void;
  onSelectVersion: (version: VersionTreeNode) => void;
  onContinueVersion: (versionId: string) => void;
  canEdit: boolean;
}

export function VersionRunTree({ tree, selectedRunId, selectedVersionId, onSelectRun, onSelectVersion, onContinueVersion, canEdit }: Props) {
  const [tab, setTab] = useState<"runs" | "versions">("runs");
  const runForest = useMemo(() => buildForest(tree.runs, (run) => run.parentRunId), [tree.runs]);
  const versionForest = useMemo(() => buildForest(tree.versions, (version) => version.parentVersionId), [tree.versions]);

  return (
    <section className="flex h-full min-h-0 flex-col" aria-label="版本与运行">
      <header className="shrink-0 border-b border-border/70 px-3 py-3">
        <div className="mb-2 flex items-center gap-2">
          <GitBranch className="size-4 text-muted-foreground" />
          <h2 className="text-sm font-semibold">版本与运行</h2>
        </div>
        <div className="grid grid-cols-2 gap-1 rounded-lg bg-muted p-1">
          <Button type="button" size="xs" variant={tab === "runs" ? "secondary" : "ghost"} onClick={() => setTab("runs")}>
            运行记录（{tree.runs.length}）
          </Button>
          <Button type="button" size="xs" variant={tab === "versions" ? "secondary" : "ghost"} onClick={() => setTab("versions")}>
            版本（{tree.versions.length}）
          </Button>
        </div>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        {tab === "runs" ? (
          tree.runs.length === 0 ? (
            <EmptyState className="py-12" decor="none" title="暂无运行" description="开始第一次生成后会形成任务树" />
          ) : (
            <TreeRows
              nodes={runForest}
              selectedId={selectedRunId}
              onSelect={onSelectRun}
              onContinue={canEdit ? (run) => run.versionId && onContinueVersion(run.versionId) : undefined}
              canContinue={(run) => run.canContinue}
              render={(run) => {
                const status = runStatusMeta(run.status);
                return (
                  <span className="block min-w-0">
                    <span className="flex items-center gap-1.5">
                      <Badge variant={status.variant} className="px-1.5 py-0 text-[10px]">{status.label}</Badge>
                      {run.legacy && <span className="text-[10px] text-muted-foreground">旧版</span>}
                      <span className="ml-auto shrink-0 text-[10px] text-muted-foreground">{formatRelativeTime(run.createdAt)}</span>
                    </span>
                    <span className="mt-1 line-clamp-2 block leading-relaxed break-words">{run.prompt}</span>
                    <span className="mt-0.5 block truncate text-[10px] text-muted-foreground">{run.model}</span>
                  </span>
                );
              }}
            />
          )
        ) : tree.versions.length === 0 ? (
          <EmptyState className="py-12" decor="none" title="暂无版本" description="成功发布后形成版本树" />
        ) : (
          <TreeRows
            nodes={versionForest}
            selectedId={selectedVersionId}
            onSelect={onSelectVersion}
            onContinue={canEdit ? (version) => onContinueVersion(version.id) : undefined}
            canContinue={(version) => version.canContinue}
            render={(version) => (
              <span className="block min-w-0">
                <span className="flex items-center gap-1.5">
                  <PackageCheck className="size-3.5 shrink-0 text-muted-foreground" />
                  <span className="font-medium">v{version.versionNo}</span>
                  {version.id === tree.currentVersionId && <Badge className="px-1 py-0 text-[10px]">当前预览</Badge>}
                  {version.id === tree.workspaceVersionId && <span title="当前工作区源码基线" className="size-1.5 rounded-full bg-success" />}
                </span>
                <span className="mt-1 block truncate text-muted-foreground">{version.prompt || "未记录提示词"}</span>
                <span className="mt-0.5 flex items-center gap-1 text-[10px] text-muted-foreground">
                  <History className="size-3" /> {formatRelativeTime(version.createdAt)}
                  {version.legacy && <span>· 旧版快照</span>}
                </span>
              </span>
            )}
          />
        )}
      </div>
      {tab === "versions" && selectedVersionId && (
        <footer className="shrink-0 border-t border-border/70 px-3 py-2 text-[10px] text-muted-foreground">
          绿色圆点表示实际工作区基线；继续创作会同时恢复源码和对话。
        </footer>
      )}
    </section>
  );
}
