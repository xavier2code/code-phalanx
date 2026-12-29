-- 同步依赖 MCP：审批等待保留原工具调用与 Pi 进程；旧申请保留异步恢复语义。
ALTER TABLE dependency_requests
  ADD COLUMN execution_mode text NOT NULL DEFAULT 'blocking';

UPDATE dependency_requests
SET execution_mode = 'legacy';
