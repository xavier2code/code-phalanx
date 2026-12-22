-- 「从历史版本继续创作」：把某次的 source.zip 重放回工作区并重新发布为新版本。
-- 这类运行不调模型，所以 provider / model 对它没有意义 → 放宽为可空。
-- 同时给 projects.agent_session_id 换新值：旧会话记忆里的代码与新工作区不一致，继续用会让模型困惑。
ALTER TABLE runs
  ALTER COLUMN provider DROP NOT NULL,
  ALTER COLUMN model DROP NOT NULL;

ALTER TABLE runs
  ADD COLUMN kind text NOT NULL DEFAULT 'generate'
    CHECK (kind IN ('generate', 'restore')),
  ADD COLUMN restore_from_version_id uuid REFERENCES versions(id) ON DELETE SET NULL;

-- 只约束 generate：generate 运行不得带来源版本。
-- 不约束「restore 必须带来源」——来源版本被删时外键会 SET NULL，若 CHECK 要求非空，
-- 删除版本的操作本身就会失败。来源丢失由 worker 以 version_source_missing 报错。
ALTER TABLE runs
  ADD CONSTRAINT runs_kind_restore_check CHECK (
    kind = 'restore' OR restore_from_version_id IS NULL
  );

ALTER TABLE versions
  ADD COLUMN restored_from_version_id uuid REFERENCES versions(id) ON DELETE SET NULL;

CREATE INDEX runs_restore_source_idx ON versions(restored_from_version_id)
  WHERE restored_from_version_id IS NOT NULL;
