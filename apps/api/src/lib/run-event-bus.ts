/** 运行事件通知总线：API 进程共享一个 Postgres LISTEN 连接，按 runId 分发给 SSE。
 * NOTIFY 只承载 runId；事件内容仍由 SSE 按 lastSeq 补拉。连接断开时自动重连，
 * 路由另有低频兜底查询，因此即使丢通知也不会丢事件。
 */
import pg from "pg";
import { RUN_EVENT_NOTIFY_CHANNEL } from "@phalanx/shared";
import { env } from "../env";

type Listener = () => void;

export class RunEventBus {
  private client: pg.Client | null = null;
  private connecting: Promise<void> | null = null;
  private ready = false;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private closed = false;
  private listeners = new Map<string, Set<Listener>>();

  subscribe(runId: string, listener: Listener): () => void {
    if (this.closed) return () => {};
    const set = this.listeners.get(runId) ?? new Set<Listener>();
    set.add(listener);
    this.listeners.set(runId, set);
    void this.ensure();
    return () => {
      const current = this.listeners.get(runId);
      current?.delete(listener);
      if (current?.size === 0) this.listeners.delete(runId);
    };
  }

  private async ensure(): Promise<void> {
    if (this.closed || this.ready || this.listeners.size === 0) return;
    if (this.connecting) return this.connecting;
    const client = new pg.Client({ connectionString: env.DATABASE_URL });
    this.client = client;
    client.on("notification", (message) => {
      if (message.channel !== RUN_EVENT_NOTIFY_CHANNEL) return;
      const runId = message.payload?.trim() ?? "";
      for (const listener of this.listeners.get(runId) ?? []) {
        try { listener(); } catch { /* 单个 SSE 客户端不能拖垮总线 */ }
      }
    });
    client.on("error", (err) => this.handleDisconnect(client, err));
    client.on("end", () => this.handleDisconnect(client));

    this.connecting = (async () => {
      try {
        await client.connect();
        // 通道名是代码里的固定常量，不来自用户输入
        await client.query(`LISTEN ${RUN_EVENT_NOTIFY_CHANNEL}`);
        if (this.client !== client || this.closed) {
          await client.end().catch(() => {});
          return;
        }
        this.ready = true;
      } catch (err) {
        this.handleDisconnect(client, err);
      } finally {
        this.connecting = null;
      }
    })();
    return this.connecting;
  }

  private handleDisconnect(client: pg.Client, err?: unknown): void {
    if (this.client !== client) return;
    this.ready = false;
    this.client = null;
    void client.end().catch(() => {});
    if (err) console.warn("[api] run event listener disconnected:", (err as Error).message);
    if (this.closed || this.listeners.size === 0 || this.reconnectTimer) return;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.ensure();
    }, 1000);
  }

  async close(): Promise<void> {
    this.closed = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    this.listeners.clear();
    const client = this.client;
    this.client = null;
    this.ready = false;
    if (client) await client.end().catch(() => {});
  }
}

export const runEventBus = new RunEventBus();
