// Package store defines persistence interfaces for the platform control plane.
// Implementations:
//   - memory: in-process, for dev / unit tests (no external deps)
//   - pg (PostgreSQL) and redis: production backends (wired in phase 2)
//
// Interfaces are intentionally small and match the SQL schema in migrations/.
package store

import (
	"context"
	"time"
)

type DeviceSession struct {
	SessionID        string
	UserID           string
	DeviceID         string
	RefreshTokenHash string
	Status           string // active | revoked | disabled
	CreatedAt        time.Time
	UpdatedAt        time.Time
	ExpiresAt        time.Time
}

type SessionStore interface {
	Create(ctx context.Context, s DeviceSession) error
	Get(ctx context.Context, sessionID string) (DeviceSession, error)
	Revoke(ctx context.Context, sessionID string) error
	RevokeAllForUser(ctx context.Context, userID string) (int, error)
	// Rotate atomically marks the old session revoked and creates the new one.
	// Returns ErrReplayDetected if the old session is no longer active.
	Rotate(ctx context.Context, oldSessionID string, next DeviceSession) error
	ListByUser(ctx context.Context, userID string) ([]DeviceSession, error)
}

type AuditRecord struct {
	ID              int64
	ActorUserID     string
	DeviceSessionID string
	Action          string
	ResourceType    string
	ResourceID      string
	Metadata        map[string]any
	CreatedAt       time.Time
}

type AuditStore interface {
	Append(ctx context.Context, r AuditRecord) error
	List(ctx context.Context, limit int) ([]AuditRecord, error)
}

type ACItem struct {
	ID          string `json:"id"`
	Title       string `json:"title"`
	Description string `json:"description,omitempty"`
}

type Requirement struct {
	ReqID             string
	ProjectID         string
	Title             string
	Status            string
	CurrentSnapshotID string
	OwnerPMID         string
	TechLeadID        string
	DraftVersion      int
	DraftMarkdown     string
	DraftACItems      []ACItem
	CreatedAt         time.Time
	UpdatedAt         time.Time
}

type Snapshot struct {
	SnapshotID         string
	ReqID              string
	VersionLabel       string
	ParentSnapshotID   string
	DocMarkdown        string
	ACItems            []ACItem
	AssetManifest      []string
	PrototypeCommitSHA string
	FrozenBy           string
	FrozenAt           time.Time
}

type RequirementStore interface {
	CreateRequirement(ctx context.Context, r Requirement) error
	GetRequirement(ctx context.Context, reqID string) (Requirement, error)
	SaveDraft(ctx context.Context, reqID string, baseVersion int, markdown string, ac []ACItem) (int, error)
	TransitionRequirement(ctx context.Context, reqID string, to string) error
	FreezeSnapshot(ctx context.Context, s Snapshot) error
	ListSnapshots(ctx context.Context, reqID string) ([]Snapshot, error)
	GetSnapshot(ctx context.Context, snapshotID string) (Snapshot, error)
}

type Task struct {
	TaskID          string
	ReqID           string
	IterationID     string
	SpecSnapshotID  string
	ACIDs           []string
	AssigneeDevID   string
	Status          string
	GiteaRepo       string
	GiteaBranch     string
	GiteaPRNumber   int
	LatestCommitSHA string
	CreatedAt       time.Time
	UpdatedAt       time.Time
}

type TaskStore interface {
	CreateTask(ctx context.Context, t Task) error
	GetTask(ctx context.Context, taskID string) (Task, error)
	Assign(ctx context.Context, taskID, devID string) error
	TransitionTask(ctx context.Context, taskID string, to string) error
	ApplySpec(ctx context.Context, taskID string, snapshotID string) error
	MarkSpecChanged(ctx context.Context, snapshotID string) ([]string, error)
	ListByRequirement(ctx context.Context, reqID string) ([]Task, error)
}

type ModelCredential struct {
	ID         string
	UserID     string
	Provider   string
	Ciphertext []byte // envelope-encrypted
	MaskedHint string
	Status     string // valid | invalid | quota_exhausted | disabled
	UpdatedAt  time.Time
}

type CredentialStore interface {
	PutCredential(ctx context.Context, c ModelCredential) error
	GetCredential(ctx context.Context, id string) (ModelCredential, error)
	GetCredentialsByUser(ctx context.Context, userID string) ([]ModelCredential, error)
	DeleteCredential(ctx context.Context, id string) error
}
