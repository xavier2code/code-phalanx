-- 顶栏天气（和风天气）：平台级服务配置 + 成员自选城市。
-- 服务默认关闭；私钥只存 AES-GCM 密文，接口永不回传。
ALTER TABLE platform_settings ADD COLUMN weather_enabled boolean NOT NULL DEFAULT false;
ALTER TABLE platform_settings ADD COLUMN weather_api_host text;
ALTER TABLE platform_settings ADD COLUMN weather_key_id text;
ALTER TABLE platform_settings ADD COLUMN weather_issuer text;
ALTER TABLE platform_settings ADD COLUMN weather_project_id text;
ALTER TABLE platform_settings ADD COLUMN weather_private_key_enc bytea;

-- 只存成员选定的这一个地点（GeoAPI 数据不得批量缓存 / 建索引）
ALTER TABLE users ADD COLUMN weather_city text;
ALTER TABLE users ADD COLUMN weather_lat double precision;
ALTER TABLE users ADD COLUMN weather_lon double precision;