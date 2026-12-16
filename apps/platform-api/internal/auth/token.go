// Package auth implements the platform-side OAuth2 + PKCE token lifecycle,
// device session management, and instant revocation.
package auth

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"strings"
	"time"
)

// AccessToken is a compact signed token: payload_b64 + "." + hmac_b64.
// The payload carries sub (user), sid (device session), did (device), exp.
// Redis/session-store lookup on every request enforces instant revocation.
type AccessClaims struct {
	Sub   string `json:"sub"`
	SID   string `json:"sid"`
	DID   string `json:"did"`
	Scope string `json:"scope"`
	Exp   int64  `json:"exp"`
}

type TokenService struct {
	secret []byte
	ttl    time.Duration
}

func NewTokenService(secretHex string, ttl time.Duration) (*TokenService, error) {
	if secretHex == "" {
		return nil, fmt.Errorf("token secret required")
	}
	sec, err := hex.DecodeString(secretHex)
	if err != nil || len(sec) < 16 {
		return nil, fmt.Errorf("token secret must be hex, >= 16 bytes")
	}
	return &TokenService{secret: sec, ttl: ttl}, nil
}

// NewDevTokenService creates a service with a random secret (dev only; tokens invalid across restarts).
func NewDevTokenService(ttl time.Duration) *TokenService {
	buf := make([]byte, 32)
	_, _ = rand.Read(buf)
	return &TokenService{secret: buf, ttl: ttl}
}

func (t *TokenService) Mint(userID, sessionID, deviceID, scope string) (string, int64) {
	now := time.Now().Unix()
	c := AccessClaims{
		Sub:   userID,
		SID:   sessionID,
		DID:   deviceID,
		Scope: scope,
		Exp:   now + int64(t.ttl.Seconds()),
	}
	payload, _ := json.Marshal(c)
	payloadB64 := base64.RawURLEncoding.EncodeToString(payload)
	mac := hmac.New(sha256.New, t.secret)
	mac.Write([]byte(payloadB64))
	sig := base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
	return payloadB64 + "." + sig, c.Exp
}

func (t *TokenService) Parse(token string) (AccessClaims, error) {
	var c AccessClaims
	parts := strings.Split(token, ".")
	if len(parts) != 2 {
		return c, fmt.Errorf("malformed token")
	}
	payloadB64, sigB64 := parts[0], parts[1]
	mac := hmac.New(sha256.New, t.secret)
	mac.Write([]byte(payloadB64))
	expected := mac.Sum(nil)
	got, err := base64.RawURLEncoding.DecodeString(sigB64)
	if err != nil || !hmac.Equal(expected, got) {
		return c, fmt.Errorf("invalid signature")
	}
	payload, err := base64.RawURLEncoding.DecodeString(payloadB64)
	if err != nil {
		return c, fmt.Errorf("invalid payload")
	}
	if err := json.Unmarshal(payload, &c); err != nil {
		return c, fmt.Errorf("invalid claims")
	}
	if time.Now().Unix() > c.Exp {
		return c, fmt.Errorf("token expired")
	}
	return c, nil
}

// ---- PKCE helpers ----

func RandomToken(nBytes int) (string, error) {
	b := make([]byte, nBytes)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(b), nil
}

func S256Challenge(verifier string) string {
	h := sha256.Sum256([]byte(verifier))
	return base64.RawURLEncoding.EncodeToString(h[:])
}

func VerifyPKCE(verifier, challenge string) bool {
	if verifier == "" || challenge == "" {
		return false
	}
	return hmac.Equal([]byte(S256Challenge(verifier)), []byte(challenge))
}

func HashToken(token string) string {
	h := sha256.Sum256([]byte(token))
	return hex.EncodeToString(h[:])
}
