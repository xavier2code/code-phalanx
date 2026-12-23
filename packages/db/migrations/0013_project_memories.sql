-- 项目长期记忆：团队共享、可启停；Agent 只能提出建议，成员确认后才进入记忆。
ALTER TABLE projects ADD COLUMN memory_enabled boolean NOT NULL DEFAULT true;

CREATE TABLE project_memories (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  content    text NOT NULL,
  source     text NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'agent')),
  created_by text REFERENCES users(id) ON DELETE SET NULL,
  updated_by text REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX project_memories_project_idx ON project_memories(project_id, created_at);

CREATE TABLE project_memory_suggestions (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id   uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  run_id       uuid REFERENCES runs(id) ON DELETE SET NULL,
  tool_call_id text,
  content      text NOT NULL,
  reason       text,
  status       text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'rejected')),
  memory_id    uuid REFERENCES project_memories(id) ON DELETE SET NULL,
  resolved_by  text REFERENCES users(id) ON DELETE SET NULL,
  resolved_at  timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX project_memory_suggestions_tool_unique
  ON project_memory_suggestions(run_id, tool_call_id) WHERE tool_call_id IS NOT NULL;
CREATE INDEX project_memory_suggestions_project_idx
  ON project_memory_suggestions(project_id, status, created_at DESC);
