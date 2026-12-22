-- 项目级自定义 skills：每轮生成由 worker 写成 /workspace/skills/<name>/SKILL.md，
-- 经 pi 的 `--skill /workspace/skills` 整目录加载（与内置的 /opt/pi-resources/skills 并列）。
CREATE TABLE project_skills (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id  uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name        text NOT NULL,
  description text NOT NULL,
  content     text NOT NULL,
  uploaded_by text REFERENCES users(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, name)
);
CREATE INDEX project_skills_project_idx ON project_skills(project_id, created_at);
