package server

import (
	"encoding/json"
	"fmt"
	"net/http"
	"time"

	"pi/apps/platform-api/internal/store"
	"pi/packages/protocol"
)

// ---- requirements ----

func (d *Deps) handleCreateRequirement(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Title     string         `json:"title"`
		ProjectID string         `json:"project_id"`
		ACItems   []store.ACItem `json:"ac_items"`
		Markdown  string         `json:"markdown"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil || req.Title == "" {
		protocol.WriteJSONError(w, http.StatusBadRequest, protocol.ErrSyncPending, "title required")
		return
	}
	claims := claimsFrom(r)
	reqID := fmt.Sprintf("req-%d", time.Now().UnixNano())
	rec := store.Requirement{
		ReqID:         reqID,
		ProjectID:     req.ProjectID,
		Title:         req.Title,
		Status:        string(protocol.ReqDraft),
		OwnerPMID:     claims.Sub,
		DraftVersion:  1,
		DraftMarkdown: req.Markdown,
		DraftACItems:  req.ACItems,
	}
	if err := d.Memory.CreateRequirement(r.Context(), rec); err != nil {
		protocol.WriteJSONError(w, http.StatusConflict, protocol.ErrVersionConflict, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{"requirement_id": reqID, "status": rec.Status})
}

func (d *Deps) handleGetRequirement(w http.ResponseWriter, r *http.Request) {
	rec, err := d.Memory.GetRequirement(r.Context(), r.PathValue("id"))
	if err != nil {
		protocol.WriteJSONError(w, http.StatusNotFound, protocol.ErrSyncPending, "requirement not found")
		return
	}
	writeJSON(w, http.StatusOK, rec)
}

func (d *Deps) handleSaveDraft(w http.ResponseWriter, r *http.Request) {
	var req struct {
		BaseVersion int            `json:"base_version"`
		Markdown    string         `json:"markdown"`
		ACItems     []store.ACItem `json:"ac_items"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		protocol.WriteJSONError(w, http.StatusBadRequest, protocol.ErrSyncPending, "invalid body")
		return
	}
	newVer, err := d.Memory.SaveDraft(r.Context(), r.PathValue("id"), req.BaseVersion, req.Markdown, req.ACItems)
	if err != nil {
		protocol.WriteJSONError(w, http.StatusConflict, protocol.ErrVersionConflict, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"version": newVer})
}

func (d *Deps) handleRequirementTransition(w http.ResponseWriter, r *http.Request) {
	var req struct {
		To string `json:"to"`
	}
	_ = json.NewDecoder(r.Body).Decode(&req)
	rec, err := d.Memory.GetRequirement(r.Context(), r.PathValue("id"))
	if err != nil {
		protocol.WriteJSONError(w, http.StatusNotFound, protocol.ErrSyncPending, "requirement not found")
		return
	}
	if !protocol.CanTransitionRequirement(protocol.RequirementStatus(rec.Status), protocol.RequirementStatus(req.To)) {
		protocol.WriteJSONError(w, http.StatusConflict, protocol.ErrVersionConflict,
			fmt.Sprintf("illegal transition %s -> %s", rec.Status, req.To))
		return
	}
	if err := d.Memory.TransitionRequirement(r.Context(), rec.ReqID, req.To); err != nil {
		protocol.WriteJSONError(w, http.StatusInternalServerError, protocol.ErrSyncPending, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"requirement_id": rec.ReqID, "status": req.To})
}

// Freeze validates AC structure and freezes an immutable snapshot, then transitions
// the requirement into in_iteration.
func (d *Deps) handleFreeze(w http.ResponseWriter, r *http.Request) {
	rec, err := d.Memory.GetRequirement(r.Context(), r.PathValue("id"))
	if err != nil {
		protocol.WriteJSONError(w, http.StatusNotFound, protocol.ErrSyncPending, "requirement not found")
		return
	}
	if len(rec.DraftACItems) == 0 {
		protocol.WriteJSONError(w, http.StatusUnprocessableEntity, protocol.ErrACNotStructured,
			"cannot freeze: acceptance criteria are empty")
		return
	}
	for i, ac := range rec.DraftACItems {
		if ac.ID == "" || ac.Title == "" {
			protocol.WriteJSONError(w, http.StatusUnprocessableEntity, protocol.ErrACNotStructured,
				fmt.Sprintf("AC item #%d missing id or title", i+1))
			return
		}
	}
	if !protocol.CanTransitionRequirement(protocol.RequirementStatus(rec.Status), protocol.ReqInIteration) {
		protocol.WriteJSONError(w, http.StatusConflict, protocol.ErrVersionConflict,
			fmt.Sprintf("cannot freeze from status %s", rec.Status))
		return
	}

	claims := claimsFrom(r)
	snapID := fmt.Sprintf("snap-%d", time.Now().UnixNano())
	version := fmt.Sprintf("v1.%d", rec.DraftVersion-1)
	snap := store.Snapshot{
		SnapshotID:       snapID,
		ReqID:            rec.ReqID,
		VersionLabel:     version,
		ParentSnapshotID: rec.CurrentSnapshotID,
		DocMarkdown:      rec.DraftMarkdown,
		ACItems:          rec.DraftACItems,
		FrozenBy:         claims.Sub,
	}
	if err := d.Memory.FreezeSnapshot(r.Context(), snap); err != nil {
		protocol.WriteJSONError(w, http.StatusConflict, protocol.ErrVersionConflict, err.Error())
		return
	}
	_ = d.Memory.TransitionRequirement(r.Context(), rec.ReqID, string(protocol.ReqInIteration))
	_ = d.Memory.Append(r.Context(), store.AuditRecord{
		ActorUserID:  claims.Sub,
		Action:       "requirement.freeze",
		ResourceType: "requirement_snapshot",
		ResourceID:   snapID,
		Metadata:     map[string]any{"requirement_id": rec.ReqID, "version": version},
	})
	writeJSON(w, http.StatusCreated, map[string]any{
		"snapshot_id": snapID,
		"version":     version,
		"status":      protocol.ReqInIteration,
	})
}

func (d *Deps) handleListSnapshots(w http.ResponseWriter, r *http.Request) {
	snaps, err := d.Memory.ListSnapshots(r.Context(), r.PathValue("id"))
	if err != nil {
		protocol.WriteJSONError(w, http.StatusInternalServerError, protocol.ErrSyncPending, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"snapshots": snaps})
}

// ---- tasks ----

func (d *Deps) handleCreateTask(w http.ResponseWriter, r *http.Request) {
	var req struct {
		ReqID          string   `json:"requirement_id"`
		SpecSnapshotID string   `json:"spec_snapshot_id"`
		ACIDs          []string `json:"ac_ids"`
		Title          string   `json:"title"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil || req.ReqID == "" || req.SpecSnapshotID == "" {
		protocol.WriteJSONError(w, http.StatusBadRequest, protocol.ErrSyncPending, "requirement_id and spec_snapshot_id required")
		return
	}
	if _, err := d.Memory.GetSnapshot(r.Context(), req.SpecSnapshotID); err != nil {
		protocol.WriteJSONError(w, http.StatusNotFound, protocol.ErrSyncPending, "snapshot not found")
		return
	}
	taskID := fmt.Sprintf("task-%d", time.Now().UnixNano())
	t := store.Task{
		TaskID:         taskID,
		ReqID:          req.ReqID,
		SpecSnapshotID: req.SpecSnapshotID,
		ACIDs:          req.ACIDs,
		Status:         string(protocol.TaskReady),
	}
	if err := d.Memory.CreateTask(r.Context(), t); err != nil {
		protocol.WriteJSONError(w, http.StatusConflict, protocol.ErrVersionConflict, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{"task_id": taskID, "status": t.Status})
}

func (d *Deps) handleGetTask(w http.ResponseWriter, r *http.Request) {
	t, err := d.Memory.GetTask(r.Context(), r.PathValue("id"))
	if err != nil {
		protocol.WriteJSONError(w, http.StatusNotFound, protocol.ErrSyncPending, "task not found")
		return
	}
	writeJSON(w, http.StatusOK, t)
}

func (d *Deps) handleClaimTask(w http.ResponseWriter, r *http.Request) {
	claims := claimsFrom(r)
	if err := d.Memory.Assign(r.Context(), r.PathValue("id"), claims.Sub); err != nil {
		protocol.WriteJSONError(w, http.StatusNotFound, protocol.ErrSyncPending, "task not found")
		return
	}
	if err := d.Memory.TransitionTask(r.Context(), r.PathValue("id"), string(protocol.TaskInProgress)); err != nil {
		protocol.WriteJSONError(w, http.StatusInternalServerError, protocol.ErrSyncPending, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"task_id": r.PathValue("id"), "status": protocol.TaskInProgress, "assignee": claims.Sub})
}

func (d *Deps) handleTaskTransition(w http.ResponseWriter, r *http.Request) {
	var req struct {
		To string `json:"to"`
	}
	_ = json.NewDecoder(r.Body).Decode(&req)
	t, err := d.Memory.GetTask(r.Context(), r.PathValue("id"))
	if err != nil {
		protocol.WriteJSONError(w, http.StatusNotFound, protocol.ErrSyncPending, "task not found")
		return
	}
	if !protocol.CanTransitionTask(protocol.TaskStatus(t.Status), protocol.TaskStatus(req.To)) {
		protocol.WriteJSONError(w, http.StatusConflict, protocol.ErrVersionConflict,
			fmt.Sprintf("illegal task transition %s -> %s", t.Status, req.To))
		return
	}
	if err := d.Memory.TransitionTask(r.Context(), t.TaskID, req.To); err != nil {
		protocol.WriteJSONError(w, http.StatusInternalServerError, protocol.ErrSyncPending, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"task_id": t.TaskID, "status": req.To})
}

// ApplySpec is the Dev-side confirmation of a new requirement snapshot.
// It moves the task back to in_progress and emits SPEC_UPDATED to the device.
func (d *Deps) handleApplySpec(w http.ResponseWriter, r *http.Request) {
	var req struct {
		SnapshotID string `json:"snapshot_id"`
	}
	_ = json.NewDecoder(r.Body).Decode(&req)
	if req.SnapshotID == "" {
		protocol.WriteJSONError(w, http.StatusBadRequest, protocol.ErrSyncPending, "snapshot_id required")
		return
	}
	if err := d.Memory.ApplySpec(r.Context(), r.PathValue("id"), req.SnapshotID); err != nil {
		protocol.WriteJSONError(w, http.StatusNotFound, protocol.ErrSyncPending, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"task_id":     r.PathValue("id"),
		"snapshot_id": req.SnapshotID,
		"status":      protocol.TaskInProgress,
	})
}

// ---- PM model credentials ----

func (d *Deps) handlePutCredential(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Provider string `json:"provider"`
		APIKey   string `json:"api_key"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil || req.APIKey == "" {
		protocol.WriteJSONError(w, http.StatusBadRequest, protocol.ErrSyncPending, "provider and api_key required")
		return
	}
	claims := claimsFrom(r)
	ct, err := d.Envelope.Seal(claims.Sub, []byte(req.APIKey))
	if err != nil {
		protocol.WriteJSONError(w, http.StatusInternalServerError, protocol.ErrSyncPending, "envelope encryption failed")
		return
	}
	cred := store.ModelCredential{
		ID:         fmt.Sprintf("cred-%d", time.Now().UnixNano()),
		UserID:     claims.Sub,
		Provider:   req.Provider,
		Ciphertext: ct,
		MaskedHint: credentialsMask(req.APIKey),
		Status:     "valid",
	}
	if err := d.Memory.PutCredential(r.Context(), cred); err != nil {
		protocol.WriteJSONError(w, http.StatusInternalServerError, protocol.ErrSyncPending, err.Error())
		return
	}
	_ = d.Memory.Append(r.Context(), store.AuditRecord{
		ActorUserID:  claims.Sub,
		Action:       "credential.put",
		ResourceType: "model_credential",
		ResourceID:   cred.ID,
		Metadata:     map[string]any{"provider": req.Provider, "hint": cred.MaskedHint},
	})
	writeJSON(w, http.StatusCreated, map[string]any{
		"id":       cred.ID,
		"provider": cred.Provider,
		"hint":     cred.MaskedHint,
		"status":   cred.Status,
	})
}

func (d *Deps) handleListCredentials(w http.ResponseWriter, r *http.Request) {
	claims := claimsFrom(r)
	creds, err := d.Memory.GetCredentialsByUser(r.Context(), claims.Sub)
	if err != nil {
		protocol.WriteJSONError(w, http.StatusInternalServerError, protocol.ErrSyncPending, err.Error())
		return
	}
	out := make([]map[string]any, 0, len(creds))
	for _, c := range creds {
		out = append(out, map[string]any{
			"id":       c.ID,
			"provider": c.Provider,
			"hint":     c.MaskedHint,
			"status":   c.Status,
			"updated":  c.UpdatedAt,
		})
	}
	writeJSON(w, http.StatusOK, map[string]any{"credentials": out})
}

func (d *Deps) handleDeleteCredential(w http.ResponseWriter, r *http.Request) {
	claims := claimsFrom(r)
	id := r.PathValue("id")
	cred, err := d.Memory.GetCredential(r.Context(), id)
	if err != nil || cred.UserID != claims.Sub {
		protocol.WriteJSONError(w, http.StatusNotFound, protocol.ErrSyncPending, "credential not found")
		return
	}
	if err := d.Memory.DeleteCredential(r.Context(), id); err != nil {
		protocol.WriteJSONError(w, http.StatusInternalServerError, protocol.ErrSyncPending, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"deleted": id})
}

func credentialsMask(key string) string {
	if len(key) <= 7 {
		return "****"
	}
	return key[:3] + "…" + key[len(key)-4:]
}
