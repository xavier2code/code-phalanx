package authbroker

import (
	"bytes"
	"crypto/subtle"
	"encoding/json"
	"io"
	"net/http"
	"sync"

	"pi/packages/protocol"
	"pi/packages/redaction"
)

// RoutePolicy defines an allowlisted Broker IPC route (never a wildcard proxy).
type RoutePolicy struct {
	Method      string
	Path        string
	RequireCtrl bool // true = CONTROL_SECRET only; false = PLUGIN_SECRET allowed
	CheckRedact bool // true = run secondary redaction check before forwarding
	Upstream    string
}

// Broker is the Layer 1 local authentication proxy.
// Platform Access/Refresh tokens stay inside Layer 1 and are never exposed to child processes.
type Broker struct {
	mu            sync.RWMutex
	authState     protocol.LauncherAuthState
	accessToken   string
	controlSecret string
	pluginSecret  string
	redactor      *redaction.Engine
	routes        map[string]RoutePolicy
}

func New(controlSecret, pluginSecret string, redactor *redaction.Engine) *Broker {
	routes := map[string]RoutePolicy{
		"GET /broker/auth/status":        {Method: "GET", Path: "/broker/auth/status", RequireCtrl: false},
		"POST /broker/auth/exchange":     {Method: "POST", Path: "/broker/auth/exchange", RequireCtrl: true},
		"POST /broker/tasks/list":        {Method: "POST", Path: "/broker/tasks/list", Upstream: "/api/v1/tasks"},
		"POST /broker/tasks/claim":       {Method: "POST", Path: "/broker/tasks/claim", Upstream: "/api/v1/tasks/claim"},
		"POST /broker/tasks/apply-spec":  {Method: "POST", Path: "/broker/tasks/apply-spec", Upstream: "/api/v1/tasks/apply-spec"},
		"POST /broker/sync/lease":        {Method: "POST", Path: "/broker/sync/lease", Upstream: "/api/v1/sync/sessions/lease"},
		"POST /broker/sync/events":       {Method: "POST", Path: "/broker/sync/events", CheckRedact: true, Upstream: "/api/v1/sync/sessions/events"},
		"POST /broker/sync/asset-presign":{Method: "POST", Path: "/broker/sync/asset-presign", CheckRedact: true, Upstream: "/api/v1/sync/assets/presign"},
		"POST /broker/preview/trigger":   {Method: "POST", Path: "/broker/preview/trigger", Upstream: "/api/v1/previews/trigger"},
		"POST /broker/telemetry/batch":   {Method: "POST", Path: "/broker/telemetry/batch", CheckRedact: true, Upstream: "/api/v1/telemetry/usage"},
	}
	return &Broker{
		authState:     protocol.AuthUnauthenticated,
		controlSecret: controlSecret,
		pluginSecret:  pluginSecret,
		redactor:      redactor,
		routes:        routes,
	}
}

func (b *Broker) SetSession(state protocol.LauncherAuthState, accessToken string) {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.authState = state
	b.accessToken = accessToken
}

func (b *Broker) RevokeAndLock() {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.authState = protocol.AuthRevokedLocking
	b.accessToken = ""
}

func (b *Broker) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	key := r.Method + " " + r.URL.Path
	policy, ok := b.routes[key]
	if !ok {
		protocol.WriteJSONError(w, http.StatusNotFound, protocol.ErrBrokerUnauthorized, "route not in broker allowlist")
		return
	}

	gotSecret := r.Header.Get("X-Pi-Broker-Secret")
	if policy.RequireCtrl {
		if subtle.ConstantTimeCompare([]byte(gotSecret), []byte(b.controlSecret)) != 1 {
			protocol.WriteJSONError(w, http.StatusUnauthorized, protocol.ErrBrokerUnauthorized, "control secret required")
			return
		}
	} else {
		okPlugin := subtle.ConstantTimeCompare([]byte(gotSecret), []byte(b.pluginSecret)) == 1
		okCtrl := subtle.ConstantTimeCompare([]byte(gotSecret), []byte(b.controlSecret)) == 1
		if !okPlugin && !okCtrl {
			protocol.WriteJSONError(w, http.StatusUnauthorized, protocol.ErrBrokerUnauthorized, "invalid broker secret")
			return
		}
	}

	b.mu.RLock()
	state := b.authState
	b.mu.RUnlock()

	if policy.Path == "/broker/auth/status" {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{"state": state})
		return
	}

	if state == protocol.AuthRevokedLocking || state == protocol.AuthUnauthenticated {
		protocol.WriteJSONError(w, http.StatusUnauthorized, protocol.ErrTokenRevoked, "session revoked or unauthenticated")
		return
	}
	if state == protocol.AuthOfflineDegraded {
		protocol.WriteJSONError(w, http.StatusServiceUnavailable, protocol.ErrAuthOffline, "launcher is offline degraded")
		return
	}

	if policy.CheckRedact && b.redactor != nil {
		body, err := io.ReadAll(io.LimitReader(r.Body, 4<<20))
		if err != nil {
			protocol.WriteJSONError(w, http.StatusBadRequest, protocol.ErrSyncPending, "failed reading body")
			return
		}
		res := b.redactor.RedactText(string(body))
		if res.RedactedCount > 0 {
			protocol.WriteJSONError(w, http.StatusUnprocessableEntity, protocol.ErrSensitiveDataBlocked, "unredacted secret detected by broker secondary check")
			return
		}
		r.Body = io.NopCloser(bytes.NewReader(body))
	}

	// TODO(phase-1): forward to platform-api with Authorization: Bearer <accessToken>
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusNotImplemented)
	_ = json.NewEncoder(w).Encode(map[string]any{
		"upstream": policy.Upstream,
		"message":  "upstream forwarding stub",
	})
}
