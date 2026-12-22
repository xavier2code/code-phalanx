import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState, type FormEvent } from "react";
import { toast } from "sonner";
import {
  BUILTIN_PROMPT_TEMPLATES,
  LIMITS,
  buildGuidedPrompt,
  type PromptWizardInput,
} from "@phalanx/shared";
import { EmptyState, ErrorState } from "@/components/empty-state";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { apiFetch, errorMessage } from "@/lib/api";
import type { PromptTemplate } from "@/lib/types";

interface PromptLibraryDialogProps {
  projectId: string;
  currentPrompt: string;
  canEdit: boolean;
  archived: boolean;
  onApply: (prompt: string) => void;
  onClose: () => void;
}

function initialWizard(templateId = BUILTIN_PROMPT_TEMPLATES[0]!.id): PromptWizardInput {
  const t = BUILTIN_PROMPT_TEMPLATES.find((x) => x.id === templateId)!;
  return {
    templateId,
    audience: t.defaultAudience,
    scenario: t.defaultScenario,
    sellingPoints: "",
    pageStructure: t.defaultSections,
    visualStyle: t.defaultStyle,
    mustInclude: "",
  };
}

export function PromptLibraryDialog({ projectId, currentPrompt, canEdit, archived, onApply, onClose }: PromptLibraryDialogProps) {
  const qc = useQueryClient();
  const [tab, setTab] = useState<"wizard" | "library">("wizard");
  const [wizard, setWizard] = useState<PromptWizardInput>(() => initialWizard());
  const [editing, setEditing] = useState<"new" | string | null>(null);
  const [name, setName] = useState("");
  const [prompt, setPrompt] = useState("");
  const generated = useMemo(() => buildGuidedPrompt(wizard), [wizard]);

  const templates = useQuery({
    queryKey: ["prompt-templates", projectId],
    queryFn: () => apiFetch<{ templates: PromptTemplate[] }>(`/api/projects/${projectId}/prompt-templates`),
  });
  const save = useMutation({
    mutationFn: () => apiFetch<{ template: PromptTemplate }>(
      editing && editing !== "new"
        ? `/api/projects/${projectId}/prompt-templates/${editing}`
        : `/api/projects/${projectId}/prompt-templates`,
      { method: editing && editing !== "new" ? "PATCH" : "POST", json: { name: name.trim(), prompt: prompt.trim() } },
    ),
    onSuccess: () => {
      setEditing(null);
      void qc.invalidateQueries({ queryKey: ["prompt-templates", projectId] });
      toast.success("模板已保存");
    },
    onError: (err) => toast.error(errorMessage(err)),
  });
  const remove = useMutation({
    mutationFn: (id: string) => apiFetch(`/api/projects/${projectId}/prompt-templates/${id}`, { method: "DELETE" }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["prompt-templates", projectId] });
      toast.success("模板已删除");
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  const chooseTemplate = (id: string) => {
    setWizard(initialWizard(id));
    setTab("wizard");
  };
  const apply = (value: string) => {
    onApply(value);
    onClose();
    toast.success("已填入创作区，可继续修改");
  };
  const startEdit = (template?: PromptTemplate) => {
    setEditing(template?.id ?? "new");
    setName(template?.name ?? "");
    setPrompt(template?.prompt ?? currentPrompt);
  };
  const submitTemplate = (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !prompt.trim() || save.isPending) return;
    save.mutate();
  };
  const custom = templates.data?.templates ?? [];
  const set = <K extends keyof PromptWizardInput>(key: K, value: PromptWizardInput[K]) =>
    setWizard((old) => ({ ...old, [key]: value }));

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="max-h-[92svh] overflow-y-auto sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>模板与生成向导</DialogTitle>
          <DialogDescription>用结构化信息生成提示词，或复用项目里保存的模板。填入后仍可自由修改，不会直接发起生成。</DialogDescription>
        </DialogHeader>

        <div className="inline-flex items-center gap-1 rounded-lg bg-muted p-1" role="group" aria-label="提示词工具">
          <Button type="button" size="sm" variant={tab === "wizard" ? "secondary" : "ghost"} onClick={() => setTab("wizard")}>生成向导</Button>
          <Button type="button" size="sm" variant={tab === "library" ? "secondary" : "ghost"} onClick={() => setTab("library")}>模板库（{custom.length}）</Button>
        </div>

        {tab === "wizard" ? (
          <div className="space-y-4">
            <div className="space-y-1.5">
              <Label>演示类型</Label>
              <Select value={wizard.templateId} onValueChange={chooseTemplate}>
                <SelectTrigger aria-label="演示类型"><SelectValue /></SelectTrigger>
                <SelectContent>{BUILTIN_PROMPT_TEMPLATES.map((t) => <SelectItem key={t.id} value={t.id}>{t.name}</SelectItem>)}</SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">{BUILTIN_PROMPT_TEMPLATES.find((t) => t.id === wizard.templateId)?.description}</p>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5"><Label htmlFor="wizard-audience">目标受众</Label><Input id="wizard-audience" value={wizard.audience} onChange={(e) => set("audience", e.target.value)} /></div>
              <div className="space-y-1.5"><Label htmlFor="wizard-scenario">使用场景</Label><Input id="wizard-scenario" value={wizard.scenario} onChange={(e) => set("scenario", e.target.value)} /></div>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="wizard-points">核心信息与卖点（每行一条）</Label>
              <Textarea id="wizard-points" rows={3} value={wizard.sellingPoints} onChange={(e) => set("sellingPoints", e.target.value)} placeholder="例如：\n门店盘点时间减少 60%\n无需改造现有收银系统\n支持总部统一查看库存" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="wizard-sections">页面结构（每行一个部分）</Label>
              <Textarea id="wizard-sections" rows={4} value={wizard.pageStructure} onChange={(e) => set("pageStructure", e.target.value)} />
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5"><Label htmlFor="wizard-style">视觉风格</Label><Input id="wizard-style" value={wizard.visualStyle} onChange={(e) => set("visualStyle", e.target.value)} /></div>
              <div className="space-y-1.5"><Label htmlFor="wizard-extra">必须包含或遵守（可选）</Label><Textarea id="wizard-extra" rows={2} value={wizard.mustInclude} onChange={(e) => set("mustInclude", e.target.value)} placeholder="每行一条，如：保留品牌主色" /></div>
            </div>
            <div className="space-y-2 rounded-lg border border-border/70 bg-muted/30 p-3">
              <div className="flex items-center justify-between gap-2"><span className="text-sm font-medium">提示词预览</span><span className="text-xs tabular-nums text-muted-foreground">{generated.length} / {LIMITS.maxPromptChars}</span></div>
              <Textarea readOnly value={generated} rows={8} className="bg-background text-xs" />
              <Button type="button" onClick={() => apply(generated)} disabled={generated.length > LIMITS.maxPromptChars}>填入创作区</Button>
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            <section className="space-y-2">
              <h3 className="text-sm font-medium">内置向导</h3>
              <div className="grid gap-2 sm:grid-cols-2">
                {BUILTIN_PROMPT_TEMPLATES.map((t) => (
                  <button key={t.id} type="button" onClick={() => chooseTemplate(t.id)} className="rounded-lg border border-border/70 p-3 text-left transition-colors hover:bg-accent">
                    <span className="block text-sm font-medium">{t.name}</span><span className="mt-1 block text-xs text-muted-foreground">{t.description}</span>
                  </button>
                ))}
              </div>
            </section>

            {canEdit && !archived && (
              <section className="space-y-3 rounded-lg border border-border/70 p-3">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-sm font-medium">{editing && editing !== "new" ? "编辑模板" : editing === "new" ? "保存为项目模板" : "保存常用提示词"}</h3>
                  {!editing && <Button type="button" variant="outline" size="xs" disabled={!currentPrompt.trim()} onClick={() => startEdit()}>保存当前提示词</Button>}
                </div>
                {editing && (
                  <form onSubmit={submitTemplate} className="space-y-2">
                    <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={LIMITS.maxNameChars} placeholder="模板名称" aria-label="模板名称" required />
                    <Textarea value={prompt} onChange={(e) => setPrompt(e.target.value)} maxLength={LIMITS.maxPromptChars} rows={5} aria-label="模板提示词" required />
                    <div className="flex gap-2"><Button type="submit" size="sm" disabled={save.isPending || !name.trim() || !prompt.trim()}>{save.isPending ? "保存中…" : "保存模板"}</Button><Button type="button" size="sm" variant="ghost" onClick={() => setEditing(null)}>取消</Button></div>
                  </form>
                )}
              </section>
            )}

            <section className="space-y-2">
              <h3 className="text-sm font-medium">项目模板</h3>
              {templates.isLoading && <Skeleton className="h-28 w-full" />}
              {templates.isError && <ErrorState message={errorMessage(templates.error)} onRetry={() => void templates.refetch()} />}
              {templates.data && custom.length === 0 && <EmptyState className="py-8" title="还没有项目模板" description="写好一段提示词后，可以保存给整个项目团队复用" />}
              <ul className="space-y-2">
                {custom.map((t) => (
                  <li key={t.id} className="space-y-2 rounded-lg border border-border/70 p-3">
                    <div className="flex items-center gap-2"><span className="text-sm font-medium">{t.name}</span><Badge variant="outline">项目共享</Badge></div>
                    <p className="line-clamp-3 whitespace-pre-wrap text-xs text-muted-foreground">{t.prompt}</p>
                    <div className="flex flex-wrap gap-1.5">
                      <Button type="button" size="xs" onClick={() => apply(t.prompt)}>使用模板</Button>
                      {canEdit && !archived && <Button type="button" size="xs" variant="outline" onClick={() => startEdit(t)}>编辑</Button>}
                      {canEdit && !archived && (
                        <AlertDialog>
                          <AlertDialogTrigger asChild><Button type="button" size="xs" variant="ghost" className="text-destructive hover:bg-destructive/10 hover:text-destructive">删除</Button></AlertDialogTrigger>
                          <AlertDialogContent><AlertDialogHeader><AlertDialogTitle>删除模板</AlertDialogTitle><AlertDialogDescription>删除「{t.name}」后，项目成员将不能再使用它。已填入创作区的内容不受影响。</AlertDialogDescription></AlertDialogHeader><AlertDialogFooter><AlertDialogCancel>取消</AlertDialogCancel><AlertDialogAction variant="destructive" onClick={() => remove.mutate(t.id)}>删除模板</AlertDialogAction></AlertDialogFooter></AlertDialogContent>
                        </AlertDialog>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
