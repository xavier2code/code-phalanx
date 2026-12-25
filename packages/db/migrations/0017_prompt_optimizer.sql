-- 提示词优化：个人设置开关 + 优化记录（原文与结果都落库，先过 DLP；含高危密钥的请求直接 400 不落库）
ALTER TABLE users ADD COLUMN prompt_optimize_enabled boolean NOT NULL DEFAULT false;

CREATE TABLE prompt_optimizations (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  project_id      uuid REFERENCES projects(id) ON DELETE SET NULL,
  source_prompt   text NOT NULL,
  optimized_prompt text NOT NULL,
  model           text NOT NULL,
  input_tokens    integer NOT NULL DEFAULT 0,
  output_tokens   integer NOT NULL DEFAULT 0,
  cost_usd        numeric(12, 6) NOT NULL DEFAULT 0,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX prompt_optimizations_user_day_idx
  ON prompt_optimizations(user_id, created_at);
