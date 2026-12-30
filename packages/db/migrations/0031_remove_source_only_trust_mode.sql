-- 移除“仅信任来源”模式：旧的严格规则转换为限定命名空间，已有 Namespace 规则保留，
-- 后续由管理员在审批中把具体依赖补进 Namespace 列表。
ALTER TABLE dependency_repositories
ALTER COLUMN trust_mode SET DEFAULT 'namespace_only';

UPDATE dependency_repositories
SET trust_mode = 'namespace_only', updated_at = now()
WHERE trust_mode = 'source_only';

UPDATE dependency_requests
SET candidate_repositories = (
  SELECT COALESCE(jsonb_agg(
    CASE WHEN elem->>'trustMode' = 'source_only'
      THEN elem || '{"trustMode":"namespace_only"}'::jsonb
      ELSE elem
    END ORDER BY ord
  ), '[]'::jsonb)
  FROM jsonb_array_elements(candidate_repositories) WITH ORDINALITY AS t(elem, ord)
)
WHERE EXISTS (
  SELECT 1 FROM jsonb_array_elements(candidate_repositories) AS e
  WHERE e->>'trustMode' = 'source_only'
);

UPDATE dependency_requests
SET repositories = (
  SELECT COALESCE(jsonb_agg(
    CASE WHEN elem->>'trustMode' = 'source_only'
      THEN elem || '{"trustMode":"namespace_only"}'::jsonb
      ELSE elem
    END ORDER BY ord
  ), '[]'::jsonb)
  FROM jsonb_array_elements(repositories) WITH ORDINALITY AS t(elem, ord)
)
WHERE EXISTS (
  SELECT 1 FROM jsonb_array_elements(repositories) AS e
  WHERE e->>'trustMode' = 'source_only'
);

UPDATE dependency_requests
SET one_time_repositories = (
  SELECT COALESCE(jsonb_agg(
    CASE WHEN elem->>'trustMode' = 'source_only'
      THEN elem || '{"trustMode":"namespace_only"}'::jsonb
      ELSE elem
    END ORDER BY ord
  ), '[]'::jsonb)
  FROM jsonb_array_elements(one_time_repositories) WITH ORDINALITY AS t(elem, ord)
)
WHERE EXISTS (
  SELECT 1 FROM jsonb_array_elements(one_time_repositories) AS e
  WHERE e->>'trustMode' = 'source_only'
);
