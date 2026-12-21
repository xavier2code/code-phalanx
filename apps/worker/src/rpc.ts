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

/** Pi RPC 客户端：stdin 写 JSONL 命令，stdout 读 JSONL 响应与事件（见 pi docs/rpc.md） */
export class PiRpc {
  private buffer = "";
  private nextId = 0;
  private pending = new Map<string, (res: RpcResponse) => void>();
  private handlers = new Set<RecordHandler>();

  constructor(
    private stdin: Writable,
    stdout: Readable,
  ) {
    stdout.setEncoding("utf8");
    stdout.on("data", (chunk: string) => this.feed(chunk));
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
        const resolve = this.pending.get(record.id);
        if (resolve) {
          this.pending.delete(record.id);
          resolve(record as RpcResponse);
          continue;
        }
      }
      for (const handler of this.handlers) handler(record);
    }
  }

  send(command: Record<string, unknown>, timeoutMs = 20000): Promise<RpcResponse> {
    const id = `cmd-${++this.nextId}`;
    return new Promise<RpcResponse>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`rpc command ${String(command.type)} timed out`));
      }, timeoutMs);
      this.pending.set(id, (res) => {
        clearTimeout(timer);
        resolve(res);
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

  closeStdin(): void {
    this.stdin.end();
  }
}
