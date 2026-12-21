import { QueryCache, QueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { errorMessage } from "./api";

/** QueryClient 单例。
 *
 * - 查询失败统一在 QueryCache.onError 出 toast：查询可经 meta.errorLabel 自定义文案，
 *   meta.silentError 静默（页面仍可自行展示 ErrorState）。
 * - staleTime 5min / gcTime 30min + placeholderData 保留上次数据：切页命中缓存秒开，换 key 不闪骨架。
 */
export const queryClient = new QueryClient({
  queryCache: new QueryCache({
    onError: (error, query) => {
      if (query.meta?.silentError) return;
      const label = (query.meta?.errorLabel as string | undefined) ?? "数据加载失败";
      toast.error(errorMessage(error) || label);
    },
  }),
  defaultOptions: {
    queries: {
      staleTime: 5 * 60_000,
      gcTime: 30 * 60_000,
      refetchOnWindowFocus: false,
      retry: 1,
      placeholderData: (prev: unknown) => prev,
    },
  },
});
