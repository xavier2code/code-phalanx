-- 从公开 Git 仓库发现 / 安装技能。任务只保存来源与结果，仓库文件在临时容器中校验后写入现有技能表。
ALTER TABLE project_skills
  ADD COLUMN source_url text,
  ADD COLUMN source_commit text,
  ADD COLUMN source_path text,
  ADD COLUMN source_cli_version text;
ALTER TABLE platform_skills
  ADD COLUMN source_url text,
  ADD COLUMN source_commit text,
  ADD COLUMN source_path text,
  ADD COLUMN source_cli_version text;

CREATE TABLE skill_imports (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind         text NOT NULL CHECK (kind IN ('discover', 'install')),
  scope        text NOT NULL CHECK (scope IN ('platform', 'project')),
  project_id   uuid REFERENCES projects(id) ON DELETE CASCADE,
  requested_by text NOT NULL REFERENCES users(id),
  source_url   text NOT NULL,
  skill_name   text,
  status       text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'succeeded', 'failed')),
  result       jsonb,
  error        text,
  started_at   timestamptz,
  finished_at  timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  CHECK ((scope = 'platform' AND project_id IS NULL) OR (scope = 'project' AND project_id IS NOT NULL))
);
CREATE INDEX skill_imports_claim_idx ON skill_imports(status, created_at) WHERE status = 'queued';
CREATE INDEX skill_imports_requester_idx ON skill_imports(requested_by, created_at DESC);
