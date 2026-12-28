import type { DependencyRepository } from "@phalanx/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { apiFetch, errorMessage } from "@/lib/api";

export function ProjectRepositoriesDialog({ projectId, onClose }: { projectId: string; onClose: () => void }) {
  const qc = useQueryClient();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const query = useQuery({
    queryKey: ["project-dependency-repositories", projectId],
    queryFn: () => apiFetch<{ repositories: Array<DependencyRepository & { bound: boolean }> }>(`/api/projects/${projectId}/dependency-repositories`),
  });
  useEffect(() => {
    if (query.data) setSelected(new Set(query.data.repositories.filter((repository) => repository.bound).map((repository) => repository.id)));
  }, [query.data]);
  const save = useMutation({
    mutationFn: () => apiFetch(`/api/projects/${projectId}/dependency-repositories`, { method: "PUT", json: { repositoryIds: [...selected] } }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ["project-dependency-repositories", projectId] }); toast.success("项目依赖仓库已更新"); onClose(); },
    onError: (error) => toast.error(errorMessage(error)),
  });
  const toggle = (id: string, checked: boolean) => setSelected((current) => {
    const next = new Set(current);
    if (checked) next.add(id); else next.delete(id);
    return next;
  });
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader><DialogTitle>项目依赖仓库</DialogTitle><DialogDescription>Agent 只能使用这里绑定的仓库。公开仓库默认 source_only；私有仓库由平台管理员统一维护凭据。</DialogDescription></DialogHeader>
        {query.isError && <p className="text-sm text-destructive">{errorMessage(query.error)}</p>}
        <ul className="space-y-2">
          {(query.data?.repositories ?? []).map((repository) => (
            <li key={repository.id} className="flex items-start gap-3 rounded-lg border border-border/70 p-3">
              <Checkbox checked={selected.has(repository.id)} onCheckedChange={(value) => toggle(repository.id, value === true)} aria-label={`绑定 ${repository.name}`} />
              <div className="min-w-0 flex-1"><div className="flex flex-wrap items-center gap-2"><span className="text-sm font-medium">{repository.name}</span><Badge>{repository.ecosystem}</Badge><Badge variant="outline">{repository.trustMode}</Badge></div><code className="mt-1 block text-xs break-all text-muted-foreground">{repository.baseUrl}</code></div>
            </li>
          ))}
        </ul>
        <DialogFooter><Button type="button" variant="outline" onClick={onClose}>取消</Button><Button type="button" disabled={save.isPending} onClick={() => save.mutate()}>保存绑定</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
