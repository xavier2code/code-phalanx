-- 目标驱动执行：目标实体 + Run 关联
CREATE TABLE goals (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id      uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  conversation_id uuid NOT NULL REFERENCES project_conversations(id) ON DELETE CASCADE,
  title           text NOT NULL,
  description     text NOT NULL,
  max_rounds      integer,
  status          text NOT NULL DEFAULT 'active',
  current_round   integer NOT NULL DEFAULT 0,
  created_by      text REFERENCES users(id) ON DELETE SET NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  finished_at     timestamptz,
  last_error      text
);
CREATE INDEX goals_project_idx ON goals(project_id, status, created_at);
CREATE INDEX goals_conversation_idx ON goals(conversation_id, status);

ALTER TABLE runs ADD COLUMN goal_id uuid REFERENCES goals(id) ON DELETE SET NULL;
CREATE INDEX runs_goal_idx ON runs(goal_id) WHERE goal_id IS NOT NULL;
