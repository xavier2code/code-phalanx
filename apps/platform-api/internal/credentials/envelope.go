// Package credentials implements envelope encryption for PM-supplied model keys.
//
// Each user has a data-encryption key (DEK). The DEK is wrapped (encrypted) by the
// platform master key (KEK) and stored alongside the ciphertext. Plaintext keys
// never touch logs, audit records, or the database in clear form.
package credentials

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"io"
	"sync"
)

type Envelope struct {
	mu         sync.RWMutex
	kek        []byte // 32 bytes, from KMS_MASTER_KEY_HEX
	dekByUser  map[string][]byte
	wrappedDEK map[string][]byte // wrapped DEK per user (would be persisted in prod)
}

func NewEnvelope(kekHex string) (*Envelope, error) {
	if kekHex == "" {
		return nil, fmt.Errorf("KEK required")
	}
	kek, err := hex.DecodeString(kekHex)
	if err != nil || len(kek) != 32 {
		return nil, fmt.Errorf("KEK must be 32 bytes hex")
	}
	return &Envelope{kek: kek, dekByUser: map[string][]byte{}, wrappedDEK: map[string][]byte{}}, nil
}

// NewDevEnvelope generates a random KEK (dev only; ciphertext unreadable after restart).
func NewDevEnvelope() *Envelope {
	kek := make([]byte, 32)
	_, _ = rand.Read(kek)
	return &Envelope{kek: kek, dekByUser: map[string][]byte{}, wrappedDEK: map[string][]byte{}}
}

func (e *Envelope) dekForUser(userID string) ([]byte, error) {
	e.mu.RLock()
	if dek, ok := e.dekByUser[userID]; ok {
		e.mu.RUnlock()
		return dek, nil
	}
	e.mu.RUnlock()

	e.mu.Lock()
	defer e.mu.Unlock()
	if dek, ok := e.dekByUser[userID]; ok {
		return dek, nil
	}
	dek := make([]byte, 32)
	if _, err := rand.Read(dek); err != nil {
		return nil, err
	}
	wrapped, err := e.encryptWith(e.kek, dek)
	if err != nil {
		return nil, err
	}
	e.dekByUser[userID] = dek
	e.wrappedDEK[userID] = wrapped
	return dek, nil
}

// Seal encrypts a plaintext model key for a user. Returns ciphertext (nonce || ct).
func (e *Envelope) Seal(userID string, plaintext []byte) ([]byte, error) {
	dek, err := e.dekForUser(userID)
	if err != nil {
		return nil, err
	}
	return e.encryptWith(dek, plaintext)
}

// Open decrypts a stored ciphertext back to plaintext (used only when injecting
// into that PM's own hosted container).
func (e *Envelope) Open(userID string, ciphertext []byte) ([]byte, error) {
	dek, err := e.dekForUser(userID)
	if err != nil {
		return nil, err
	}
	return e.decryptWith(dek, ciphertext)
}

func (e *Envelope) encryptWith(key, plaintext []byte) ([]byte, error) {
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, err
	}
	nonce := make([]byte, gcm.NonceSize())
	if _, err := io.ReadFull(rand.Reader, nonce); err != nil {
		return nil, err
	}
	return gcm.Seal(nonce, nonce, plaintext, nil), nil
}

func (e *Envelope) decryptWith(key, ciphertext []byte) ([]byte, error) {
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, err
	}
	if len(ciphertext) < gcm.NonceSize() {
		return nil, fmt.Errorf("ciphertext too short")
	}
	nonce, ct := ciphertext[:gcm.NonceSize()], ciphertext[gcm.NonceSize():]
	return gcm.Open(nil, nonce, ct, nil)
}

// MaskHint returns a display-safe hint like "sk-…7f3a".
func MaskHint(key string) string {
	if len(key) <= 7 {
		return "****"
	}
	prefix := key[:3]
	suffix := key[len(key)-4:]
	return prefix + "…" + suffix
}
