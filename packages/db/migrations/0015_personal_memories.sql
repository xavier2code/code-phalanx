-- 全局个人记忆：跨项目的个人偏好与习惯，默认关闭。
-- scope 决定能否进入「别人也能看到运行记录」的共享项目：
--   private = 只在自己是 owner 的项目里使用；shared = 可用于所有项目（用户明确选择暴露）。
-- 只支持手动维护，Agent 不能写入，避免错误推断的偏好长期影响使用者。
ALTER TABLE users ADD COLUMN personal_memory_enabled boolean NOT NULL DEFAULT false;

CREATE TABLE personal_memories (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  content    text NOT NULL,
  scope      text NOT NULL DEFAULT 'private' CHECK (scope IN ('private', 'shared')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX personal_memories_user_idx ON personal_memories(user_id, created_at);
