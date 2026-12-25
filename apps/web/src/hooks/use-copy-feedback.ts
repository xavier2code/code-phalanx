import { useEffect, useRef, useState } from "react";

/** 复制后的短暂成功反馈；key 用于区分同一弹窗里的多个复制入口。 */
export function useCopyFeedback(resetMs = 2000) {
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => {
    if (timerRef.current) clearTimeout(timerRef.current);
  }, []);

  const copy = async (text: string, key = "default"): Promise<boolean> => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => setCopiedKey(null), resetMs);
      return true;
    } catch {
      return false;
    }
  };

  return { copiedKey, copy };
}
