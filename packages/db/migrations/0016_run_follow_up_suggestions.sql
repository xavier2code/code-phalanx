-- 追问建议：Agent 在 Run 收尾时经 suggest_follow_ups 工具提交，用户点击后填入创作区（不自动发起）。
-- 一个 Run 只保留最后一次成功调用的那一组（门禁失败回灌后重做的回复会再调一次，以最终回复为准）。
CREATE TABLE run_follow_up_suggestions (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id       uuid NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  tool_call_id text NOT NULL,
  idx          integer NOT NULL,
  text         text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now()
);
-- 同一次工具调用内同序号只落一条：重试 / 回放不会重复插入
CREATE UNIQUE INDEX run_follow_up_suggestions_unique
  ON run_follow_up_suggestions(run_id, tool_call_id, idx);
CREATE INDEX run_follow_up_suggestions_run_idx
  ON run_follow_up_suggestions(run_id, idx);
