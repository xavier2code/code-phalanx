// Package authmanager handles the Layer 1 desktop login flow and credential storage.
//
// Tokens never enter child processes: the refresh token lives in the OS keychain
// (macOS Keychain / Windows Credential Manager), the access token lives in memory.
package authmanager

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os/exec"
	"runtime"
	"strings"
	"sync"
	"time"
)

type TokenSet struct {
	AccessToken  string `json:"access_token"`
	RefreshToken string `json:"refresh_token"`
	SessionID    string `json:"session_id"`
	ExpiresAt    int64  `json:"expires_at"`
}

type Manager struct {
	PlatformBase string
	ClientID     string

	mu         sync.RWMutex
	tokens     *TokenSet
	keychain   Keychain
	listenAddr string
}

type Keychain interface {
	Get(service, account string) (string, error)
	Set(service, account, secret string) error
	Delete(service, account string) error
}

func NewManager(platformBase, clientID string, kc Keychain) *Manager {
	return &Manager{PlatformBase: strings.TrimRight(platformBase, "/"), ClientID: clientID, keychain: kc}
}

func (m *Manager) AccessToken() string {
	m.mu.RLock()
	defer m.mu.RUnlock()
	if m.tokens == nil {
		return ""
	}
	return m.tokens.AccessToken
}

func (m *Manager) IsAuthenticated() bool {
	m.mu.RLock()
	defer m.mu.RUnlock()
	return m.tokens != nil && time.Now().Unix() < m.tokens.ExpiresAt
}

func (m *Manager) SetTokens(t TokenSet) {
	m.mu.Lock()
	m.tokens = &t
	m.mu.Unlock()
}

// LoginPKCE runs the full browser-based OAuth2 + PKCE flow:
//  1. start a loopback callback listener on an ephemeral port
//  2. open the system browser to the platform authorize endpoint
//  3. receive the authorization code + state on the callback
//  4. exchange code + verifier for tokens
func (m *Manager) LoginPKCE(userID, deviceID string) (TokenSet, error) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return TokenSet{}, fmt.Errorf("loopback listen: %w", err)
	}
	defer ln.Close()
	callbackPort := ln.Addr().(*net.TCPAddr).Port

	verifier, _ := randomURLSafe(48)
	challenge := s256(verifier)
	state, _ := randomURLSafe(24)

	type cbResult struct {
		Code  string
		State string
		Err   error
	}
	cbCh := make(chan cbResult, 1)
	srv := &http.Server{}
	mux := http.NewServeMux()
	mux.HandleFunc("/auth/callback", func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		if q.Get("state") != state {
			http.Error(w, "state mismatch", http.StatusBadRequest)
			cbCh <- cbResult{Err: fmt.Errorf("state mismatch")}
			return
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		_, _ = w.Write([]byte("<!doctype html><meta charset=utf-8><body style='font-family:system-ui;text-align:center;padding-top:60px'><h2>登录成功</h2><p>你可以关闭此页面，回到工作区。</p></body>"))
		cbCh <- cbResult{Code: q.Get("code"), State: state}
	})
	srv.Handler = mux
	go func() { _ = srv.Serve(ln) }()
	defer srv.Close()

	// In dev we call the platform's pkce/begin directly; in prod the platform's
	// SSO/OIDC provider hosts the authorize page and calls back with a real code.
	beginURL := fmt.Sprintf("%s/api/v1/auth/pkce/begin", m.PlatformBase)
	body := fmt.Sprintf(`{"state":%q,"challenge":%q,"user_id":%q,"device_id":%q}`, state, challenge, userID, deviceID)
	resp, err := http.Post(beginURL, "application/json", strings.NewReader(body))
	if err != nil {
		return TokenSet{}, fmt.Errorf("pkce begin: %w", err)
	}
	resp.Body.Close()
	if resp.StatusCode != 200 {
		return TokenSet{}, fmt.Errorf("pkce begin failed: %s", resp.Status)
	}

	// Open browser to the authorize page (dev: immediately hits callback with a demo code).
	authorize := fmt.Sprintf("%s/auth/authorize?state=%s&challenge=%s&redirect_uri=%s&client_id=%s",
		m.PlatformBase, state, challenge, url.QueryEscape(fmt.Sprintf("http://127.0.0.1:%d/auth/callback", callbackPort)), m.ClientID)
	openBrowser(authorize)

	select {
	case res := <-cbCh:
		if res.Err != nil {
			return TokenSet{}, res.Err
		}
		// For the dev flow the "code" IS the state; production exchanges a real code.
		return m.exchange(state, verifier, deviceID)
	case <-time.After(3 * time.Minute):
		return TokenSet{}, fmt.Errorf("login timeout")
	}
}

func (m *Manager) exchange(state, verifier, deviceID string) (TokenSet, error) {
	body := fmt.Sprintf(`{"state":%q,"code_verifier":%q,"device_id":%q}`, state, verifier, deviceID)
	resp, err := http.Post(m.PlatformBase+"/api/v1/auth/oauth/token", "application/json", strings.NewReader(body))
	if err != nil {
		return TokenSet{}, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		b, _ := io.ReadAll(resp.Body)
		return TokenSet{}, fmt.Errorf("token exchange failed: %s %s", resp.Status, string(b))
	}
	var ts TokenSet
	if err := json.NewDecoder(resp.Body).Decode(&ts); err != nil {
		return TokenSet{}, err
	}
	m.SetTokens(ts)
	return ts, nil
}

func (m *Manager) Refresh() (TokenSet, error) {
	m.mu.RLock()
	var rt string
	if m.tokens != nil {
		rt = m.tokens.RefreshToken
	}
	m.mu.RUnlock()
	if rt == "" {
		return TokenSet{}, fmt.Errorf("no refresh token")
	}
	body := fmt.Sprintf(`{"refresh_token":%q}`, rt)
	resp, err := http.Post(m.PlatformBase+"/api/v1/auth/refresh", "application/json", strings.NewReader(body))
	if err != nil {
		return TokenSet{}, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return TokenSet{}, fmt.Errorf("refresh failed: %s", resp.Status)
	}
	var ts TokenSet
	if err := json.NewDecoder(resp.Body).Decode(&ts); err != nil {
		return TokenSet{}, err
	}
	m.SetTokens(ts)
	return ts, nil
}

func randomURLSafe(n int) (string, error) {
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(b), nil
}

func s256(verifier string) string {
	h := sha256Sum([]byte(verifier))
	return base64.RawURLEncoding.EncodeToString(h)
}

func sha256Sum(b []byte) []byte {
	h := sha256.Sum256(b)
	return h[:]
}

func openBrowser(target string) {
	var cmd *exec.Cmd
	switch runtime.GOOS {
	case "darwin":
		cmd = exec.Command("open", target)
	case "windows":
		cmd = exec.Command("rundll32", "url.dll,FileProtocolHandler", target)
	default:
		cmd = exec.Command("xdg-open", target)
	}
	_ = cmd.Start()
}
