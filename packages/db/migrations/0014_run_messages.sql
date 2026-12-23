-- 同一路径上的续写消息：后续提问只追加 run_messages，不再创建 parent_run 子节点。
-- runs 表示对话/版本路径，run_messages 表示该路径上的每次生成执行。
CREATE TABLE run_messages (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id          uuid NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  seq             integer NOT NULL,
  prompt          text NOT NULL,
  material_ids    uuid[] NOT NULL DEFAULT '{}',
  credential_id   uuid REFERENCES provider_credentials(id) ON DELETE SET NULL,
  status          text NOT NULL DEFAULT 'queued',
  version_id      uuid REFERENCES versions(id) ON DELETE SET NULL,
  error_code      text,
  error_message   text,
  input_tokens    integer NOT NULL DEFAULT 0,
  output_tokens   integer NOT NULL DEFAULT 0,
  cache_read_tokens integer NOT NULL DEFAULT 0,
  cache_write_tokens integer NOT NULL DEFAULT 0,
  cost_usd        numeric(12, 6) NOT NULL DEFAULT 0,
  turn_count      integer NOT NULL DEFAULT 0,
  tool_call_count integer NOT NULL DEFAULT 0,
  started_at      timestamptz,
  finished_at     timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (run_id, seq)
);
CREATE INDEX run_messages_claim_idx ON run_messages(status, created_at) WHERE status = 'queued';
CREATE INDEX run_messages_run_idx ON run_messages(run_id, seq DESC);
