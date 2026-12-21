-- Code Phalanx — initial schema (PostgreSQL 16+)
-- 说明：auth 四张表按 better-auth 核心 schema（snake_case）手写，drizzle adapter 用 usePlural。
-- 主键约定：users.id 为 text（better-auth 生成）；业务表 id 为 uuid。

-- ============================ auth ============================

CREATE TABLE users (
  id             text PRIMARY KEY,
  name           text NOT NULL,
  email          text NOT NULL UNIQUE,
  email_verified boolean NOT NULL DEFAULT false,
  image          text,
  role           text NOT NULL DEFAULT 'member' CHECK (role IN ('member', 'admin')),
  status         text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE sessions (
  id         text PRIMARY KEY,
  expires_at timestamptz NOT NULL,
  token      text NOT NULL UNIQUE,
  ip_address text,
  user_agent text,
  user_id    text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX sessions_user_id_idx ON sessions(user_id);

CREATE TABLE accounts (
  id                       text PRIMARY KEY,
  account_id               text NOT NULL,
  provider_id              text NOT NULL,
  user_id                  text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  access_token             text,
  refresh_token            text,
  id_token                 text,
  access_token_expires_at  timestamptz,
  refresh_token_expires_at timestamptz,
  scope                    text,
  password                 text,
  created_at               timestamptz NOT NULL DEFAULT now(),
  updated_at               timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX accounts_user_id_idx ON accounts(user_id);

CREATE TABLE verifications (
  id         text PRIMARY KEY,
  identifier text NOT NULL,
  value      text NOT NULL,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- ============================ 邀请 ============================

CREATE TABLE invites (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code       text NOT NULL UNIQUE,
  email      text,
  note       text,
  created_by text REFERENCES users(id),
  expires_at timestamptz NOT NULL,
  used_by    text REFERENCES users(id),
  used_at    timestamptz,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX invites_created_at_idx ON invites(created_at DESC);

-- ============================ 模型凭据（BYOK） ============================

CREATE TABLE provider_credentials (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider        text NOT NULL,
  label           text NOT NULL DEFAULT '',
  base_url        text,
  api_kind        text,
  api_key_enc     bytea NOT NULL,
  key_last4       text NOT NULL,
  default_model   text,
  thinking_level  text,
  is_default      boolean NOT NULL DEFAULT false,
  last_test_status text CHECK (last_test_status IN ('ok', 'failed')),
  last_test_error text,
  last_tested_at  timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CHECK (provider <> 'custom' OR base_url IS NOT NULL)
);
CREATE INDEX provider_credentials_user_idx ON provider_credentials(user_id);
CREATE UNIQUE INDEX provider_credentials_one_default
  ON provider_credentials(user_id) WHERE is_default;

-- ============================ 项目 / 材料 ============================

CREATE TABLE projects (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id           text NOT NULL REFERENCES users(id),
  name               text NOT NULL,
  goal               text,
  status             text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  agent_session_id   uuid NOT NULL DEFAULT gen_random_uuid(),
  current_version_id uuid,
  archived_at        timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX projects_owner_idx ON projects(owner_id, updated_at DESC);

CREATE TABLE materials (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id  uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  uploaded_by text NOT NULL REFERENCES users(id),
  filename    text NOT NULL,
  ext         text NOT NULL CHECK (ext IN ('docx', 'md', 'pdf')),
  mime        text,
  size_bytes  bigint NOT NULL,
  sha256      text NOT NULL,
  storage_key text NOT NULL,
  md_key      text,
  status      text NOT NULL DEFAULT 'pending'
              CHECK (status IN ('pending', 'converting', 'ready', 'failed')),
  error       text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX materials_project_idx ON materials(project_id, created_at);
CREATE INDEX materials_pending_idx ON materials(status) WHERE status IN ('pending', 'converting');

-- ============================ 运行 / 版本 / 事件 ============================

CREATE TABLE runs (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id          uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id             text NOT NULL REFERENCES users(id),
  status              text NOT NULL DEFAULT 'queued'
                      CHECK (status IN ('queued', 'preparing', 'running', 'publishing',
                                        'succeeded', 'failed', 'canceled', 'timed_out')),
  prompt              text NOT NULL,
  material_ids        uuid[] NOT NULL DEFAULT '{}',
  agent_session_id    uuid NOT NULL,
  provider            text NOT NULL,
  model               text NOT NULL,
  thinking_level      text,
  credential_id       uuid REFERENCES provider_credentials(id) ON DELETE SET NULL,
  version_id          uuid,
  worker_id           text,
  locked_at           timestamptz,
  container_id        text,
  cancel_requested_at timestamptz,
  started_at          timestamptz,
  finished_at         timestamptz,
  duration_ms         integer,
  error_code          text,
  error_message       text,
  input_tokens        integer NOT NULL DEFAULT 0,
  output_tokens       integer NOT NULL DEFAULT 0,
  cache_read_tokens   integer NOT NULL DEFAULT 0,
  cache_write_tokens  integer NOT NULL DEFAULT 0,
  cost_usd            numeric(12, 6) NOT NULL DEFAULT 0,
  turn_count          integer NOT NULL DEFAULT 0,
  tool_call_count     integer NOT NULL DEFAULT 0,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX runs_one_active_per_project ON runs(project_id)
  WHERE status IN ('queued', 'preparing', 'running', 'publishing');
CREATE INDEX runs_claim_idx ON runs(status, created_at) WHERE status = 'queued';
CREATE INDEX runs_project_idx ON runs(project_id, created_at DESC);
CREATE INDEX runs_user_idx ON runs(user_id, created_at DESC);

CREATE TABLE versions (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id  uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  run_id      uuid,
  version_no  integer NOT NULL,
  prompt      text,
  preview_key text NOT NULL,
  source_key  text NOT NULL,
  file_count  integer,
  total_bytes bigint,
  created_by  text REFERENCES users(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, version_no)
);
CREATE INDEX versions_project_idx ON versions(project_id, created_at DESC);

CREATE TABLE run_events (
  id         bigserial PRIMARY KEY,
  run_id     uuid NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  seq        integer NOT NULL,
  kind       text NOT NULL,
  payload    jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (run_id, seq)
);

-- 循环外键最后补
ALTER TABLE runs
  ADD CONSTRAINT runs_version_fk FOREIGN KEY (version_id) REFERENCES versions(id) ON DELETE SET NULL;
ALTER TABLE versions
  ADD CONSTRAINT versions_run_fk FOREIGN KEY (run_id) REFERENCES runs(id) ON DELETE SET NULL;
ALTER TABLE projects
  ADD CONSTRAINT projects_current_version_fk
  FOREIGN KEY (current_version_id) REFERENCES versions(id) ON DELETE SET NULL;
