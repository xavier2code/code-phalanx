import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState, type FormEvent } from "react";
import { toast } from "sonner";
import {
  BUILTIN_PROMPT_TEMPLATES,
  LIMITS,
  buildGuidedPrompt,
  type PromptWizardInput,
} from "@phalanx/shared";
import { ErrorState } from "@/components/empty-state";
import { ReasonTip } from "@/components/reason-tip";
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
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { apiFetch, errorMessage } from "@/lib/api";
import type { PromptTemplate } from "@/lib/types";
import { cn } from "@/lib/utils";

interface PromptLibraryDialogProps {
  projectId: string;
  currentPrompt: string;
  canEdit: boolean;
  archived: boolean;
  onApply: (prompt: string) => void;
  onClose: () => void;
}

const TEMPLATE_FORM_ID = "prompt-template-form";

function initialWizard(
  templateId = BUILTIN_PROMPT_TEMPLATES[0]!.id,
  keep?: Pick<PromptWizardInput, "sellingPoints" | "mustInclude">,
): PromptWizardInput {
  const t = BUILTIN_PROMPT_TEMPLATES.find((x) => x.id === templateId)!;
  return {
    templateId,
    audience: t.defaultAudience,
    scenario: t.defaultScenario,
    sellingPoints: keep?.sellingPoints ?? "",
    pageStructure: t.defaultSections,
    visualStyle: t.defaultStyle,
    mustInclude: keep?.mustInclude ?? "",
  };
}

export function PromptLibraryDialog({ projectId, currentPrompt, canEdit, archived, onApply, onClose }: PromptLibraryDialogProps) {
  const qc = useQueryClient();
  const [wizard, setWizard] = useState<PromptWizardInput>(() => initialWizard());
  const [selectedTemplateId, setSelectedTemplateId] = useState<string | null>(null);
  const [editing, setEditing] = useState<"new" | string | null>(null);
  const [name, setName] = useState("");
  const [prompt, setPrompt] = useState("");
  const generated = useMemo(() => buildGuidedPrompt(wizard), [wizard]);
  const canManage = canEdit && !archived;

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
    onSuccess: ({ template }) => {
      qc.setQueryData<{ templates: PromptTemplate[] }>(["prompt-templates", projectId], (old) =>
        old ? { templates: [template, ...old.templates.filter((t) => t.id !== template.id)] } : old,
      );
      setEditing(null);
      setSelectedTemplateId(template.id);
      void qc.invalidateQueries({ queryKey: ["prompt-templates", projectId] });
      toast.success("模板已保存");
    },
    onError: (err) => toast.error(errorMessage(err)),
  });
  const remove = useMutation({
    mutationFn: (id: string) => apiFetch(`/api/projects/${projectId}/prompt-templates/${id}`, { method: "DELETE" }),
    onSuccess: (_data, id) => {
      setSelectedTemplateId((current) => (current === id ? null : current));
      setEditing((current) => (current === id ? null : current));
      void qc.invalidateQueries({ queryKey: ["prompt-templates", projectId] });
      toast.success("模板已删除");
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  const custom = templates.data?.templates ?? [];
  const activeTemplate = selectedTemplateId ? custom.find((t) => t.id === selectedTemplateId) ?? null : null;
  const mode: "wizard" | "template" | "edit" = editing !== null ? "edit" : activeTemplate ? "template" : "wizard";
  const overLimit = generated.length > LIMITS.maxPromptChars;

  const chooseTaskType = (id: string) => {
    setWizard((old) => initialWizard(id, { sellingPoints: old.sellingPoints, mustInclude: old.mustInclude }));
    setEditing(null);
    setSelectedTemplateId(null);
  };
  const selectTemplate = (id: string) => {
    setSelectedTemplateId(id);
    setEditing(null);
  };
  const startNewTemplate = (source: string) => {
    setEditing("new");
    setSelectedTemplateId(null);
    setName("");
    setPrompt(source);
  };
  const startEdit = (template: PromptTemplate) => {
    setEditing(template.id);
    setSelectedTemplateId(template.id);
    setName(template.name);
    setPrompt(template.prompt);
  };
  const cancelEdit = () => {
    setEditing(null);
    setName("");
    setPrompt("");
  };
  const apply = (value: string) => {
    onApply(value);
    onClose();
    toast.success("已填入创作区，可继续修改");
  };
  const submitTemplate = (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !prompt.trim() || save.isPending) return;
    save.mutate();
  };
  const set = <K extends keyof PromptWizardInput>(key: K, value: PromptWizardInput[K]) =>
    setWizard((old) => ({ ...old, [key]: value }));

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="flex max-h-[90svh] flex-col gap-0 overflow-hidden p-0 sm:h-[min(90svh,48rem)] sm:max-w-4xl">
        <DialogHeader className="shrink-0 px-6 pt-6 pr-10 pb-4">
          <DialogTitle>生成向导</DialogTitle>
          <DialogDescription>用结构化信息生成提示词，或从项目模板快速开始。填入创作区后仍可自由修改，不会直接发起生成。</DialogDescription>
        </DialogHeader>

        <div className="grid min-h-0 flex-1 gap-4 overflow-hidden px-6 max-sm:flex max-sm:flex-col max-sm:overflow-y-auto sm:grid-cols-[16rem_minmax(0,1fr)]">
          <aside className="flex min-h-0 flex-col gap-4 max-sm:shrink-0 sm:overflow-y-auto sm:pr-1" aria-label="起点">
            <section className="space-y-2">
              <h3 className="text-sm font-medium">任务类型</h3>
              <div className="space-y-1.5">
                {BUILTIN_PROMPT_TEMPLATES.map((t) => {
                  const selected = mode === "wizard" && wizard.templateId === t.id;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => chooseTaskType(t.id)}
                      className={cn(
                        "block w-full rounded-lg border px-3 py-2 text-left transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none",
                        selected ? "border-primary/60 bg-primary/10" : "border-border/70 hover:bg-accent",
                      )}
                    >
                      <span className="block text-xs font-medium">{t.name}</span>
                      <span className="mt-0.5 block text-[11px] leading-snug text-muted-foreground">{t.description}</span>
                    </button>
                  );
                })}
              </div>
            </section>

            <section className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-medium">项目模板</h3>
                {templates.data && <span className="text-xs tabular-nums text-muted-foreground">{custom.length}</span>}
              </div>
              {templates.isLoading && <Skeleton className="h-16 w-full rounded-lg" />}
              {templates.isError && <ErrorState className="py-4" message={errorMessage(templates.error)} onRetry={() => void templates.refetch()} />}
              {templates.data && custom.length === 0 && (
                <div className="rounded-lg border border-dashed border-border/70 px-3 py-4 text-center">
                  <p className="text-xs text-muted-foreground">还没有项目模板</p>
                  <p className="mt-1 text-[11px] leading-snug text-muted-foreground">把常用提示词保存成模板，团队可以复用</p>
                </div>
              )}
              {custom.length > 0 && (
                <ul className="space-y-1">
                  {custom.map((t) => {
                    const selected = selectedTemplateId === t.id;
                    return (
                      <li key={t.id}>
                        <button
                          type="button"
                          aria-pressed={selected}
                          onClick={() => selectTemplate(t.id)}
                          className={cn(
                            "w-full rounded-lg border px-2.5 py-2 text-left transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none",
                            selected ? "border-primary/60 bg-primary/10" : "border-border/70 hover:bg-accent",
                          )}
                        >
                          <span className="block truncate text-xs font-medium">{t.name}</span>
                          <span className="mt-0.5 line-clamp-2 whitespace-pre-wrap break-words text-[11px] leading-snug text-muted-foreground">{t.prompt}</span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
              {canManage && (
                <ReasonTip reason={currentPrompt.trim() ? null : "创作区还没有提示词，先写一段再保存为模板"}>
                  <Button type="button" variant="outline" size="sm" disabled={!currentPrompt.trim()} onClick={() => startNewTemplate(currentPrompt)}>保存当前提示词</Button>
                </ReasonTip>
              )}
            </section>
          </aside>

          <div className="flex min-h-0 min-w-0 flex-col gap-3 max-sm:shrink-0">
            {mode === "wizard" && (
              <>
                <div className="min-h-0 flex-1 space-y-3 overflow-y-auto pr-1 max-sm:flex-none max-sm:overflow-visible max-sm:pr-0">
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div className="space-y-1.5">
                      <Label htmlFor="wizard-audience">目标受众</Label>
                      <Input id="wizard-audience" value={wizard.audience} onChange={(e) => set("audience", e.target.value)} />
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="wizard-scenario">使用场景</Label>
                      <Input id="wizard-scenario" value={wizard.scenario} onChange={(e) => set("scenario", e.target.value)} />
                    </div>
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="wizard-points">核心需求与功能（每行一条）</Label>
                    <Textarea
                      id="wizard-points"
                      rows={3}
                      value={wizard.sellingPoints}
                      onChange={(e) => set("sellingPoints", e.target.value)}
                      placeholder={"例如：\n支持按门店筛选销售数据\n管理员可以审批采购申请\n异常操作需要明确反馈"}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="wizard-sections">页面结构（每行一个部分）</Label>
                    <Textarea id="wizard-sections" rows={4} value={wizard.pageStructure} onChange={(e) => set("pageStructure", e.target.value)} />
                  </div>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div className="space-y-1.5">
                      <Label htmlFor="wizard-style">视觉风格</Label>
                      <Input id="wizard-style" value={wizard.visualStyle} onChange={(e) => set("visualStyle", e.target.value)} />
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="wizard-extra">必须包含或遵守（可选）</Label>
                      <Textarea id="wizard-extra" rows={2} value={wizard.mustInclude} onChange={(e) => set("mustInclude", e.target.value)} placeholder="每行一条，如：保留品牌主色" />
                    </div>
                  </div>
                </div>
                <div className="shrink-0 space-y-1.5 rounded-lg border border-border/70 bg-muted/30 p-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-medium">实时预览</span>
                    <span className="text-xs text-muted-foreground">由当前表单实时生成</span>
                  </div>
                  <Textarea
                    readOnly
                    value={generated}
                    aria-label="提示词预览"
                    className="no-scrollbar h-36 resize-none overflow-y-auto bg-background text-xs leading-relaxed field-sizing-fixed"
                  />
                </div>
              </>
            )}

            {mode === "template" && activeTemplate && (
              <>
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="truncate text-sm font-medium">{activeTemplate.name}</h3>
                      <Badge variant="outline">项目共享</Badge>
                    </div>
                    <p className="text-xs text-muted-foreground">项目模板 · 填入创作区后仍可自由修改</p>
                  </div>
                  {canManage && (
                    <div className="flex shrink-0 items-center gap-1.5">
                      <Button type="button" variant="outline" size="xs" onClick={() => startEdit(activeTemplate)}>编辑</Button>
                      <AlertDialog>
                        <AlertDialogTrigger asChild>
                          <Button type="button" variant="ghost" size="xs" className="text-muted-foreground hover:bg-destructive/10 hover:text-destructive">删除</Button>
                        </AlertDialogTrigger>
                        <AlertDialogContent>
                          <AlertDialogHeader>
                            <AlertDialogTitle>删除模板</AlertDialogTitle>
                            <AlertDialogDescription>删除「{activeTemplate.name}」后，项目成员将不能再使用它。已填入创作区的内容不受影响。</AlertDialogDescription>
                          </AlertDialogHeader>
                          <AlertDialogFooter>
                            <AlertDialogCancel>取消</AlertDialogCancel>
                            <AlertDialogAction variant="destructive" onClick={() => remove.mutate(activeTemplate.id)}>删除模板</AlertDialogAction>
                          </AlertDialogFooter>
                        </AlertDialogContent>
                      </AlertDialog>
                    </div>
                  )}
                </div>
                <Textarea
                  readOnly
                  value={activeTemplate.prompt}
                  aria-label="模板提示词"
                  className="no-scrollbar h-56 min-h-0 resize-none overflow-y-auto bg-muted/30 text-xs leading-relaxed field-sizing-fixed sm:h-auto sm:flex-1"
                />
              </>
            )}

            {mode === "edit" && (
              <>
                <h3 className="shrink-0 text-sm font-medium">{editing === "new" ? "保存为项目模板" : "编辑模板"}</h3>
                <form id={TEMPLATE_FORM_ID} onSubmit={submitTemplate} className="flex min-h-0 flex-1 flex-col gap-3 max-sm:flex-none">
                  <div className="space-y-1.5">
                    <Label htmlFor="prompt-template-name">模板名称</Label>
                    <Input
                      id="prompt-template-name"
                      autoFocus
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      maxLength={LIMITS.maxNameChars}
                      placeholder="例如：客户回访看板"
                      required
                    />
                  </div>
                  <div className="flex min-h-0 flex-1 flex-col gap-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <Label htmlFor="prompt-template-prompt">模板提示词</Label>
                      <span className="text-xs tabular-nums text-muted-foreground">{prompt.length} / {LIMITS.maxPromptChars}</span>
                    </div>
                    <Textarea
                      id="prompt-template-prompt"
                      value={prompt}
                      onChange={(e) => setPrompt(e.target.value)}
                      maxLength={LIMITS.maxPromptChars}
                      required
                      className="no-scrollbar h-64 min-h-0 resize-none overflow-y-auto text-xs leading-relaxed field-sizing-fixed sm:h-auto sm:flex-1"
                    />
                  </div>
                </form>
              </>
            )}
          </div>
        </div>

        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-border/70 px-6 py-4">
          {mode === "edit" ? (
            <>
              <p className="text-xs text-muted-foreground">{editing === "new" ? "保存后项目成员都可以在「项目模板」里使用" : "保存后团队下一次使用该模板会拿到新内容"}</p>
              <div className="flex items-center gap-2">
                <Button type="button" variant="outline" onClick={cancelEdit} disabled={save.isPending}>取消</Button>
                <Button type="submit" form={TEMPLATE_FORM_ID} disabled={save.isPending || !name.trim() || !prompt.trim()}>
                  {save.isPending ? "保存中…" : "保存模板"}
                </Button>
              </div>
            </>
          ) : mode === "template" && activeTemplate ? (
            <>
              <span className="text-xs tabular-nums text-muted-foreground">{activeTemplate.prompt.length} / {LIMITS.maxPromptChars}</span>
              <Button type="button" onClick={() => apply(activeTemplate.prompt)}>使用模板</Button>
            </>
          ) : (
            <>
              <span className={cn("text-xs tabular-nums", overLimit ? "text-destructive" : "text-muted-foreground")}>{generated.length} / {LIMITS.maxPromptChars}</span>
              <div className="flex items-center gap-2">
                {canManage && (
                  <ReasonTip reason={overLimit ? "提示词超过字数上限，请精简后再保存" : null}>
                    <Button type="button" variant="outline" disabled={overLimit} onClick={() => startNewTemplate(generated)}>另存为项目模板</Button>
                  </ReasonTip>
                )}
                <ReasonTip reason={overLimit ? "提示词超过字数上限，请精简内容" : null}>
                  <Button type="button" disabled={overLimit} onClick={() => apply(generated)}>填入创作区</Button>
                </ReasonTip>
              </div>
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
