-- 平台级自定义 skills：管理员维护、对所有项目生效，独立于 project_skills 建表。
-- worker 每轮重建到 /workspace/platform-skills/<name>/，
-- pi 以 `--skill /opt/pi-resources/skills --skill /workspace/platform-skills --skill /workspace/skills`
-- 整目录加载（内置 > 平台 > 项目，重名时先加载者胜）。
CREATE TABLE platform_skills (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name        text NOT NULL,
  description text NOT NULL,
  content     text NOT NULL,
  uploaded_by text REFERENCES users(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (name)
);
-- 平台技能的附带文件：按相对路径保存脚本、参考文档与素材（根 SKILL.md 正文仍在 platform_skills.content）。
CREATE TABLE platform_skill_files (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  skill_id   uuid NOT NULL REFERENCES platform_skills(id) ON DELETE CASCADE,
  path       text NOT NULL,
  data       bytea NOT NULL,
  size_bytes integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (skill_id, path)
);
