import {
  type CompactionPayload,
  compactionStartLabel,
  type DependencyRequest,
  isTerminalRunStatus,
  limitRunHistory,
  compactionEndLabel as sharedCompactionEndLabel,
} from "@phalanx/shared";
import { Brain, ChevronDown, CircleCheck, Loader2, TriangleAlert } from "lucide-react";
import { Fragment, type RefObject, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { MarchDecor } from "@/components/decor";
import { Markdown } from "@/components/markdown";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { AnimatedDisclosure } from "@/components/ui/animated-disclosure";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { StepProgress } from "@/components/ui/step-progress";
import { TextSwap } from "@/components/ui/text-swap";
import { DependencyRequestCard } from "@/components/workbench/dependency-request-card";
import { ToolCallCard, type ToolCallItem } from "@/components/workbench/tool-call-card";
import { useActiveRuns } from "@/hooks/use-active-runs";
import { apiFetch } from "@/lib/api";
import { runFailureAdvice } from "@/lib/run-advice";
import { RUN_STEPS, runProgress, runStatusMeta, runStatusStep } from "@/lib/status";
import type { Run } from "@/lib/types";
import { cn } from "@/lib/utils";

type ConnectionState = "connecting" | "open" | "reconnecting" | "polling";
type Entry = { key: string; type: "message" | "tool"; turnSeq: number; order: number };
type Block = { kind: "text" | "thinking"; index: number; text: string };
type MessageView = { turnSeq: number; messageSeq: number; blocks: Record<string, Block>; stopReason?: string };

function formatElapsed(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return seconds >= 60 ? `${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒` : `${seconds} 秒`;
}
function contentBlocks(content: unknown[]): Record<string, Block> {
  const blocks: Record<string, Block> = {};
  content.forEach((raw, index) => {
    const item = raw as { type?: unknown; text?: unknown; thinking?: unknown };
    if (item?.type !== "text" && item?.type !== "thinking") return;
    const kind = item.type;
    const text = kind === "text" ? item.text : item.thinking;
    if (typeof text !== "string") return;
    blocks[`${kind}:${index}`] = { kind, index, text };
  });
  return blocks;
}

function ThinkingBlock({ text, active }: { text: string; active: boolean }) {
  const [open, setOpen] = useState(false);
  const contentId = useId();
  return (
    <div className="rounded-lg border border-border/70 bg-muted/60">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        aria-controls={contentId}
        className="flex w-full items-center gap-1.5 px-3 py-2 text-left text-xs text-muted-foreground"
      >
        {active ? <Loader2 className="size-3.5 animate-spin" /> : <Brain className="size-3.5" />}
        <span>{active ? "思考中…" : `思考过程（${text.length} 字）`}</span>
        <ChevronDown className={cn("ml-auto size-3.5 transition-transform", open && "rotate-180")} />
      </button>
      <AnimatedDisclosure
        open={open}
        id={contentId}
        className="border-t border-border/70 px-3 py-2 text-xs leading-relaxed break-words whitespace-pre-wrap text-muted-foreground"
      >
        {text}
      </AnimatedDisclosure>
    </div>
  );
}

interface Props {
  run: Run;
  onDone: (status: string) => void;
  /** 运行过程卡片的外层纵向滚动容器；时间线不再有自己的纵向滚动 */
  scrollRef: RefObject<HTMLDivElement | null>;
  dependencyRequests?: DependencyRequest[];
  canApproveDependencies?: boolean;
  canWhitelistDependencies?: boolean;
  onDependencyChanged?: () => void;
  /** 成功 Run 的追问建议（来自 /runs/:id/details）：只填入创作区，不自动发起 */
  suggestions?: FollowUpSuggestion[];
  onUseSuggestion?: (text: string) => void;
  /** 「在新会话中继续」：从当前会话的最新上下文派生并预填建议，不自动发起 */
  onContinueInNewConversation?: (text: string) => void;
}

export interface FollowUpSuggestion {
  idx: number;
  text: string;
}

/** 同一 SSE 组件服务实时运行和历史回放；新事件形成详细时间线，旧事件降级为 Turn 0 摘要。 */
export function RunStream({
  run,
  onDone,
  scrollRef,
  dependencyRequests = [],
  canApproveDependencies = false,
  canWhitelistDependencies = false,
  onDependencyChanged,
  suggestions = [],
  onUseSuggestion,
  onContinueInNewConversation,
}: Props) {
  const [status, setStatus] = useState(run.status);
  useEffect(() => setStatus(run.status), [run.status]);
  const [stage, setStage] = useState<{ label: string } | null>(null);
  const [compaction, setCompaction] = useState<string | null>(null);
  const [compactionNote, setCompactionNote] = useState("");
  const [entries, setEntries] = useState<Entry[]>([]);
  const [messages, setMessages] = useState<Record<string, MessageView>>({});
  const [tools, setTools] = useState<Record<string, ToolCallItem>>({});
  const [thinkingActive, setThinkingActive] = useState(false);
  const [reachedStep, setReachedStep] = useState(() => runStatusStep(run.status) ?? 0);
  const [error, setError] = useState<{ code?: string; message: string } | null>(() =>
    isTerminalRunStatus(run.status) && run.errorMessage
      ? { code: run.errorCode ?? undefined, message: run.errorMessage }
      : null,
  );
  const [conn, setConn] = useState<ConnectionState>("connecting");
  const [stick, setStick] = useState(true);
  const contentRef = useRef<HTMLDivElement>(null);
  const onDoneRef = useRef(onDone);
  onDoneRef.current = onDone;
  const dependencyChangedRef = useRef(onDependencyChanged);
  dependencyChangedRef.current = onDependencyChanged;
  const finishedRef = useRef(false);
  const [showAllHistory, setShowAllHistory] = useState(false);

  useEffect(() => {
    const finish = (finalStatus: string) => {
      if (finishedRef.current) return;
      finishedRef.current = true;
      onDoneRef.current(finalStatus);
    };
    setConn("connecting");
    const source = new EventSource(`/api/runs/${run.id}/events`);
    const parse = (event: Event): Record<string, any> => JSON.parse((event as MessageEvent).data);
    const ensureEntry = (entry: Entry) => {
      setEntries((current) => (current.some((item) => item.key === entry.key) ? current : [...current, entry]));
    };
    const messageDelta = (data: Record<string, any>, kind: "text" | "thinking") => {
      const turnSeq = typeof data.turnSeq === "number" ? data.turnSeq : 0;
      const messageSeq = typeof data.messageSeq === "number" ? data.messageSeq : 1;
      const index = typeof data.contentIndex === "number" ? data.contentIndex : kind === "thinking" ? 0 : 1000;
      const key = `message:${turnSeq}:${messageSeq}`;
      ensureEntry({ key, type: "message", turnSeq, order: Number(data.seq ?? 0) });
      setMessages((current) => {
        const previous = current[key] ?? { turnSeq, messageSeq, blocks: {} };
        const blockKey = `${kind}:${index}`;
        const old = previous.blocks[blockKey];
        return {
          ...current,
          [key]: {
            ...previous,
            blocks: { ...previous.blocks, [blockKey]: { kind, index, text: (old?.text ?? "") + data.delta } },
          },
        };
      });
    };

    source.addEventListener("status", (event) => {
      const data = parse(event);
      if (!data.status) return;
      setStatus(data.status);
      const step = runStatusStep(data.status);
      if (step !== null) setReachedStep((current) => Math.max(current, step));
    });
    source.addEventListener("stage", (event) => setStage({ label: parse(event).label }));
    source.addEventListener("thinking_delta", (event) => {
      setThinkingActive(true);
      messageDelta(parse(event), "thinking");
    });
    source.addEventListener("text_delta", (event) => {
      setThinkingActive(false);
      messageDelta(parse(event), "text");
    });
    source.addEventListener("message", (event) => {
      const data = parse(event);
      const turnSeq = typeof data.turnSeq === "number" ? data.turnSeq : 0;
      const messageSeq = typeof data.messageSeq === "number" ? data.messageSeq : 1;
      const content = Array.isArray(data.content) ? data.content : [];
      const key = `message:${turnSeq}:${messageSeq}`;
      ensureEntry({ key, type: "message", turnSeq, order: Number(data.seq ?? 0) });
      setMessages((current) => ({
        ...current,
        [key]: {
          turnSeq,
          messageSeq,
          blocks: contentBlocks(content),
          ...(typeof data.stopReason === "string" ? { stopReason: data.stopReason } : {}),
        },
      }));
      setThinkingActive(false);
    });
    source.addEventListener("tool_activity", (event) => {
      const data = parse(event);
      setThinkingActive(false);
      const id = typeof data.toolCallId === "string" ? data.toolCallId : `legacy-${data.seq}`;
      const turnSeq = typeof data.turnSeq === "number" ? data.turnSeq : 0;
      ensureEntry({ key: `tool:${id}`, type: "tool", turnSeq, order: Number(data.seq ?? 0) });
      setTools((current) => {
        const previous = current[id];
        return {
          ...current,
          [id]: {
            id,
            tool: String(data.tool ?? previous?.tool ?? "tool"),
            label: previous?.label ?? String(data.label ?? "执行操作"),
            state: ["start", "update", "end"].includes(data.state) ? data.state : "start",
            turnSeq,
            detail: data.detail ?? previous?.detail,
            input: data.input ?? previous?.input,
            output: data.output ?? previous?.output,
            isError: data.isError ?? previous?.isError,
            durationMs: data.durationMs ?? previous?.durationMs,
            inputTruncated: data.inputTruncated ?? previous?.inputTruncated,
            outputTruncated: data.outputTruncated ?? previous?.outputTruncated,
          },
        };
      });
    });
    source.addEventListener("compaction", (event) => {
      const data = parse(event);
      setThinkingActive(false);
      if (data.state === "start") {
        setCompaction(typeof data.reason === "string" ? data.reason : "");
        setCompactionNote("");
      } else {
        setCompaction(null);
        const label = sharedCompactionEndLabel(data as CompactionPayload);
        if (label) setCompactionNote(label);
      }
    });
    source.addEventListener("error", (event) => {
      const data = (event as MessageEvent).data;
      if (typeof data === "string" && data) {
        const parsed = JSON.parse(data);
        setError((current) => ({
          code: parsed.code ?? current?.code,
          message: current?.message || parsed.message || "生成失败",
        }));
      }
    });
    source.addEventListener("dependency", () => dependencyChangedRef.current?.());
    source.addEventListener("done", (event) => {
      const data = parse(event);
      setThinkingActive(false);
      setTools((current) =>
        Object.fromEntries(
          Object.entries(current).map(([id, tool]) => [
            id,
            {
              ...tool,
              state: "end" as const,
              ...(data.status !== "succeeded" && tool.state !== "end" ? { isError: true } : {}),
            },
          ]),
        ),
      );
      setStatus(data.status);
      source.close();
      finish(data.status);
    });
    source.onopen = () => setConn("open");
    source.onerror = () => {
      if (source.readyState === EventSource.OPEN) return;
      setConn(source.readyState === EventSource.CLOSED ? "polling" : "reconnecting");
    };
    return () => source.close();
  }, [run.id]);

  const active = !isTerminalRunStatus(status);
  useEffect(() => {
    if (conn !== "polling") return;
    let stopped = false;
    let timer: number | undefined;
    const poll = async () => {
      try {
        const { run: latest } = await apiFetch<{ run: Run }>(`/api/runs/${run.id}`);
        if (stopped) return;
        setStatus(latest.status);
        if (isTerminalRunStatus(latest.status)) {
          if (!finishedRef.current) {
            finishedRef.current = true;
            onDoneRef.current(latest.status);
          }
          return;
        }
      } catch {
        /* 下一轮继续 */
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
  const elapsed = active ? Math.max(0, now - startedMs) : run.durationMs;

  useEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    const onScroll = () => {
      const content = contentRef.current;
      if (!content) return;
      setStick(content.getBoundingClientRect().bottom - scroller.getBoundingClientRect().bottom <= 24);
    };
    scroller.addEventListener("scroll", onScroll, { passive: true });
    return () => scroller.removeEventListener("scroll", onScroll);
  }, [scrollRef]);

  useLayoutEffect(() => {
    if (!stick) return;
    const scroller = scrollRef.current;
    const content = contentRef.current;
    if (!scroller || !content) return;
    const delta = content.getBoundingClientRect().bottom - scroller.getBoundingClientRect().bottom;
    if (delta > 0) scroller.scrollTop += delta;
  }, [entries, messages, tools, error, stick, scrollRef, showAllHistory]);

  const scrollToBottom = () => {
    const scroller = scrollRef.current;
    const content = contentRef.current;
    if (scroller && content) {
      const delta = content.getBoundingClientRect().bottom - scroller.getBoundingClientRect().bottom;
      if (delta > 0) scroller.scrollTop += delta;
    }
    setStick(true);
  };

  const visibleEntries = useMemo(
    () => entries.filter((entry) => entry.type === "tool" || messages[entry.key]),
    [entries, messages],
  );
  const { displayedEntries, hiddenEntryCount } = useMemo(
    () => limitRunHistory(visibleEntries, showAllHistory),
    [visibleEntries, showAllHistory],
  );
  const finalMessage = Object.entries(messages)
    .filter(([, message]) => message.stopReason === "stop")
    .sort((a, b) => a[1].turnSeq - b[1].turnSeq || a[1].messageSeq - b[1].messageSeq)
    .at(-1);
  const finalMessageKey = finalMessage?.[0];
  const finalResponse = finalMessage
    ? Object.values(finalMessage[1].blocks)
        .filter((block) => block.kind === "text")
        .sort((a, b) => a.index - b.index)
        .map((block) => block.text)
        .join("\n\n")
    : "";
  const meta = runStatusMeta(status);
  const progress = runProgress(status, reachedStep);

  // main：排队位置与全局活跃运行使用同一数据源。
  const activeRuns = useActiveRuns();
  const queueInfo =
    active && status === "queued" ? (activeRuns.data?.runs ?? []).find((item) => item.id === run.id) : undefined;
  const queueText = (() => {
    if (status !== "queued" || !activeRuns.data) return null;
    const concurrency = activeRuns.data.concurrency;
    if (!queueInfo || queueInfo.queuePosition == null) {
      return `等待调度${concurrency != null ? `（当前并发 ${concurrency}）` : ""}，通常几秒内开始`;
    }
    const ahead = queueInfo.queuePosition - 1;
    const eta =
      queueInfo.estimatedWaitSec != null && queueInfo.estimatedWaitSec > 0
        ? `，预计约 ${Math.max(1, Math.round(queueInfo.estimatedWaitSec / 60))} 分钟`
        : "";
    const parallel = concurrency != null && concurrency > 1 ? `（同时执行 ${concurrency} 个）` : "";
    return ahead === 0
      ? `下一个执行${parallel}，马上开始`
      : `前面还有 ${ahead} 个任务${parallel}${eta}；可以先去别的页面，任务不会中断`;
  })();

  return (
    <div>
      <div ref={contentRef} className="space-y-4">
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant={meta.variant}>{meta.label}</Badge>
          {active && <MarchDecor className="opacity-90" />}
          {active && stage && (
            <TextSwap stateKey={stage.label} className="text-xs text-muted-foreground">
              {stage.label}
            </TextSwap>
          )}
          <span className="ml-auto text-xs text-muted-foreground tabular-nums">
            {active ? "已用时" : "用时"} {formatElapsed(elapsed ?? 0)}
          </span>
        </div>
        {active && (conn === "reconnecting" || conn === "polling") && (
          <Alert>
            <AlertDescription>
              {conn === "reconnecting" ? "实时连接断开，正在重连…" : "实时连接不可用，已切换为轮询更新"}
            </AlertDescription>
          </Alert>
        )}
        {queueText && (
          <Alert>
            <AlertDescription>{queueText}</AlertDescription>
          </Alert>
        )}
        {active && compaction !== null && (
          <Alert>
            <AlertDescription>{compactionStartLabel(compaction as CompactionPayload["reason"])}</AlertDescription>
          </Alert>
        )}
        <StepProgress steps={RUN_STEPS} current={progress.current} state={progress.state} />
        {compactionNote && <p className="text-xs text-muted-foreground">{compactionNote}</p>}

        <div className="space-y-3" aria-live="polite">
          {displayedEntries.length === 0 && dependencyRequests.length === 0 && (
            <p className="py-6 text-center text-xs text-muted-foreground">
              {active ? "等待 Agent 输出…" : "本次旧版记录没有详细时间线"}
            </p>
          )}
          {(showAllHistory || hiddenEntryCount > 0) && (
            <div className="text-center">
              <Button type="button" variant="ghost" size="xs" onClick={() => setShowAllHistory((value) => !value)}>
                {showAllHistory ? "收起较早过程" : `显示更早的 ${hiddenEntryCount} 条过程`}
              </Button>
            </div>
          )}
          {displayedEntries.map((entry, index) => {
            const previous = displayedEntries[index - 1];
            const showTurn = entry.turnSeq > 0 && entry.turnSeq !== previous?.turnSeq;
            let content = null;
            if (entry.type === "tool") {
              const tool = tools[entry.key.replace(/^tool:/, "")];
              content = tool ? <ToolCallCard item={tool} /> : null;
            } else {
              const message = messages[entry.key];
              if (message) {
                const blocks = Object.values(message.blocks).sort((a, b) => a.index - b.index);
                const thinking = blocks.filter((block) => block.kind === "thinking");
                const text = blocks.filter((block) => block.kind === "text");
                const isFinal = entry.key === finalMessageKey;
                content = (
                  <div className="space-y-2">
                    {thinking.map((block) => (
                      <ThinkingBlock
                        key={`${block.kind}:${block.index}`}
                        text={block.text}
                        active={active && thinkingActive && index === displayedEntries.length - 1}
                      />
                    ))}
                    {!isFinal &&
                      text.map((block) => (
                        <div key={`${block.kind}:${block.index}`} className="rounded-lg bg-muted/60 p-3 text-xs">
                          <Markdown>{block.text}</Markdown>
                        </div>
                      ))}
                  </div>
                );
              }
            }
            return (
              <Fragment key={entry.key}>
                {showTurn && (
                  <div className="flex items-center gap-2 pt-2 text-xs font-medium text-muted-foreground">
                    <span className="h-px flex-1 bg-border/70" />
                    Turn {entry.turnSeq}
                    <span className="h-px flex-1 bg-border/70" />
                  </div>
                )}
                {content}
              </Fragment>
            );
          })}
          {dependencyRequests.map((request) => (
            <DependencyRequestCard
              key={request.id}
              request={request}
              canApprove={canApproveDependencies}
              canWhitelist={canWhitelistDependencies}
              onChanged={() => dependencyChangedRef.current?.()}
            />
          ))}
          {finalResponse && (
            <section className="rounded-lg bg-success/10 p-3" aria-label="最终回复">
              <p className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-foreground">
                <CircleCheck className="size-3.5 shrink-0 text-success" aria-hidden="true" />
                最终回复
              </p>
              <div className="text-xs">
                <Markdown>{finalResponse}</Markdown>
              </div>
            </section>
          )}
          {/* 追问建议：只在 Run 成功后显示；点击只填入创作区，由用户决定是否发送（不自动发起） */}
          {finalResponse && status === "succeeded" && suggestions.length > 0 && (
            <section className="rounded-lg bg-muted/60 p-3" aria-label="追问建议">
              <p className="mb-2 text-xs font-medium text-muted-foreground">接下来可以继续</p>
              <ul className="space-y-1.5">
                {suggestions.map((suggestion) => (
                  <li key={suggestion.idx} className="flex flex-wrap items-center gap-1.5">
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      className="h-auto max-w-full whitespace-normal py-1 text-left font-normal"
                      disabled={!onUseSuggestion}
                      onClick={() => onUseSuggestion?.(suggestion.text)}
                    >
                      {suggestion.text}
                    </Button>
                    {onContinueInNewConversation && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        className="text-muted-foreground"
                        onClick={() => onContinueInNewConversation(suggestion.text)}
                      >
                        在新会话中继续
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>

        {error && (
          <div className="space-y-1">
            <p className="flex items-start gap-1.5 text-sm break-words text-destructive">
              <TriangleAlert className="mt-0.5 size-4 shrink-0" />
              {error.message}
            </p>
            <p className="pl-[22px] text-xs text-muted-foreground">{runFailureAdvice(error.code)}</p>
          </div>
        )}
      </div>
      {!stick && (
        <div className="pointer-events-none sticky bottom-2 z-10 flex justify-end">
          <Button
            type="button"
            variant="secondary"
            size="xs"
            className="pointer-events-auto shadow-(--shadow-soft-sm)"
            onClick={scrollToBottom}
          >
            回到底部
          </Button>
        </div>
      )}
    </div>
  );
}
