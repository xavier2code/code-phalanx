-- 多生态可信仓库、私有凭据、项目绑定与依赖基线。
CREATE TABLE dependency_repositories (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ecosystem       text NOT NULL,
  name            text NOT NULL,
  base_url        text NOT NULL,
  repository_kind text NOT NULL DEFAULT 'public',
  trust_mode      text NOT NULL DEFAULT 'source_only',
  namespace_rules jsonb NOT NULL DEFAULT '[]',
  artifact_hosts  jsonb NOT NULL DEFAULT '[]',
  network_cidrs   jsonb NOT NULL DEFAULT '[]',
  allow_snapshots boolean NOT NULL DEFAULT false,
  enabled         boolean NOT NULL DEFAULT true,
  note            text,
  created_by      text REFERENCES users(id) ON DELETE SET NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (ecosystem, base_url)
);
CREATE INDEX dependency_repositories_ecosystem_idx
  ON dependency_repositories(ecosystem, enabled, updated_at DESC);

CREATE TABLE dependency_repository_credentials (
  repository_id uuid PRIMARY KEY REFERENCES dependency_repositories(id) ON DELETE CASCADE,
  auth_type     text NOT NULL,
  username      text,
  secret_enc    bytea NOT NULL,
  ca_bundle_enc bytea,
  updated_by    text REFERENCES users(id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE project_dependency_repositories (
  project_id    uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  repository_id uuid NOT NULL REFERENCES dependency_repositories(id) ON DELETE CASCADE,
  created_by    text REFERENCES users(id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, repository_id)
);
CREATE INDEX project_dependency_repositories_repo_idx
  ON project_dependency_repositories(repository_id);

CREATE TABLE project_dependency_baselines (
  project_id      uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  ecosystem       text NOT NULL,
  manifest_text   text,
  lock_text       text,
  manifest_sha256 text,
  lock_sha256     text,
  source_request_id uuid REFERENCES dependency_requests(id) ON DELETE SET NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, ecosystem)
);

ALTER TABLE dependency_requests
  ADD COLUMN ecosystem text NOT NULL DEFAULT 'npm',
  ADD COLUMN dependencies jsonb NOT NULL DEFAULT '[]',
  ADD COLUMN repositories jsonb NOT NULL DEFAULT '[]',
  ADD COLUMN resolved_artifacts jsonb NOT NULL DEFAULT '[]',
  ADD COLUMN risk_flags jsonb NOT NULL DEFAULT '[]',
  ADD COLUMN lock_diff jsonb NOT NULL DEFAULT '{}',
  ADD COLUMN staging_ready boolean NOT NULL DEFAULT false;

-- 公开官方仓库仅信任来源，依赖仍需 ChangeSet 审批。
INSERT INTO dependency_repositories
  (id, ecosystem, name, base_url, repository_kind, trust_mode, note)
VALUES
  ('80000000-0000-4000-8000-000000000001', 'npm', 'npm 官方 registry', 'https://registry.npmjs.org', 'public', 'source_only', '公开仓库默认严格模式'),
  ('80000000-0000-4000-8000-000000000002', 'maven', 'Maven Central', 'https://repo.maven.apache.org/maven2/', 'public', 'source_only', '公开仓库默认严格模式'),
  ('80000000-0000-4000-8000-000000000003', 'go', 'Go 官方 module proxy', 'https://proxy.golang.org', 'public', 'source_only', 'sum.golang.org 作为校验服务')
ON CONFLICT DO NOTHING;

INSERT INTO project_dependency_repositories (project_id, repository_id)
SELECT p.id, r.id FROM projects p CROSS JOIN dependency_repositories r
WHERE r.id IN (
  '80000000-0000-4000-8000-000000000001',
  '80000000-0000-4000-8000-000000000002',
  '80000000-0000-4000-8000-000000000003'
)
ON CONFLICT DO NOTHING;
