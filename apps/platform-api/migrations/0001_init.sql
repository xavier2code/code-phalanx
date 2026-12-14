-- Core platform schema (PostgreSQL 16)
-- Aligns with docs/desktop-process-and-auth-design.md and docs/sync-and-delivery-design.md

CREATE TABLE IF NOT EXISTS device_sessions (
    session_id          UUID PRIMARY KEY,
    user_id             UUID NOT NULL,
    device_id           TEXT NOT NULL,
    refresh_token_hash  TEXT NOT NULL,
    status              TEXT NOT NULL DEFAULT 'active', -- active | revoked | disabled
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS audit_logs (
    id                  BIGSERIAL PRIMARY KEY,
    actor_user_id       UUID,
    device_session_id   UUID,
    action              TEXT NOT NULL,
    resource_type       TEXT NOT NULL,
    resource_id         TEXT NOT NULL,
    metadata            JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS asset_objects (
    asset_id            UUID PRIMARY KEY,
    sha256              CHAR(64) NOT NULL UNIQUE,
    storage_key         TEXT NOT NULL,
    filename            TEXT NOT NULL,
    size_bytes          BIGINT NOT NULL,
    mime_type           TEXT NOT NULL,
    ref_count           INTEGER NOT NULL DEFAULT 0,
    uploader_id         UUID NOT NULL,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS requirements (
    req_id              UUID PRIMARY KEY,
    project_id          UUID NOT NULL,
    title               TEXT NOT NULL,
    status              TEXT NOT NULL DEFAULT 'draft',
    current_snapshot_id UUID,
    owner_pm_id         UUID NOT NULL,
    tech_lead_id        UUID,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS requirement_snapshots (
    snapshot_id          UUID PRIMARY KEY,
    req_id               UUID NOT NULL REFERENCES requirements(req_id),
    version_label        TEXT NOT NULL,
    parent_snapshot_id   UUID REFERENCES requirement_snapshots(snapshot_id),
    doc_markdown         TEXT NOT NULL,
    ac_items             JSONB NOT NULL,
    asset_manifest       JSONB NOT NULL DEFAULT '[]'::jsonb,
    prototype_commit_sha TEXT,
    frozen_by            UUID NOT NULL,
    frozen_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (req_id, version_label)
);

CREATE TABLE IF NOT EXISTS change_requests (
    cr_id                 UUID PRIMARY KEY,
    req_id                UUID NOT NULL REFERENCES requirements(req_id),
    base_snapshot_id      UUID NOT NULL REFERENCES requirement_snapshots(snapshot_id),
    target_draft_version  INTEGER NOT NULL,
    structured_diff       JSONB NOT NULL,
    ai_impact_report      JSONB,
    status                TEXT NOT NULL DEFAULT 'pending_analysis',
    reviewer_id           UUID,
    decision_note         TEXT,
    resulting_snapshot_id UUID REFERENCES requirement_snapshots(snapshot_id),
    created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS tasks (
    task_id             UUID PRIMARY KEY,
    req_id              UUID NOT NULL REFERENCES requirements(req_id),
    iteration_id        UUID,
    spec_snapshot_id    UUID NOT NULL REFERENCES requirement_snapshots(snapshot_id),
    ac_ids              JSONB NOT NULL DEFAULT '[]'::jsonb,
    assignee_dev_id     UUID,
    status              TEXT NOT NULL DEFAULT 'ready',
    gitea_repo          TEXT,
    gitea_branch        TEXT,
    gitea_pr_number     INTEGER,
    latest_commit_sha   TEXT,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS preview_deployments (
    preview_id          UUID PRIMARY KEY,
    task_id             UUID NOT NULL REFERENCES tasks(task_id),
    gitea_branch        TEXT NOT NULL,
    commit_sha          TEXT NOT NULL,
    url_token_hash      CHAR(64) NOT NULL UNIQUE,
    preview_url         TEXT NOT NULL,
    auth_mode           TEXT NOT NULL DEFAULT 'public_token', -- public_token | sso
    status              TEXT NOT NULL DEFAULT 'building',
    expires_at          TIMESTAMPTZ NOT NULL,
    last_access_at      TIMESTAMPTZ,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
