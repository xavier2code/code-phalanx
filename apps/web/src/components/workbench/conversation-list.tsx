import type { ConversationRun, ProjectConversation } from "@phalanx/shared";
import { isTerminalRunStatus } from "@phalanx/shared";
import { ChevronDown, ChevronRight, GitBranch, LocateFixed, MoreHorizontal, Plus, Search } from "lucide-react";
import { useMemo, useState, type FormEvent } from "react";
import { DropdownMenu } from "radix-ui";
import { toast } from "sonner";
import { EmptyState } from "@/components/empty-state";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { errorMessage } from "@/lib/api";
import { runStatusMeta } from "@/lib/status";
import { cn, formatRelativeTime } from "@/lib/utils";

interface Props {
  conversations: ProjectConversation[];
  selectedConversationId: string | null;
  selectedRunId: string | null;
  expandedConversationId: string | null;
  search: string;
  canEdit: boolean;
  derivingRunId?: string | null;
  onSearchChange: (value: string) => void;
  onNew: () => void;
  onToggle: (conversationId: string) => void;
  onSelectConversation: (conversation: ProjectConversation) => void;
  onSelectRun: (conversation: ProjectConversation, run: ConversationRun) => void;
  onDerive: (run: ConversationRun) => Promise<unknown>;
  onLocate: (conversationId: string) => void;
  onRename: (conversationId: string, name: string) => Promise<unknown>;
  onDelete: (conversationId: string) => Promise<unknown>;
}

export function ConversationList(props: Props) {
  const {
    conversations,
    selectedConversationId,
    selectedRunId,
    expandedConversationId,
    search,
    canEdit,
    derivingRunId,
  } = props;
  const [renameTarget, setRenameTarget] = useState<ProjectConversation | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [deleteTarget, setDeleteTarget] = useState<ProjectConversation | null>(null);
  const [pending, setPending] = useState(false);
  const visibleConversations = useMemo(() => {
    const query = search.trim().toLocaleLowerCase("zh-CN");
    return query ? conversations.filter((conversation) => conversation.name.toLocaleLowerCase("zh-CN").includes(query)) : conversations;
  }, [conversations, search]);
  const derivedByRun = useMemo(() => {
    const map = new Map<string, ProjectConversation[]>();
    for (const conversation of conversations) {
      if (!conversation.derivedFromRunId) continue;
      const list = map.get(conversation.derivedFromRunId) ?? [];
      list.push(conversation);
      map.set(conversation.derivedFromRunId, list);
    }
    return map;
  }, [conversations]);

  const submitRename = async (event: FormEvent) => {
    event.preventDefault();
    if (!renameTarget || !renameValue.trim()) return;
    setPending(true);
    try {
      await props.onRename(renameTarget.id, renameValue.trim());
      setRenameTarget(null);
      toast.success("会话已重命名");
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setPending(false);
    }
  };
  const confirmDelete = async () => {
    if (!deleteTarget) return;
    setPending(true);
    try {
      await props.onDelete(deleteTarget.id);
      setDeleteTarget(null);
      toast.success("会话已删除");
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setPending(false);
    }
  };

  return (
    <section className="flex h-full min-h-0 flex-col" aria-label="我的会话">
      <header className="shrink-0 space-y-2 border-b border-border/70 px-3 py-3">
        <div className="flex items-center gap-2">
          <GitBranch className="size-4 text-muted-foreground" />
          <h2 className="min-w-0 flex-1 text-sm font-semibold">我的会话</h2>
          {canEdit && (
            <Button type="button" variant="outline" size="xs" onClick={props.onNew}>
              <Plus />新建会话
            </Button>
          )}
        </div>
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={search}
            onChange={(event) => props.onSearchChange(event.target.value)}
            placeholder="搜索会话"
            aria-label="搜索会话"
            className="h-8 pl-8 text-xs"
          />
        </div>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        {visibleConversations.length === 0 ? (
          <EmptyState
            className="py-12"
            decor="none"
            title={search ? "没有匹配的会话" : "还没有会话"}
            description={search ? "换一个关键词试试" : "新建会话后即可开始创作"}
          />
        ) : (
          <ul className="space-y-1">
            {visibleConversations.map((conversation) => {
              const expanded = expandedConversationId === conversation.id;
              const selected = selectedConversationId === conversation.id;
              return (
                <li key={conversation.id} id={`conversation-${conversation.id}`} className="scroll-mt-3">
                  <div className={cn(
                    "group flex min-w-0 items-center rounded-md hover:bg-muted/60",
                    selected && "bg-primary/10",
                  )}>
                    <button
                      type="button"
                      className="grid size-7 shrink-0 place-items-center text-muted-foreground"
                      aria-label={expanded ? "折叠会话" : "展开会话"}
                      aria-expanded={expanded}
                      onClick={() => props.onToggle(conversation.id)}
                    >
                      {expanded ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
                    </button>
                    <button
                      type="button"
                      className="min-w-0 flex-1 py-2 text-left"
                      onClick={() => props.onSelectConversation(conversation)}
                    >
                      <span className="flex items-center gap-1.5">
                        <span className="min-w-0 flex-1 truncate text-xs font-medium">{conversation.name}</span>
                        <span className="shrink-0 text-[10px] text-muted-foreground">{conversation.runs.length} 次</span>
                      </span>
                      <span className="mt-0.5 block text-[10px] text-muted-foreground">
                        {conversation.derivedFromRunId ? "派生会话 · " : ""}{formatRelativeTime(conversation.updatedAt)}
                      </span>
                    </button>
                    {canEdit && (
                      <DropdownMenu.Root>
                        <DropdownMenu.Trigger asChild>
                          <Button type="button" variant="ghost" size="icon-xs" className="mr-1 shrink-0" aria-label={`会话操作：${conversation.name}`}>
                            <MoreHorizontal />
                          </Button>
                        </DropdownMenu.Trigger>
                        <DropdownMenu.Portal>
                          <DropdownMenu.Content align="end" sideOffset={4} className="z-50 min-w-28 rounded-md border border-border bg-popover p-1 shadow-md">
                            <DropdownMenu.Item
                              className="cursor-pointer rounded-sm px-2 py-1.5 text-xs outline-none focus:bg-accent"
                              onSelect={() => {
                                setRenameValue(conversation.name);
                                setRenameTarget(conversation);
                              }}
                            >重命名</DropdownMenu.Item>
                            <DropdownMenu.Item
                              className="cursor-pointer rounded-sm px-2 py-1.5 text-xs text-destructive outline-none focus:bg-accent"
                              onSelect={() => setDeleteTarget(conversation)}
                            >删除</DropdownMenu.Item>
                          </DropdownMenu.Content>
                        </DropdownMenu.Portal>
                      </DropdownMenu.Root>
                    )}
                  </div>

                  {expanded && (
                    <ul className="mt-0.5 ml-3 space-y-0.5 border-l border-border/70 pl-2">
                      {conversation.runs.length === 0 && (
                        <li className="px-2 py-3 text-[11px] text-muted-foreground">空会话，输入第一个任务开始创作</li>
                      )}
                      {conversation.runs.map((run) => {
                        const derived = derivedByRun.get(run.id) ?? [];
                        const status = runStatusMeta(run.status);
                        const canDerive = canEdit && isTerminalRunStatus(run.status) && Boolean(run.endEntryId);
                        return (
                          <li key={run.id}>
                            <div className={cn(
                              "group/run flex min-w-0 items-start rounded-md border border-transparent",
                              selectedRunId === run.id && "bg-primary/10",
                              derived.length > 0 && "border-l-2 border-l-primary/70 bg-primary/5",
                            )}>
                              <button
                                type="button"
                                className="min-w-0 flex-1 px-2 py-2 text-left"
                                onClick={() => props.onSelectRun(conversation, run)}
                              >
                                <span className="flex items-center gap-1.5">
                                  <Badge variant={status.variant} className="px-1.5 py-0 text-[10px]">{status.label}</Badge>
                                  {derived.length > 0 && <span className="text-[10px] text-primary">已派生 {derived.length}</span>}
                                  <span className="ml-auto shrink-0 text-[10px] text-muted-foreground">{formatRelativeTime(run.createdAt)}</span>
                                </span>
                                <span className="mt-1 line-clamp-2 block text-[11px] leading-relaxed break-words">{run.prompt}</span>
                                <span className="mt-0.5 block truncate text-[10px] text-muted-foreground">{run.model}</span>
                              </button>
                              {canDerive && (
                                <div className="flex shrink-0 items-center py-1.5 pr-1">
                                  <Button
                                    type="button"
                                    variant="ghost"
                                    size="icon-xs"
                                    title="从此开启新会话"
                                    aria-label="从此开启新会话"
                                    disabled={derivingRunId === run.id}
                                    onClick={() => void props.onDerive(run).catch((error) => toast.error(errorMessage(error)))}
                                  ><GitBranch /></Button>
                                  {derived.length > 0 && (
                                    <DropdownMenu.Root>
                                      <DropdownMenu.Trigger asChild>
                                        <Button type="button" variant="ghost" size="icon-xs" title="定位派生会话" aria-label="定位派生会话"><LocateFixed /></Button>
                                      </DropdownMenu.Trigger>
                                      <DropdownMenu.Portal>
                                        <DropdownMenu.Content align="end" sideOffset={4} className="z-50 min-w-44 rounded-md border border-border bg-popover p-1 shadow-md">
                                          <div className="px-2 py-1 text-[10px] text-muted-foreground">派生会话（{derived.length}）</div>
                                          {derived.map((target) => (
                                            <DropdownMenu.Item
                                              key={target.id}
                                              className="cursor-pointer rounded-sm px-2 py-1.5 text-xs outline-none focus:bg-accent"
                                              onSelect={() => props.onLocate(target.id)}
                                            >
                                              <span className="block truncate">{target.name}</span>
                                            </DropdownMenu.Item>
                                          ))}
                                        </DropdownMenu.Content>
                                      </DropdownMenu.Portal>
                                    </DropdownMenu.Root>
                                  )}
                                </div>
                              )}
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <Dialog open={Boolean(renameTarget)} onOpenChange={(open) => { if (!open && !pending) setRenameTarget(null); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader><DialogTitle>重命名会话</DialogTitle></DialogHeader>
          <form onSubmit={submitRename} className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="conversation-name">会话名称</Label>
              <Input id="conversation-name" value={renameValue} onChange={(event) => setRenameValue(event.target.value)} maxLength={80} autoFocus />
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setRenameTarget(null)} disabled={pending}>取消</Button>
              <Button type="submit" disabled={pending || !renameValue.trim()}>{pending ? "保存中…" : "保存"}</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <AlertDialog open={Boolean(deleteTarget)} onOpenChange={(open) => { if (!open && !pending) setDeleteTarget(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>删除会话</AlertDialogTitle>
            <AlertDialogDescription>
              将从列表中移除“{deleteTarget?.name}”及其运行记录。已经派生出的其他会话会独立保留；项目文件不会受影响。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending}>取消</AlertDialogCancel>
            <AlertDialogAction variant="destructive" disabled={pending} onClick={(event) => { event.preventDefault(); void confirmDelete(); }}>
              {pending ? "删除中…" : "删除会话"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
