package store

import (
	"context"
	"errors"
	"fmt"
	"sync"
	"time"
)

var (
	ErrNotFound       = errors.New("store: not found")
	ErrReplayDetected = errors.New("store: refresh token replay detected")
	ErrConflict       = errors.New("store: version conflict")
)

// Memory implements all store interfaces in-process, guarded by a single mutex.
// Intended for dev (`SESSION_STORE=memory`) and unit tests.
type Memory struct {
	mu           sync.RWMutex
	sessions     map[string]DeviceSession
	audit        []AuditRecord
	requirements map[string]Requirement
	snapshots    map[string]Snapshot
	tasks        map[string]Task
	credentials  map[string]ModelCredential
}

func NewMemory() *Memory {
	return &Memory{
		sessions:     map[string]DeviceSession{},
		requirements: map[string]Requirement{},
		snapshots:    map[string]Snapshot{},
		tasks:        map[string]Task{},
		credentials:  map[string]ModelCredential{},
	}
}

// ---- sessions ----

func (m *Memory) Create(_ context.Context, s DeviceSession) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if s.CreatedAt.IsZero() {
		s.CreatedAt = time.Now()
	}
	s.UpdatedAt = s.CreatedAt
	m.sessions[s.SessionID] = s
	return nil
}

func (m *Memory) Get(_ context.Context, sessionID string) (DeviceSession, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	s, ok := m.sessions[sessionID]
	if !ok {
		return DeviceSession{}, ErrNotFound
	}
	return s, nil
}

func (m *Memory) Revoke(_ context.Context, sessionID string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	s, ok := m.sessions[sessionID]
	if !ok {
		return ErrNotFound
	}
	s.Status = "revoked"
	s.UpdatedAt = time.Now()
	m.sessions[sessionID] = s
	return nil
}

func (m *Memory) RevokeAllForUser(_ context.Context, userID string) (int, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	n := 0
	for id, s := range m.sessions {
		if s.UserID == userID && s.Status == "active" {
			s.Status = "revoked"
			s.UpdatedAt = time.Now()
			m.sessions[id] = s
			n++
		}
	}
	return n, nil
}

func (m *Memory) Rotate(_ context.Context, oldSessionID string, next DeviceSession) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	old, ok := m.sessions[oldSessionID]
	if !ok {
		return ErrNotFound
	}
	if old.Status != "active" {
		return ErrReplayDetected
	}
	old.Status = "revoked"
	old.UpdatedAt = time.Now()
	m.sessions[oldSessionID] = old
	if next.CreatedAt.IsZero() {
		next.CreatedAt = time.Now()
	}
	next.UpdatedAt = next.CreatedAt
	m.sessions[next.SessionID] = next
	return nil
}

func (m *Memory) ListByUser(_ context.Context, userID string) ([]DeviceSession, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	out := []DeviceSession{}
	for _, s := range m.sessions {
		if s.UserID == userID {
			out = append(out, s)
		}
	}
	return out, nil
}

// ---- audit ----

func (m *Memory) Append(_ context.Context, r AuditRecord) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	r.ID = int64(len(m.audit) + 1)
	r.CreatedAt = time.Now()
	m.audit = append(m.audit, r)
	return nil
}

func (m *Memory) List(_ context.Context, limit int) ([]AuditRecord, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	if limit <= 0 || limit > len(m.audit) {
		limit = len(m.audit)
	}
	start := len(m.audit) - limit
	out := make([]AuditRecord, limit)
	copy(out, m.audit[start:])
	return out, nil
}

// ---- requirements ----

func (m *Memory) CreateRequirement(ctx context.Context, r Requirement) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if _, ok := m.requirements[r.ReqID]; ok {
		return ErrConflict
	}
	r.CreatedAt = time.Now()
	r.UpdatedAt = r.CreatedAt
	m.requirements[r.ReqID] = r
	return nil
}

func (m *Memory) GetRequirement(ctx context.Context, reqID string) (Requirement, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	r, ok := m.requirements[reqID]
	if !ok {
		return Requirement{}, ErrNotFound
	}
	return r, nil
}

func (m *Memory) SaveDraft(ctx context.Context, reqID string, baseVersion int, markdown string, ac []ACItem) (int, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	r, ok := m.requirements[reqID]
	if !ok {
		return 0, ErrNotFound
	}
	if r.DraftVersion != baseVersion {
		return 0, fmt.Errorf("%w: base=%d current=%d", ErrConflict, baseVersion, r.DraftVersion)
	}
	r.DraftMarkdown = markdown
	r.DraftACItems = ac
	r.DraftVersion++
	r.UpdatedAt = time.Now()
	m.requirements[reqID] = r
	return r.DraftVersion, nil
}

func (m *Memory) TransitionRequirement(ctx context.Context, reqID string, to string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	r, ok := m.requirements[reqID]
	if !ok {
		return ErrNotFound
	}
	r.Status = to
	r.UpdatedAt = time.Now()
	m.requirements[reqID] = r
	return nil
}

func (m *Memory) FreezeSnapshot(ctx context.Context, s Snapshot) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	r, ok := m.requirements[s.ReqID]
	if !ok {
		return ErrNotFound
	}
	if _, exists := m.snapshots[s.SnapshotID]; exists {
		return ErrConflict
	}
	s.FrozenAt = time.Now()
	m.snapshots[s.SnapshotID] = s
	r.CurrentSnapshotID = s.SnapshotID
	r.UpdatedAt = time.Now()
	m.requirements[s.ReqID] = r
	return nil
}

func (m *Memory) ListSnapshots(ctx context.Context, reqID string) ([]Snapshot, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	out := []Snapshot{}
	for _, s := range m.snapshots {
		if s.ReqID == reqID {
			out = append(out, s)
		}
	}
	return out, nil
}

func (m *Memory) GetSnapshot(ctx context.Context, snapshotID string) (Snapshot, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	s, ok := m.snapshots[snapshotID]
	if !ok {
		return Snapshot{}, ErrNotFound
	}
	return s, nil
}

// ---- tasks ----

func (m *Memory) CreateTask(ctx context.Context, t Task) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if _, ok := m.tasks[t.TaskID]; ok {
		return ErrConflict
	}
	t.CreatedAt = time.Now()
	t.UpdatedAt = t.CreatedAt
	m.tasks[t.TaskID] = t
	return nil
}

func (m *Memory) GetTask(ctx context.Context, taskID string) (Task, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	t, ok := m.tasks[taskID]
	if !ok {
		return Task{}, ErrNotFound
	}
	return t, nil
}

func (m *Memory) Assign(ctx context.Context, taskID, devID string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	t, ok := m.tasks[taskID]
	if !ok {
		return ErrNotFound
	}
	t.AssigneeDevID = devID
	t.UpdatedAt = time.Now()
	m.tasks[taskID] = t
	return nil
}

func (m *Memory) TransitionTask(ctx context.Context, taskID string, to string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	t, ok := m.tasks[taskID]
	if !ok {
		return ErrNotFound
	}
	t.Status = to
	t.UpdatedAt = time.Now()
	m.tasks[taskID] = t
	return nil
}

func (m *Memory) ApplySpec(ctx context.Context, taskID string, snapshotID string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	t, ok := m.tasks[taskID]
	if !ok {
		return ErrNotFound
	}
	if _, exists := m.snapshots[snapshotID]; !exists {
		return fmt.Errorf("snapshot %s: %w", snapshotID, ErrNotFound)
	}
	t.SpecSnapshotID = snapshotID
	t.Status = "in_progress"
	t.UpdatedAt = time.Now()
	m.tasks[taskID] = t
	return nil
}

// MarkSpecChanged flags every task bound to the previous snapshot as spec_changed.
// Returns the affected task IDs (used to push SPEC_UPDATED over Control WS).
func (m *Memory) MarkSpecChanged(ctx context.Context, newSnapshotID string) ([]string, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	newSnap, ok := m.snapshots[newSnapshotID]
	if !ok {
		return nil, ErrNotFound
	}
	// Build AC id set of the new snapshot.
	newAC := map[string]struct{}{}
	for _, ac := range newSnap.ACItems {
		newAC[ac.ID] = struct{}{}
	}
	affected := []string{}
	for id, t := range m.tasks {
		if t.SpecSnapshotID != newSnap.ParentSnapshotID {
			continue
		}
		impacted := false
		for _, acID := range t.ACIDs {
			// Any AC that disappeared or was edited is a change.
			if _, stillThere := newAC[acID]; !stillThere {
				impacted = true
				break
			}
			impacted = true // conservative: any AC-bearing task is re-evaluated
			break
		}
		if !impacted {
			continue
		}
		t.Status = "spec_changed"
		t.UpdatedAt = time.Now()
		m.tasks[id] = t
		affected = append(affected, id)
	}
	return affected, nil
}

func (m *Memory) ListByRequirement(ctx context.Context, reqID string) ([]Task, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	out := []Task{}
	for _, t := range m.tasks {
		if t.ReqID == reqID {
			out = append(out, t)
		}
	}
	return out, nil
}

// ---- model credentials ----

func (m *Memory) PutCredential(ctx context.Context, c ModelCredential) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	c.UpdatedAt = time.Now()
	m.credentials[c.ID] = c
	return nil
}

func (m *Memory) GetCredential(ctx context.Context, id string) (ModelCredential, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	c, ok := m.credentials[id]
	if !ok {
		return ModelCredential{}, ErrNotFound
	}
	return c, nil
}

func (m *Memory) GetCredentialsByUser(ctx context.Context, userID string) ([]ModelCredential, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	out := []ModelCredential{}
	for _, c := range m.credentials {
		if c.UserID == userID {
			out = append(out, c)
		}
	}
	return out, nil
}

func (m *Memory) DeleteCredential(ctx context.Context, id string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	delete(m.credentials, id)
	return nil
}
