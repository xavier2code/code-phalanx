import type { Readable, Writable } from "node:stream";

export interface RpcResponse {
  type: "response";
  id?: string;
  command?: string;
  success: boolean;
  data?: unknown;
  error?: string;
}

type RecordHandler = (record: Record<string, any>) => void;

interface Pending {
  resolve: (res: RpcResponse) => void;
  reject: (err: Error) => void;
}

function rpcClosedError(message: string): Error & { code: string } {
  return Object.assign(new Error(message), { code: "pi_exited" });
}

/** Pi RPC 客户端：stdin 写 JSONL 命令，stdout 读 JSONL 响应与事件（见 pi docs/rpc.md） */
export class PiRpc {
  private buffer = "";
  private nextId = 0;
  private pending = new Map<string, Pending>();
  private handlers = new Set<RecordHandler>();
  private isClosed = false;
  private closeReason: Error | null = null;
  private resolveClosed!: () => void;

  /**
   * pi 的 stdout 关闭 / stdin 出错时 resolve。
   * 调用方用它和 agent_settled 竞速：pi 早退时快速落 failed，而不是等满 RUN_TIMEOUT_SEC。
   */
  readonly closed: Promise<void> = new Promise((resolve) => {
    this.resolveClosed = resolve;
  });

  constructor(
    private stdin: Writable,
    stdout: Readable,
  ) {
    stdout.setEncoding("utf8");
    stdout.on("data", (chunk: string) => this.feed(chunk));
    // pi 启动即退（模型 ID 非法 / auth.json 格式错）时 stdin 已销毁，
    // 再 write 会触发未捕获的 'error' 事件拖垮整个 worker；这里统一收口。
    stdin.on("error", (err) => this.markClosed(rpcClosedError(`pi stdin error: ${err.message}`)));
    stdout.on("end", () => this.markClosed(rpcClosedError("pi 进程已退出（stdout 关闭）")));
    stdout.on("error", (err) => this.markClosed(rpcClosedError(`pi stdout error: ${err.message}`)));
  }

  onRecord(handler: RecordHandler): () => void {
    this.handlers.add(handler);
    return () => this.handlers.delete(handler);
  }

  // 只按 LF 切分 JSONL；不要用 readline——它会把 U+2028/U+2029 也当行边界
  private feed(chunk: string): void {
    this.buffer += chunk;
    let idx: number;
    while ((idx = this.buffer.indexOf("\n")) >= 0) {
      const line = this.buffer.slice(0, idx).replace(/\r$/, "");
      this.buffer = this.buffer.slice(idx + 1);
      if (!line.trim()) continue;

      let record: Record<string, any>;
      try {
        record = JSON.parse(line);
      } catch {
        continue;
      }

      if (record.type === "response" && typeof record.id === "string") {
        const p = this.pending.get(record.id);
        if (p) {
          this.pending.delete(record.id);
          p.resolve(record as RpcResponse);
          continue;
        }
      }
      for (const handler of this.handlers) handler(record);
    }
  }

  private markClosed(err: Error): void {
    if (this.isClosed) return;
    this.isClosed = true;
    this.closeReason = err;
    for (const p of this.pending.values()) p.reject(err);
    this.pending.clear();
    this.resolveClosed();
  }

  send(command: Record<string, unknown>, timeoutMs = 20000): Promise<RpcResponse> {
    if (this.isClosed) {
      return Promise.reject(this.closeReason ?? new Error("pi rpc closed"));
    }
    const id = `cmd-${++this.nextId}`;
    return new Promise<RpcResponse>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`rpc command ${String(command.type)} timed out`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (res) => {
          clearTimeout(timer);
          resolve(res);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });
      this.stdin.write(`${JSON.stringify({ id, ...command })}\n`);
    });
  }

  prompt(message: string): Promise<RpcResponse> {
    return this.send({ type: "prompt", message }, 60000);
  }

  steer(message: string): Promise<RpcResponse> {
    return this.send({ type: "steer", message });
  }

  followUp(message: string): Promise<RpcResponse> {
    return this.send({ type: "follow_up", message });
  }

  abort(): Promise<RpcResponse> {
    return this.send({ type: "abort" }, 10000);
  }

  getSessionStats(): Promise<RpcResponse> {
    return this.send({ type: "get_session_stats" }, 30000);
  }

  compact(customInstructions?: string, timeoutMs = 300000): Promise<RpcResponse> {
    return this.send(
      { type: "compact", ...(customInstructions ? { customInstructions } : {}) },
      timeoutMs,
    );
  }

  newSession(): Promise<RpcResponse> {
    return this.send({ type: "new_session" }, 60000);
  }

  closeStdin(): void {
    if (!this.isClosed) this.stdin.end();
  }
}
