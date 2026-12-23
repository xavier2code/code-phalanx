-- 出站网络白名单：默认关闭（Pi 容器可访问任意外网）。
-- 开启后只允许访问解析到 allowlist 的域名；解析结果缓存到 ip_ranges，供 worker 同步到 iptables。
ALTER TABLE platform_settings
  ADD COLUMN egress_allowlist_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN egress_allowlist jsonb NOT NULL DEFAULT '[]'::jsonb;

CREATE TABLE egress_allowlist_state (
  id          smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  hosts       jsonb NOT NULL DEFAULT '[]'::jsonb,
  ips         jsonb NOT NULL DEFAULT '[]'::jsonb,
  synced_at   timestamptz,
  last_error  text
);
