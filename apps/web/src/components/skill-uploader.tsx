import { useQueryClient } from "@tanstack/react-query";
import { LIMITS, SKILL_MANIFEST_FILENAME, normalizeSkillBundle } from "@phalanx/shared";
import { CircleCheck, CircleX, Loader2, X } from "lucide-react";
import { useEffect, useRef, useState, type DragEvent } from "react";
import { Button } from "@/components/ui/button";
import {
  apiUpload,
  apiUploadBundle,
  errorMessage,
  type UploadBundleEntry,
} from "@/lib/api";
import { cn } from "@/lib/utils";

interface UploadItem {
  id: string;
  name: string;
  status: "queued" | "uploading" | "done" | "error";
  progress: number;
  error?: string;
  retryable?: boolean;
}

type UploadPayload =
  | { kind: "single"; file: File }
  | { kind: "bundle"; entries: UploadBundleEntry[] };

interface SkillUploaderProps {
  projectId: string;
  /** 缺省为项目技能；平台技能传 /api/platform/skills 与独立 queryKey */
  endpoint?: string;
  listQueryKey?: readonly unknown[];
  maxSkills?: number;
  scopeLabel?: string;
  /** 项目已归档或权限不足时为只读，不显示上传区 */
  disabled?: boolean;
  disabledReason?: string;
  /** 独立弹窗里使用时去掉顶部的分隔线与留白（默认当作列表下方的附属区块） */
  flush?: boolean;
  /** 是否提供「选择技能文件夹」按钮（默认提供）；平台技能弹窗只留单个上传区 */
  allowFolder?: boolean;
}

const DONE_LINGER_MS = 1800;

function formatLimit(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${Math.round(bytes / (1024 * 1024))}MB`;
  return `${Math.round(bytes / 1024)}KB`;
}

function newItemId(): string {
  return `sk_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

function validateSingleFile(file: File): string | undefined {
  const lower = file.name.toLowerCase();
  if (lower.endsWith(".md")) {
    if (file.size === 0) return "文件内容为空";
    if (file.size > LIMITS.maxSkillBytes) return `SKILL.md 不能超过 ${formatLimit(LIMITS.maxSkillBytes)}`;
    return undefined;
  }
  if (lower.endsWith(".zip")) {
    if (file.size === 0) return "压缩包内容为空";
    if (file.size > LIMITS.maxSkillArchiveBytes) {
      return `压缩包不能超过 ${formatLimit(LIMITS.maxSkillArchiveBytes)}`;
    }
    return undefined;
  }
  return "只支持 .md（单个 SKILL.md）或 .zip（技能包）";
}

/** 文件夹上传前的即时校验：路径 / 根 SKILL.md / 数量 / 大小；通过后按规范化路径顺序发给服务端 */
function validateFolder(
  raw: Array<{ file: File; path: string }>,
): { payload: UploadPayload; error?: never } | { payload?: never; error: string } {
  const normalized = normalizeSkillBundle(raw.map((e) => ({ path: e.path, data: e.file })));
  if (!normalized.ok) return { error: normalized.error };
  const files = normalized.files;
  if (files.length > LIMITS.maxSkillFiles) {
    return { error: `技能文件夹最多 ${LIMITS.maxSkillFiles} 个文件（含 SKILL.md）` };
  }
  let total = 0;
  for (const entry of files) {
    total += entry.data.size;
    if (entry.path === SKILL_MANIFEST_FILENAME) {
      if (entry.data.size === 0) return { error: "SKILL.md 内容为空" };
      if (entry.data.size > LIMITS.maxSkillBytes) {
        return { error: `SKILL.md 不能超过 ${formatLimit(LIMITS.maxSkillBytes)}` };
      }
      continue;
    }
    if (entry.data.size === 0) return { error: `文件「${entry.path}」内容为空` };
    if (entry.data.size > LIMITS.maxSkillFileBytes) {
      return {
        error: `文件「${entry.path}」超过 ${formatLimit(LIMITS.maxSkillFileBytes)} 限制`,
      };
    }
  }
  if (total > LIMITS.maxSkillBundleBytes) {
    return { error: `技能文件夹总大小不能超过 ${formatLimit(LIMITS.maxSkillBundleBytes)}` };
  }
  return {
    payload: {
      kind: "bundle",
      entries: files.map((f) => ({ file: f.data, path: f.path })),
    },
  };
}

/** 技能上传区：支持 .md / .zip / 整个文件夹，排队上传并显示进度；失败可重试或移除。 */
export function SkillUploader({ projectId, endpoint, listQueryKey, maxSkills = LIMITS.maxSkillsPerProject, scopeLabel = "项目", disabled = false, disabledReason = "项目已归档，恢复后才能上传技能", flush = false, allowFolder = true }: SkillUploaderProps) {
  const uploadEndpoint = endpoint ?? `/api/projects/${projectId}/skills`;
  const skillsQueryKey = listQueryKey ?? ["skills", projectId];
  const qc = useQueryClient();
  const [items, setItems] = useState<UploadItem[]>([]);
  const [dragOver, setDragOver] = useState(false);
  const itemsRef = useRef<UploadItem[]>([]);
  const payloadsRef = useRef(new Map<string, UploadPayload>());
  const timersRef = useRef<Set<number>>(new Set());
  const processingRef = useRef(false);
  const folderInputRef = useRef<HTMLInputElement | null>(null);

  const commit = (next: UploadItem[]) => {
    itemsRef.current = next;
    setItems(next);
  };

  const patchItem = (id: string, patch: Partial<UploadItem>) => {
    commit(itemsRef.current.map((it) => (it.id === id ? { ...it, ...patch } : it)));
  };

  useEffect(() => {
    const timers = timersRef.current;
    return () => {
      for (const t of timers) window.clearTimeout(t);
      timers.clear();
    };
  }, []);

  // 切换到另一个项目时清空队列展示；旧项目在途的上传仍会按闭包里的 projectId 完成并刷新旧项目缓存
  useEffect(() => {
    payloadsRef.current.clear();
    itemsRef.current = [];
    setItems([]);
    setDragOver(false);
    for (const t of timersRef.current) window.clearTimeout(t);
    timersRef.current.clear();
  }, [projectId]);

  const processQueue = async () => {
    if (processingRef.current) return;
    processingRef.current = true;
    try {
      for (;;) {
        const next = itemsRef.current.find((it) => it.status === "queued");
        if (!next) break;
        const payload = payloadsRef.current.get(next.id);
        if (!payload) {
          patchItem(next.id, { status: "error", error: "文件已失效，请重新选择", retryable: false });
          continue;
        }
        patchItem(next.id, { status: "uploading", progress: 0 });
        try {
          const onProgress = (progress: number) => patchItem(next.id, { progress });
          if (payload.kind === "single") {
            await apiUpload<{ skill: unknown }>(uploadEndpoint, payload.file, {
              onProgress,
            });
          } else {
            await apiUploadBundle<{ skill: unknown }>(uploadEndpoint, payload.entries, {
              onProgress,
            });
          }
          payloadsRef.current.delete(next.id);
          patchItem(next.id, { status: "done", progress: 100 });
          void qc.invalidateQueries({ queryKey: skillsQueryKey });
          if (!endpoint) void qc.invalidateQueries({ queryKey: ["project", projectId] });
          const timer = window.setTimeout(() => {
            timersRef.current.delete(timer);
            commit(itemsRef.current.filter((it) => it.id !== next.id));
          }, DONE_LINGER_MS);
          timersRef.current.add(timer);
        } catch (err) {
          patchItem(next.id, { status: "error", error: errorMessage(err), retryable: true });
        }
      }
    } finally {
      processingRef.current = false;
      if (itemsRef.current.some((it) => it.status === "queued")) void processQueue();
    }
  };

  const enqueueFiles = (fileList: FileList | File[]) => {
    const files = Array.from(fileList);
    if (files.length === 0) return;
    const next: UploadItem[] = files.map((f) => {
      const id = newItemId();
      const error = validateSingleFile(f);
      if (!error) payloadsRef.current.set(id, { kind: "single", file: f });
      return {
        id,
        name: f.name,
        status: error ? "error" : "queued",
        progress: 0,
        error,
        retryable: !error,
      };
    });
    commit([...itemsRef.current, ...next]);
    void processQueue();
  };

  const enqueueFolder = (fileList: FileList | File[]) => {
    const raw = Array.from(fileList)
      .map((file) => ({ file, path: file.webkitRelativePath || file.name }))
      .filter((e) => e.path.length > 0);
    if (raw.length === 0) return;
    const folderLabel = `${raw[0]!.path.split("/")[0] || raw[0]!.file.name}/`;
    const id = newItemId();
    const checked = validateFolder(raw);
    if (!checked.payload) {
      commit([
        ...itemsRef.current,
        {
          id,
          name: folderLabel,
          status: "error",
          progress: 0,
          error: checked.error,
          retryable: false,
        },
      ]);
      return;
    }
    payloadsRef.current.set(id, checked.payload);
    commit([
      ...itemsRef.current,
      { id, name: folderLabel, status: "queued", progress: 0, retryable: true },
    ]);
    void processQueue();
  };

  const retryItem = (id: string) => {
    if (!payloadsRef.current.has(id)) return;
    patchItem(id, { status: "queued", progress: 0, error: undefined });
    void processQueue();
  };

  const removeItem = (id: string) => {
    payloadsRef.current.delete(id);
    commit(itemsRef.current.filter((it) => it.id !== id));
  };

  const handleDragOver = (e: DragEvent<HTMLLabelElement>) => {
    if (disabled) return;
    if (Array.from(e.dataTransfer.types).includes("Files")) {
      e.preventDefault();
      setDragOver(true);
    }
  };

  const handleDragLeave = (e: DragEvent<HTMLLabelElement>) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragOver(false);
  };

  const handleDrop = (e: DragEvent<HTMLLabelElement>) => {
    if (disabled) return;
    e.preventDefault();
    e.stopPropagation();
    setDragOver(false);
    if (e.dataTransfer.files.length > 0) enqueueFiles(e.dataTransfer.files);
  };

  if (disabled) {
    return (
      <div className="mt-4 border-t border-border/70 pt-4">
        <p className="rounded-lg bg-muted/60 px-4 py-3 text-center text-xs text-muted-foreground">
          {disabledReason}
        </p>
      </div>
    );
  }

  const inputId = `skill-upload-${projectId}`;

  return (
    <div className={cn("space-y-3", !flush && "mt-4 border-t border-border/70 pt-4")}>
      <label
        htmlFor={inputId}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        className={cn(
          "flex cursor-pointer flex-col items-center justify-center gap-1 rounded-lg border border-dashed border-border/70 px-4 py-4 text-center transition-colors hover:bg-muted/50",
          "has-[:focus-visible]:border-ring has-[:focus-visible]:ring-[3px] has-[:focus-visible]:ring-ring/40",
          dragOver && "border-primary/60 bg-primary/10",
        )}
      >
        <span className="text-sm font-medium">点击选择，或把 SKILL.md / 技能包拖到这里上传</span>
        <span className="text-xs text-muted-foreground">
          支持单个 SKILL.md（.md）或技能包（.zip），每个{scopeLabel}最多 {maxSkills} 个
        </span>
        <span className="text-xs text-muted-foreground">
          SKILL.md ≤ {formatLimit(LIMITS.maxSkillBytes)}；技能包总计 ≤{" "}
          {formatLimit(LIMITS.maxSkillBundleBytes)}、单个附带文件 ≤{" "}
          {formatLimit(LIMITS.maxSkillFileBytes)}、最多 {LIMITS.maxSkillFiles} 个文件
        </span>
        <input
          id={inputId}
          type="file"
          multiple
          accept=".md,.zip"
          className="sr-only"
          onChange={(e) => {
            // 先拷贝：把 input.value 置空会同步清空 FileList
            const files = e.target.files ? Array.from(e.target.files) : [];
            e.target.value = "";
            if (files.length > 0) enqueueFiles(files);
          }}
        />
      </label>

      {allowFolder && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs text-muted-foreground">
            含脚本、参考文档或素材的标准技能目录：可直接选择整个文件夹上传，会保留目录结构
          </p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => folderInputRef.current?.click()}
          >
            选择技能文件夹
          </Button>
          <input
            ref={(el) => {
              folderInputRef.current = el;
              if (el) el.setAttribute("webkitdirectory", "");
            }}
            type="file"
            multiple
            className="sr-only"
            tabIndex={-1}
            aria-hidden="true"
            onChange={(e) => {
              const files = e.target.files ? Array.from(e.target.files) : [];
              e.target.value = "";
              if (files.length > 0) enqueueFolder(files);
            }}
          />
        </div>
      )}

      {items.length > 0 && (
        <ul className="space-y-1.5" aria-label="技能上传队列">
          {items.map((it) => (
            <li
              key={it.id}
              className="flex items-center gap-2 rounded-lg bg-muted/60 px-2.5 py-1.5 text-xs"
            >
              {it.status === "uploading" && (
                <Loader2
                  className="size-3.5 shrink-0 animate-spin text-muted-foreground"
                  aria-hidden="true"
                />
              )}
              {it.status === "done" && (
                <CircleCheck className="size-3.5 shrink-0 text-success" aria-hidden="true" />
              )}
              {it.status === "error" && (
                <CircleX className="size-3.5 shrink-0 text-destructive" aria-hidden="true" />
              )}
              <div className="min-w-0 flex-1">
                <p className="truncate text-foreground">{it.name}</p>
                {it.status === "queued" && <p className="text-muted-foreground">等待上传…</p>}
                {it.status === "uploading" && (
                  <div className="mt-1 flex items-center gap-2">
                    <span className="relative block h-1 flex-1 overflow-hidden rounded-full bg-border">
                      <span
                        className="absolute inset-y-0 left-0 rounded-full bg-primary transition-[width] duration-200"
                        style={{ width: `${it.progress}%` }}
                      />
                    </span>
                    <span className="w-8 text-right text-muted-foreground tabular-nums">
                      {it.progress}%
                    </span>
                  </div>
                )}
                {it.status === "done" && (
                  <p className="text-muted-foreground">已上传，下一次生成生效</p>
                )}
                {it.status === "error" && (
                  <p role="alert" className="break-all text-destructive">
                    {it.error}
                  </p>
                )}
              </div>
              {it.status === "error" && it.retryable && (
                <Button type="button" variant="outline" size="xs" onClick={() => retryItem(it.id)}>
                  重试
                </Button>
              )}
              {it.status !== "uploading" && (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  onClick={() => removeItem(it.id)}
                  aria-label={`移除 ${it.name}`}
                >
                  <X />
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
