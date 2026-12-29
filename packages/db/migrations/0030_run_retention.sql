-- 运行历史保留：过程明细 30 天，未分享且非当前的运行产物 90 天；标记避免重复清理
ALTER TABLE runs ADD COLUMN artifacts_expired_at timestamptz;
CREATE INDEX runs_retention_idx ON runs(created_at, id) WHERE artifacts_expired_at IS NULL;
