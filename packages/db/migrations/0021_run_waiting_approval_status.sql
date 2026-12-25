-- waiting_approval 是非终态 Run 状态，必须同时进入 CHECK 与单活跃索引。
ALTER TABLE runs DROP CONSTRAINT runs_status_check;
ALTER TABLE runs ADD CONSTRAINT runs_status_check CHECK (
  status IN ('queued', 'preparing', 'running', 'publishing', 'waiting_approval',
             'succeeded', 'failed', 'canceled', 'timed_out')
);
