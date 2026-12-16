package auth

import (
	"context"
	"testing"
	"time"

	"pi/apps/platform-api/internal/store"
)

func TestPKCEAndTokenLifecycle(t *testing.T) {
	mem := store.NewMemory()
	tokens := NewDevTokenService(15 * time.Minute)
	svc := NewService(mem, mem, tokens, 30*24*time.Hour)
	ctx := context.Background()

	verifier := "verifier-abcdefghijklmnopqrstuvwxyz-0123456789"
	challenge := S256Challenge(verifier)
	if err := svc.BeginPKCE("st", challenge, "u1", "d1", time.Minute); err != nil {
		t.Fatal(err)
	}

	res, err := svc.Exchange(ctx, "st", verifier, "d1")
	if err != nil {
		t.Fatalf("exchange: %v", err)
	}
	if res.AccessToken == "" || res.RefreshToken == "" {
		t.Fatal("expected tokens")
	}

	// Validate works while active.
	if _, err := svc.Validate(ctx, res.AccessToken); err != nil {
		t.Fatalf("validate: %v", err)
	}

	// Rotation works once.
	rotated, err := svc.Refresh(ctx, res.RefreshToken)
	if err != nil {
		t.Fatalf("refresh: %v", err)
	}
	if rotated.SessionID == res.SessionID {
		t.Fatal("expected new session id on rotation")
	}

	// Old refresh token is now unknown (removed from index).
	if _, err := svc.Refresh(ctx, res.RefreshToken); err == nil {
		t.Fatal("expected replay of old token to fail")
	}
}

func TestRevocationIsInstant(t *testing.T) {
	mem := store.NewMemory()
	tokens := NewDevTokenService(15 * time.Minute)
	svc := NewService(mem, mem, tokens, time.Hour)
	ctx := context.Background()

	verifier := "v-0123456789abcdefghijklmnopqrstuvwxyz"
	if err := svc.BeginPKCE("st", S256Challenge(verifier), "u2", "d2", time.Minute); err != nil {
		t.Fatal(err)
	}
	res, err := svc.Exchange(ctx, "st", verifier, "d2")
	if err != nil {
		t.Fatal(err)
	}
	if err := svc.Logout(ctx, res.SessionID); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.Validate(ctx, res.AccessToken); err == nil {
		t.Fatal("expected validation to fail after logout")
	}
}

func TestKickUserRevokesAll(t *testing.T) {
	mem := store.NewMemory()
	tokens := NewDevTokenService(15 * time.Minute)
	svc := NewService(mem, mem, tokens, time.Hour)
	ctx := context.Background()

	notified := []string{}
	svc.Notify = func(sessionID, event string, payload map[string]any) {
		notified = append(notified, sessionID+":"+event)
	}

	for i := 0; i < 3; i++ {
		verifier := "v-0123456789abcdefghijklmnopqrstuvwxyz"
		state := "st" + string(rune('a'+i))
		if err := svc.BeginPKCE(state, S256Challenge(verifier), "u3", "d3", time.Minute); err != nil {
			t.Fatal(err)
		}
		if _, err := svc.Exchange(ctx, state, verifier, "d3"); err != nil {
			t.Fatal(err)
		}
	}
	n, err := svc.KickUser(ctx, "admin", "u3")
	if err != nil {
		t.Fatal(err)
	}
	if n != 3 {
		t.Fatalf("expected 3 revoked, got %d", n)
	}
	if len(notified) != 3 {
		t.Fatalf("expected 3 SESSION_REVOKED notifications, got %d", len(notified))
	}
}

func TestPKCERejectsWrongVerifier(t *testing.T) {
	mem := store.NewMemory()
	tokens := NewDevTokenService(15 * time.Minute)
	svc := NewService(mem, mem, tokens, time.Hour)

	verifier := "v-0123456789abcdefghijklmnopqrstuvwxyz"
	if err := svc.BeginPKCE("st", S256Challenge(verifier), "u4", "d4", time.Minute); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.Exchange(context.Background(), "st", "wrong-verifier", "d4"); err == nil {
		t.Fatal("expected PKCE failure")
	}
}
