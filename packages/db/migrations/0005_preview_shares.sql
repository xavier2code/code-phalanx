-- 对外分享链接：/s/<token> 可带数字密码与有效期，撤销后立即失效。
-- token 同时保存 SHA-256（请求时索引）与 AES-256-GCM 密文（列表里再次复制链接）；
-- 不明文存库。访问统计按北京时间自然日聚合，不保存 IP / UA。
CREATE TABLE preview_shares (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id      uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  version_id      uuid NOT NULL REFERENCES versions(id) ON DELETE CASCADE,
  token_hash      text NOT NULL UNIQUE,
  token_enc       bytea NOT NULL,
  password_hash   text,
  expires_at      timestamptz NOT NULL,
  revoked_at      timestamptz,
  failed_attempts integer NOT NULL DEFAULT 0,
  locked_until    timestamptz,
  visit_count     integer NOT NULL DEFAULT 0,
  last_visited_at timestamptz,
  created_by      text REFERENCES users(id) ON DELETE SET NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX preview_shares_project_idx ON preview_shares(project_id, created_at DESC);
CREATE INDEX preview_shares_version_idx ON preview_shares(version_id);

CREATE TABLE preview_share_visits (
  share_id   uuid NOT NULL REFERENCES preview_shares(id) ON DELETE CASCADE,
  day        date NOT NULL,
  visits     integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (share_id, day)
);
