// Package server wires configuration, stores, auth, control-ws and the HTTP routes.
package server

import (
	"context"
	"encoding/json"
	"log"
	"net/http"
	"strings"
	"time"

	"pi/apps/platform-api/internal/auth"
	"pi/apps/platform-api/internal/config"
	"pi/apps/platform-api/internal/controlws"
	"pi/apps/platform-api/internal/credentials"
	"pi/apps/platform-api/internal/store"
	"pi/packages/protocol"
)

type Deps struct {
	Config   *config.Config
	Memory   *store.Memory
	Auth     *auth.Service
	Hub      *controlws.Hub
	Envelope *credentials.Envelope
	Tokens   *auth.TokenService
}

func New(cfg *config.Config) *Deps {
	mem := store.NewMemory()

	var tokens *auth.TokenService
	if cfg.Env == "prod" {
		// In prod the token signing secret comes from env; fall back to dev if unset
		// is intentionally NOT allowed.
		panic("prod wiring requires TOKEN_SECRET_HEX; see phase-2")
	}
	tokens = auth.NewDevTokenService(cfg.AccessTokenTTL)

	authSvc := auth.NewService(mem, mem, tokens, cfg.RefreshTokenTTL)
	hub := controlws.NewHub()
	authSvc.Notify = func(sessionID string, event string, payload map[string]any) {
		hub.Push(sessionID, protocol.ControlWSEventType(event), payload)
	}

	var env *credentials.Envelope
	if cfg.KMSMasterKeyHex != "" {
		e, err := credentials.NewEnvelope(cfg.KMSMasterKeyHex)
		if err != nil {
			log.Fatalf("envelope init: %v", err)
		}
		env = e
	} else {
		env = credentials.NewDevEnvelope()
	}

	return &Deps{
		Config:   cfg,
		Memory:   mem,
		Auth:     authSvc,
		Hub:      hub,
		Envelope: env,
		Tokens:   tokens,
	}
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func (d *Deps) requireAuth(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		token := r.Header.Get("Authorization")
		token = strings.TrimPrefix(token, "Bearer ")
		if token == "" {
			protocol.WriteJSONError(w, http.StatusUnauthorized, protocol.ErrTokenExpired, "missing bearer token")
			return
		}
		claims, err := d.Auth.Validate(r.Context(), token)
		if err != nil {
			protocol.WriteJSONError(w, http.StatusUnauthorized, protocol.ErrTokenRevoked, err.Error())
			return
		}
		ctx := context.WithValue(r.Context(), ctxKeyClaims, claims)
		next(w, r.WithContext(ctx))
	}
}

type ctxKey string

const ctxKeyClaims ctxKey = "claims"

func claimsFrom(r *http.Request) auth.AccessClaims {
	c, _ := r.Context().Value(ctxKeyClaims).(auth.AccessClaims)
	return c
}

func (d *Deps) Routes() *http.ServeMux {
	mux := http.NewServeMux()

	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, map[string]any{"status": "ok", "service": "platform-api", "time": time.Now().UTC()})
	})

	mux.HandleFunc("GET /api/v1/meta/protocol", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, map[string]json.RawMessage{
			"errors":        protocol.ErrorsSchemaJSON,
			"stateMachines": protocol.StateMachinesSchemaJSON,
			"controlEvents": protocol.ControlWSEventsSchemaJSON,
			"brokerRoutes":  protocol.BrokerRoutesSchemaJSON,
		})
	})

	// ---- auth endpoints ----
	mux.HandleFunc("POST /api/v1/auth/pkce/begin", d.handlePKCEBegin)
	mux.HandleFunc("POST /api/v1/auth/oauth/token", d.handleTokenExchange)
	mux.HandleFunc("POST /api/v1/auth/refresh", d.handleRefresh)
	mux.HandleFunc("POST /api/v1/auth/logout", d.requireAuth(d.handleLogout))
	mux.HandleFunc("POST /api/v1/auth/kick", d.requireAuth(d.handleKick))

	// ---- control ws ----
	mux.HandleFunc("/api/v1/control/ws", d.Hub.Handler(func(r *http.Request) (string, string, error) {
		token := r.URL.Query().Get("token")
		if token == "" {
			token = strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")
		}
		claims, err := d.Auth.Validate(r.Context(), token)
		if err != nil {
			return "", "", err
		}
		return claims.SID, claims.Sub, nil
	}))

	// ---- requirements ----
	mux.HandleFunc("POST /api/v1/requirements", d.requireAuth(d.handleCreateRequirement))
	mux.HandleFunc("GET /api/v1/requirements/{id}", d.requireAuth(d.handleGetRequirement))
	mux.HandleFunc("PUT /api/v1/requirements/{id}/draft", d.requireAuth(d.handleSaveDraft))
	mux.HandleFunc("POST /api/v1/requirements/{id}/transition", d.requireAuth(d.handleRequirementTransition))
	mux.HandleFunc("POST /api/v1/requirements/{id}/freeze", d.requireAuth(d.handleFreeze))
	mux.HandleFunc("GET /api/v1/requirements/{id}/snapshots", d.requireAuth(d.handleListSnapshots))

	// ---- tasks ----
	mux.HandleFunc("POST /api/v1/tasks", d.requireAuth(d.handleCreateTask))
	mux.HandleFunc("GET /api/v1/tasks/{id}", d.requireAuth(d.handleGetTask))
	mux.HandleFunc("POST /api/v1/tasks/{id}/claim", d.requireAuth(d.handleClaimTask))
	mux.HandleFunc("POST /api/v1/tasks/{id}/transition", d.requireAuth(d.handleTaskTransition))
	mux.HandleFunc("POST /api/v1/tasks/{id}/apply-spec", d.requireAuth(d.handleApplySpec))

	// ---- PM model credentials ----
	mux.HandleFunc("PUT /api/v1/me/model-credentials", d.requireAuth(d.handlePutCredential))
	mux.HandleFunc("GET /api/v1/me/model-credentials", d.requireAuth(d.handleListCredentials))
	mux.HandleFunc("DELETE /api/v1/me/model-credentials/{id}", d.requireAuth(d.handleDeleteCredential))

	// ---- audit (admin) ----
	mux.HandleFunc("GET /api/v1/audit", d.requireAuth(d.handleAudit))

	return mux
}

// ---- auth handlers ----

type pkceBeginRequest struct {
	State     string `json:"state"`
	Challenge string `json:"challenge"`
	UserID    string `json:"user_id"`
	DeviceID  string `json:"device_id"`
}

func (d *Deps) handlePKCEBegin(w http.ResponseWriter, r *http.Request) {
	var req pkceBeginRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		protocol.WriteJSONError(w, http.StatusBadRequest, protocol.ErrSyncPending, "invalid body")
		return
	}
	if err := d.Auth.BeginPKCE(req.State, req.Challenge, req.UserID, req.DeviceID, 5*time.Minute); err != nil {
		protocol.WriteJSONError(w, http.StatusBadRequest, protocol.ErrSyncPending, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"state": req.State, "expires_in": 300})
}

func (d *Deps) handleTokenExchange(w http.ResponseWriter, r *http.Request) {
	var req struct {
		State    string `json:"state"`
		Verifier string `json:"code_verifier"`
		DeviceID string `json:"device_id"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		protocol.WriteJSONError(w, http.StatusBadRequest, protocol.ErrSyncPending, "invalid body")
		return
	}
	res, err := d.Auth.Exchange(r.Context(), req.State, req.Verifier, req.DeviceID)
	if err != nil {
		protocol.WriteJSONError(w, http.StatusUnauthorized, protocol.ErrTokenRevoked, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"access_token":  res.AccessToken,
		"expires_at":    res.AccessTokenExp,
		"refresh_token": res.RefreshToken,
		"session_id":    res.SessionID,
		"token_type":    "Bearer",
	})
}

func (d *Deps) handleRefresh(w http.ResponseWriter, r *http.Request) {
	var req struct {
		RefreshToken string `json:"refresh_token"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil || req.RefreshToken == "" {
		protocol.WriteJSONError(w, http.StatusBadRequest, protocol.ErrSyncPending, "refresh_token required")
		return
	}
	res, err := d.Auth.Refresh(r.Context(), req.RefreshToken)
	if err != nil {
		protocol.WriteJSONError(w, http.StatusUnauthorized, protocol.ErrTokenRevoked, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"access_token":  res.AccessToken,
		"expires_at":    res.AccessTokenExp,
		"refresh_token": res.RefreshToken,
		"session_id":    res.SessionID,
	})
}

func (d *Deps) handleLogout(w http.ResponseWriter, r *http.Request) {
	claims := claimsFrom(r)
	if err := d.Auth.Logout(r.Context(), claims.SID); err != nil {
		protocol.WriteJSONError(w, http.StatusInternalServerError, protocol.ErrTokenRevoked, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"logged_out": true, "session_id": claims.SID})
}

func (d *Deps) handleKick(w http.ResponseWriter, r *http.Request) {
	claims := claimsFrom(r)
	var req struct {
		UserID string `json:"user_id"`
	}
	_ = json.NewDecoder(r.Body).Decode(&req)
	if req.UserID == "" {
		protocol.WriteJSONError(w, http.StatusBadRequest, protocol.ErrSyncPending, "user_id required")
		return
	}
	n, err := d.Auth.KickUser(r.Context(), claims.Sub, req.UserID)
	if err != nil {
		protocol.WriteJSONError(w, http.StatusInternalServerError, protocol.ErrTokenRevoked, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"revoked": n, "user_id": req.UserID})
}

// ---- audit ----

func (d *Deps) handleAudit(w http.ResponseWriter, r *http.Request) {
	recs, err := d.Memory.List(r.Context(), 100)
	if err != nil {
		protocol.WriteJSONError(w, http.StatusInternalServerError, protocol.ErrSyncPending, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"records": recs})
}
