import { createPrivateKey } from "node:crypto";
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { platformSettings, users } from "@phalanx/db/schema";
import { normalizeWeatherHost } from "@phalanx/shared";
import { encryptSecret } from "@phalanx/shared/crypto";
import { requireAdmin, requireUser } from "../auth";
import { db } from "../db";
import { HttpError } from "../lib/errors";
import { clearWeatherCache, fetchWeather, readWeatherService, searchCities } from "../lib/weather";
import { env } from "../env";

const cityBody = z.object({
  name: z.string().trim().min(1).max(80),
  lat: z.number().min(-90).max(90),
  lon: z.number().min(-180).max(180),
});

const serviceBody = z
  .object({
    enabled: z.boolean().optional(),
    apiHost: z.string().trim().max(253).optional(),
    keyId: z.string().trim().max(64).optional(),
    issuer: z.string().trim().max(32).optional(),
    projectId: z.string().trim().max(64).optional(),
    /** 只写不读；留空表示保持已保存的私钥不变 */
    privateKey: z.string().trim().max(4096).optional(),
  })
  .refine((b) => Object.values(b).some((v) => v !== undefined && v !== ""), {
    message: "至少需要提供一项设置",
  });

const cityColumns = {
  weatherCity: users.weatherCity,
  weatherLat: users.weatherLat,
  weatherLon: users.weatherLon,
};

function serviceUnavailable(): HttpError {
  return new HttpError(503, "weather_unavailable", "天气服务尚未配置完成，请联系管理员");
}

export async function weatherRoutes(app: FastifyInstance) {
  // 任意登录用户可读：只暴露「是否就绪」，凭据与 API Host 一律不出这个接口
  app.get("/settings/weather", async (req) => {
    await requireUser(req);
    const { ready } = await readWeatherService();
    return { weather: { ready } };
  });

  app.get("/weather", async (req) => {
    const user = await requireUser(req);
    const [row] = await db.select(cityColumns).from(users).where(eq(users.id, user.id));
    if (!row?.weatherCity || row.weatherLat == null || row.weatherLon == null) {
      return { weather: null };
    }
    const { ready } = await readWeatherService();
    if (!ready) return { weather: null };
    const weather = await fetchWeather({
      name: row.weatherCity,
      lat: row.weatherLat,
      lon: row.weatherLon,
    });
    return { weather };
  });

  app.get("/weather/cities", async (req) => {
    await requireUser(req);
    const { q } = z.object({ q: z.string().trim().min(2).max(40) }).parse(req.query ?? {});
    const { ready } = await readWeatherService();
    if (!ready) throw serviceUnavailable();
    const cities = await searchCities(q);
    if (cities === null) {
      throw new HttpError(502, "weather_upstream_failed", "天气服务暂时不可用，请稍后再试");
    }
    return { cities };
  });

  app.put("/settings/weather-city", async (req) => {
    const user = await requireUser(req);
    const body = cityBody.parse(req.body);
    const { ready } = await readWeatherService();
    if (!ready) throw serviceUnavailable();
    const [row] = await db
      .update(users)
      .set({
        weatherCity: body.name,
        weatherLat: body.lat,
        weatherLon: body.lon,
        updatedAt: new Date(),
      })
      .where(eq(users.id, user.id))
      .returning(cityColumns);
    return { city: { name: row.weatherCity, lat: row.weatherLat, lon: row.weatherLon } };
  });

  app.delete("/settings/weather-city", async (req) => {
    const user = await requireUser(req);
    await db
      .update(users)
      .set({ weatherCity: null, weatherLat: null, weatherLon: null, updatedAt: new Date() })
      .where(eq(users.id, user.id));
    return { city: null };
  });

  app.get("/admin/settings/weather", async (req) => {
    await requireAdmin(req);
    return { weather: await readWeatherService() };
  });

  app.patch("/admin/settings/weather", async (req) => {
    const user = await requireAdmin(req);
    const body = serviceBody.parse(req.body);
    const values: Partial<typeof platformSettings.$inferInsert> = {
      updatedBy: user.id,
      updatedAt: new Date(),
    };

    if (body.enabled !== undefined) values.weatherEnabled = body.enabled;
    if (body.apiHost !== undefined && body.apiHost !== "") {
      const host = normalizeWeatherHost(body.apiHost);
      if (!host) {
        throw new HttpError(
          400,
          "invalid_weather_host",
          "API Host 格式无效：只填控制台给出的主机名（如 abcxyz.qweatherapi.com），不要带协议、端口或路径",
        );
      }
      values.weatherApiHost = host;
    }
    if (body.keyId !== undefined && body.keyId !== "") values.weatherKeyId = body.keyId;
    if (body.issuer !== undefined && body.issuer !== "") values.weatherIssuer = body.issuer;
    if (body.projectId !== undefined && body.projectId !== "") values.weatherProjectId = body.projectId;
    if (body.privateKey) {
      // 落库前先确认它真的是一把 Ed25519 私钥，免得管理员保存完才发现顶栏不出天气
      try {
        const key = createPrivateKey(body.privateKey);
        if (key.asymmetricKeyType !== "ed25519") {
          throw new HttpError(400, "invalid_weather_key", "私钥必须是 Ed25519 算法，和风天气不接受 RSA / EC 私钥");
        }
        values.weatherPrivateKeyEnc = encryptSecret(body.privateKey, env.CREDENTIALS_ENC_KEY);
      } catch (err) {
        if (err instanceof HttpError) throw err;
        throw new HttpError(
          400,
          "invalid_weather_key",
          "私钥格式无效：请粘贴 openssl genpkey -algorithm ED25519 生成的 PKCS8 PEM（-----BEGIN PRIVATE KEY----- 开头）",
        );
      }
    }

    await db
      .insert(platformSettings)
      .values({ id: 1, ...values })
      .onConflictDoUpdate({ target: platformSettings.id, set: values });
    clearWeatherCache();
    // 只回投影字段，私钥密文绝不进响应
    return { weather: await readWeatherService() };
  });
}