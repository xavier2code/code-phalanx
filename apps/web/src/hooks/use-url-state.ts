import { useCallback } from "react";
import { useSearchParams } from "react-router-dom";

/**
 * 字符串状态与 URL query 双向同步（replace，不新增历史记录）。
 * 搜索、筛选等可分享状态写进 URL：刷新不丢、链接可分享；
 * 空值自动删除对应参数，保持 URL 干净。
 */
export function useUrlState(key: string, fallback = ""): [string, (next: string) => void] {
  const [params, setParams] = useSearchParams();
  const value = params.get(key) ?? fallback;

  const setValue = useCallback(
    (next: string) => {
      setParams(
        (prev) => {
          const p = new URLSearchParams(prev);
          if (next) p.set(key, next);
          else p.delete(key);
          return p;
        },
        // 输入类状态高频变更，replace 防止历史记录爆炸
        { replace: true },
      );
    },
    [key, setParams],
  );

  return [value, setValue];
}
