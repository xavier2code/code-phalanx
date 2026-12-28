-- ChangeSet 解析阶段也视为未决申请；回填旧的 npm 单包申请。
DROP INDEX dependency_requests_one_unresolved;
CREATE UNIQUE INDEX dependency_requests_one_unresolved
  ON dependency_requests(run_id)
  WHERE status IN ('resolving', 'pending_approval', 'approved', 'installing');

UPDATE dependency_requests
SET dependencies = jsonb_build_array(jsonb_build_object('name', name, 'version', version, 'reason', reason))
WHERE jsonb_array_length(dependencies) = 0;
