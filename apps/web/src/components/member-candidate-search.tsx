import { useQuery } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { useEffect, useState } from "react";
import { Input } from "@/components/ui/input";
import { UserAvatar } from "@/components/user-avatar";
import { apiFetch, errorMessage } from "@/lib/api";
import { cn } from "@/lib/utils";

export interface MemberCandidate {
  id: string;
  name: string;
  email: string;
  image: string | null;
}

interface Props {
  projectId: string;
  value: string;
  onValueChange: (value: string) => void;
  onSelect: (candidate: MemberCandidate) => void;
}

/** 成员候选搜索：姓名 / 邮箱片段、防抖、键盘选择；选择后由父组件写入完整邮箱。 */
export function MemberCandidateSearch({ projectId, value, onValueChange, onSelect }: Props) {
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const query = value.trim();
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedQuery(query), 250);
    return () => clearTimeout(timer);
  }, [query]);
  const candidatesQuery = useQuery({
    queryKey: ["member-candidates", projectId, debouncedQuery],
    queryFn: () => apiFetch<{ users: MemberCandidate[] }>(`/api/projects/${projectId}/member-candidates?q=${encodeURIComponent(debouncedQuery)}`),
    enabled: open && debouncedQuery.length > 0,
    staleTime: 10_000,
    // 输入停止后再发请求，避免每个字符都打一次上游
    refetchOnMount: false,
  });
  const candidates = candidatesQuery.data?.users ?? [];
  const waitingForDebounce = query !== debouncedQuery;
  useEffect(() => setActiveIndex(0), [query]);

  const select = (candidate: MemberCandidate) => {
    onSelect(candidate);
    setOpen(false);
  };

  return (
    <div className="relative min-w-40 flex-1">
      <Input
        id="member-email"
        type="text"
        required
        autoComplete="off"
        value={value}
        role="combobox"
        aria-expanded={open}
        aria-controls="member-candidate-list"
        aria-autocomplete="list"
        aria-activedescendant={open && candidates[activeIndex] ? `member-candidate-${candidates[activeIndex]!.id}` : undefined}
        onChange={(event) => {
          onValueChange(event.target.value);
          setOpen(true);
        }}
        onFocus={() => { if (query) setOpen(true); }}
        onBlur={() => setOpen(false)}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            setOpen(false);
            return;
          }
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            if (!open) setOpen(true);
            if (candidates.length > 0) {
              setActiveIndex((current) => (current + (event.key === "ArrowDown" ? 1 : -1) + candidates.length) % candidates.length);
            }
            return;
          }
          if (event.key === "Enter" && open && candidates[activeIndex]) {
            event.preventDefault();
            select(candidates[activeIndex]!);
          }
        }}
        placeholder="搜索姓名或邮箱片段"
        className="w-full"
      />
      {open && query && (
        <div className="absolute top-[calc(100%+6px)] left-0 z-20 max-h-64 w-full overflow-y-auto rounded-xl border border-border/80 bg-popover/95 p-1.5 shadow-(--shadow-overlay) backdrop-blur-xl dark:bg-popover/85">
          {waitingForDebounce || candidatesQuery.isLoading || candidatesQuery.isFetching ? (
            <p className="flex items-center gap-1.5 px-2.5 py-2 text-xs text-muted-foreground"><Loader2 className="size-3.5 animate-spin" />搜索中…</p>
          ) : candidatesQuery.isError ? (
            <p className="px-2.5 py-2 text-xs text-destructive">{errorMessage(candidatesQuery.error)}</p>
          ) : candidates.length === 0 ? (
            <p className="px-2.5 py-2 text-xs text-muted-foreground">没有匹配的注册用户；也可以直接粘贴完整邮箱</p>
          ) : (
            <div id="member-candidate-list" role="listbox" aria-label="成员候选">
              {candidates.map((candidate, index) => (
                <div key={candidate.id}>
                  <button
                    type="button"
                    id={`member-candidate-${candidate.id}`}
                    role="option"
                    aria-selected={index === activeIndex}
                    // 防止点击候选时输入框先失焦而收起列表
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => select(candidate)}
                    onMouseEnter={() => setActiveIndex(index)}
                    className={cn(
                      "flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none",
                      index === activeIndex && "bg-accent",
                    )}
                  >
                    <UserAvatar name={candidate.name} image={candidate.image} size="xs" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium">{candidate.name}</span>
                      <span className="block truncate text-xs text-muted-foreground">{candidate.email}</span>
                    </span>
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
