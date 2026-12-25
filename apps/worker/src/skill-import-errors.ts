/** 技能仓库导入：一次性容器失败的归一化。纯函数，不 import db / paths（加载时就解析 env，单测会炸）。
 *
 * skills CLI（simple-git）跑 `git clone --depth 1`，网络类错误不重试、直接把 git stderr 抛出来。
 * 国内到 GitHub 的链路很不稳：HTTP/2 常报「RPC failed; curl 16 Error in the HTTP2 framing layer /
 * expected flush after ref listing」，还会出现 Empty reply、连接重置、收包中途卡死。
 * worker 据此判定瞬态错误重跑容器，并给用户看可读摘要。 */

export const SKILL_IMPORT_MAX_ATTEMPTS = 3;
/** 重试前的等待（毫秒），下标 = 已失败次数 - 1 */
export const SKILL_IMPORT_RETRY_DELAYS_MS: readonly number[] = [3_000, 8_000];
/** 单次容器运行上限：CLI 自带的 block timeout 对收包中途卡死并不可靠，这里是真正的护栏 */
export const SKILL_IMPORT_ATTEMPT_TIMEOUT_MS = 150_000;

/** git / curl / CLI 的瞬态网络故障：重跑一次通常就能过 */
const TRANSIENT_PATTERNS: readonly RegExp[] = [
  /RPC failed/i,
  /\bcurl \d+\b/i,
  /HTTP\/?2/i,
  /expected flush after ref listing/i,
  /Connection (was )?(reset|refused|timed out)/i,
  /Remote end hung up unexpectedly/i,
  /early EOF/i,
  /Empty reply/i,
  /Could not resolve host/i,
  /Temporary failure in name resolution/i,
  /Operation timed out/i,
  /timed out/i,
  /SSL_ERROR_SYSCALL/i,
  /unexpected disconnect/i,
  /transfer closed with outstanding/i,
];

/** 给用户看的摘要上限；worker 写库前还会再截一次 */
const MAX_SUMMARY_CHARS = 600;
const HEAD_KEEP = 200;
const TAIL_KEEP = 400;

interface ContainerFailure {
  message: string;
  stderr: string;
  /** worker 自己的超时把 docker 客户端杀掉了：多半是收包中途卡死，同样是瞬态 */
  killed: boolean;
}

function asText(value: unknown): string {
  if (typeof value === "string") return value;
  if (Buffer.isBuffer(value)) return value.toString("utf8");
  return "";
}

function describe(err: unknown): ContainerFailure {
  const e = err as Partial<{ message: unknown; stderr: unknown; killed: unknown }> | null | undefined;
  return {
    message: asText(e?.message) || String(err ?? ""),
    stderr: asText(e?.stderr),
    killed: e?.killed === true,
  };
}

/** 去掉 execFile 的「Command failed: docker run …」整条命令行（含容器名、固定 IP、宿主机路径） */
function meaningfulLines(text: string): string {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("Command failed:"))
    .join("\n");
}

export function isTransientCloneError(err: unknown): boolean {
  const f = describe(err);
  if (f.killed) return true;
  const text = f.stderr || f.message;
  return TRANSIENT_PATTERNS.some((re) => re.test(text));
}

/** 只保留 git / CLI 的 stderr（没有时退回 message），过长保留开头 + 结尾（git 的 fatal 在最后一行），
 *  加中文前缀说明是否已重试。 */
export function summarizeImportFailure(err: unknown, attempts = 1): string {
  const f = describe(err);
  let text = meaningfulLines(f.stderr) || meaningfulLines(f.message);
  if (f.killed) {
    const seconds = Math.round(SKILL_IMPORT_ATTEMPT_TIMEOUT_MS / 1000);
    const suffix = text ? `（${text.slice(-TAIL_KEEP)}）` : "";
    const prefix = attempts > 1 ? `仓库克隆超时（已重试 ${attempts - 1} 次，每次 ${seconds} 秒内都没能完成，到 GitHub 的链路太慢或中断）` : `仓库克隆超时（${seconds} 秒内未完成，到 GitHub 的链路太慢或中断）`;
    return prefix + suffix;
  }
  text = text || "未知错误";
  if (text.length > MAX_SUMMARY_CHARS) text = `${text.slice(0, HEAD_KEEP)} … ${text.slice(-TAIL_KEEP)}`;
  const transient = TRANSIENT_PATTERNS.some((re) => re.test(text));
  const prefix = !transient
    ? "仓库导入失败："
    : attempts > 1
      ? `仓库克隆失败（已重试 ${attempts - 1} 次，到 GitHub 的网络仍不稳定）：`
      : "仓库克隆失败（到 GitHub 的网络波动）：";
  return prefix + text;
}
