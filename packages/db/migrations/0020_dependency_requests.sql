-- Agent 依赖申请、系统级精确版本白名单与 Run 等待 / 恢复。
CREATE TABLE dependency_whitelist (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name        text NOT NULL,
  version     text NOT NULL,
  enabled     boolean NOT NULL DEFAULT true,
  note        text,
  created_by  text REFERENCES users(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (name, version)
);

CREATE TABLE dependency_requests (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id      uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  conversation_id uuid NOT NULL REFERENCES project_conversations(id) ON DELETE CASCADE,
  run_id          uuid NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  tool_call_id    text NOT NULL,
  name            text NOT NULL,
  version         text NOT NULL,
  reason          text NOT NULL,
  status          text NOT NULL DEFAULT 'pending_approval',
  decision        text,
  decided_by      text REFERENCES users(id) ON DELETE SET NULL,
  decided_at      timestamptz,
  whitelist_added boolean NOT NULL DEFAULT false,
  error           text,
  started_at      timestamptz,
  finished_at     timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (run_id, tool_call_id)
);
CREATE UNIQUE INDEX dependency_requests_one_unresolved
  ON dependency_requests(run_id)
  WHERE status IN ('pending_approval', 'approved', 'installing');
CREATE INDEX dependency_requests_project_idx
  ON dependency_requests(project_id, created_at DESC);
CREATE INDEX dependency_requests_status_idx
  ON dependency_requests(status, created_at);

ALTER TABLE runs
  ADD COLUMN execution_seq integer NOT NULL DEFAULT 0,
  ADD COLUMN resume_dependency_request_id uuid,
  ADD COLUMN initial_output_hash text;
ALTER TABLE runs
  ADD CONSTRAINT runs_resume_dependency_request_fk
  FOREIGN KEY (resume_dependency_request_id) REFERENCES dependency_requests(id) ON DELETE SET NULL;

DROP INDEX runs_one_active_per_project;
CREATE UNIQUE INDEX runs_one_active_per_project ON runs(project_id)
  WHERE status IN ('queued', 'preparing', 'running', 'publishing', 'waiting_approval');

CREATE TABLE run_execution_usage (
  run_id            uuid NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  execution_seq     integer NOT NULL,
  input_tokens      integer NOT NULL DEFAULT 0,
  output_tokens     integer NOT NULL DEFAULT 0,
  cache_read_tokens integer NOT NULL DEFAULT 0,
  cache_write_tokens integer NOT NULL DEFAULT 0,
  cost_usd          numeric(12, 6) NOT NULL DEFAULT 0,
  turn_count        integer NOT NULL DEFAULT 0,
  tool_call_count   integer NOT NULL DEFAULT 0,
  updated_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (run_id, execution_seq)
);
