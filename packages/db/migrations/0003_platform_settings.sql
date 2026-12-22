-- 平台级运行参数：由管理员在「管理」页调整，worker 每次调度前读取（无需重启）。
-- 目前只有 worker_concurrency（同时执行的生成任务数）；.env 的 WORKER_CONCURRENCY 作为初始默认。
-- 单行表（id 恒为 1），避免「设置项散落在多张表」；value 用 jsonb 以便后续加项而不改表结构。
CREATE TABLE platform_settings (
  id          smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  concurrency integer NOT NULL DEFAULT 1 CHECK (concurrency BETWEEN 1 AND 8),
  updated_by  text REFERENCES users(id) ON DELETE SET NULL,
  updated_at  timestamptz NOT NULL DEFAULT now()
);
