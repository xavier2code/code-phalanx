import { useQueryClient } from "@tanstack/react-query";
import { LIMITS } from "@phalanx/shared";
import { CircleCheck, CircleX, Loader2, RefreshCw, Upload, X } from "lucide-react";
import { useEffect, useRef, useState, type DragEvent } from "react";
import { Button } from "@/components/ui/button";
import { apiUpload, errorMessage } from "@/lib/api";
import { cn } from "@/lib/utils";

interface UploadItem {
  id: string;
  name: string;
  status: "queued" | "uploading" | "done" | "error";
  progress: number;
  error?: string;
  retryable?: boolean;
}

interface MaterialUploaderProps {
  projectId: string;
  /** 项目已归档时为只读，不显示上传区 */
  disabled?: boolean;
}

const MAX_MB = Math.floor(LIMITS.maxUploadBytes / 1024 / 1024);
const DONE_LINGER_MS = 1800;

/** 材料上传区：点击 / 拖拽多选，逐个排队上传并显示进度；失败可重试或移除。 */
export function MaterialUploader({ projectId, disabled = false }: MaterialUploaderProps) {
  const qc = useQueryClient();
  const [items, setItems] = useState<UploadItem[]>([]);
  const [dragOver, setDragOver] = useState(false);
  const itemsRef = useRef<UploadItem[]>([]);
  const filesRef = useRef(new Map<string, File>());
  const timersRef = useRef<Set<number>>(new Set());
  const processingRef = useRef(false);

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
    filesRef.current.clear();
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
        const file = filesRef.current.get(next.id);
        if (!file) {
          patchItem(next.id, { status: "error", error: "文件已失效，请重新选择", retryable: false });
          continue;
        }
        patchItem(next.id, { status: "uploading", progress: 0 });
        try {
          await apiUpload<{ material: unknown }>(`/api/projects/${projectId}/materials`, file, {
            onProgress: (progress) => patchItem(next.id, { progress }),
          });
          filesRef.current.delete(next.id);
          patchItem(next.id, { status: "done", progress: 100 });
          void qc.invalidateQueries({ queryKey: ["materials", projectId] });
          void qc.invalidateQueries({ queryKey: ["project", projectId] });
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

  const enqueue = (fileList: FileList | File[]) => {
    const files = Array.from(fileList);
    if (files.length === 0) return;
    const allowed = LIMITS.allowedExts as readonly string[];
    const next: UploadItem[] = files.map((f) => {
      const id = `up_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      const ext = f.name.includes(".") ? f.name.split(".").pop()!.toLowerCase() : "";
      let error: string | undefined;
      if (!allowed.includes(ext)) error = "只支持 .docx / .md / .pdf 文件";
      else if (f.size === 0) error = "文件内容为空";
      else if (f.size > LIMITS.maxUploadBytes) error = `超过 ${MAX_MB}MB 限制`;
      if (!error) filesRef.current.set(id, f);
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

  const retryItem = (id: string) => {
    if (!filesRef.current.has(id)) return;
    patchItem(id, { status: "queued", progress: 0, error: undefined });
    void processQueue();
  };

  const removeItem = (id: string) => {
    filesRef.current.delete(id);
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
    setDragOver(false);
    if (e.dataTransfer.files.length > 0) enqueue(e.dataTransfer.files);
  };

  if (disabled) {
    return (
      <div className="mt-4 border-t border-border/70 pt-4">
        <p className="rounded-lg bg-muted/60 px-4 py-3 text-center text-xs text-muted-foreground">
          项目已归档，恢复后才能上传材料
        </p>
      </div>
    );
  }

  const inputId = `material-upload-${projectId}`;

  return (
    <div className="mt-4 space-y-3 border-t border-border/70 pt-4">
      <label
        htmlFor={inputId}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        className={cn(
          "flex cursor-pointer flex-col items-center justify-center gap-1 rounded-lg border border-dashed border-border px-4 py-4 text-center transition-colors hover:bg-muted/60",
          "has-[:focus-visible]:border-ring has-[:focus-visible]:ring-[3px] has-[:focus-visible]:ring-ring/40",
          dragOver && "border-primary bg-primary/5",
        )}
      >
        <Upload className="size-4 text-muted-foreground" aria-hidden="true" />
        <span className="text-sm font-medium">点击选择，或把文件拖到这里上传</span>
        <span className="text-xs text-muted-foreground">
          支持 .docx / .md / .pdf，单个不超过 {MAX_MB}MB，最多 {LIMITS.maxMaterialsPerProject}{" "}
          份，可一次选择多个文件
        </span>
        <input
          id={inputId}
          type="file"
          multiple
          accept=".docx,.md,.pdf"
          className="sr-only"
          onChange={(e) => {
            // 先拷贝：把 input.value 置空会同步清空 FileList
            const files = e.target.files ? Array.from(e.target.files) : [];
            e.target.value = "";
            if (files.length > 0) enqueue(files);
          }}
        />
      </label>

      {items.length > 0 && (
        <ul className="space-y-1.5" aria-label="上传队列">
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
                  <p className="text-muted-foreground">已上传，正在解析</p>
                )}
                {it.status === "error" && (
                  <p role="alert" className="break-all text-destructive">
                    {it.error}
                  </p>
                )}
              </div>
              {it.status === "error" && it.retryable && (
                <Button type="button" variant="outline" size="xs" onClick={() => retryItem(it.id)}>
                  <RefreshCw />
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
