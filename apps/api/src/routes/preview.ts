import { and, eq, sql } from "drizzle-orm";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { previewShareVisits, previewShares, versions } from "@phalanx/db/schema";
import { requireUser } from "../auth";
import { db } from "../db";
import { env } from "../env";
import { loadVisibleProject } from "../lib/access";
import { HttpError } from "../lib/errors";
import {
  EXCHANGE_TTL_SEC,
  MEMBER_COOKIE_TTL_SEC,
  PREVIEW_COOKIE,
  SHARE_COOKIE,
  cookieValue,
  issueExchangeGrant,
  issueMemberCookie,
  serializeCookie,
  shareTokenHash,
  verifyGrant,
  verifySharePassword,
} from "../lib/preview-access";

type ShareRow = typeof previewShares.$inferSelect;

const PREVIEW_HOST = new URL(env.PREVIEW_BASE_URL).host.toLowerCase();
const PREVIEW_ROOT = env.PREVIEW_BASE_URL.replace(/\/$/, "");
const PREVIEW_PATH_RE = /^\/p\/([0-9a-f-]{36})\/([0-9a-f-]{36})(\/.*)?$/i;
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

function assertPreviewHost(req: FastifyRequest): void {
  // 这两个入口只能在预览域换发 cookie；直接打 app 域不得把凭证种到平台域
  if ((req.headers.host ?? "").toLowerCase() !== PREVIEW_HOST) {
    throw new HttpError(404, "not_found", "页面不存在");
  }
}

function htmlPage(title: string, body: string): string {
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title}</title><style>
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;background:#111827;color:#e5e7eb;font:15px/1.6 system-ui,-apple-system,"PingFang SC","Microsoft YaHei",sans-serif}
main{width:min(360px,calc(100vw - 40px));padding:28px;border:1px solid #ffffff24;border-radius:16px;background:#ffffff0d}
h1{font-size:20px;margin:0 0 8px;color:#fff}p{margin:0 0 18px;color:#a7b0bf}form{display:grid;gap:12px}
input{height:44px;border-radius:9px;border:1px solid #ffffff30;background:#111827;color:#fff;padding:0 12px;font-size:20px;letter-spacing:.2em;text-align:center}
button{height:42px;border:0;border-radius:9px;background:#6366f1;color:#fff;font-weight:600;cursor:pointer}.error{color:#fca5a5;font-size:13px;margin:0}
</style></head><body><main>${body}</main></body></html>`;
}

function passwordPage(token: string, error = ""): string {
  return htmlPage(
    "输入访问密码",
    `<h1>这个演示受密码保护</h1><p>请输入分享者提供的访问密码</p>
${error ? `<p class="error">${error}</p>` : ""}
<form method="post" action="/s/${token}/unlock"><input name="password" type="password" inputmode="numeric" pattern="[0-9]{4,8}" minlength="4" maxlength="8" autocomplete="off" autofocus required aria-label="访问密码"><button type="submit">查看演示</button></form>`,
  );
}

function sendShareCookie(reply: FastifyReply, token: string, expiresAt: Date): void {
  const maxAge = Math.min(30 * 24 * 3600, Math.floor((expiresAt.getTime() - Date.now()) / 1000));
  reply.header("Set-Cookie", serializeCookie(SHARE_COOKIE, token, maxAge));
}

function redirect(reply: FastifyReply, location: string): FastifyReply {
  return reply.code(302).header("Location", location).header("Cache-Control", "no-store").send();
}

async function findShare(token: string): Promise<ShareRow | null> {
  if (!TOKEN_RE.test(token)) return null;
  const [share] = await db
    .select()
    .from(previewShares)
    .where(eq(previewShares.tokenHash, shareTokenHash(token)));
  return share ?? null;
}

function unavailable(share: ShareRow): "revoked" | "expired" | null {
  if (share.revokedAt) return "revoked";
  if (share.expiresAt.getTime() <= Date.now()) return "expired";
  return null;
}

function previewPath(projectId: string, versionId: string): string {
  return `/p/${projectId}/${versionId}/`;
}

async function recordVisit(shareId: string): Promise<void> {
  await db
    .update(previewShares)
    .set({
      visitCount: sql`${previewShares.visitCount} + 1`,
      lastVisitedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(eq(previewShares.id, shareId));
  await db
    .insert(previewShareVisits)
    .values({
      shareId,
      day: sql`(now() AT TIME ZONE 'Asia/Shanghai')::date`,
      visits: 1,
    })
    .onConflictDoUpdate({
      target: [previewShareVisits.shareId, previewShareVisits.day],
      set: { visits: sql`${previewShareVisits.visits} + 1`, updatedAt: new Date() },
    });
}

export async function previewRoutes(app: FastifyInstance) {
  // 密码页使用原生表单，不额外引入 formbody 依赖
  app.addContentTypeParser("application/x-www-form-urlencoded", { parseAs: "string" }, (_req, body, done) => {
    const params = new URLSearchParams(String(body));
    done(null, Object.fromEntries(params));
  });

  /** 平台内的预览入口：登录态只出现在 app 域，这里只负责签发一次性换证 grant */
  app.get("/api/projects/:id/versions/:versionId/preview", async (req, reply) => {
    const user = await requireUser(req);
    const projectId = z.uuid().parse((req.params as { id: string }).id);
    const versionId = z.uuid().parse((req.params as { versionId: string }).versionId);
    await loadVisibleProject(user, projectId);
    const [version] = await db
      .select({ id: versions.id })
      .from(versions)
      .where(and(eq(versions.id, versionId), eq(versions.projectId, projectId)));
    if (!version) throw new HttpError(404, "version_not_found", "版本不存在");
    const grant = issueExchangeGrant(projectId, versionId);
    return redirect(reply, `${PREVIEW_ROOT}/access/${grant}`);
  });

  /** 预览域换证：响应直接回浏览器，因此能种预览域自己的 HttpOnly cookie */
  app.get("/access/:grant", async (req, reply) => {
    assertPreviewHost(req);
    const grant = (req.params as { grant: string }).grant;
    const payload = verifyGrant(grant, "exchange");
    if (!payload) throw new HttpError(401, "preview_grant_invalid", "预览凭证已失效，请从平台重新打开");
    const [version] = await db
      .select({ id: versions.id })
      .from(versions)
      .where(and(eq(versions.id, payload.versionId), eq(versions.projectId, payload.projectId)));
    if (!version) throw new HttpError(404, "version_not_found", "版本不存在");
    reply.header(
      "Set-Cookie",
      serializeCookie(PREVIEW_COOKIE, issueMemberCookie(payload.projectId, payload.versionId), MEMBER_COOKIE_TTL_SEC),
    );
    return redirect(reply, previewPath(payload.projectId, payload.versionId));
  });

  app.get("/s/:token", async (req, reply) => {
    assertPreviewHost(req);
    const token = (req.params as { token: string }).token;
    const share = await findShare(token);
    const state = share ? unavailable(share) : "revoked";
    if (!share || state) {
      return reply
        .code(state === "expired" ? 410 : 404)
        .type("text/html; charset=utf-8")
        .send(htmlPage("链接不可用", `<h1>${state === "expired" ? "分享链接已过期" : "分享链接不存在或已撤销"}</h1><p>请联系分享者重新发送。</p>`));
    }
    if (share.passwordHash && cookieValue(req.headers.cookie, SHARE_COOKIE) !== token) {
      return reply.type("text/html; charset=utf-8").send(passwordPage(token));
    }
    sendShareCookie(reply, token, share.expiresAt);
    return redirect(reply, previewPath(share.projectId, share.versionId));
  });

  app.post("/s/:token/unlock", async (req, reply) => {
    assertPreviewHost(req);
    const token = (req.params as { token: string }).token;
    const share = await findShare(token);
    if (!share || unavailable(share) || !share.passwordHash) {
      return reply.code(404).type("text/html; charset=utf-8").send(htmlPage("链接不可用", "<h1>分享链接不可用</h1><p>请联系分享者重新发送。</p>"));
    }
    if (share.lockedUntil && share.lockedUntil.getTime() > Date.now()) {
      return reply.code(429).type("text/html; charset=utf-8").send(passwordPage(token, "尝试次数过多，请 10 分钟后再试"));
    }
    const body = z.object({ password: z.string().regex(/^\d{4,8}$/) }).parse(req.body);
    if (!(await verifySharePassword(body.password, share.passwordHash))) {
      const attempts = share.failedAttempts + 1;
      await db
        .update(previewShares)
        .set({
          failedAttempts: attempts >= 5 ? 0 : attempts,
          lockedUntil: attempts >= 5 ? new Date(Date.now() + 10 * 60 * 1000) : null,
          updatedAt: new Date(),
        })
        .where(eq(previewShares.id, share.id));
      return reply
        .code(401)
        .type("text/html; charset=utf-8")
        .send(passwordPage(token, attempts >= 5 ? "尝试次数过多，已锁定 10 分钟" : "密码不正确，请重试"));
    }
    await db
      .update(previewShares)
      .set({ failedAttempts: 0, lockedUntil: null, updatedAt: new Date() })
      .where(eq(previewShares.id, share.id));
    sendShareCookie(reply, token, share.expiresAt);
    return redirect(reply, previewPath(share.projectId, share.versionId));
  });

  /**
   * Caddy forward_auth 子请求。只鉴权，不服务文件。
   * 原始路径由 Caddy 放在 X-Original-URI；cookie 只在预览域存在。
   */
  app.get("/api/preview/auth", async (req, reply) => {
    reply.header("Cache-Control", "no-store");
    if (req.method !== "GET" && req.method !== "HEAD") return reply.code(405).send();
    const original = req.headers["x-original-uri"];
    const path = Array.isArray(original) ? original[0] : original;
    const match = path?.match(PREVIEW_PATH_RE);
    if (!match) return reply.code(400).type("text/plain; charset=utf-8").send("预览路径无效");
    const [, projectId, versionId] = match;
    const rest = match[3] ?? "";
    const isDocument = rest === "/" || rest === "/index.html";

    const member = cookieValue(req.headers.cookie, PREVIEW_COOKIE);
    const grant = member ? verifyGrant(member, "member") : null;
    if (grant?.projectId === projectId && grant.versionId === versionId) {
      return reply.code(200).send();
    }

    const token = cookieValue(req.headers.cookie, SHARE_COOKIE);
    const share = token ? await findShare(token) : null;
    if (
      share &&
      !unavailable(share) &&
      share.projectId === projectId &&
      share.versionId === versionId
    ) {
      // 静态资源不记访问；只把版本根文档（含 /index.html）算一次页面访问
      if (req.method === "GET" && isDocument) {
        try {
          await recordVisit(share.id);
        } catch (err) {
          req.log.error({ err }, "record preview visit failed");
        }
      }
      return reply.code(200).send();
    }
    return reply.code(401).type("text/plain; charset=utf-8").send("请通过平台或有效分享链接打开预览");
  });
}
