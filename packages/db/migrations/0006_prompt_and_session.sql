-- 项目级提示词模板 + 手动会话管理。
-- 会话操作独立排队，并由 worker 与 runs 互相排除，避免同一会话被两个 pi 进程同时写。
CREATE TABLE prompt_templates (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name       text NOT NULL,
  prompt     text NOT NULL,
  created_by text REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, name)
);
CREATE INDEX prompt_templates_project_idx ON prompt_templates(project_id, created_at DESC);

ALTER TABLE projects
  ADD COLUMN session_stats jsonb,
  ADD COLUMN session_stats_updated_at timestamptz;

CREATE TABLE session_operations (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id      uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id         text NOT NULL REFERENCES users(id),
  kind            text NOT NULL CHECK (kind IN ('compact', 'reset')),
  status          text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'succeeded', 'failed')),
  credential_id   uuid REFERENCES provider_credentials(id) ON DELETE SET NULL,
  provider        text,
  model           text,
  thinking_level  text,
  custom_instructions text,
  result          jsonb,
  error           text,
  cost_usd        numeric(12,6) NOT NULL DEFAULT 0,
  input_tokens    integer NOT NULL DEFAULT 0,
  output_tokens   integer NOT NULL DEFAULT 0,
  cache_read_tokens integer NOT NULL DEFAULT 0,
  cache_write_tokens integer NOT NULL DEFAULT 0,
  started_at      timestamptz,
  finished_at     timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX session_operations_one_active_per_project
  ON session_operations(project_id) WHERE status IN ('queued', 'running');
CREATE INDEX session_operations_claim_idx
  ON session_operations(status, created_at) WHERE status = 'queued';
CREATE INDEX session_operations_project_idx
  ON session_operations(project_id, created_at DESC);
