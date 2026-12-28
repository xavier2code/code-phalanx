import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { ErrorState } from "@/components/empty-state";
import { Card, CardContent } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { apiFetch, errorMessage } from "@/lib/api";
import type { AdminUsage } from "@/lib/types";

const fmtNum = (n: number) => n.toLocaleString("en-US");
const fmtUsd = (n: number) => `$${n.toFixed(4)}`;
const fmtRate = (r: number | null) => (r == null ? "—" : `${(r * 100).toFixed(1)}%`);
const fmtDuration = (ms: number | null) => {
  if (ms == null) return "—";
  return ms >= 60000 ? `${(ms / 60000).toFixed(1)} 分钟` : `${(ms / 1000).toFixed(1)} 秒`;
};

/** 管理页：平台用量趋势与成员归因。 */
export function AdminUsagePanel() {
  const [usageDays, setUsageDays] = useState(30);
  const usage = useQuery({
    queryKey: ["admin-usage", usageDays],
    queryFn: () => apiFetch<AdminUsage>(`/api/admin/usage?days=${usageDays}`),
  });

  return (
      <section className="tab-panel space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-base font-semibold">用量统计</h2>
          <Select
            value={String(usageDays)}
            onValueChange={(value) => setUsageDays(Number(value))}
          >
            <SelectTrigger size="sm" className="w-[120px]" aria-label="统计周期">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {[7, 30, 90, 365].map((d) => (
                <SelectItem key={d} value={String(d)}>
                  近 {d} 天
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        {usage.isLoading && (
          <div className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              {Array.from({ length: 4 }).map((_, i) => (
                <Skeleton key={i} className="h-28 rounded-xl" />
              ))}
            </div>
            <Skeleton className="h-64 rounded-xl" />
          </div>
        )}
        {usage.isError && (
          <Card>
            <ErrorState
              message={errorMessage(usage.error)}
              onRetry={() => void usage.refetch()}
            />
          </Card>
        )}
        {usage.data &&
          (() => {
            const { summary: s, byUser, byDay } = usage.data;
            const activeDays = byDay.filter((d) => d.runs > 0);
            const maxCost = Math.max(...activeDays.map((d) => d.costUsd), 0);
            const maxRuns = Math.max(...activeDays.map((d) => d.runs), 1);
            return (
              <>
                <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                  <Card className="gap-0 py-4">
                    <CardContent>
                      <p className="text-xs text-muted-foreground">运行次数</p>
                      <p className="mt-1 text-2xl font-semibold tabular-nums">{s.runs}</p>
                      <p className="mt-1 text-xs text-muted-foreground">
                        成功 {s.succeeded} · 失败 {s.failed} · 取消 {s.canceled} · 超时{" "}
                        {s.timedOut}
                        {s.active > 0 ? ` · 进行中 ${s.active}` : ""}
                      </p>
                    </CardContent>
                  </Card>
                  <Card className="gap-0 py-4">
                    <CardContent>
                      <p className="text-xs text-muted-foreground">成功率（已结束运行）</p>
                      <p className="mt-1 text-2xl font-semibold tabular-nums">
                        {fmtRate(s.successRate)}
                      </p>
                      <p className="mt-1 text-xs text-muted-foreground">
                        平均耗时 {fmtDuration(s.avgDurationMs)}
                      </p>
                    </CardContent>
                  </Card>
                  <Card className="gap-0 py-4">
                    <CardContent>
                      <p className="text-xs text-muted-foreground">估算费用（BYOK）</p>
                      <p className="mt-1 text-2xl font-semibold tabular-nums">
                        {fmtUsd(s.costUsd)}
                      </p>
                      <p className="mt-1 text-xs text-muted-foreground">
                        按模型定价估算，实际以供应商账单为准
                      </p>
                    </CardContent>
                  </Card>
                </div>
                <p className="text-xs text-muted-foreground">
                  Token 总量 {fmtNum(s.totalTokens)}（输入 {fmtNum(s.inputTokens)} · 输出 {fmtNum(s.outputTokens)} · 缓存读 {fmtNum(s.cacheReadTokens)} · 缓存写 {fmtNum(s.cacheWriteTokens)}）
                </p>

                <Card>
                  <CardContent className="space-y-6">
                    <div>
                      <h3 className="mb-2 text-sm font-medium">按成员</h3>
                      {byUser.length === 0 ? (
                        <p className="text-sm text-muted-foreground">该时间段内暂无运行记录</p>
                      ) : (
                        <Table className="min-w-[820px]">
                          <TableHeader>
                            <TableRow className="hover:bg-transparent">
                              <TableHead>成员</TableHead>
                              <TableHead className="text-right">运行</TableHead>
                              <TableHead className="text-right">成功</TableHead>
                              <TableHead className="text-right">失败</TableHead>
                              <TableHead className="text-right">成功率</TableHead>
                              <TableHead className="text-right">费用</TableHead>
                              <TableHead className="text-right">最近运行</TableHead>
                            </TableRow>
                          </TableHeader>
                          <TableBody>
                            {byUser.map((u) => (
                              <TableRow key={u.userId}>
                                <TableCell className="py-2.5">
                                  <p className="text-sm">{u.name || "—"}</p>
                                  <p className="text-xs text-muted-foreground">{u.email}</p>
                                </TableCell>
                                <TableCell className="text-right tabular-nums">{u.runs}</TableCell>
                                <TableCell className="text-right tabular-nums">{u.succeeded}</TableCell>
                                <TableCell className="text-right tabular-nums">{u.failed}</TableCell>
                                <TableCell className="text-right tabular-nums">
                                  {fmtRate(u.successRate)}
                                </TableCell>
                                <TableCell className="text-right tabular-nums">
                                  {fmtUsd(u.costUsd)}
                                </TableCell>
                                <TableCell className="text-right text-xs whitespace-nowrap text-muted-foreground">
                                  {u.lastRunAt
                                    ? new Date(u.lastRunAt).toLocaleString("zh-CN")
                                    : "—"}
                                </TableCell>
                              </TableRow>
                            ))}
                          </TableBody>
                        </Table>
                      )}
                    </div>

                    <div>
                      <h3 className="mb-2 text-sm font-medium">
                        按日期（北京时间，仅有运行记录的日期）
                      </h3>
                      {activeDays.length === 0 ? (
                        <p className="text-sm text-muted-foreground">该时间段内暂无运行记录</p>
                      ) : (
                        <ul className="max-h-72 space-y-1.5 overflow-y-auto pr-1">
                          {[...activeDays].reverse().map((d) => {
                            const width =
                              maxCost > 0
                                ? (d.costUsd / maxCost) * 100
                                : (d.runs / maxRuns) * 100;
                            return (
                              <li
                                key={d.date}
                                className="grid grid-cols-[56px_1fr_auto] items-center gap-3 text-xs tabular-nums"
                              >
                                <span className="text-muted-foreground">{d.date.slice(5)}</span>
                                <span className="h-2 overflow-hidden rounded-full bg-muted">
                                  <span
                                    className="bar-fill block h-full rounded-full bg-primary"
                                    style={{ width: `${Math.max(width, 2)}%` }}
                                  />
                                </span>
                                <span className="text-right text-muted-foreground">
                                  {d.runs} 次 · {fmtUsd(d.costUsd)}
                                </span>
                              </li>
                            );
                          })}
                        </ul>
                      )}
                    </div>
                  </CardContent>
                </Card>
              </>
            );
          })()}
      </section>
  );
}
