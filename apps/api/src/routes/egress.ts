import { eq, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { egressAllowlistState, platformSettings } from "@phalanx/db/schema";
import { requireAdmin, requireUser } from "../auth";
import { db } from "../db";
import { BUILTIN_INFRA_HOSTS, BUILTIN_PROVIDER_HOSTS, normalizeEgressHost } from "@phalanx/shared";
import { HttpError } from "../lib/errors";

const updateBody = z.object({
  enabled: z.boolean().optional(),
  /** 管理员额外允许的域名；整体替换。供应商、GitHub、npm/pypi 已内置，无需重复填写 */
  hosts: z.array(z.string().trim().min(1).max(253)).max(200).optional(),
}).refine((b) => b.enabled !== undefined || b.hosts !== undefined, { message: "至少需要提供 enabled 或 hosts" });

/** 读取并规范化管理员维护的额外域名；丢弃历史脏数据而不是让整个接口 500 */
async function readCustomHosts(): Promise<string[]> {
  const [row] = await db
    .select({ allowlist: platformSettings.egressAllowlist })
    .from(platformSettings)
    .where(eq(platformSettings.id, 1));
  const raw = Array.isArray(row?.allowlist) ? (row!.allowlist as unknown[]) : [];
  return raw
    .filter((v): v is string => typeof v === "string")
    .map((v) => normalizeEgressHost(v)?.host)
    .filter((v): v is string => Boolean(v));
}

export async function egressRoutes(app: FastifyInstance) {
  // 当前生效状态：任意登录用户可读，Pi 容器报错时用户能判断是不是出站被拦
  app.get("/settings/egress", async (req) => {
    await requireUser(req);
    const [settings] = await db
      .select({ enabled: platformSettings.egressAllowlistEnabled })
      .from(platformSettings)
      .where(eq(platformSettings.id, 1));
    const [state] = await db
      .select({
        hosts: egressAllowlistState.hosts,
        ipCount: sql<number>`jsonb_array_length(${egressAllowlistState.ips})::int`,
        syncedAt: egressAllowlistState.syncedAt,
        lastError: egressAllowlistState.lastError,
      })
      .from(egressAllowlistState)
      .where(eq(egressAllowlistState.id, 1));
    return {
      egress: {
        enabled: settings?.enabled ?? false,
        customHosts: await readCustomHosts(),
        builtinHosts: [...BUILTIN_PROVIDER_HOSTS, ...BUILTIN_INFRA_HOSTS],
        effectiveHosts: Array.isArray(state?.hosts) ? (state!.hosts as string[]) : [],
        ipCount: state?.ipCount ?? 0,
        syncedAt: state?.syncedAt ?? null,
        lastError: state?.lastError ?? null,
      },
    };
  });

  app.patch("/admin/settings/egress", async (req) => {
    const user = await requireAdmin(req);
    const body = updateBody.parse(req.body);
    if (body.hosts) {
      const invalid = body.hosts.filter((raw) => normalizeEgressHost(raw) === null);
      if (invalid.length > 0) {
        throw new HttpError(400, "invalid_egress_host", `以下域名格式无效：${invalid.join("、")}。只填主机名或 IPv4/网段，不要带协议、端口或路径`);
      }
    }
    // 落库前统一规范化（小写、去末尾点），避免界面显示与实际规则不一致
    const customHosts = body.hosts ? body.hosts.map((raw) => normalizeEgressHost(raw)!.host) : await readCustomHosts();
    if (body.hosts && new Set(customHosts).size !== customHosts.length) {
      throw new HttpError(400, "invalid_egress_host", "域名列表存在重复项");
    }
    const enabled = body.enabled ?? ((await db.select({ enabled: platformSettings.egressAllowlistEnabled }).from(platformSettings).where(eq(platformSettings.id, 1)))[0]?.enabled ?? false);
    const values = { egressAllowlistEnabled: enabled, egressAllowlist: customHosts, updatedBy: user.id, updatedAt: new Date() };
    await db.insert(platformSettings).values({ id: 1, ...values }).onConflictDoUpdate({ target: platformSettings.id, set: values });
    // 清空 synced_at 作为「待同步」信号；worker 空闲 tick 看到后立即应用，而不是等下一分钟
    await db.insert(egressAllowlistState).values({ id: 1 }).onConflictDoUpdate({
      target: egressAllowlistState.id,
      set: { syncedAt: null },
    });
    return { egress: { enabled, customHosts } };
  });
}
