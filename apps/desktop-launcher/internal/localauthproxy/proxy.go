// Package localauthproxy is the Layer 1 browser-facing authentication reverse proxy.
// It sits between the system browser and the upstream pi-web HTTP server:
//   - issues one-time tickets for browser entry (30s, single use)
//   - exchanges ticket for an HttpOnly + SameSite=Strict cookie
//   - gates every HTTP/WebSocket request on cookie + launcher auth state
//   - forwards accepted traffic to the upstream pi-web server (httputil.ReverseProxy)
//
// This is exactly the "authenticated reverse proxy" pattern the pi-web upstream
// documents for remote access; here it runs on 127.0.0.1 only.
package localauthproxy

import (
	"crypto/rand"
	"encoding/base64"
	"net/http"
	"net/http/httputil"
	"net/url"
	"sync"
	"time"

	"pi/packages/protocol"
)

type AuthStateGetter func() protocol.LauncherAuthState

type Proxy struct {
	upstream *url.URL
	getState AuthStateGetter

	mu           sync.Mutex
	tickets      map[string]time.Time
	validCookies map[string]time.Time
	rp           *httputil.ReverseProxy
}

func New(upstreamURL string, getState AuthStateGetter) (*Proxy, error) {
	u, err := url.Parse(upstreamURL)
	if err != nil {
		return nil, err
	}
	rp := httputil.NewSingleHostReverseProxy(u)
	p := &Proxy{
		upstream:     u,
		getState:     getState,
		tickets:      map[string]time.Time{},
		validCookies: map[string]time.Time{},
		rp:           rp,
	}
	return p, nil
}

func (p *Proxy) IssueTicket() (string, error) {
	b := make([]byte, 32)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	t := base64.RawURLEncoding.EncodeToString(b)
	p.mu.Lock()
	p.tickets[t] = time.Now().Add(30 * time.Second)
	p.mu.Unlock()
	return t, nil
}

// Lock invalidates all cookies and tickets (called during revocation).
func (p *Proxy) Lock() {
	p.mu.Lock()
	p.validCookies = map[string]time.Time{}
	p.tickets = map[string]time.Time{}
	p.mu.Unlock()
}

func (p *Proxy) cookieValid(cookie string) bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	exp, ok := p.validCookies[cookie]
	return ok && time.Now().Before(exp)
}

func (p *Proxy) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	switch r.URL.Path {
	case "/auth/exchange":
		p.handleExchange(w, r)
		return
	case "/auth/locked":
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.WriteHeader(http.StatusUnauthorized)
		_, _ = w.Write([]byte("<!doctype html><meta charset=utf-8><title>登录已失效</title><body style='font-family:system-ui;display:flex;align-items:center;justify-content:center;height:100vh;background:#f8f9fa'><div style='text-align:center'><h2>登录已失效</h2><p style='color:#6b7280'>平台会话已被吊销，请通过系统托盘重新登录。</p></div></body>"))
		return
	}

	if p.getState() == protocol.AuthRevokedLocking || p.getState() == protocol.AuthUnauthenticated {
		http.Redirect(w, r, "/auth/locked", http.StatusFound)
		return
	}

	c, err := r.Cookie("pi_local_sid")
	if err != nil || !p.cookieValid(c.Value) {
		http.Redirect(w, r, "/auth/locked", http.StatusFound)
		return
	}
	p.rp.ServeHTTP(w, r)
}

func (p *Proxy) handleExchange(w http.ResponseWriter, r *http.Request) {
	ticket := r.URL.Query().Get("ticket")
	p.mu.Lock()
	exp, ok := p.tickets[ticket]
	delete(p.tickets, ticket)
	p.mu.Unlock()

	if !ok || time.Now().After(exp) {
		protocol.WriteJSONError(w, http.StatusUnauthorized, protocol.ErrTicketInvalid, "ticket expired or already used")
		return
	}
	cookie, _ := p.newCookieValue()
	p.mu.Lock()
	p.validCookies[cookie] = time.Now().Add(12 * time.Hour)
	p.mu.Unlock()

	http.SetCookie(w, &http.Cookie{
		Name:     "pi_local_sid",
		Value:    cookie,
		Path:     "/",
		HttpOnly: true,
		SameSite: http.SameSiteStrictMode,
		MaxAge:   12 * 3600,
	})
	http.Redirect(w, r, "/", http.StatusFound)
}

func (p *Proxy) newCookieValue() (string, error) {
	b := make([]byte, 32)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(b), nil
}
