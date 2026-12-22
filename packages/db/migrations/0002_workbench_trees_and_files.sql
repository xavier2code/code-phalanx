-- 创作工作台：版本血统、Pi 会话树映射与成功 Run 文件清单。
-- 所有新关系均可空；既有记录不回填，由前端按 legacy 记录降级展示。

ALTER TABLE projects ADD COLUMN workspace_version_id uuid;

ALTER TABLE runs
  ADD COLUMN parent_run_id uuid REFERENCES runs(id) ON DELETE SET NULL,
  ADD COLUMN parent_entry_id text,
  ADD COLUMN start_entry_id text,
  ADD COLUMN end_entry_id text,
  ADD COLUMN base_version_id uuid;

ALTER TABLE versions
  ADD COLUMN parent_version_id uuid REFERENCES versions(id) ON DELETE SET NULL;

ALTER TABLE runs
  ADD CONSTRAINT runs_base_version_fk
  FOREIGN KEY (base_version_id) REFERENCES versions(id) ON DELETE SET NULL;
ALTER TABLE projects
  ADD CONSTRAINT projects_workspace_version_fk
  FOREIGN KEY (workspace_version_id) REFERENCES versions(id) ON DELETE SET NULL;

CREATE INDEX runs_parent_idx ON runs(parent_run_id, created_at);
CREATE INDEX runs_parent_entry_idx ON runs(parent_entry_id);
CREATE INDEX versions_parent_idx ON versions(parent_version_id, created_at);

CREATE TABLE run_session_entries (
  run_id          uuid NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  entry_id        text NOT NULL,
  parent_entry_id text,
  entry_type      text NOT NULL,
  role            text,
  entry_timestamp timestamptz NOT NULL DEFAULT now(),
  payload         jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (run_id, entry_id)
);
CREATE INDEX run_session_entries_entry_idx ON run_session_entries(entry_id);
CREATE INDEX run_session_entries_parent_idx ON run_session_entries(parent_entry_id);

CREATE TABLE run_files (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id             uuid NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  version_id         uuid REFERENCES versions(id) ON DELETE SET NULL,
  category           text NOT NULL,
  path               text NOT NULL,
  change_type        text NOT NULL DEFAULT 'unchanged',
  storage_key        text,
  before_storage_key text,
  material_id        uuid REFERENCES materials(id) ON DELETE SET NULL,
  mime               text,
  size_bytes         bigint NOT NULL DEFAULT 0,
  sha256             text,
  preview_kind       text NOT NULL DEFAULT 'none',
  metadata           jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX run_files_run_category_idx ON run_files(run_id, category, path);
CREATE INDEX run_files_version_category_idx ON run_files(version_id, category, path);
CREATE INDEX run_files_material_idx ON run_files(material_id);
