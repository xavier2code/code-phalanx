-- 生成超时与 token 上限默认不启用；管理员在平台设置里显式开启后，新运行才使用配置值。
ALTER TABLE platform_settings
  ADD COLUMN run_timeout_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN run_timeout_sec integer NOT NULL DEFAULT 900 CHECK (run_timeout_sec BETWEEN 60 AND 86400),
  ADD COLUMN run_max_tokens_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN run_max_tokens integer NOT NULL DEFAULT 3000000 CHECK (run_max_tokens BETWEEN 1000 AND 1000000000);
