/**
 * 和风天气（QWeather）共享纯逻辑：现象代码 → 天气图标类别（WeatherKind）、上游 JSON 归一化、单位换算。
 *
 * 浏览器与 Node 共用，不得 import 任何 Node API / DB / env。
 * 上游 v1 接口不返回 icon 字段，图标映射只能由这里维护；未知代码一律落到 unknown，
 * 因为和风会不断新增 / 修改现象代码，不能让新代码把顶栏打崩。
 */

export const WEATHER_KINDS = [
  "clear",
  "partly",
  "cloudy",
  "overcast",
  "rain",
  "heavy-rain",
  "thunder",
  "snow",
  "sleet",
  "fog",
  "haze",
  "dust",
  "hot",
  "cold",
  "unknown",
] as const;

export type WeatherKind = (typeof WEATHER_KINDS)[number];

const KIND_BY_CODE: Record<string, WeatherKind> = {
  "100": "clear",
  "101": "cloudy",
  "102": "partly",
  "103": "partly",
  "104": "overcast",
  "300": "rain",
  "301": "heavy-rain",
  "302": "thunder",
  "303": "thunder",
  "304": "thunder",
  "305": "rain",
  "306": "rain",
  "307": "heavy-rain",
  "308": "heavy-rain",
  "309": "rain",
  "310": "heavy-rain",
  "311": "heavy-rain",
  "312": "heavy-rain",
  "313": "sleet",
  "314": "rain",
  "315": "rain",
  "316": "heavy-rain",
  "317": "heavy-rain",
  "318": "heavy-rain",
  "399": "rain",
  "400": "snow",
  "401": "snow",
  "402": "snow",
  "403": "snow",
  "404": "sleet",
  "405": "sleet",
  "406": "sleet",
  "407": "snow",
  "408": "snow",
  "409": "snow",
  "410": "snow",
  "499": "snow",
  "500": "fog",
  "501": "fog",
  "502": "haze",
  "503": "dust",
  "504": "dust",
  "507": "dust",
  "508": "dust",
  "509": "fog",
  "510": "fog",
  "511": "haze",
  "512": "haze",
  "513": "haze",
  "514": "fog",
  "515": "fog",
  "900": "hot",
  "901": "cold",
  "999": "unknown",
};

export function weatherKind(code: unknown): WeatherKind {
  return KIND_BY_CODE[String(code ?? "").trim()] ?? "unknown";
}

export interface WeatherPlace {
  name: string;
  lat: number;
  lon: number;
}

export interface WeatherNow {
  observedAt: string | null;
  code: string;
  text: string;
  kind: WeatherKind;
  temperature: number;
  feelsLike: number;
  /** 百分比 0–100（上游给的是 0–1） */
  humidity: number;
  windCompass: string;
  /** m/s */
  windSpeed: number;
  windScale: number;
  /** mm */
  precipitation: number;
  uvIndex: number;
}

export interface WeatherDay {
  date: string;
  kind: WeatherKind;
  text: string;
  tempMax: number;
  tempMin: number;
}

export interface WeatherAlert {
  headline: string;
  description: string;
  severity: string;
  color: string;
  eventType: string;
  expireTime: string | null;
}

export interface WeatherSnapshot {
  place: WeatherPlace;
  now: WeatherNow;
  days: WeatherDay[];
  alerts: WeatherAlert[];
  /** 上游返回的署名 / 声明原文，逐条保留不改写（前端当前不展示） */
  attributions: string[];
}

function num(v: unknown): number {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : 0;
}

function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}

function obj(v: unknown): Record<string, unknown> {
  return v !== null && typeof v === "object" ? (v as Record<string, unknown>) : {};
}

/** 上游量值统一是 { value, unit }，也兼容直接给数字 */
function measure(v: unknown): number {
  if (typeof v === "number") return v;
  return num(obj(v).value);
}

/** 坐标最多两位小数（和风路径参数限制），同时用作缓存键 */
export function roundCoord(v: number): number {
  return Math.round(v * 100) / 100;
}

export function weatherCacheKey(lat: number, lon: number): string {
  return `${roundCoord(lat)},${roundCoord(lon)}`;
}

export function formatTemp(v: number): string {
  return `${Math.round(v)}°`;
}

const COMPASS_TEXT: Record<string, string> = {
  n: "北风",
  nne: "北东北风",
  ne: "东北风",
  ene: "东东北风",
  e: "东风",
  ese: "东东南风",
  se: "东南风",
  sse: "南东南风",
  s: "南风",
  ssw: "南西南风",
  sw: "西南风",
  wsw: "西西南风",
  w: "西风",
  wnw: "西西北风",
  nw: "西北风",
  nnw: "北西北风",
  vrb: "旋转风",
  none: "无风",
};

export function windText(compass: unknown, scale: unknown): string {
  const dir = COMPASS_TEXT[str(compass).toLowerCase()] ?? "";
  const s = num(scale);
  if (!dir && s <= 0) return "无风";
  return s > 0 ? `${dir} ${s} 级`.trim() : dir;
}

export function uvText(uv: number): string {
  if (uv <= 2) return "低";
  if (uv <= 5) return "中等";
  if (uv <= 7) return "高";
  if (uv <= 10) return "很高";
  return "极高";
}

export function normalizeNow(raw: unknown): WeatherNow | null {
  const r = obj(raw);
  const condition = obj(r.condition);
  const code = str(condition.code);
  if (!code && !condition.text) return null;
  const wind = obj(r.wind);
  return {
    observedAt: str(r.validTime) || null,
    code,
    text: str(condition.text),
    kind: weatherKind(code),
    temperature: measure(r.temperature),
    feelsLike: measure(r.feelsLike),
    humidity: Math.round(num(r.humidity) * 100),
    windCompass: str(obj(wind.direction).compass),
    windSpeed: measure(wind.speed),
    windScale: num(wind.scale),
    precipitation: measure(obj(r.precipitation).amount),
    uvIndex: num(r.uvIndex),
  };
}

export function normalizeDays(raw: unknown, limit = 3): WeatherDay[] {
  const days = obj(raw).days;
  if (!Array.isArray(days)) return [];
  const out: WeatherDay[] = [];
  for (const item of days.slice(0, limit)) {
    const d = obj(item);
    // 白天现象代表这一天；夜间只用来兜底温度
    const daytime = obj(d.daytime);
    const condition = obj(daytime.condition);
    const code = str(condition.code);
    const date = str(d.forecastStartTime).slice(0, 10);
    if (!date) continue;
    out.push({
      date,
      kind: weatherKind(code),
      text: str(condition.text),
      tempMax: measure(d.temperatureMax ?? daytime.temperatureMax),
      tempMin: measure(d.temperatureMin ?? obj(d.nighttime).temperatureMin),
    });
  }
  return out;
}

export function normalizeAlerts(raw: unknown): WeatherAlert[] {
  const alerts = obj(raw).alerts;
  if (!Array.isArray(alerts)) return [];
  const out: WeatherAlert[] = [];
  for (const item of alerts) {
    const a = obj(item);
    // cancel 性质的预警是「撤销通知」，不是生效预警
    if (str(obj(a.messageType).code) === "cancel") continue;
    const headline = str(a.headline);
    if (!headline) continue;
    out.push({
      headline,
      description: str(a.description),
      severity: str(a.severity) || "unknown",
      color: str(obj(a.color).code),
      eventType: str(obj(a.eventType).name),
      expireTime: str(a.expireTime) || null,
    });
  }
  return out;
}

/** 多个接口的 attributions 合并去重，保持出现顺序 */
export function mergeAttributions(...raws: unknown[]): string[] {
  const seen = new Set<string>();
  for (const raw of raws) {
    const list = obj(obj(raw).metadata).attributions;
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      const text = str(item).trim();
      if (text) seen.add(text);
    }
  }
  return [...seen];
}

export interface CityCandidate {
  name: string;
  lat: number;
  lon: number;
  adm2: string;
  adm1: string;
  country: string;
}

/** GeoAPI 仍是 v2，lat/lon 是字符串；只取展示与定位需要的字段，不落库不缓存 */
export function normalizeCities(raw: unknown, limit = 10): CityCandidate[] {
  const list = obj(raw).location;
  if (!Array.isArray(list)) return [];
  const out: CityCandidate[] = [];
  for (const item of list.slice(0, limit)) {
    const c = obj(item);
    const name = str(c.name);
    const lat = Number(c.lat);
    const lon = Number(c.lon);
    if (!name || !Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    if (lat < -90 || lat > 90 || lon < -180 || lon > 180) continue;
    out.push({
      name,
      lat: roundCoord(lat),
      lon: roundCoord(lon),
      adm2: str(c.adm2),
      adm1: str(c.adm1),
      country: str(c.country),
    });
  }
  return out;
}

/** 候选行副标题：城市 · 上级行政区 · 国家（去掉与城市名重复的部分） */
export function citySubtitle(c: CityCandidate): string {
  return [c.adm2, c.adm1, c.country].filter((p) => p && p !== c.name).join(" · ");
}

/**
 * 管理员填写的 API Host 规范化：只接受主机名，拒绝路径 / 凭据 / IP 字面量 / 内网名。
 * API 会真的去 fetch 这个主机，所以这里挡掉指向内网与云元数据的写法。
 */
export function normalizeWeatherHost(input: string): string | null {
  const raw = input.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/+$/, "");
  if (!raw || /[/\\?#@:]/.test(raw)) return null;
  if (!/^[a-z0-9.-]+$/.test(raw)) return null;
  if (!raw.includes(".") || raw.includes("..") || raw.startsWith(".") || raw.endsWith(".") || raw.startsWith("-") || raw.endsWith("-")) return null;
  if (/^\d+\.\d+\.\d+\.\d+$/.test(raw)) return null;
  const blocked = ["localhost", "metadata", "instance-data"];
  if (blocked.includes(raw) || raw.endsWith(".localhost") || raw.endsWith(".local") || raw.endsWith(".internal")) return null;
  return raw;
}