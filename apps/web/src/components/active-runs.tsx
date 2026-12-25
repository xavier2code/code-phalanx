import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { AnimatePresence, motion } from "motion/react";
import { ReducedMotionConfig, scale, spring, transition, useShouldReduceMotion, useTempoTransition } from "@animate-ui/react/utils/motion";
import { MarchDecor } from "@/components/decor";
import { useActiveRuns, type ActiveRunItem } from "@/hooks/use-active-runs";
import { apiFetch } from "@/lib/api";
import { TextSwap } from "@/components/ui/text-swap";
import { notifyRunFinished } from "@/lib/notify";
import { runStatusMeta } from "@/lib/status";
import type { Run } from "@/lib/types";

function elapsedText(iso: string | null): string {
  if (!iso) return "";
  const ms = Date.now() - new Date(iso).getTime();
  const total = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return minutes > 0 ? `${minutes} 分 ${seconds} 秒` : `${seconds} 秒`;
}

function waitText(item: ActiveRunItem, concurrency: number | undefined): string {
  if (item.status !== "queued") return "";
  const ahead = item.queuePosition != null ? Math.max(0, item.queuePosition - 1) : null;
  const eta =
    item.estimatedWaitSec != null && item.estimatedWaitSec > 0
      ? `，预计约 ${Math.max(1, Math.round(item.estimatedWaitSec / 60))} 分钟`
      : "";
  if (ahead == null) return "排队中";
  // 并发为 1 时「前面还有 N 个」就是全部信息；并发 >1 时补上「同时执行 N 个」免得用户以为要一个个等
  const par = concurrency != null && concurrency > 1 ? `（同时执行 ${concurrency} 个）` : "";
  return ahead === 0 ? `下一个执行${par}${eta}` : `前面还有 ${ahead} 个任务${par}${eta}`;
}

/**
 * 顶栏的活跃任务指示器。
 *
 * 任务由 worker 在服务端执行，离开项目页 / 关闭页面都不会中断——所以这里做两件事：
 * 1. 常驻显示「进行中 N」，点开能看到每个任务的状态并一键跳回；
 * 2. 监听过渡：某次运行从活跃列表里消失（= 结束）时，若是自己发起的，
 *    拉一次终态并发出通知（成功 / 失败带下一步建议）。用户取消的不打扰。
 */
export function ActiveRunsIndicator() {
  const navigate = useNavigate();
  const { data } = useActiveRuns();
  const [open, setOpen] = useState(false);
  const prevRef = useRef(new Map<string, ActiveRunItem>());
  const notifiedRef = useRef(new Set<string>());
  const boxRef = useRef<HTMLDivElement | null>(null);
  const reduce = useShouldReduceMotion();
  const pop = useTempoTransition(spring.pop);
  const dismiss = useTempoTransition(transition.dismiss);

  useEffect(() => {
    if (!data) return;
    const next = new Map(data.runs.map((r) => [r.id, r]));
    for (const [id, item] of prevRef.current) {
      if (next.has(id) || notifiedRef.current.has(id)) continue;
      notifiedRef.current.add(id);
      // 别人的任务只显示在列表里，不发通知
      if (!item.isMine) continue;
      void apiFetch<{ run: Run }>(`/api/runs/${id}`)
        .then(({ run }) => {
          if (run.status === "canceled") return;
          notifyRunFinished({
            runId: id,
            projectId: item.projectId,
            projectName: item.projectName,
            status: run.status,
            errorCode: run.errorCode,
            onOpen: (projectId, runId) => navigate(`/projects/${projectId}?run=${runId}`),
          });
        })
        .catch(() => {
          // 拉不到终态就不通知，避免谎报
        });
    }
    prevRef.current = next;
  }, [data, navigate]);

  useEffect(() => {
    if (!open) return;
    const onDocPointer = (e: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDocPointer);
    return () => document.removeEventListener("mousedown", onDocPointer);
  }, [open]);

  const runs = data?.runs ?? [];
  if (runs.length === 0) return null;

  return (
    <ReducedMotionConfig>
    <div className="relative" ref={boxRef}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-label={`进行中的生成任务 ${runs.length} 个`}
        className="inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-sm font-medium text-muted-foreground transition-colors hover:bg-accent/70 hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none"
      >
        <MarchDecor />
        <TextSwap stateKey={runs.length}>进行中 {runs.length}</TextSwap>
      </button>
      <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0, transform: reduce ? "scale(1)" : `scale(${scale.popover}) translateY(-4px)` }}
          animate={{ opacity: 1, transform: "scale(1) translateY(0)" }}
          exit={{ opacity: 0, transform: reduce ? "scale(1)" : `scale(${scale.popover}) translateY(-4px)`, transition: dismiss }}
          transition={pop}
          style={{ transformOrigin: "top right" }}
          inert={!open}
          className="absolute right-0 z-50 mt-2 w-80 max-w-[calc(100vw-2rem)] rounded-xl border border-border/80 bg-popover/95 p-1.5 shadow-(--shadow-overlay) backdrop-blur-xl dark:bg-popover/85"
        >
          <p className="px-2 py-1.5 text-xs text-muted-foreground">
            任务在后台继续执行，离开页面不会中断
            {data?.concurrency != null && (
              <span>
                {" "}· 当前并发 {data.concurrency}
                {data.queued > 0 ? ` · 排队 ${data.queued}` : ""}
                {data.running > 0 ? ` · 执行中 ${data.running}` : ""}
              </span>
            )}
          </p>
          <ul className="max-h-80 space-y-0.5 overflow-y-auto">
            {runs.map((r) => {
              const st = runStatusMeta(r.status);
              const wait = waitText(r, data?.concurrency);
              return (
                <li key={r.id}>
                  <button
                    type="button"
                    onClick={() => {
                      setOpen(false);
                      navigate(`/projects/${r.projectId}?run=${r.id}`);
                    }}
                    className="flex w-full flex-col gap-0.5 rounded-lg px-2 py-2 text-left transition-colors hover:bg-accent focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none"
                  >
                    <span className="flex items-center gap-2">
                      <span className="min-w-0 flex-1 truncate text-sm font-medium">
                        {r.projectName}
                      </span>
                      <span className="shrink-0 text-xs text-muted-foreground">{st.label}</span>
                    </span>
                    <span className="truncate text-xs text-muted-foreground">
                      {r.status === "queued"
                        ? wait
                        : `已运行 ${elapsedText(r.startedAt ?? r.createdAt)}`}
                      {r.userName && !r.isMine ? ` · ${r.userName} 发起` : ""}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </motion.div>
      )}
      </AnimatePresence>
    </div>
    </ReducedMotionConfig>
  );
}
