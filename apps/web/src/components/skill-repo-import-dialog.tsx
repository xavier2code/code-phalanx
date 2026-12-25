import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState, type FormEvent } from "react";
import { normalizeSkillSource } from "@phalanx/shared";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { apiFetch, errorMessage } from "@/lib/api";
import type { SkillImportCandidate, SkillImportJob } from "@/lib/types";

interface SkillRepoImportDialogProps {
  scope: "platform" | "project";
  projectId?: string;
  onClose: () => void;
}

export function SkillRepoImportDialog({ scope, projectId, onClose }: SkillRepoImportDialogProps) {
  const qc = useQueryClient();
  const [sourceUrl, setSourceUrl] = useState("");
  const [discoverId, setDiscoverId] = useState("");
  const [installId, setInstallId] = useState("");
  const [selected, setSelected] = useState("");
  const [sourceError, setSourceError] = useState("");
  const activeId = installId || discoverId;
  const jobQuery = useQuery({
    queryKey: ["skill-import", activeId],
    queryFn: () => apiFetch<{ import: SkillImportJob }>(`/api/skills/imports/${activeId}`),
    enabled: Boolean(activeId),
    refetchInterval: (q) => {
      const status = q.state.data?.import.status;
      return status === "queued" || status === "running" ? 1500 : false;
    },
  });
  const job = jobQuery.data?.import;
  const candidates = discoverId && job?.status === "succeeded" && job.kind === "discover" ? (job.result?.skills ?? []) : [];

  const discover = useMutation({
    mutationFn: (normalized: string) => apiFetch<{ import: SkillImportJob }>("/api/skills/imports/discover", {
      method: "POST", json: { scope, projectId, sourceUrl: normalized },
    }),
    onSuccess: ({ import: created }) => {
      setDiscoverId(created.id);
      setInstallId("");
      setSelected("");
    },
  });
  const install = useMutation({
    mutationFn: (skillName: string) => apiFetch<{ import: SkillImportJob }>("/api/skills/imports", {
      method: "POST", json: { scope, projectId, sourceUrl: normalizeSkillSource(sourceUrl), skillName },
    }),
    onSuccess: ({ import: created }) => setInstallId(created.id),
  });

  const installed = installId && job?.kind === "install" && job.status === "succeeded";
  useEffect(() => {
    if (!installed) return;
    if (scope === "platform") void qc.invalidateQueries({ queryKey: ["platform-skills"] });
    else if (projectId) {
      void qc.invalidateQueries({ queryKey: ["skills", projectId] });
      void qc.invalidateQueries({ queryKey: ["project", projectId] });
    }
  }, [installed, qc, scope, projectId]);

  const submitDiscover = (e: FormEvent) => {
    e.preventDefault();
    const normalized = normalizeSkillSource(sourceUrl);
    if (!normalized) {
      setSourceError("请输入公开 GitHub 仓库地址或 owner/repo，不支持凭据、SSH、本地路径和查询参数");
      return;
    }
    setSourceError("");
    setDiscoverId("");
    setInstallId("");
    setSelected("");
    discover.mutate(normalized);
  };
  const running = job?.status === "queued" || job?.status === "running";

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !running) onClose(); }}>
      <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>从仓库安装技能</DialogTitle>
          <DialogDescription>使用固定版本的 skills CLI 在隔离容器中解析公开仓库。下载后仍会通过平台的结构、大小与 DLP 校验，不会执行仓库脚本。</DialogDescription>
        </DialogHeader>

        <form onSubmit={submitDiscover} className="space-y-2">
          <Label htmlFor="skill-source">GitHub 仓库</Label>
          <div className="flex flex-wrap gap-2">
            <Input id="skill-source" value={sourceUrl} onChange={(e) => setSourceUrl(e.target.value)} placeholder="https://github.com/vercel-labs/skills 或 vercel-labs/skills" className="min-w-56 flex-1" disabled={running} />
            <Button type="submit" disabled={running || discover.isPending || !sourceUrl.trim()}>{running && !installId ? "解析中…" : "解析仓库"}</Button>
          </div>
          <p className="text-xs text-muted-foreground">第一版仅支持公开 GitHub；可在地址后接 /tree/分支/路径，或在下一步选择具体技能。</p>
          {(sourceError || discover.isError) && <p role="alert" className="text-sm text-destructive">{sourceError || errorMessage(discover.error)}</p>}
        </form>

        {running && (
          <div className="space-y-2 rounded-lg bg-muted/60 p-3">
            <p className="text-sm">{installId ? "正在下载、校验并安装技能…" : "正在读取仓库与技能列表…"}</p>
            <Skeleton className="h-3 w-3/4" /><Skeleton className="h-3 w-1/2" />
          </div>
        )}
        {job?.status === "failed" && <p role="alert" className="text-sm break-words text-destructive">{job.error ?? "仓库导入失败"}</p>}

        {candidates.length > 0 && !installed && (
          <section className="space-y-3">
            <div className="flex items-center justify-between gap-2"><h3 className="text-sm font-medium">选择要安装的技能</h3><Badge variant="outline">{candidates.length} 个</Badge></div>
            <ul className="max-h-72 space-y-2 overflow-y-auto">
              {candidates.map((skill: SkillImportCandidate) => (
                <li key={`${skill.path}:${skill.name}`}>
                  <button type="button" onClick={() => setSelected(skill.name)} className={`w-full rounded-lg border p-3 text-left transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none ${selected === skill.name ? "border-primary/60 bg-primary/10" : "border-border/70 hover:bg-accent"}`}>
                    <span className="block font-mono text-sm font-medium">{skill.name}</span>
                    <span className="mt-1 block text-xs text-muted-foreground">{skill.description}</span>
                    <span className="mt-1 block font-mono text-[11px] text-muted-foreground/70">{skill.path}</span>
                  </button>
                </li>
              ))}
            </ul>
            <Button type="button" disabled={!selected || install.isPending || running} onClick={() => install.mutate(selected)}>{install.isPending ? "提交中…" : "安装选中技能"}</Button>
            {install.isError && <p role="alert" className="text-sm text-destructive">{errorMessage(install.error)}</p>}
          </section>
        )}

        {installed && (
          <section className="space-y-3 rounded-lg border border-primary/30 bg-primary/5 p-4">
            <div className="flex items-center gap-2"><h3 className="text-sm font-medium">技能安装完成</h3><Badge variant="success">已生效于下一次生成</Badge></div>
            <p className="font-mono text-sm">{job.result?.name}</p>
            <p className="text-xs text-muted-foreground">{job.result?.description}</p>
            {job.result?.sourceCommit && <p className="font-mono text-[11px] text-muted-foreground">commit {job.result.sourceCommit}</p>}
            <Button type="button" size="sm" onClick={onClose}>完成</Button>
          </section>
        )}
      </DialogContent>
    </Dialog>
  );
}
