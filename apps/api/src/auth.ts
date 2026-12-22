import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { fromNodeHeaders } from "better-auth/node";
import type { FastifyRequest } from "fastify";
import { db, schema } from "./db";
import { env } from "./env";
import { HttpError } from "./lib/errors";

export const auth = betterAuth({
  appName: "Code Phalanx",
  baseURL: env.APP_BASE_URL,
  basePath: "/api/auth",
  secret: env.BETTER_AUTH_SECRET,
  trustedOrigins: [env.APP_BASE_URL],
  database: drizzleAdapter(db, {
    provider: "pg",
    schema,
    usePlural: true,
  }),
  emailAndPassword: {
    enabled: true,
    minPasswordLength: 10,
  },
  session: {
    // 勾选「记住我」时 cookie 持久 30 天；未勾选则由 better-auth 写浏览器会话 cookie（服务端 1 天过期）
    expiresIn: 60 * 60 * 24 * 30,
    updateAge: 60 * 60 * 24,
  },
  user: {
    additionalFields: {
      role: { type: "string", defaultValue: "member", input: false },
      status: { type: "string", defaultValue: "active", input: false },
      bio: { type: "string", defaultValue: "", input: false },
    },
  },
});

export interface SessionUser {
  id: string;
  email: string;
  name: string;
  image: string | null;
  bio: string;
  role: "member" | "admin";
  status: string;
}

export async function getSessionUser(req: FastifyRequest): Promise<SessionUser | null> {
  const session = await auth.api.getSession({
    headers: fromNodeHeaders(req.headers),
  });
  if (!session) return null;
  const user = session.user as unknown as SessionUser;
  if (user.status !== "active") return null;
  return user;
}

export async function requireUser(req: FastifyRequest): Promise<SessionUser> {
  const user = await getSessionUser(req);
  if (!user) throw new HttpError(401, "unauthorized", "未登录或会话已过期");
  return user;
}

export async function requireAdmin(req: FastifyRequest): Promise<SessionUser> {
  const user = await requireUser(req);
  if (user.role !== "admin") throw new HttpError(403, "forbidden", "需要管理员权限");
  return user;
}
