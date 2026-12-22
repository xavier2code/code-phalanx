import { useQuery } from "@tanstack/react-query";
import { ErrorState } from "@/components/empty-state";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { apiFetch, errorMessage } from "@/lib/api";
import type { SystemResources } from "@/lib/types";

const fmtPercent = (p: number | null) => (p == null ? "—" : `${p.toFixed(1)}%`);

const fmtBytes = (bytes: number): string => {
  if (!Number.isFinite(bytes) || bytes < 0) return "—";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const text =
    unit === 0 ? String(Math.round(value)) : value >= 100 ? value.toFixed(0) : value.toFixed(1);
  return `${text} ${units[unit]}`;
};

const fmtUptime = (sec: number): string => {
  if (!Number.isFinite(sec) || sec < 0) return "—";
  const days = Math.floor(sec / 86400);
  const hours = Math.floor((sec % 86400) / 3600);
  const minutes = Math.floor((sec % 3600) / 60);
  if (days > 0) return `${days} 天 ${hours} 小时`;
  if (hours > 0) return `${hours} 小时 ${minutes} 分钟`;
  return `${minutes} 分钟`;
};

const barClass = (percent: number | null) =>
  percent == null
    ? "bg-muted-foreground/40"
    : percent >= 85
      ? "bg-destructive"
      : percent >= 70
        ? "bg-warning"
        : "bg-primary";

function UsageBar({ percent }: { percent: number | null }) {
  const width = percent == null ? 0 : Math.min(100, Math.max(0, percent));
  return (
    <div className="h-2 overflow-hidden rounded-full bg-muted" aria-hidden="true">
      <div
        className={`bar-fill h-full rounded-full ${barClass(percent)}`}
        style={{ width: `${width}%` }}
      />
    </div>
  );
}

export function ServerResourcesPanel() {
  const resources = useQuery({
    queryKey: ["admin-resources"],
    queryFn: () => apiFetch<{ resources: SystemResources }>("/api/admin/resources"),
    refetchInterval: 5000,
  });

  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold">服务器资源</h2>
          <p className="text-xs text-muted-foreground tabular-nums">
            {resources.data
              ? `每 5 秒自动刷新 · 更新于 ${new Date(resources.data.resources.collectedAt).toLocaleTimeString("zh-CN")}`
              : "每 5 秒自动刷新"}
          </p>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={resources.isFetching}
          onClick={() => void resources.refetch()}
        >
          {resources.isFetching ? "刷新中…" : "立即刷新"}
        </Button>
      </div>

      {resources.isLoading && (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {Array.from({ length: 4 }).map((_, i) => (
            <Skeleton key={i} className="h-32 rounded-xl" />
          ))}
        </div>
      )}

      {resources.isError && (
        <Card>
          <ErrorState
            message={errorMessage(resources.error)}
            onRetry={() => void resources.refetch()}
          />
        </Card>
      )}

      {resources.data &&
        (() => {
          const { cpu, memory, disk, uptimeSec } = resources.data.resources;
          return (
            <>
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                <Card className="gap-0 py-4">
                  <CardContent className="space-y-2">
                    <p className="text-xs text-muted-foreground">CPU 使用率</p>
                    <p className="text-2xl font-semibold tabular-nums">
                      {fmtPercent(cpu.usagePercent)}
                    </p>
                    <UsageBar percent={cpu.usagePercent} />
                    <p className="text-xs text-muted-foreground tabular-nums">
                      {cpu.cores} 核 · 负载 {cpu.loadAvg.map((v) => v.toFixed(2)).join(" / ")}
                    </p>
                    <p className="text-xs text-muted-foreground">负载为 1 / 5 / 15 分钟平均</p>
                  </CardContent>
                </Card>

                <Card className="gap-0 py-4">
                  <CardContent className="space-y-2">
                    <p className="text-xs text-muted-foreground">内存使用率</p>
                    <p className="text-2xl font-semibold tabular-nums">
                      {fmtPercent(memory.usagePercent)}
                    </p>
                    <UsageBar percent={memory.usagePercent} />
                    <p className="text-xs text-muted-foreground tabular-nums">
                      已用 {fmtBytes(memory.usedBytes)} / {fmtBytes(memory.totalBytes)}
                    </p>
                    <p className="text-xs text-muted-foreground tabular-nums">
                      可用 {fmtBytes(memory.availableBytes)}
                      {memory.swapTotalBytes > 0
                        ? ` · 交换 ${fmtBytes(memory.swapUsedBytes)} / ${fmtBytes(memory.swapTotalBytes)}（${fmtPercent(memory.swapUsagePercent)}）`
                        : ""}
                    </p>
                  </CardContent>
                </Card>

                <Card className="gap-0 py-4">
                  <CardContent className="space-y-2">
                    <p className="text-xs text-muted-foreground">磁盘（数据盘）</p>
                    <p className="text-2xl font-semibold tabular-nums">
                      {fmtPercent(disk?.usagePercent ?? null)}
                    </p>
                    <UsageBar percent={disk?.usagePercent ?? null} />
                    {disk ? (
                      <>
                        <p className="text-xs text-muted-foreground tabular-nums">
                          已用 {fmtBytes(disk.usedBytes)} / {fmtBytes(disk.totalBytes)}
                        </p>
                        <p className="text-xs text-muted-foreground tabular-nums">
                          可用 {fmtBytes(disk.availableBytes)}
                        </p>
                      </>
                    ) : (
                      <p className="text-xs text-muted-foreground">无法读取磁盘信息</p>
                    )}
                  </CardContent>
                </Card>

                <Card className="gap-0 py-4">
                  <CardContent className="space-y-2">
                    <p className="text-xs text-muted-foreground">系统运行时间</p>
                    <p className="text-2xl font-semibold tabular-nums">{fmtUptime(uptimeSec)}</p>
                    <p className="text-xs text-muted-foreground">自服务器上次启动以来</p>
                  </CardContent>
                </Card>
              </div>

              <p className="text-xs text-muted-foreground">
                CPU、内存、负载与运行时间取自运行 api 容器的宿主机（容器共享内核，
                不受容器自身内存限额影响）；磁盘统计 DATA_DIR 所在分区。数据实时采集，不落库。
              </p>
            </>
          );
        })()}
    </section>
  );
}
