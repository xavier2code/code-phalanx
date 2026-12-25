/** 目标驱动执行：创建目标、查看状态、暂停 / 继续。 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { PendingLabel } from "@/components/ui/text-swap";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { apiFetch, errorMessage } from "@/lib/api";

interface Goal {
  id: string;
  title: string;
  description: string;
  maxRounds: number | null;
  status: string;
  currentRound: number;
  createdAt: string;
  finishedAt: string | null;
  lastError: string | null;
}

interface Props {
  projectId: string;
  conversationId: string | null;
  onClose: () => void;
}

const STATUS_LABELS: Record<string, string> = {
  active: "进行中",
  paused: "已暂停",
  done: "已完成",
  blocked: "已阻塞",
  usage_limited: "用量受限",
  rounds_exhausted: "已达轮数上限",
};

export function GoalsDialog({ projectId, conversationId, onClose }: Props) {
  const qc = useQueryClient();
  const [createOpen, setCreateOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [maxRounds, setMaxRounds] = useState<string>("unlimited");

  const goalsQuery = useQuery({
    queryKey: ["goals", projectId],
    queryFn: () => apiFetch<{ goals: Goal[] }>(`/api/projects/${projectId}/goals`),
  });
  const createGoal = useMutation({
    mutationFn: (input: { title: string; description: string; maxRounds: number | null }) =>
      apiFetch(`/api/projects/${projectId}/goals`, { method: "POST", json: { ...input, conversationId } }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["goals", projectId] });
      setCreateOpen(false);
      setTitle("");
      setDescription("");
      setMaxRounds("unlimited");
      toast.success("目标已创建，将自动推进");
    },
    onError: (err) => toast.error(errorMessage(err)),
  });
  const pauseGoal = useMutation({
    mutationFn: (goalId: string) => apiFetch(`/api/goals/${goalId}/pause`, { method: "POST", json: {} }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["goals", projectId] }),
    onError: (err) => toast.error(errorMessage(err)),
  });
  const resumeGoal = useMutation({
    mutationFn: (goalId: string) => apiFetch(`/api/goals/${goalId}/resume`, { method: "POST", json: {} }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["goals", projectId] }),
    onError: (err) => toast.error(errorMessage(err)),
  });

  const goals = goalsQuery.data?.goals ?? [];
  const activeGoals = goals.filter((g) => g.status === "active");
  const otherGoals = goals.filter((g) => g.status !== "active");

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="sm:max-w-2xl max-h-[90svh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>目标驱动执行</DialogTitle>
          <DialogDescription>
            设置一个目标，Agent 会在同一会话下持续推进，直到完成、阻塞、用量受限或你手动暂停。最大轮数默认不限，但受累计上限保护（50 次运行 / 24 小时）。
          </DialogDescription>
        </DialogHeader>

        {!createOpen && (
          <Button type="button" variant="outline" size="sm" onClick={() => setCreateOpen(true)} disabled={!conversationId}>
            新建目标
          </Button>
        )}

        {createOpen && (
          <form
            className="space-y-3 rounded-lg bg-muted/60 p-4"
            onSubmit={(e) => {
              e.preventDefault();
              if (!title.trim() || !description.trim() || !conversationId) return;
              createGoal.mutate({
                title: title.trim(),
                description: description.trim(),
                maxRounds: maxRounds === "unlimited" ? null : parseInt(maxRounds, 10),
              });
            }}
          >
            <div className="space-y-1.5">
              <Label htmlFor="goal-title">目标名称</Label>
              <Input id="goal-title" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="例如：完善订单管理模块" required />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="goal-description">目标描述</Label>
              <Textarea id="goal-description" value={description} onChange={(e) => setDescription(e.target.value)} placeholder="描述要达成的具体目标…" rows={4} required />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="goal-max-rounds">最大执行轮数</Label>
              <Select value={maxRounds} onValueChange={setMaxRounds}>
                <SelectTrigger id="goal-max-rounds" aria-label="最大执行轮数">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="unlimited">不限（持续推进直到完成 / 阻塞 / 用量受限 / 暂停）</SelectItem>
                  <SelectItem value="1">1 轮</SelectItem>
                  <SelectItem value="3">3 轮</SelectItem>
                  <SelectItem value="5">5 轮</SelectItem>
                  <SelectItem value="10">10 轮</SelectItem>
                  <SelectItem value="20">20 轮</SelectItem>
                  <SelectItem value="50">50 轮</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="flex gap-2">
              <Button type="submit" disabled={createGoal.isPending || !title.trim() || !description.trim()}>
                <PendingLabel pending={createGoal.isPending} idle="创建目标" pendingText="创建中…" />
              </Button>
              <Button type="button" variant="outline" onClick={() => setCreateOpen(false)}>取消</Button>
            </div>
          </form>
        )}

        {activeGoals.length > 0 && (
          <div className="space-y-2">
            <p className="text-xs font-medium text-muted-foreground">进行中</p>
            {activeGoals.map((goal) => (
              <GoalCard key={goal.id} goal={goal} onPause={() => pauseGoal.mutate(goal.id)} onResume={() => resumeGoal.mutate(goal.id)} />
            ))}
          </div>
        )}

        {otherGoals.length > 0 && (
          <div className="space-y-2">
            <p className="text-xs font-medium text-muted-foreground">已结束</p>
            {otherGoals.map((goal) => (
              <GoalCard key={goal.id} goal={goal} onPause={() => pauseGoal.mutate(goal.id)} onResume={() => resumeGoal.mutate(goal.id)} />
            ))}
          </div>
        )}

        {goalsQuery.isLoading && <p className="text-xs text-muted-foreground">加载目标…</p>}
        {goalsQuery.isError && <p className="text-xs text-destructive">{errorMessage(goalsQuery.error)}</p>}
        {goalsQuery.data && goals.length === 0 && !createOpen && (
          <p className="text-xs text-muted-foreground text-center py-4">还没有目标，点击「新建目标」开始</p>
        )}
      </DialogContent>
    </Dialog>
  );
}

function GoalCard({ goal, onPause, onResume }: { goal: Goal; onPause: () => void; onResume: () => void }) {
  const canPause = goal.status === "active";
  const canResume = ["paused", "usage_limited", "rounds_exhausted"].includes(goal.status);
  return (
    <div className="rounded-lg bg-muted/60 p-3 space-y-2">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <p className="font-medium text-sm">{goal.title}</p>
            <Badge variant="outline">{STATUS_LABELS[goal.status] ?? goal.status}</Badge>
          </div>
          <p className="mt-0.5 text-xs text-muted-foreground line-clamp-2">{goal.description}</p>
          <p className="mt-0.5 text-xs text-muted-foreground">
            已推进 {goal.currentRound} 轮{goal.maxRounds !== null ? ` / ${goal.maxRounds} 轮` : "（不限）"}
          </p>
          {goal.lastError && <p className="mt-0.5 text-xs text-destructive">{goal.lastError}</p>}
        </div>
        <div className="flex gap-1 shrink-0">
          {canPause && <Button type="button" variant="ghost" size="xs" onClick={onPause}>暂停</Button>}
          {canResume && <Button type="button" variant="outline" size="xs" onClick={onResume}>继续</Button>}
        </div>
      </div>
    </div>
  );
}
