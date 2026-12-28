import { eq, sql } from "drizzle-orm";
import { platformSettings } from "@phalanx/db/schema";
import {
  mergeAttributions,
  normalizeAlerts,
  normalizeCities,
  normalizeDays,
  normalizeNow,
  roundCoord,
  weatherCacheKey,
  type CityCandidate,
  type WeatherPlace,
  type WeatherSnapshot,
} from "@phalanx/shared";
import { decryptSecret } from "@phalanx/shared/crypto";
import { signQWeatherJwt, type QWeatherCredential } from "@phalanx/shared/weather-jwt";
import { db } from "../db";
import { env } from "../env";

const UPSTREAM_TIMEOUT_MS = 8000;
/** 实时天气上游 5–10 分钟更新一次，官方建议缓存 10–30 分钟；取上限减少上游调用 */
const CACHE_TTL_MS = 30 * 60 * 1000;
/** 失败也短暂缓存，避免上游挂掉时每次刷新都打三个请求 */
const FAILURE_TTL_MS = 60 * 1000;
const CACHE_MAX = 200;

export interface WeatherServiceState {
  enabled: boolean;
  apiHost: string;
  keyId: string;
  issuer: string;
  projectId: string;
  hasPrivateKey: boolean;
  /** 开关打开且四项凭据齐全，顶栏才可能出现 */
  ready: boolean;
}

/** 只投影非密文字段；私钥是否存在用 SQL 判断，不把密文读进内存 */
export async function readWeatherService(): Promise<WeatherServiceState> {
  const [row] = await db
    .select({
      enabled: platformSettings.weatherEnabled,
      apiHost: platformSettings.weatherApiHost,
      keyId: platformSettings.weatherKeyId,
      issuer: platformSettings.weatherIssuer,
      projectId: platformSettings.weatherProjectId,
      hasPrivateKey: sql<boolean>`(${platformSettings.weatherPrivateKeyEnc} IS NOT NULL)`,
    })
    .from(platformSettings)
    .where(eq(platformSettings.id, 1));
  const state = {
    enabled: row?.enabled ?? false,
    apiHost: row?.apiHost ?? "",
    keyId: row?.keyId ?? "",
    issuer: row?.issuer ?? "",
    projectId: row?.projectId ?? "",
    hasPrivateKey: row?.hasPrivateKey ?? false,
  };
  return {
    ...state,
    ready:
      state.enabled &&
      Boolean(state.apiHost && state.keyId && state.issuer && state.projectId && state.hasPrivateKey),
  };
}

interface UpstreamCredential extends QWeatherCredential {
  apiHost: string;
}

async function loadCredential(): Promise<UpstreamCredential | null> {
  const [row] = await db
    .select({
      enabled: platformSettings.weatherEnabled,
      apiHost: platformSettings.weatherApiHost,
      keyId: platformSettings.weatherKeyId,
      issuer: platformSettings.weatherIssuer,
      projectId: platformSettings.weatherProjectId,
      privateKeyEnc: platformSettings.weatherPrivateKeyEnc,
    })
    .from(platformSettings)
    .where(eq(platformSettings.id, 1));
  if (
    !row?.enabled ||
    !row.apiHost ||
    !row.keyId ||
    !row.issuer ||
    !row.projectId ||
    !row.privateKeyEnc
  ) {
    return null;
  }
  try {
    return {
      apiHost: row.apiHost,
      keyId: row.keyId,
      issuer: row.issuer,
      projectId: row.projectId,
      privateKeyPem: decryptSecret(row.privateKeyEnc, env.CREDENTIALS_ENC_KEY),
    };
  } catch {
    // 密文损坏 / 换过 CREDENTIALS_ENC_KEY：当作未配置，不抛也不打印原因
    return null;
  }
}

/** 失败只记 HTTP 状态或错误名；URL / Token / 私钥一律不进日志 */
async function upstream(host: string, path: string, token: string): Promise<unknown | null> {
  try {
    const res = await fetch(`https://${host}${path}`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });
    if (!res.ok) {
      console.warn(`[weather] upstream HTTP ${res.status}`);
      return null;
    }
    return await res.json();
  } catch (err) {
    console.warn("[weather] upstream request failed:", (err as Error).name);
    return null;
  }
}

interface CacheEntry {
  at: number;
  ttl: number;
  data: WeatherSnapshot | null;
}

const cache = new Map<string, CacheEntry>();
const inflight = new Map<string, Promise<WeatherSnapshot | null>>();

function store(key: string, data: WeatherSnapshot | null, ttl: number): void {
  cache.set(key, { at: Date.now(), ttl, data });
  if (cache.size <= CACHE_MAX) return;
  const now = Date.now();
  for (const [k, v] of cache) {
    if (now - v.at >= v.ttl) cache.delete(k);
  }
  while (cache.size > CACHE_MAX) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

/** 管理员改完凭据立即生效，不用等缓存过期 */
export function clearWeatherCache(): void {
  cache.clear();
}

async function loadSnapshot(place: WeatherPlace, key: string): Promise<WeatherSnapshot | null> {
  const credential = await loadCredential();
  if (!credential) return null;
  let token: string;
  try {
    token = signQWeatherJwt(credential);
  } catch {
    console.warn("[weather] credential is not a usable Ed25519 private key");
    return null;
  }
  const lat = roundCoord(place.lat);
  const lon = roundCoord(place.lon);
  const query = "localTime=true&lang=zh";
  const host = credential.apiHost;
  const [current, daily, alerts] = await Promise.all([
    upstream(host, `/weather/v1/current/${lat}/${lon}?${query}`, token),
    upstream(host, `/weather/v1/daily/${lat}/${lon}?days=3&${query}`, token),
    upstream(host, `/weatheralert/v1/current/${lat}/${lon}?${query}`, token),
  ]);
  const now = normalizeNow(current);
  if (!now) {
    store(key, null, FAILURE_TTL_MS);
    return null;
  }
  const snapshot: WeatherSnapshot = {
    place: { name: place.name, lat, lon },
    now,
    // 逐日 / 预警拿不到就只少一块内容，不影响实时天气
    days: normalizeDays(daily),
    alerts: normalizeAlerts(alerts),
    attributions: mergeAttributions(current, daily, alerts),
  };
  store(key, snapshot, CACHE_TTL_MS);
  return snapshot;
}

export async function fetchWeather(place: WeatherPlace): Promise<WeatherSnapshot | null> {
  const key = weatherCacheKey(place.lat, place.lon);
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < hit.ttl) return hit.data;
  const pending = inflight.get(key);
  if (pending) return pending;
  const task = loadSnapshot(place, key).finally(() => inflight.delete(key));
  inflight.set(key, task);
  return task;
}

/** GeoAPI 数据不得批量缓存 / 落库，这里只做一次透传 */
export async function searchCities(query: string): Promise<CityCandidate[] | null> {
  const credential = await loadCredential();
  if (!credential) return null;
  let token: string;
  try {
    token = signQWeatherJwt(credential);
  } catch {
    return null;
  }
  const raw = await upstream(
    credential.apiHost,
    `/geo/v2/city/lookup?location=${encodeURIComponent(query)}&number=10&lang=zh`,
    token,
  );
  if (!raw) return null;
  return normalizeCities(raw);
}