-- 技能包的附带文件：按相对路径保存脚本、参考文档与素材（SKILL.md 正文仍在 project_skills.content）。
-- worker 每轮 syncSkills 把整棵目录树重建到 /workspace/skills/<name>/。
CREATE TABLE project_skill_files (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  skill_id   uuid NOT NULL REFERENCES project_skills(id) ON DELETE CASCADE,
  path       text NOT NULL,
  data       bytea NOT NULL,
  size_bytes integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (skill_id, path)
);
