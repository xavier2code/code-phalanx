-- 项目成员（按邮箱添加）：一个项目可多人参与。
-- 角色：owner（主负责人，可管理成员/归档）/ editor（可上传材料、发起运行、切换版本）/ viewer（只读）。
-- 现有项目把 owner_id 回填为 owner 成员；projects.owner_id 仍保留为主负责人。
CREATE TABLE project_members (
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id    text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role       text NOT NULL CHECK (role IN ('owner', 'editor', 'viewer')),
  invited_by text REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, user_id)
);
CREATE INDEX project_members_user_idx ON project_members(user_id, created_at DESC);

INSERT INTO project_members (project_id, user_id, role)
SELECT id, owner_id, 'owner' FROM projects;
