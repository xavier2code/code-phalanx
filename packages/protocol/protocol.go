package protocol

import (
	_ "embed"
	"encoding/json"
	"net/http"
)

//go:embed schemas/errors.json
var ErrorsSchemaJSON []byte

//go:embed schemas/state-machines.json
var StateMachinesSchemaJSON []byte

//go:embed schemas/control-ws-events.json
var ControlWSEventsSchemaJSON []byte

//go:embed schemas/broker-routes.json
var BrokerRoutesSchemaJSON []byte

type ErrorCode string

const (
	ErrTokenExpired         ErrorCode = "TOKEN_EXPIRED"
	ErrTokenRevoked         ErrorCode = "TOKEN_REVOKED"
	ErrDeviceDisabled       ErrorCode = "DEVICE_DISABLED"
	ErrProjectAccessRevoked ErrorCode = "PROJECT_ACCESS_REVOKED"
	ErrTicketInvalid        ErrorCode = "TICKET_INVALID"
	ErrBrokerUnauthorized   ErrorCode = "BROKER_UNAUTHORIZED"
	ErrAuthOffline          ErrorCode = "AUTH_OFFLINE"
	ErrSyncLeaseLost        ErrorCode = "SYNC_LEASE_LOST"
	ErrSyncPending          ErrorCode = "SYNC_PENDING"
	ErrVersionConflict      ErrorCode = "VERSION_CONFLICT"
	ErrSensitiveDataBlocked ErrorCode = "SENSITIVE_DATA_BLOCKED"
	ErrACNotStructured      ErrorCode = "AC_NOT_STRUCTURED"
	ErrPreviewQuotaExceeded ErrorCode = "PREVIEW_QUOTA_EXCEEDED"
	ErrGiteaBranchNotFound  ErrorCode = "GITEA_BRANCH_NOT_FOUND"
)

type APIError struct {
	Code    ErrorCode `json:"code"`
	Message string    `json:"message"`
}

func WriteJSONError(w http.ResponseWriter, status int, code ErrorCode, message string) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(APIError{Code: code, Message: message})
}

type RequirementStatus string

const (
	ReqDraft       RequirementStatus = "draft"
	ReqInReview    RequirementStatus = "in_review"
	ReqApproved    RequirementStatus = "approved"
	ReqInIteration RequirementStatus = "in_iteration"
	ReqAccepted    RequirementStatus = "accepted"
	ReqArchived    RequirementStatus = "archived"
)

type ChangeRequestStatus string

const (
	CRPendingAnalysis       ChangeRequestStatus = "pending_analysis"
	CRPendingTechLeadReview ChangeRequestStatus = "pending_tech_lead_review"
	CRApproved              ChangeRequestStatus = "approved"
	CRDeferred              ChangeRequestStatus = "deferred"
	CRRejected              ChangeRequestStatus = "rejected"
)

type TaskStatus string

const (
	TaskReady       TaskStatus = "ready"
	TaskClaimed     TaskStatus = "claimed"
	TaskInProgress  TaskStatus = "in_progress"
	TaskSpecChanged TaskStatus = "spec_changed"
	TaskInReview    TaskStatus = "in_review"
	TaskMerged      TaskStatus = "merged"
	TaskDeployed    TaskStatus = "deployed"
)

type LauncherAuthState string

const (
	AuthInit            LauncherAuthState = "INIT"
	AuthUnauthenticated LauncherAuthState = "UNAUTHENTICATED"
	AuthAuthenticating  LauncherAuthState = "AUTHENTICATING"
	AuthReady           LauncherAuthState = "READY"
	AuthOfflineDegraded LauncherAuthState = "OFFLINE_DEGRADED"
	AuthRevokedLocking  LauncherAuthState = "REVOKED_LOCKING"
)

type ControlWSEventType string

const (
	EventSessionRevoked       ControlWSEventType = "SESSION_REVOKED"
	EventProjectAccessRevoked ControlWSEventType = "PROJECT_ACCESS_REVOKED"
	EventSessionLeaseLost     ControlWSEventType = "SESSION_LEASE_LOST"
	EventTaskAssigned         ControlWSEventType = "TASK_ASSIGNED"
	EventSpecUpdated          ControlWSEventType = "SPEC_UPDATED"
	EventPreviewReady         ControlWSEventType = "PREVIEW_READY"
	EventPreviewFailed        ControlWSEventType = "PREVIEW_FAILED"
	EventTaskPRUpdated        ControlWSEventType = "TASK_PR_UPDATED"
	EventForceUpdate          ControlWSEventType = "FORCE_UPDATE"
)

type ControlWSEvent struct {
	Type      ControlWSEventType `json:"type"`
	Timestamp string             `json:"timestamp"`
	Payload   json.RawMessage    `json:"payload,omitempty"`
}

func CanTransitionRequirement(from, to RequirementStatus) bool {
	switch from {
	case ReqDraft:
		return to == ReqInReview
	case ReqInReview:
		return to == ReqDraft || to == ReqApproved
	case ReqApproved:
		return to == ReqInIteration
	case ReqInIteration:
		return to == ReqAccepted
	case ReqAccepted:
		return to == ReqArchived
	default:
		return false
	}
}

func CanTransitionTask(from, to TaskStatus) bool {
	switch from {
	case TaskReady:
		return to == TaskClaimed
	case TaskClaimed:
		return to == TaskInProgress
	case TaskInProgress:
		return to == TaskSpecChanged || to == TaskInReview
	case TaskSpecChanged:
		return to == TaskInProgress || to == TaskInReview
	case TaskInReview:
		return to == TaskInProgress || to == TaskSpecChanged || to == TaskMerged
	case TaskMerged:
		return to == TaskDeployed
	default:
		return false
	}
}
