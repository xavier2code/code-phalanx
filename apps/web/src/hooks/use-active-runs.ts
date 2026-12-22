import { useQuery } from "@tanstack/react-query";
import { apiFetch } from "@/lib/api";

export interface ActiveRunItem {
  id: string;
  projectId: string;
  projectName: string;
  status: string;
  prompt: string;
  createdAt: string;
  startedAt: string | null;
  userId: string;
  userName: string | null;
  /** 是否自己发起的（只有自己的才发完成通知） */
  isMine: boolean;
  /** 排队位置（1 = 下一个被执行）；非排队状态为 null */
  queuePosition?: number | null;
  /** 预计还要等多久（秒）；无法估算时为 null */
  estimatedWaitSec?: number | null;
}

export interface ActiveRunsResponse {
  /** 全局正在执行的任务数（preparing / running / publishing） */
  running: number;
  /** 全局排队中的任务数 */
  queued: number;
  /** worker 当前并发数（管理员可在管理页调整） */
  concurrency?: number;
  runs: ActiveRunItem[];
}

/**
 * 跨项目的活跃任务。任务由 worker 在服务端执行，离开项目页不会中断，
 * 所以顶栏常驻一个指示器 + 完成通知，而不是只在项目页里显示进度。
 */
export function useActiveRuns() {
  return useQuery({
    queryKey: ["active-runs"],
    queryFn: () => apiFetch<ActiveRunsResponse>("/api/runs/active"),
    // 有任务在跑时 5s 轮询；空闲时放慢到 20s（仍需感知「别人的任务占满并发」）
    refetchInterval: (q) => ((q.state.data?.runs.length ?? 0) > 0 ? 5000 : 20000),
  });
}
