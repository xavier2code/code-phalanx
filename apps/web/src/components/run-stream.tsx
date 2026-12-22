import {
  compactionEndLabel as sharedCompactionEndLabel,
  compactionStartLabel,
  isTerminalRunStatus,
  type CompactionPayload,
} from "@phalanx/shared";
import { ChevronDown, Loader2, TriangleAlert } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { MarchDecor } from "@/components/decor";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { StepProgress } from "@/components/ui/step-progress";
import { Markdown } from "@/components/markdown";
import { useActiveRuns } from "@/hooks/use-active-runs";
import { apiFetch } from "@/lib/api";
import { runFailureAdvice } from "@/lib/run-advice";
import { RUN_STEPS, runProgress, runStatusMeta, runStatusStep } from "@/lib/status";
import type { Run } from "@/lib/types";
import { cn } from "@/lib/utils";

const TEXT_LIMIT = 20000;
const THINKING_LIMIT = 20000;
const ACTIVITY_LIMIT = 5;

interface ActivityItem {
  label: string;
  detail?: string;
}

function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return minutes > 0 ? `${minutes} 分 ${seconds} 秒` : `${seconds} 秒`;
}

type ConnectionState = "connecting" | "open" | "reconnecting" | "polling";

interface RunStreamProps {
  run: Run;
  /** 收到终态（done 事件或轮询到终态）时触发，用于刷新运行记录与版本列表 */
  onDone: (status: string) => void;
}

/**
 * 运行过程面板：连接 /api/runs/:id/events。
 * - SSE 默认从 seq 0 重放，因此同一组件既能看实时运行，也能回放历史运行；
 * - 断线自动重连（EventSource 带 Last-Event-ID），彻底不可用时降级为 2s 轮询状态；
 * - 文本输出只在用户停留在底部时自动滚动，手动上滚后暂停并出现「回到底部」。
 */
export function RunStream({ run, onDone }: RunStreamProps) {
  const [status, setStatus] = useState(run.status);
  const [stage, setStage] = useState<{ stage: string; label: string } | null>(null);
  const [compaction, setCompaction] = useState<CompactionPayload["reason"] | null>(null);
  const [activity, setActivity] = useState<ActivityItem[]>([]);
  const [text, setText] = useState("");
  const [thinking, setThinking] = useState("");
  const [thinkingActive, setThinkingActive] = useState(false);
  const [thinkingOpen, setThinkingOpen] = useState(false);
  const [thinkingStick, setThinkingStick] = useState(true);
  const [reachedStep, setReachedStep] = useState(() => runStatusStep(run.status) ?? 0);
  const [error, setError] = useState<{ code?: string; message: string } | null>(() =>
    isTerminalRunStatus(run.status) && run.errorMessage
      ? { code: run.errorCode ?? undefined, message: run.errorMessage }
      : null,
  );
  const [conn, setConn] = useState<ConnectionState>("connecting");
  const onDoneRef = useRef(onDone);
  onDoneRef.current = onDone;
  const finishedRef = useRef(false);

  useEffect(() => {
    const finish = (finalStatus: string) => {
      if (finishedRef.current) return;
      finishedRef.current = true;
      onDoneRef.current(finalStatus);
    };

    setConn("connecting");
    const es = new EventSource(`/api/runs/${run.id}/events`);
    const parse = (e: Event): Record<string, any> => JSON.parse((e as MessageEvent).data);

    // 模型输出是 Markdown：累积到缓冲区，按约 80ms 批量刷新，避免每个 token 都重新解析整段 Markdown
    let textBuf = "";
    let flushTimer: number | undefined;
    const flushText = () => {
      if (flushTimer !== undefined) {
        window.clearTimeout(flushTimer);
        flushTimer = undefined;
      }
      setText(textBuf);
    };
    const appendText = (delta: string) => {
      textBuf = (textBuf + delta).slice(-TEXT_LIMIT);
      if (flushTimer !== undefined) return;
      flushTimer = window.setTimeout(() => {
        flushTimer = undefined;
        setText(textBuf);
      }, 80);
    };

    // 思考过程与正文分开累积：同样约 80ms 批量刷新，原文不解析 Markdown
    let thinkingBuf = "";
    let thinkingTimer: number | undefined;
    let thinkingActiveRef = false;
    const flushThinking = () => {
      if (thinkingTimer !== undefined) {
        window.clearTimeout(thinkingTimer);
        thinkingTimer = undefined;
      }
      setThinking(thinkingBuf);
    };
    const appendThinking = (delta: string) => {
      thinkingBuf = (thinkingBuf + delta).slice(-THINKING_LIMIT);
      if (thinkingTimer !== undefined) return;
      thinkingTimer = window.setTimeout(() => {
        thinkingTimer = undefined;
        setThinking(thinkingBuf);
      }, 80);
    };
    const startThinking = () => {
      if (thinkingActiveRef) return;
      thinkingActiveRef = true;
      setThinkingActive(true);
      setThinkingOpen(true);
      setThinkingStick(true);
    };
    const stopThinking = () => {
      if (thinkingTimer !== undefined) flushThinking();
      if (!thinkingActiveRef) return;
      thinkingActiveRef = false;
      setThinkingActive(false);
      setThinkingOpen(false);
    };
    const pushActivity = (item: ActivityItem) => {
      setActivity((a) => [...a.slice(-(ACTIVITY_LIMIT - 1)), item]);
    };

    es.addEventListener("status", (e) => {
      const d = parse(e);
      if (!d.status) return;
      setStatus(d.status);
      const step = runStatusStep(d.status);
      if (step !== null) setReachedStep((prev) => Math.max(prev, step));
    });
    es.addEventListener("stage", (e) => {
      const d = parse(e);
      setStage({ stage: d.stage, label: d.label });
    });
    es.addEventListener("thinking_delta", (e) => {
      const d = parse(e);
      if (typeof d.delta === "string" && d.delta) {
        startThinking();
        appendThinking(d.delta);
      }
    });
    es.addEventListener("text_delta", (e) => {
      const d = parse(e);
      if (typeof d.delta === "string") {
        stopThinking();
        appendText(d.delta);
      }
    });
    es.addEventListener("tool_activity", (e) => {
      const d = parse(e);
      // 出现工具动作说明本轮思考已结束；思考中如果同时出现工具动作，先收起再记录
      stopThinking();
      if (d.state === "start") {
        pushActivity({
          label: typeof d.label === "string" ? d.label : "执行操作",
          detail: typeof d.detail === "string" && d.detail ? d.detail : undefined,
        });
      } else if (d.isError) {
        pushActivity({ label: typeof d.label === "string" ? d.label : "上一步失败" });
      }
    });
    es.addEventListener("compaction", (e) => {
      const d = parse(e);
      if (d.state === "start") {
        stopThinking();
        setCompaction(
          d.reason === "threshold" || d.reason === "overflow" || d.reason === "manual" ? d.reason : undefined,
        );
      } else if (d.state === "end") {
        setCompaction(null);
        const label = sharedCompactionEndLabel(d as CompactionPayload);
        if (label) pushActivity({ label });
      }
    });
    es.addEventListener("error", (e) => {
      const data = (e as MessageEvent).data;
      if (typeof data === "string" && data) {
        const d = JSON.parse(data);
        // 历史回放时数据库里的 errorMessage 更完整，保留它，只补错误码
        setError((prev) => ({
          code: d.code ?? prev?.code,
          message: prev?.message || d.message || "生成失败",
        }));
      }
    });
    es.addEventListener("done", (e) => {
      const d = parse(e);
      stopThinking();
      flushText();
      setStatus(d.status);
      es.close();
      finish(d.status);
    });
    es.onopen = () => setConn("open");
    es.onerror = () => {
      // 自定义 event: error 帧到达时 readyState 仍是 OPEN，不当作连接故障
      if (es.readyState === EventSource.OPEN) return;
      setConn(es.readyState === EventSource.CLOSED ? "polling" : "reconnecting");
    };
    return () => {
      if (flushTimer !== undefined) window.clearTimeout(flushTimer);
      if (thinkingTimer !== undefined) window.clearTimeout(thinkingTimer);
      es.close();
    };
  }, [run.id]);

  const active = !isTerminalRunStatus(status);

  // SSE 彻底不可用（readyState=CLOSED）时轮询 run 状态兜底
  useEffect(() => {
    if (conn !== "polling") return;
    let stopped = false;
    let timer: number | undefined;
    const poll = async () => {
      try {
        const { run: latest } = await apiFetch<{ run: Run }>(`/api/runs/${run.id}`);
        if (stopped) return;
        setStatus(latest.status);
        const step = runStatusStep(latest.status);
        if (step !== null) setReachedStep((prev) => Math.max(prev, step));
        if (isTerminalRunStatus(latest.status)) {
          if (!finishedRef.current) {
            finishedRef.current = true;
            onDoneRef.current(latest.status);
          }
          return;
        }
      } catch {
        // 单次轮询失败不打断，下一轮继续
      }
      if (!stopped) timer = window.setTimeout(poll, 2000);
    };
    void poll();
    return () => {
      stopped = true;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [conn, run.id]);

  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [active]);

  const startedMs = new Date(run.startedAt ?? run.createdAt).getTime();
  const elapsedMs = active
    ? Math.max(0, now - startedMs)
    : (run.durationMs ??
      (run.finishedAt
        ? Math.max(0, new Date(run.finishedAt).getTime() - startedMs)
        : null));

  const textRef = useRef<HTMLDivElement>(null);
  const [stickToBottom, setStickToBottom] = useState(true);
  useLayoutEffect(() => {
    const el = textRef.current;
    if (el && stickToBottom) el.scrollTop = el.scrollHeight;
  }, [text, stickToBottom]);

  const handleTextScroll = () => {
    const el = textRef.current;
    if (!el) return;
    setStickToBottom(el.scrollHeight - el.scrollTop - el.clientHeight <= 24);
  };
  const scrollToBottom = () => {
    const el = textRef.current;
    if (el) el.scrollTop = el.scrollHeight;
    setStickToBottom(true);
  };

  const thinkingRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = thinkingRef.current;
    if (el && thinkingActive && thinkingStick) el.scrollTop = el.scrollHeight;
  }, [thinking, thinkingActive, thinkingStick, thinkingOpen]);

  const handleThinkingScroll = () => {
    const el = thinkingRef.current;
    if (!el) return;
    setThinkingStick(el.scrollHeight - el.scrollTop - el.clientHeight <= 24);
  };

  const st = runStatusMeta(status);
  const progress = runProgress(status, reachedStep);

  // 排队中：从跨项目活跃列表里找到自己这条的排队位置（同顶栏指示器一个数据源）
  const activeRuns = useActiveRuns();
  const queueInfo =
    active && status === "queued"
      ? (activeRuns.data?.runs ?? []).find((r) => r.id === run.id)
      : undefined;
  const queueText = (() => {
    if (status !== "queued" || !activeRuns.data) return null;
    const c = activeRuns.data.concurrency;
    if (!queueInfo || queueInfo.queuePosition == null) {
      return `等待调度${c != null ? `（当前并发 ${c}）` : ""}，通常几秒内开始`;
    }
    const ahead = queueInfo.queuePosition - 1;
    const eta =
      queueInfo.estimatedWaitSec != null && queueInfo.estimatedWaitSec > 0
        ? `，预计约 ${Math.max(1, Math.round(queueInfo.estimatedWaitSec / 60))} 分钟`
        : "";
    const par = c != null && c > 1 ? `（同时执行 ${c} 个）` : "";
    return ahead === 0
      ? `下一个执行${par}，马上开始`
      : `前面还有 ${ahead} 个任务${par}${eta}；可以先去别的页面，任务不会中断`;
  })();

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <Badge variant={st.variant}>{st.label}</Badge>
        {active && <MarchDecor className="opacity-90" />}
        {active && stage && (
          <span className="text-xs text-muted-foreground">{stage.label}</span>
        )}
        {elapsedMs !== null && (
          <span className="ml-auto text-xs text-muted-foreground tabular-nums">
            {active ? "已用时" : "用时"} {formatElapsed(elapsedMs)}
          </span>
        )}
      </div>

      {active && (conn === "reconnecting" || conn === "polling") && (
        <Alert className="rise-in">
          <AlertDescription>
            {conn === "reconnecting"
              ? "实时连接断开，正在重连…"
              : "实时连接不可用，已切换为轮询更新"}
          </AlertDescription>
        </Alert>
      )}

      {active && queueText && (
        <Alert className="rise-in">
          <AlertDescription>{queueText}</AlertDescription>
        </Alert>
      )}

      {active && compaction !== null && (
        <Alert className="rise-in">
          <AlertDescription>
            {compactionStartLabel(compaction as CompactionPayload["reason"])}
          </AlertDescription>
        </Alert>
      )}

      <StepProgress steps={RUN_STEPS} current={progress.current} state={progress.state} />

      {activity.length > 0 && (
        <ul className="stagger-list space-y-1 text-xs text-muted-foreground" aria-label="正在进行的操作">
          {activity.map((item, i) => (
            <li key={`${i}-${item.label}`} className="flex min-w-0 items-baseline gap-1.5">
              <span aria-hidden="true">·</span>
              <span className="shrink-0">{item.label}</span>
              {item.detail && (
                <code
                  className="min-w-0 truncate font-mono text-[11px] text-muted-foreground/80"
                  title={item.detail}
                >
                  {item.detail}
                </code>
              )}
            </li>
          ))}
        </ul>
      )}

      {thinking && (
        <div className="rise-in rounded-lg border border-border/70 bg-muted/40">
          <button
            type="button"
            onClick={() => setThinkingOpen((open) => !open)}
            aria-expanded={thinkingOpen}
            className="flex w-full items-center gap-1.5 rounded-lg px-3 py-2 text-left text-xs text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          >
            {thinkingActive && (
              <Loader2 className="size-3.5 shrink-0 animate-spin" aria-hidden="true" />
            )}
            <span>{thinkingActive ? "思考中…" : `思考过程（${thinking.length} 字）`}</span>
            <ChevronDown
              className={cn(
                "ml-auto size-3.5 shrink-0 transition-transform duration-300 ease-spring",
                thinkingOpen && "rotate-180",
              )}
              aria-hidden="true"
            />
          </button>
          <div className="collapse-grid" data-open={thinkingOpen}>
            <div className="min-h-0 overflow-hidden" inert={!thinkingOpen || undefined}>
              <div
                ref={thinkingRef}
                onScroll={handleThinkingScroll}
                className="max-h-48 overflow-y-auto border-t border-border/70 px-3 py-2 text-xs leading-relaxed break-words whitespace-pre-wrap text-muted-foreground"
              >
                {thinking}
              </div>
            </div>
          </div>
        </div>
      )}

      {text && (
        <div className="rise-in relative">
          <div
            ref={textRef}
            onScroll={handleTextScroll}
            className="max-h-72 overflow-y-auto rounded-lg bg-muted p-3 text-xs leading-relaxed break-words text-foreground"
          >
            <Markdown>{text}</Markdown>
          </div>
          {!stickToBottom && (
            <Button
              type="button"
              variant="secondary"
              size="xs"
              onClick={scrollToBottom}
              className="rise-in absolute right-2 bottom-2 shadow-xs"
            >
              回到底部
            </Button>
          )}
        </div>
      )}

      {error && (
        <div className="rise-in space-y-1">
          <p className="flex items-start gap-1.5 text-sm break-words text-destructive">
            <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <span>{error.message}</span>
          </p>
          <p className="pl-[22px] text-xs text-muted-foreground">{runFailureAdvice(error.code)}</p>
        </div>
      )}
    </div>
  );
}
