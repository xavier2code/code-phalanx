import { toast } from "sonner";
import { runFailureAdvice } from "./run-advice";

function notificationSupported(): boolean {
  return typeof window !== "undefined" && "Notification" in window;
}

/**
 * 申请浏览器通知权限。**必须在用户手势里调用**（点「开始生成」时），
 * 否则 Chrome / Safari 会直接拒绝或静默忽略。
 */
export function requestNotifyPermission(): void {
  if (!notificationSupported()) return;
  if (Notification.permission !== "default") return;
  void Notification.requestPermission().catch(() => {
    // 用户拒绝或环境不支持：退化为站内 toast
  });
}

export interface RunFinishedNotice {
  runId: string;
  projectId: string;
  projectName: string;
  status: string;
  errorCode?: string | null;
  /** 跳到该运行的详情位置 */
  onOpen: (projectId: string, runId: string) => void;
}

/**
 * 运行结束通知：站内 toast 恒有（不依赖权限），浏览器通知在已授权时额外发一条。
 * 失败时带上 runFailureAdvice 的下一步建议——用户不在项目页时更需要知道该做什么。
 */
export function notifyRunFinished(n: RunFinishedNotice): void {
  const ok = n.status === "succeeded";
  const title = ok ? `「${n.projectName}」生成完成` : `「${n.projectName}」生成未成功`;
  const body = ok ? "点击查看预览" : runFailureAdvice(n.errorCode ?? null);
  const open = () => n.onOpen(n.projectId, n.runId);

  if (ok) {
    toast.success(title, { description: body, action: { label: "查看", onClick: open } });
  } else {
    toast.error(title, { description: body, action: { label: "查看", onClick: open } });
  }

  if (!notificationSupported() || Notification.permission !== "granted") return;
  try {
    const notification = new Notification(title, { body, tag: `phalanx-run-${n.runId}` });
    notification.onclick = () => {
      window.focus();
      open();
      notification.close();
    };
  } catch {
    // 某些环境（非 HTTPS、iframe 沙箱）构造 Notification 会抛错，toast 已经够用
  }
}
