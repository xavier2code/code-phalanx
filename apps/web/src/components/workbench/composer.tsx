import { LIMITS, type ProviderPreset } from "@phalanx/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Loader2, Trash2, TriangleAlert } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import { MaterialUploader } from "@/components/material-uploader";
import { AnimatedDisclosure } from "@/components/ui/animated-disclosure";
import { ReasonTip } from "@/components/reason-tip";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { TextSwap } from "@/components/ui/text-swap";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { apiFetch, errorMessage } from "@/lib/api";
import { materialStatusMeta } from "@/lib/status";
import type { Material, Project } from "@/lib/types";

export interface CreateRunInput {
  prompt: string;
  materialIds?: string[];
  credentialId?: string;
}
interface CredentialOption { id: string; provider: string; defaultModel: string | null; isDefault: boolean }
export interface ComposerPreset { prompt: string; materialIds?: string[]; nonce: number }
interface Props {
  project: Project;
  materials: Material[];
  credentials: CredentialOption[];
  providers: ProviderPreset[];
  active: boolean;
  pending: boolean;
  error: unknown;
  hasConversation?: boolean;
  onStart: (input: CreateRunInput) => Promise<unknown>;
  canEdit?: boolean;
  onOpenPromptLibrary?: () => void;
  preset?: ComposerPreset | null;
  onPromptChange?: (prompt: string) => void;
}

const draftKey = (projectId: string) => `phalanx:project-draft:${projectId}`;
function loadDraft(projectId: string): { prompt: string; materialIds: string[] } {
  try {
    const raw = localStorage.getItem(draftKey(projectId));
    if (!raw) return { prompt: "", materialIds: [] };
    const draft = JSON.parse(raw) as { prompt?: unknown; materialIds?: unknown };
    return {
      prompt: typeof draft.prompt === "string" ? draft.prompt : "",
      materialIds: Array.isArray(draft.materialIds) ? draft.materialIds.filter((id): id is string => typeof id === "string") : [],
    };
  } catch {
    return { prompt: "", materialIds: [] };
  }
}

export function Composer({ project, materials, credentials, providers, active, pending, error, hasConversation = true, onStart, canEdit = true, onOpenPromptLibrary, preset, onPromptChange }: Props) {
  const qc = useQueryClient();
  const [prompt, setPrompt] = useState(() => loadDraft(project.id).prompt);
  const [credentialId, setCredentialId] = useState("");
  const [selected, setSelected] = useState<Set<string>>(() => new Set(loadDraft(project.id).materialIds));
  const [materialsOpen, setMaterialsOpen] = useState(false);
  const [optimizeEnabled, setOptimizeEnabled] = useState(false);
  const [optimizePending, setOptimizePending] = useState(false);
  const [optimizeResult, setOptimizeResult] = useState<{ id: string; optimized: string; remainingToday: number } | null>(null);
  const [optimizeOpen, setOptimizeOpen] = useState(false);
  const [optimizeError, setOptimizeError] = useState<string | null>(null);
  const promptBeforeOptimize = useRef("");
  const archived = project.status === "archived";
  const ready = materials.filter((material) => material.status === "ready");

  useEffect(() => {
    setSelected(new Set());
    setMaterialsOpen(false);
    try {
      const raw = localStorage.getItem(draftKey(project.id));
      if (raw) {
        const draft = JSON.parse(raw) as { prompt?: string; materialIds?: string[] };
        setPrompt(typeof draft.prompt === "string" ? draft.prompt : "");
        if (Array.isArray(draft.materialIds)) setSelected(new Set(draft.materialIds));
      } else setPrompt("");
    } catch { setPrompt(""); }
  }, [project.id]);

  useEffect(() => {
    // 每次变更立即落盘：断点切换会更换组件树，不能依赖延迟定时器或卸载 cleanup。
    try {
      if (!prompt.trim() && selected.size === 0) localStorage.removeItem(draftKey(project.id));
      else localStorage.setItem(draftKey(project.id), JSON.stringify({ prompt, materialIds: [...selected] }));
    } catch { /* 存储不可用不影响生成 */ }
  }, [project.id, prompt, selected]);

  useEffect(() => {
    const valid = new Set(ready.map((material) => material.id));
    setSelected((current) => {
      const next = new Set([...current].filter((id) => valid.has(id)));
      return next.size === current.size && [...next].every((id) => current.has(id)) ? current : next;
    });
  }, [materials]);

  useEffect(() => {
    if (credentialId && credentials.some((credential) => credential.id === credentialId)) return;
    setCredentialId((credentials.find((credential) => credential.isDefault) ?? credentials[0])?.id ?? "");
  }, [credentials, credentialId]);

  // 提示词优化开关：按人，关闭时不显示入口
  useEffect(() => {
    let cancelled = false;
    void apiFetch<{ enabled: boolean }>("/api/settings/prompt-optimize").then((data) => {
      if (!cancelled) setOptimizeEnabled(data.enabled);
    }).catch(() => { /* 获取失败时保持关闭，不影响创作 */ });
    return () => { cancelled = true; };
  }, []);

  const optimizePrompt = async () => {
    const text = prompt.trim();
    if (!text || optimizePending) return;
    setOptimizePending(true);
    setOptimizeError(null);
    promptBeforeOptimize.current = prompt;
    try {
      const result = await apiFetch<{ id: string; optimized: string; remainingToday: number }>("/api/settings/prompt-optimize", {
        method: "POST",
        json: { prompt: text, projectId: project.id },
      });
      setOptimizeResult(result);
      setOptimizeOpen(true);
    } catch (err) {
      setOptimizeError(errorMessage(err));
      toast.error(errorMessage(err));
    } finally {
      setOptimizePending(false);
    }
  };

  useEffect(() => {
    if (!preset) return;
    setPrompt(preset.prompt);
    if (preset.materialIds) setSelected(new Set(preset.materialIds));
    if (preset.materialIds?.length) setMaterialsOpen(true);
  }, [preset]);
  useEffect(() => onPromptChange?.(prompt), [prompt, onPromptChange]);

  const removeMaterial = useMutation({
    mutationFn: (materialId: string) => apiFetch(`/api/projects/${project.id}/materials/${materialId}`, { method: "DELETE", json: {} }),
    onSuccess: (_, materialId) => {
      setSelected((current) => new Set([...current].filter((id) => id !== materialId)));
      void qc.invalidateQueries({ queryKey: ["materials", project.id] });
      void qc.invalidateQueries({ queryKey: ["project", project.id] });
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (archived || active || pending) return;
    try {
      await onStart({
        prompt: prompt.trim(),
        materialIds: selected.size ? [...selected] : undefined,
        credentialId: credentialId || undefined,
      });
      setPrompt("");
      setSelected(new Set());
      localStorage.removeItem(draftKey(project.id));
    } catch { /* 父级 mutation 展示错误并保留草稿 */ }
  };

  if (!canEdit) {
    return (
      <section className="rounded-xl bg-card p-4 shadow-(--shadow-soft)" aria-label="创作区">
        <h2 className="text-sm font-semibold">只读项目</h2>
        <p className="mt-1 text-xs text-muted-foreground">可查看自己的会话、运行和项目预览；如需生成或修改，请联系项目所有者调整权限。</p>
      </section>
    );
  }

  if (!hasConversation) {
    return (
      <section className="rounded-xl bg-card p-4 text-center shadow-(--shadow-soft)" aria-label="创作区">
        <h2 className="text-sm font-semibold">请先新建或选择会话</h2>
        <p className="mt-1 text-xs text-muted-foreground">每个新任务都会归属当前选中的会话</p>
      </section>
    );
  }

  return (
    <section className="overflow-hidden rounded-xl bg-card shadow-(--shadow-soft) transition-[box-shadow] focus-within:ring-[3px] focus-within:ring-ring/40" aria-label="创作区">
      <h2 className="sr-only">创作区</h2>
      <form onSubmit={submit}>
        <Textarea
          required
          maxLength={LIMITS.maxPromptChars}
          rows={3}
          value={prompt}
          onChange={(event) => setPrompt(event.target.value)}
          placeholder="描述要构建的应用或工具…"
          aria-label="生成提示词"
          className="no-scrollbar max-h-40 min-h-20 resize-none rounded-none border-0 px-3 py-3 text-sm shadow-none focus-visible:border-0 focus-visible:shadow-none focus-visible:ring-0 dark:bg-transparent"
        />

        {credentials.length === 0 && (
          <p className="px-3 pb-2 text-xs text-muted-foreground">
            请先到 <Link to="/account?tab=keys" className="text-primary hover:underline">个人中心 → 模型与 Key</Link> 完成配置。
          </p>
        )}

        <div className="flex items-center gap-1.5 px-2 pb-2">
          <Button
            type="button"
            variant="ghost"
            size="xs"
            className="text-muted-foreground"
            onClick={() => setMaterialsOpen((value) => !value)}
            aria-expanded={materialsOpen}
            aria-controls="composer-materials"
          >
            材料
            {ready.length > 0 && <span className="text-xs text-muted-foreground">{ready.length}</span>}
          </Button>
          {selected.size > 0 && <Badge variant="secondary" className="px-2">已选 {selected.size}</Badge>}
          {onOpenPromptLibrary && <Button type="button" variant="ghost" size="xs" className="text-muted-foreground" onClick={onOpenPromptLibrary}>模板</Button>}
          {optimizeEnabled && (
            <ReasonTip reason={!prompt.trim() ? "请先输入提示词" : optimizePending ? "优化中" : "由你的默认模型改写提示词，会产生费用"}>
              <Button type="button" variant="ghost" size="xs" className="text-muted-foreground" disabled={!prompt.trim() || optimizePending} onClick={() => void optimizePrompt()}>
                {optimizePending && <Loader2 className="animate-spin" />}
                <TextSwap stateKey={optimizePending ? "pending" : "idle"}>{optimizePending ? "优化中" : "优化提示词"}</TextSwap>
              </Button>
            </ReasonTip>
          )}

          <div className="ml-auto flex min-w-0 items-center gap-1.5">
            {credentials.length > 0 && (
              <>
                <label htmlFor="run-credential" className="sr-only">本次使用模型</label>
                <Select value={credentialId} onValueChange={setCredentialId}>
                  <SelectTrigger
                    id="run-credential"
                    aria-label="本次使用模型"
                    size="sm"
                    className="w-28 min-w-0 gap-1.5 rounded-md border-0 bg-muted px-2.5 text-xs text-muted-foreground shadow-none hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/40 dark:bg-muted dark:hover:bg-accent sm:w-44 [&_svg]:size-3.5"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {credentials.map((credential) => (
                      <SelectItem key={credential.id} value={credential.id}>
                        {providers.find((provider) => provider.id === credential.provider)?.name ?? credential.provider}
                        {" · "}{credential.defaultModel ?? "选择模型"}{credential.isDefault ? " · 默认" : ""}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </>
            )}
            {archived ? (
              <ReasonTip reason="项目已归档，恢复后才能生成"><Button type="submit" size="sm" rolling disabled>开始生成</Button></ReasonTip>
            ) : active ? (
              <ReasonTip reason="当前已有任务进行中"><Button type="submit" size="sm" rolling disabled><Loader2 className="animate-spin" />进行中</Button></ReasonTip>
            ) : (
              <Button type="submit" size="sm" rolling disabled={pending || credentials.length === 0}>
                {pending && <Loader2 className="animate-spin" />}
                <TextSwap stateKey={pending ? "pending" : "idle"}>{pending ? "提交中" : "开始生成"}</TextSwap>
              </Button>
            )}
          </div>
        </div>

        {Boolean(error) && <p role="alert" className="px-3 pb-2 text-xs break-words text-destructive">{errorMessage(error)}</p>}

        <AnimatedDisclosure open={materialsOpen} id="composer-materials" className="border-t border-border/70 px-3 pb-3">
            <p className="pt-3 text-xs text-muted-foreground">未勾选时使用全部已解析材料；支持 .docx / .md / .pdf。</p>
            {materials.length > 0 && (
              <ul className="no-scrollbar max-h-48 space-y-1 overflow-y-auto py-2">
                {materials.map((material) => {
                  const status = materialStatusMeta(material.status);
                  const dlpCount = material.dlpHits?.reduce((sum, hit) => sum + hit.count, 0) ?? 0;
                  return (
                    <li key={material.id} className="flex items-start gap-2 rounded-lg bg-muted/60 px-2 py-2 hover:bg-muted">
                      <Checkbox
                        id={`material-${material.id}`}
                        checked={selected.has(material.id)}
                        disabled={material.status !== "ready"}
                        onCheckedChange={(checked) => setSelected((current) => {
                          const next = new Set(current);
                          if (checked) next.add(material.id); else next.delete(material.id);
                          return next;
                        })}
                        aria-label={material.filename}
                        className="mt-0.5"
                      />
                      <div className="min-w-0 flex-1">
                        <label htmlFor={`material-${material.id}`} className="block truncate text-xs font-medium">{material.filename}</label>
                        <div className="mt-1 flex flex-wrap items-center gap-1.5">
                          <Badge variant={status.variant}>{status.label}</Badge>
                          {dlpCount > 0 && <ReasonTip reason="原件未改动；提供给模型的内容已脱敏"><Badge variant="warning"><TriangleAlert />已脱敏 {dlpCount} 处</Badge></ReasonTip>}
                        </div>
                      </div>
                      <AlertDialog>
                        <AlertDialogTrigger asChild>
                          <Button type="button" variant="ghost" size="icon-xs" disabled={material.status === "converting" || archived} aria-label={`删除 ${material.filename}`}><Trash2 /></Button>
                        </AlertDialogTrigger>
                        <AlertDialogContent>
                          <AlertDialogHeader><AlertDialogTitle>删除材料</AlertDialogTitle><AlertDialogDescription>确认删除「{material.filename}」？历史清单会标记原件已删除。</AlertDialogDescription></AlertDialogHeader>
                          <AlertDialogFooter><AlertDialogCancel>取消</AlertDialogCancel><AlertDialogAction variant="destructive" onClick={() => removeMaterial.mutate(material.id)}>删除</AlertDialogAction></AlertDialogFooter>
                        </AlertDialogContent>
                      </AlertDialog>
                    </li>
                  );
                })}
              </ul>
            )}
            <MaterialUploader key={project.id} projectId={project.id} disabled={archived} />
        </AnimatedDisclosure>
      </form>

      {/* 提示词优化结果：原文与优化后并排对比，用户决定是否替换；不直接覆盖 */}
      <Dialog open={optimizeOpen} onOpenChange={setOptimizeOpen}>
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>优化后的提示词</DialogTitle>
            <DialogDescription>对比后选择是否替换创作区内容；替换后可继续修改。本次优化使用你的默认模型 Key，会产生费用。</DialogDescription>
          </DialogHeader>
          {optimizeResult && (
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <p className="text-xs font-medium text-muted-foreground">原文</p>
                <div className="rounded-lg bg-muted/60 p-3 text-sm whitespace-pre-wrap max-h-64 overflow-y-auto">{promptBeforeOptimize.current}</div>
              </div>
              <div className="space-y-1.5">
                <p className="text-xs font-medium text-muted-foreground">优化后</p>
                <div className="rounded-lg bg-muted/60 p-3 text-sm whitespace-pre-wrap max-h-64 overflow-y-auto">{optimizeResult.optimized}</div>
              </div>
            </div>
          )}
          {optimizeResult && (
            <p className="text-xs text-muted-foreground">今日还可优化 {optimizeResult.remainingToday} 次</p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setOptimizeOpen(false)}>保留原文</Button>
            <Button type="button" onClick={() => { if (optimizeResult) { setPrompt(optimizeResult.optimized); setOptimizeOpen(false); toast.success("已替换创作区内容"); } }}>替换为优化后</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
