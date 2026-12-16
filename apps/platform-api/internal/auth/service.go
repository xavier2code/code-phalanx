package auth

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"sync"
	"time"

	"pi/apps/platform-api/internal/store"
)

type RefreshResult struct {
	AccessToken    string
	AccessTokenExp int64
	RefreshToken   string
	SessionID      string
}

// Service coordinates device sessions, refresh-token rotation and revocation.
// A RevocationNotifier is invoked whenever a session is revoked (logout, admin kick,
// replay detection) so the Control WS hub can push SESSION_REVOKED to the device.
type Service struct {
	Sessions   store.SessionStore
	Audit      store.AuditStore
	Tokens     *TokenService
	RefreshTTL time.Duration
	Notify     func(sessionID string, event string, payload map[string]any)

	// pkceChallenges holds state -> {challenge, codeVerifier-bound data} for the
	// short-lived OAuth authorization-code leg. Dev-only, in-memory.
	mu             sync.Mutex
	pkceChallenges map[string]pkceEntry
	// refreshByHash maps refresh token hash -> sessionID for lookup during refresh.
	refreshByHash map[string]string
}

type pkceEntry struct {
	Challenge string
	UserID    string
	DeviceID  string
	ExpiresAt time.Time
}

func NewService(s store.SessionStore, a store.AuditStore, t *TokenService, refreshTTL time.Duration) *Service {
	return &Service{
		Sessions:       s,
		Audit:          a,
		Tokens:         t,
		RefreshTTL:     refreshTTL,
		pkceChallenges: map[string]pkceEntry{},
		refreshByHash:  map[string]string{},
		Notify:         func(string, string, map[string]any) {},
	}
}

// BeginPKCE registers a state + challenge for the authorization-code flow.
// In production this would be created by the SSO/OIDC provider; here we expose it
// so the desktop launcher can drive a complete local PKCE flow in dev.
func (s *Service) BeginPKCE(state, challenge, userID, deviceID string, ttl time.Duration) error {
	if state == "" || challenge == "" || userID == "" {
		return fmt.Errorf("state, challenge and userID required")
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.pkceChallenges[state] = pkceEntry{
		Challenge: challenge,
		UserID:    userID,
		DeviceID:  deviceID,
		ExpiresAt: time.Now().Add(ttl),
	}
	return nil
}

// Exchange consumes a PKCE state, validates the code verifier, and mints the
// first access + refresh token pair bound to a new device session.
func (s *Service) Exchange(ctx context.Context, state, verifier, deviceID string) (RefreshResult, error) {
	s.mu.Lock()
	entry, ok := s.pkceChallenges[state]
	delete(s.pkceChallenges, state)
	s.mu.Unlock()

	if !ok || time.Now().After(entry.ExpiresAt) {
		return RefreshResult{}, fmt.Errorf("invalid or expired state")
	}
	if !VerifyPKCE(verifier, entry.Challenge) {
		return RefreshResult{}, fmt.Errorf("pkce verification failed")
	}

	sessionID, _ := randomHex(16)
	refresh, _ := RandomToken(32)
	refreshHash := HashToken(refresh)

	sess := store.DeviceSession{
		SessionID:        sessionID,
		UserID:           entry.UserID,
		DeviceID:         deviceID,
		RefreshTokenHash: refreshHash,
		Status:           "active",
		ExpiresAt:        time.Now().Add(s.RefreshTTL),
	}
	if err := s.Sessions.Create(ctx, sess); err != nil {
		return RefreshResult{}, err
	}
	s.mu.Lock()
	s.refreshByHash[refreshHash] = sessionID
	s.mu.Unlock()

	access, exp := s.Tokens.Mint(entry.UserID, sessionID, deviceID, "task:read task:write sync:write preview:write telemetry:write")
	_ = s.Audit.Append(ctx, store.AuditRecord{
		ActorUserID:     entry.UserID,
		DeviceSessionID: sessionID,
		Action:          "auth.login",
		ResourceType:    "device_session",
		ResourceID:      sessionID,
		Metadata:        map[string]any{"device_id": deviceID},
	})
	return RefreshResult{AccessToken: access, AccessTokenExp: exp, RefreshToken: refresh, SessionID: sessionID}, nil
}

// Refresh rotates the refresh token. Detects replay (old token presented twice)
// and revokes the whole device session in that case.
func (s *Service) Refresh(ctx context.Context, refreshToken string) (RefreshResult, error) {
	hash := HashToken(refreshToken)
	s.mu.Lock()
	sessionID, ok := s.refreshByHash[hash]
	s.mu.Unlock()
	if !ok {
		return RefreshResult{}, fmt.Errorf("unknown refresh token")
	}

	sess, err := s.Sessions.Get(ctx, sessionID)
	if err != nil {
		return RefreshResult{}, err
	}
	if sess.Status != "active" {
		return RefreshResult{}, fmt.Errorf("session not active")
	}
	if time.Now().After(sess.ExpiresAt) {
		return RefreshResult{}, fmt.Errorf("session expired")
	}

	newRefresh, _ := RandomToken(32)
	newHash := HashToken(newRefresh)
	newSess := sess
	newSess.SessionID, _ = randomHex(16)
	newSess.RefreshTokenHash = newHash
	newSess.Status = "active"
	newSess.ExpiresAt = time.Now().Add(s.RefreshTTL)

	if err := s.Sessions.Rotate(ctx, sessionID, newSess); err != nil {
		// Replay detected: revoke everything for this user as a defensive measure.
		_, _ = s.Sessions.RevokeAllForUser(ctx, sess.UserID)
		s.Notify(sessionID, "SESSION_REVOKED", map[string]any{"reason": "refresh_replay_detected"})
		_ = s.Audit.Append(ctx, store.AuditRecord{
			ActorUserID:     sess.UserID,
			DeviceSessionID: sessionID,
			Action:          "auth.replay_detected",
			ResourceType:    "device_session",
			ResourceID:      sessionID,
		})
		return RefreshResult{}, fmt.Errorf("refresh token replay detected; all sessions revoked")
	}

	s.mu.Lock()
	delete(s.refreshByHash, hash)
	s.refreshByHash[newHash] = newSess.SessionID
	s.mu.Unlock()

	access, exp := s.Tokens.Mint(sess.UserID, newSess.SessionID, sess.DeviceID, "task:read task:write sync:write preview:write telemetry:write")
	return RefreshResult{AccessToken: access, AccessTokenExp: exp, RefreshToken: newRefresh, SessionID: newSess.SessionID}, nil
}

// Validate is called by the auth middleware on every request.
// Signature + expiry are checked by TokenService.Parse; session liveness is checked
// against the store, which is what makes revocation instant.
func (s *Service) Validate(ctx context.Context, accessToken string) (AccessClaims, error) {
	claims, err := s.Tokens.Parse(accessToken)
	if err != nil {
		return claims, err
	}
	sess, err := s.Sessions.Get(ctx, claims.SID)
	if err != nil {
		return claims, fmt.Errorf("session not found")
	}
	if sess.Status != "active" {
		return claims, fmt.Errorf("session revoked")
	}
	return claims, nil
}

// Logout revokes a single device session.
func (s *Service) Logout(ctx context.Context, sessionID string) error {
	if err := s.Sessions.Revoke(ctx, sessionID); err != nil {
		return err
	}
	s.Notify(sessionID, "SESSION_REVOKED", map[string]any{"reason": "logout"})
	return nil
}

// KickUser revokes every active session for a user (admin action: offboarding).
func (s *Service) KickUser(ctx context.Context, actorID, targetUserID string) (int, error) {
	sessions, err := s.Sessions.ListByUser(ctx, targetUserID)
	if err != nil {
		return 0, err
	}
	n, err := s.Sessions.RevokeAllForUser(ctx, targetUserID)
	if err != nil {
		return 0, err
	}
	for _, sess := range sessions {
		s.Notify(sess.SessionID, "SESSION_REVOKED", map[string]any{"reason": "admin_kick", "by": actorID})
	}
	_ = s.Audit.Append(ctx, store.AuditRecord{
		ActorUserID:  actorID,
		Action:       "auth.kick_user",
		ResourceType: "user",
		ResourceID:   targetUserID,
		Metadata:     map[string]any{"revoked_count": n},
	})
	return n, nil
}

func randomHex(n int) (string, error) {
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return hex.EncodeToString(b), nil
}
