-- 移除 npm 专属包级审批例外，统一由仓库策略、ChangeSet 与项目依赖基线管理。
-- 历史申请保留，但旧的“允许并加入白名单”决策归一为普通允许。
UPDATE dependency_requests
SET decision = 'allow'
WHERE decision = 'allow_whitelist';

ALTER TABLE dependency_requests
  DROP COLUMN IF EXISTS whitelist_added;

DROP TABLE IF EXISTS dependency_whitelist;
