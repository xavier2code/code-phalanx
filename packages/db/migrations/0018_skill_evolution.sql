-- Skill 自进化建议：项目级开关 + 建议表（pending → accepted / dismissed / expired）
ALTER TABLE projects ADD COLUMN skill_evolution_enabled boolean NOT NULL DEFAULT false;

CREATE TABLE skill_suggestions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id    uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  run_id        uuid REFERENCES runs(id) ON DELETE SET NULL,
  tool_call_id  text NOT NULL,
  name          text NOT NULL,
  description   text NOT NULL,
  reason        text NOT NULL,
  draft         text NOT NULL,
  status        text NOT NULL DEFAULT 'pending',
  created_by    text REFERENCES users(id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  expires_at    timestamptz NOT NULL DEFAULT (now() + interval '30 days')
);
CREATE UNIQUE INDEX skill_suggestions_tool_unique
  ON skill_suggestions(run_id, tool_call_id);
CREATE INDEX skill_suggestions_project_idx
  ON skill_suggestions(project_id, status, created_at);
