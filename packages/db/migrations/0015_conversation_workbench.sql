-- 会话中心创作工作台：一次性切换，不回填旧版本 / 旧 Run。
-- 每个用户在项目内拥有独立会话；每次提示词产生一个 Run；项目只保留当前预览 Run。
CREATE TABLE project_conversations (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id          uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id             text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name                text NOT NULL,
  agent_session_id    uuid,
  current_entry_id    text,
  derived_from_run_id uuid,
  derived_from_entry_id text,
  session_stats       jsonb,
  session_stats_updated_at timestamptz,
  deleted_at          timestamptz,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX project_conversations_user_idx
  ON project_conversations(project_id, user_id, updated_at DESC)
  WHERE deleted_at IS NULL;
CREATE INDEX project_conversations_derived_idx
  ON project_conversations(derived_from_run_id, created_at)
  WHERE deleted_at IS NULL AND derived_from_run_id IS NOT NULL;

-- 旧项目不在本次兼容范围内，先清理存在循环外键的旧运行 / 分享数据。
DELETE FROM preview_share_visits;
DELETE FROM preview_shares;
DROP TABLE run_messages;
DELETE FROM run_session_entries;
DELETE FROM run_events;
DELETE FROM run_files;
DELETE FROM project_memory_suggestions;
DELETE FROM session_operations;
UPDATE projects SET current_version_id = NULL, workspace_version_id = NULL;
DELETE FROM versions;
DELETE FROM runs;

ALTER TABLE projects
  DROP COLUMN agent_session_id,
  DROP COLUMN current_version_id,
  DROP COLUMN workspace_version_id,
  DROP COLUMN session_stats,
  DROP COLUMN session_stats_updated_at,
  ADD COLUMN current_preview_run_id uuid;

ALTER TABLE runs
  ADD COLUMN conversation_id uuid,
  ALTER COLUMN agent_session_id DROP NOT NULL,
  DROP COLUMN parent_run_id,
  DROP COLUMN parent_entry_id,
  DROP COLUMN base_version_id,
  DROP COLUMN kind,
  DROP COLUMN restore_from_version_id,
  DROP COLUMN version_id,
  ALTER COLUMN provider SET NOT NULL,
  ALTER COLUMN model SET NOT NULL;
ALTER TABLE runs ALTER COLUMN conversation_id SET NOT NULL;

ALTER TABLE run_files DROP COLUMN version_id;
ALTER TABLE preview_shares
  DROP COLUMN version_id,
  ADD COLUMN run_id uuid NOT NULL;
ALTER TABLE session_operations ADD COLUMN conversation_id uuid;
ALTER TABLE session_operations ALTER COLUMN conversation_id SET NOT NULL;

DROP TABLE versions;

ALTER TABLE runs
  ADD CONSTRAINT runs_conversation_fk FOREIGN KEY (conversation_id)
    REFERENCES project_conversations(id) ON DELETE CASCADE;
ALTER TABLE project_conversations
  ADD CONSTRAINT project_conversations_derived_run_fk FOREIGN KEY (derived_from_run_id)
    REFERENCES runs(id) ON DELETE SET NULL;
ALTER TABLE projects
  ADD CONSTRAINT projects_current_preview_run_fk FOREIGN KEY (current_preview_run_id)
    REFERENCES runs(id) ON DELETE SET NULL;
ALTER TABLE preview_shares
  ADD CONSTRAINT preview_shares_run_fk FOREIGN KEY (run_id)
    REFERENCES runs(id) ON DELETE CASCADE;
ALTER TABLE session_operations
  ADD CONSTRAINT session_operations_conversation_fk FOREIGN KEY (conversation_id)
    REFERENCES project_conversations(id) ON DELETE CASCADE;

CREATE INDEX runs_conversation_idx ON runs(conversation_id, created_at DESC);
CREATE INDEX preview_shares_run_idx ON preview_shares(run_id);
CREATE INDEX session_operations_conversation_idx ON session_operations(conversation_id, created_at DESC);
