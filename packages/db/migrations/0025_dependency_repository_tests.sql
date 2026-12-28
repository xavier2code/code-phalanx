CREATE TABLE dependency_repository_tests (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  repository_id uuid NOT NULL REFERENCES dependency_repositories(id) ON DELETE CASCADE,
  requested_by  text REFERENCES users(id) ON DELETE SET NULL,
  status        text NOT NULL DEFAULT 'queued',
  error         text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  started_at    timestamptz,
  finished_at   timestamptz
);
CREATE UNIQUE INDEX dependency_repository_tests_one_active
  ON dependency_repository_tests(repository_id)
  WHERE status IN ('queued', 'running');
CREATE INDEX dependency_repository_tests_claim_idx
  ON dependency_repository_tests(status, created_at)
  WHERE status = 'queued';
