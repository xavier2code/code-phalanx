import { randomBytes } from "node:crypto";
import { invites } from "@phalanx/db/schema";
import { db, pool } from "../db";
import { env } from "../env";

// 引导用：在还没有任何管理员时，直接用命令行生成第一个邀请链接
const days = Number(process.argv[2] ?? 7);
const email = process.argv[3] ?? null;
const code = randomBytes(24).toString("base64url");

const [invite] = await db
  .insert(invites)
  .values({
    code,
    email,
    note: "bootstrap",
    expiresAt: new Date(Date.now() + days * 24 * 60 * 60 * 1000),
  })
  .returning();

console.log(`register url: ${env.APP_BASE_URL}/register?invite=${invite.code}`);
console.log("首个通过邀请注册的用户会自动成为管理员。");
await pool.end();
