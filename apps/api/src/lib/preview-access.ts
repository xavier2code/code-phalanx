/**
 * 预览访问凭证与分享密码。
 *
 * 平台 cookie 绝不能共享到预览域（生成页面是 agent 写的不可信代码），所以：
 *   平台登录 → 签发 5 分钟的 exchange grant → 预览域 /access/<grant>
 *   → 换发仅属于预览域、HttpOnly 的 2 小时 member cookie。
 * 分享链接则用随机 bearer token；通过密码校验后种 share cookie，
 * forward_auth 每次查库，因此撤销 / 过期立即生效。
 */
import {
  createHash,
  createHmac,
  hkdfSync,
  randomBytes,
  scrypt as scryptCb,
  timingSafeEqual,
} from "node:crypto";
import { promisify } from "node:util";
import { encryptSecret } from "@phalanx/shared/crypto";
import { env } from "../env";

const scrypt = promisify(scryptCb) as (
  password: string,
  salt: Buffer,
  keylen: number,
) => Promise<Buffer>;

const PREVIEW_KEY = Buffer.from(
  hkdfSync("sha256", env.BETTER_AUTH_SECRET, "code-phalanx-preview", "access-v1", 32),
);

export const PREVIEW_COOKIE = "phalanx_preview";
export const SHARE_COOKIE = "phalanx_share";
export const EXCHANGE_TTL_SEC = 5 * 60;
export const MEMBER_COOKIE_TTL_SEC = 2 * 60 * 60;

interface GrantPayload {
  typ: "exchange" | "member";
  projectId: string;
  versionId: string;
  /** Unix 秒 */
  exp: number;
}

function sign(encoded: string): string {
  return createHmac("sha256", PREVIEW_KEY).update(encoded).digest("base64url");
}

function issueGrant(payload: GrantPayload): string {
  const encoded = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${encoded}.${sign(encoded)}`;
}

export function issueExchangeGrant(projectId: string, versionId: string): string {
  return issueGrant({
    typ: "exchange",
    projectId,
    versionId,
    exp: Math.floor(Date.now() / 1000) + EXCHANGE_TTL_SEC,
  });
}

export function issueMemberCookie(projectId: string, versionId: string): string {
  return issueGrant({
    typ: "member",
    projectId,
    versionId,
    exp: Math.floor(Date.now() / 1000) + MEMBER_COOKIE_TTL_SEC,
  });
}

export function verifyGrant(
  token: string,
  typ: GrantPayload["typ"],
): GrantPayload | null {
  const [encoded, provided, extra] = token.split(".");
  if (!encoded || !provided || extra) return null;
  const expected = Buffer.from(sign(encoded));
  const actual = Buffer.from(provided);
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return null;
  try {
    const payload = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")) as GrantPayload;
    if (payload.typ !== typ) return null;
    if (typeof payload.exp !== "number" || payload.exp <= Math.floor(Date.now() / 1000)) return null;
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    if (!uuid.test(payload.projectId) || !uuid.test(payload.versionId)) return null;
    return payload;
  } catch {
    return null;
  }
}

export function newShareToken(): string {
  return randomBytes(32).toString("base64url");
}

export function shareTokenHash(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function encryptShareToken(token: string): Buffer {
  return encryptSecret(token, env.CREDENTIALS_ENC_KEY);
}

export async function hashSharePassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const derived = await scrypt(password, salt, 32);
  return `scrypt:${salt.toString("base64url")}:${derived.toString("base64url")}`;
}

export async function verifySharePassword(password: string, encoded: string): Promise<boolean> {
  const [scheme, saltText, hashText, extra] = encoded.split(":");
  if (scheme !== "scrypt" || !saltText || !hashText || extra) return false;
  try {
    const expected = Buffer.from(hashText, "base64url");
    const actual = await scrypt(password, Buffer.from(saltText, "base64url"), expected.length);
    return expected.length === actual.length && timingSafeEqual(expected, actual);
  } catch {
    return false;
  }
}

export function cookieValue(header: string | undefined, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq < 0) continue;
    if (part.slice(0, eq).trim() !== name) continue;
    try {
      return decodeURIComponent(part.slice(eq + 1).trim());
    } catch {
      return null;
    }
  }
  return null;
}

export function serializeCookie(name: string, value: string, maxAgeSec: number): string {
  const secure = env.PREVIEW_BASE_URL.startsWith("https:") ? "; Secure" : "";
  return `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.max(0, Math.floor(maxAgeSec))}${secure}`;
}
