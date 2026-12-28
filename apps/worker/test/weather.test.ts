import assert from "node:assert/strict";
import { generateKeyPairSync, verify as cryptoVerify } from "node:crypto";
import {
  citySubtitle,
  formatTemp,
  mergeAttributions,
  normalizeAlerts,
  normalizeCities,
  normalizeDays,
  normalizeNow,
  normalizeWeatherHost,
  roundCoord,
  uvText,
  weatherCacheKey,
  weatherKind,
  windText,
} from "@phalanx/shared";
import { signQWeatherJwt } from "@phalanx/shared/weather-jwt";

// --- 现象代码 → 像素 GIF 类别 -------------------------------------------------
assert.equal(weatherKind("100"), "clear");
assert.equal(weatherKind("102"), "partly");
assert.equal(weatherKind("103"), "partly");
assert.equal(weatherKind("101"), "cloudy");
assert.equal(weatherKind("104"), "overcast");
assert.equal(weatherKind("305"), "rain");
assert.equal(weatherKind("310"), "heavy-rain");
assert.equal(weatherKind("302"), "thunder");
assert.equal(weatherKind("313"), "sleet");
assert.equal(weatherKind("404"), "sleet");
assert.equal(weatherKind("401"), "snow");
assert.equal(weatherKind("501"), "fog");
assert.equal(weatherKind("512"), "haze");
assert.equal(weatherKind("507"), "dust");
assert.equal(weatherKind("900"), "hot");
assert.equal(weatherKind("901"), "cold");
assert.equal(weatherKind(100), "clear", "数字代码也要认");
console.log("✓ 现象代码映射覆盖晴 / 云 / 雨 / 雪 / 雷 / 雾霾沙尘 / 冷热");

// 和风会不断新增代码：未知一律兜底，不能抛也不能返回 undefined
for (const code of ["1234", "", null, undefined, "abc", 999999]) {
  assert.equal(weatherKind(code), "unknown", `未知代码 ${String(code)} 必须落到 unknown`);
}
assert.equal(weatherKind("999"), "unknown");
console.log("✓ 未知 / 新增现象代码兜底 unknown，不会打崩顶栏");

// --- 实时天气归一化（按官方 v1 响应示例） -------------------------------------
const currentRaw = {
  metadata: { tag: "t1", attributions: ["https://developer.qweather.com/attribution.html"] },
  validTime: "2024-05-31T03:15Z",
  condition: { text: "少云", code: "102" },
  temperature: { value: 31.71, unit: "°C" },
  feelsLike: { value: 33.64, unit: "°C" },
  humidity: 0.69,
  wind: { direction: { degree: 226, compass: "sw" }, speed: { value: 4.74, unit: "m/s" }, scale: 3 },
  precipitation: { amount: { value: 0, unit: "mm" }, intensity: { value: 0, unit: "mm/h" }, type: "none" },
  uvIndex: 3,
};
const now = normalizeNow(currentRaw)!;
assert.equal(now.kind, "partly");
assert.equal(now.text, "少云");
assert.equal(now.temperature, 31.71);
assert.equal(now.feelsLike, 33.64);
assert.equal(now.humidity, 69, "上游 0–1 要换算成百分比");
assert.equal(now.windCompass, "sw");
assert.equal(now.windScale, 3);
assert.equal(now.windSpeed, 4.74);
assert.equal(now.uvIndex, 3);
assert.equal(now.observedAt, "2024-05-31T03:15Z");
assert.equal(normalizeNow(null), null);
assert.equal(normalizeNow({}), null);
assert.equal(normalizeNow({ condition: { text: "晴" } })?.kind, "unknown", "只有文案没有代码也要能显示");
console.log("✓ 实时天气：量值取 value、湿度换百分比、缺数据返回 null");

assert.equal(windText("sw", 3), "西南风 3 级");
assert.equal(windText("none", 0), "无风");
assert.equal(windText("", 0), "无风");
assert.equal(windText("nne", 2), "北东北风 2 级");
assert.equal(uvText(1), "低");
assert.equal(uvText(4), "中等");
assert.equal(uvText(7), "高");
assert.equal(uvText(9), "很高");
assert.equal(uvText(13), "极高");
assert.equal(formatTemp(6.4), "6°");
assert.equal(formatTemp(-2.6), "-3°");
console.log("✓ 风向 / 紫外线 / 温度文案");

// --- 逐日预报 ---------------------------------------------------------------
const dailyRaw = {
  metadata: { attributions: ["https://developer.qweather.com/attribution.html", "逐日数据声明"] },
  days: [
    {
      forecastStartTime: "2024-08-10T22:00Z",
      temperatureMax: { value: 29.94 },
      temperatureMin: { value: 20.93 },
      daytime: { condition: { text: "小雨", code: "305" } },
      nighttime: { condition: { text: "晴间多云", code: "103" }, temperatureMin: { value: 19.95 } },
    },
    {
      forecastStartTime: "2024-08-11T22:00Z",
      temperatureMax: { value: 29.24 },
      temperatureMin: { value: 19.72 },
      daytime: { condition: { text: "多云", code: "101" } },
    },
    { forecastStartTime: "2024-08-12T22:00Z", daytime: { condition: { text: "晴", code: "100" } } },
    { forecastStartTime: "2024-08-13T22:00Z", daytime: { condition: { text: "晴", code: "100" } } },
  ],
};
const days = normalizeDays(dailyRaw);
assert.equal(days.length, 3, "默认只取 3 天");
assert.deepEqual(days[0], {
  date: "2024-08-10",
  kind: "rain",
  text: "小雨",
  tempMax: 29.94,
  tempMin: 20.93,
});
assert.equal(days[1].kind, "cloudy");
assert.equal(days[2].tempMax, 0, "缺温度按 0 处理而不是 NaN");
assert.deepEqual(normalizeDays(null), []);
assert.deepEqual(normalizeDays({ days: "x" }), []);
assert.deepEqual(normalizeDays({ days: [{ daytime: { condition: { code: "100" } } }] }), [], "没有日期的条目丢弃");
console.log("✓ 逐日预报：取白天现象、截断 3 天、脏数据不产生 NaN");

// --- 预警 -------------------------------------------------------------------
const alertRaw = {
  metadata: { attributions: ["预警数据可能存在延迟，以官方发布为准。"] },
  alerts: [
    {
      headline: "临桂区气象台更新大风蓝色预警信号",
      description: "预计未来 24 小时内出现 6 级以上大风",
      severity: "minor",
      color: { code: "blue" },
      eventType: { name: "大风", code: "1006" },
      messageType: { code: "update" },
      expireTime: "2025-10-25T11:19+08:00",
    },
    { headline: "已撤销的预警", messageType: { code: "cancel" } },
    { description: "没有标题", messageType: { code: "alert" } },
  ],
};
const alerts = normalizeAlerts(alertRaw);
assert.equal(alerts.length, 1, "cancel 是撤销通知，不是生效预警");
assert.equal(alerts[0].color, "blue");
assert.equal(alerts[0].eventType, "大风");
assert.equal(alerts[0].severity, "minor");
assert.deepEqual(normalizeAlerts({ metadata: { zeroResult: true } }), []);
console.log("✓ 预警：过滤 cancel 与无标题条目，保留颜色 / 类型 / 严重度");

// --- 署名合并 ---------------------------------------------------------------
assert.deepEqual(mergeAttributions(currentRaw, dailyRaw, alertRaw), [
  "https://developer.qweather.com/attribution.html",
  "逐日数据声明",
  "预警数据可能存在延迟，以官方发布为准。",
]);
assert.deepEqual(mergeAttributions(null, {}), []);
assert.deepEqual(mergeAttributions({ metadata: { attributions: ["  ", "a", "a"] } }), ["a"]);
console.log("✓ attributions 跨接口去重合并，空白丢弃（许可要求必须同屏展示）");

// --- 坐标与缓存键 -----------------------------------------------------------
assert.equal(roundCoord(30.5928), 30.59);
assert.equal(roundCoord(114.3055), 114.31);
assert.equal(weatherCacheKey(30.5928, 114.3055), "30.59,114.31");
assert.equal(weatherCacheKey(30.591, 114.309), weatherCacheKey(30.5928, 114.3055), "两位小数内共用缓存");
console.log("✓ 坐标按两位小数归一（上游路径参数限制），同城命中同一缓存键");

// --- 城市搜索 ---------------------------------------------------------------
const geoRaw = {
  code: "200",
  location: [
    { name: "武汉", id: "101200101", lat: "30.59280", lon: "114.30550", adm2: "武汉", adm1: "湖北省", country: "中国" },
    { name: "武昌", lat: "30.55", lon: "114.31", adm2: "武汉", adm1: "湖北省", country: "中国" },
    { name: "坏数据", lat: "abc", lon: "114.31" },
    { name: "越界", lat: "999", lon: "0" },
    { lat: "30.1", lon: "114.1" },
  ],
};
const cities = normalizeCities(geoRaw);
assert.equal(cities.length, 2);
assert.deepEqual(cities[0], {
  name: "武汉",
  lat: 30.59,
  lon: 114.31,
  adm2: "武汉",
  adm1: "湖北省",
  country: "中国",
});
assert.equal(citySubtitle(cities[0]), "湖北省 · 中国", "与城市名重复的上级行政区要去掉");
assert.deepEqual(normalizeCities({ code: "404" }), []);
console.log("✓ GeoAPI：字符串坐标转数字并归一，非法 / 越界 / 无名条目丢弃");

// --- API Host 规范化 --------------------------------------------------------
assert.equal(normalizeWeatherHost("abcxyz.qweatherapi.com"), "abcxyz.qweatherapi.com");
assert.equal(normalizeWeatherHost(" HTTPS://ABCXYZ.QWeatherAPI.com/ "), "abcxyz.qweatherapi.com");
for (const bad of [
  "",
  "localhost",
  "http://localhost",
  "127.0.0.1",
  "169.254.169.254",
  "metadata.google.internal",
  "foo.local",
  "host/path",
  "host:8080",
  "user@host.com",
  "host..com",
  ".host.com",
  "host.com.",
  "no-dot",
  "host.com?q=1",
]) {
  assert.equal(normalizeWeatherHost(bad), null, `必须拒绝 ${bad}`);
}
console.log("✓ API Host 只接受主机名，挡掉内网 / 云元数据 / 带路径端口凭据的写法");

// --- JWT 签名 ---------------------------------------------------------------
const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const issuedAt = 1703912430;
const token = signQWeatherJwt(
  { keyId: "ABCDE12345", issuer: "Q12345ABCD", projectId: "ABCDE23456", privateKeyPem: pem },
  issuedAt,
);
const [h, p, s] = token.split(".");
assert.ok(h && p && s, "必须是 header.payload.signature 三段");
for (const part of [h, p, s]) {
  assert.match(part, /^[A-Za-z0-9_-]+$/, "必须是 Base64URL，不能出现 + / =");
}
const header = JSON.parse(Buffer.from(h, "base64url").toString("utf8"));
const payload = JSON.parse(Buffer.from(p, "base64url").toString("utf8"));
assert.deepEqual(header, { alg: "EdDSA", kid: "ABCDE12345" });
assert.deepEqual(payload, {
  iss: "Q12345ABCD",
  sub: "ABCDE23456",
  iat: issuedAt - 30,
  exp: issuedAt + 900,
});
assert.ok(!("typ" in header), "保留字段 typ 不能出现");
assert.ok(!("aud" in payload) && !("nbf" in payload), "保留字段 aud / nbf 不能出现");
assert.ok(payload.exp - payload.iat <= 86400, "有效期不得超过上游允许的 24 小时");
assert.ok(
  cryptoVerify(null, Buffer.from(`${h}.${p}`), publicKey, Buffer.from(s, "base64url")),
  "签名必须能被对应公钥验签",
);
assert.ok(
  !cryptoVerify(null, Buffer.from(`${h}.${p}x`), publicKey, Buffer.from(s, "base64url")),
  "篡改 payload 后验签必须失败",
);
console.log("✓ JWT：EdDSA / Base64URL / iat 回拨 30 秒 / 无保留字段 / 公钥可验签");

console.log("ALL PASSED");