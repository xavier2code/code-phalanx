package store

import (
	"context"
	"testing"
)

func TestSaveDraftOptimisticLock(t *testing.T) {
	m := NewMemory()
	ctx := context.Background()
	if err := m.CreateRequirement(ctx, Requirement{ReqID: "r1", Title: "x", DraftVersion: 1}); err != nil {
		t.Fatal(err)
	}
	if _, err := m.SaveDraft(ctx, "r1", 1, "doc", []ACItem{{ID: "AC#1", Title: "a"}}); err != nil {
		t.Fatal(err)
	}
	// base version 1 is now stale
	if _, err := m.SaveDraft(ctx, "r1", 1, "doc2", nil); err == nil {
		t.Fatal("expected version conflict")
	}
	if _, err := m.SaveDraft(ctx, "r1", 2, "doc2", nil); err != nil {
		t.Fatal(err)
	}
}

func TestMarkSpecChangedAffectsOnlyBoundTasks(t *testing.T) {
	m := NewMemory()
	ctx := context.Background()
	_ = m.CreateRequirement(ctx, Requirement{ReqID: "r1", DraftVersion: 2, CurrentSnapshotID: "s1"})
	_ = m.FreezeSnapshot(ctx, Snapshot{SnapshotID: "s1", ReqID: "r1", ACItems: []ACItem{{ID: "AC#1"}}})
	_ = m.CreateTask(ctx, Task{TaskID: "t1", ReqID: "r1", SpecSnapshotID: "s1", ACIDs: []string{"AC#1"}})
	_ = m.CreateTask(ctx, Task{TaskID: "t2", ReqID: "r1", SpecSnapshotID: "other", ACIDs: []string{"AC#1"}})

	_ = m.FreezeSnapshot(ctx, Snapshot{SnapshotID: "s2", ReqID: "r1", ParentSnapshotID: "s1", ACItems: []ACItem{{ID: "AC#1"}, {ID: "AC#2"}}})
	affected, err := m.MarkSpecChanged(ctx, "s2")
	if err != nil {
		t.Fatal(err)
	}
	if len(affected) != 1 || affected[0] != "t1" {
		t.Fatalf("expected only t1 affected, got %v", affected)
	}
	t2, _ := m.GetTask(ctx, "t2")
	if t2.Status == "spec_changed" {
		t.Fatal("t2 should not be affected")
	}
}

func TestApplySpecMovesToInProgress(t *testing.T) {
	m := NewMemory()
	ctx := context.Background()
	_ = m.CreateRequirement(ctx, Requirement{ReqID: "r1", DraftVersion: 1})
	_ = m.FreezeSnapshot(ctx, Snapshot{SnapshotID: "s1", ReqID: "r1"})
	_ = m.CreateTask(ctx, Task{TaskID: "t1", ReqID: "r1", SpecSnapshotID: "s1", Status: "spec_changed"})
	if err := m.ApplySpec(ctx, "t1", "s1"); err != nil {
		t.Fatal(err)
	}
	got, _ := m.GetTask(ctx, "t1")
	if got.Status != "in_progress" {
		t.Fatalf("expected in_progress, got %s", got.Status)
	}
}
