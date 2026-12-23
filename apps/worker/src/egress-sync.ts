/**
 * 出站白名单同步：定期把「开关 + 域名列表」解析成 IP 并应用到 iptables。
 *
 * - 默认关闭：不创建任何规则，Pi 容器可以访问任意外网。
 * - 开启后：每分钟重新解析一次，解析失败时保持现有规则（不清空）。
 * - 自定义供应商的 Base URL 主机名自动加入，避免管理员开启后自定义 Key 立即失效。
 */
import { pool } from "./db";
import { EGRESS_SYNC_INTERVAL_MS, resolveEgressHosts } from "./egress-rules";
import { buildEgressHosts, mergeResolvedIps } from "@phalanx/shared";
import { applyEgressRules, detectDnsServers } from "./egress-iptables";

export interface EgressSyncResult {
  changed: boolean;
  enabled: boolean;
  hostCount: number;
  ipCount: number;
  errors: string[];
}

let lastSyncAt = 0;
let lastResult: EgressSyncResult | null = null;
let syncing = false;

interface ConfigRow {
  enabled: boolean;
  custom_hosts: string[] | null;
  base_url: string[] | null;
}

async function readConfig(): Promise<{ enabled: boolean; customHosts: string[]; providerBaseUrls: string[] }> {
  const { rows } = await pool.query<ConfigRow>(
    `SELECT s.egress_allowlist_enabled AS enabled,
            (SELECT array_agg(DISTINCT c.base_url) FROM provider_credentials c WHERE c.base_url IS NOT NULL) AS base_url,
            CASE WHEN jsonb_typeof(s.egress_allowlist) = 'array'
                 THEN ARRAY(SELECT jsonb_array_elements_text(s.egress_allowlist)) END AS custom_hosts
       FROM platform_settings s WHERE s.id = 1`,
  );
  const row = rows[0];
  return {
    enabled: row?.enabled ?? false,
    customHosts: row?.custom_hosts ?? [],
    providerBaseUrls: row?.base_url ?? [],
  };
}

async function readPreviousIps(): Promise<string[]> {
  const { rows } = await pool.query<{ ips: string[] | null }>("SELECT ips::text[] AS ips FROM egress_allowlist_state WHERE id = 1");
  return rows[0]?.ips ?? [];
}

async function persistState(hosts: string[], ips: string[], errors: string[]): Promise<void> {
  await pool.query(
    `INSERT INTO egress_allowlist_state (id, hosts, ips, synced_at, last_error)
     VALUES (1, $1::jsonb, $2::jsonb, now(), $3)
     ON CONFLICT (id) DO UPDATE SET hosts = $1::jsonb, ips = $2::jsonb, synced_at = now(), last_error = $3`,
    [JSON.stringify(hosts), JSON.stringify(ips), errors.length > 0 ? errors.join("; ").slice(0, 2000) : null],
  );
}

/** 最多每 EGRESS_SYNC_INTERVAL_MS 同步一次；force 用于启动 / 管理员保存设置后立即生效 */
export async function syncEgressRules(force = false): Promise<EgressSyncResult | null> {
  if (syncing) return lastResult;
  if (!force && Date.now() - lastSyncAt < EGRESS_SYNC_INTERVAL_MS) return lastResult;
  syncing = true;
  try {
    const config = await readConfig();
    const dnsServers = await detectDnsServers();
    if (!config.enabled) {
      const applied = await applyEgressRules(false, [], dnsServers);
      await pool.query(`UPDATE egress_allowlist_state SET synced_at = now(), last_error = NULL WHERE id = 1`);
      lastResult = { changed: applied.changed, enabled: false, hostCount: 0, ipCount: 0, errors: [] };
      lastSyncAt = Date.now();
      if (applied.changed) console.log("[worker] egress allowlist disabled: outbound unrestricted");
      return lastResult;
    }

    const hosts = buildEgressHosts(config.customHosts, config.providerBaseUrls);
    const { ips, errors } = await resolveEgressHosts(hosts);
    const merged = mergeResolvedIps(await readPreviousIps(), ips, errors);
    const applied = await applyEgressRules(true, merged, dnsServers);
    await persistState(hosts.map((h) => h.host), merged, errors);
    lastResult = { changed: applied.changed, enabled: true, hostCount: hosts.length, ipCount: merged.length, errors };
    lastSyncAt = Date.now();
    if (applied.changed) console.log(`[worker] egress allowlist applied: ${hosts.length} hosts, ${merged.length} ips`);
    if (errors.length > 0) console.warn(`[worker] egress allowlist: ${errors.length} host(s) failed to resolve, keeping previous rules`);
    return lastResult;
  } catch (err) {
    console.error("[worker] egress allowlist sync failed:", (err as Error).message);
    lastResult = { ...(lastResult ?? { changed: false, enabled: false, hostCount: 0, ipCount: 0, errors: [] }), errors: [(err as Error).message] };
    return lastResult;
  } finally {
    syncing = false;
  }
}

/** 当前同步状态，供管理页展示 */
export function lastEgressSync(): EgressSyncResult | null {
  return lastResult;
}

/** API 保存设置时会把 synced_at 置空；空闲 tick 看到后跳过限频立即同步 */
export async function egressNeedsSync(): Promise<boolean> {
  try {
    const { rows } = await pool.query<{ synced_at: Date | null }>("SELECT synced_at FROM egress_allowlist_state WHERE id = 1");
    return rows[0] != null && rows[0].synced_at == null;
  } catch {
    return false;
  }
}
