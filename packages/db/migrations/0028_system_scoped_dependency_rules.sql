-- 系统级生态化 URL 白名单：移除项目绑定，收敛仓库类型并支持候选规则快照。
ALTER TABLE dependency_repositories
  RENAME COLUMN base_url TO url;

UPDATE dependency_repositories
SET repository_kind = CASE WHEN repository_kind = 'private' THEN 'internal_private' ELSE 'remote' END;

-- 历史根地址规则不自动获得放行能力；管理员可在新界面缩小范围后再选择自动信任。
UPDATE dependency_repositories
SET trust_mode = 'source_only', updated_at = now()
WHERE trust_mode <> 'source_only';

ALTER TABLE dependency_requests
  ADD COLUMN candidate_repositories jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN one_time_repositories jsonb NOT NULL DEFAULT '[]'::jsonb;

-- 旧申请没有 dependencyUrl / downloadUrl，不允许继续沿旧仓库模型联网。
UPDATE dependency_requests
SET status = 'failed', error = '旧依赖申请缺少依赖级 URL 和完整下载 URL，请由 Agent 重新提交',
    finished_at = now(), updated_at = now()
WHERE status IN ('resolving', 'pending_approval', 'approved');

UPDATE runs
SET status = 'queued', worker_id = NULL, locked_at = NULL, finished_at = NULL,
    error_code = NULL, error_message = NULL, updated_at = now()
WHERE status = 'waiting_approval'
  AND resume_dependency_request_id IN (SELECT id FROM dependency_requests WHERE status = 'failed');

DROP TABLE IF EXISTS project_dependency_repositories;
