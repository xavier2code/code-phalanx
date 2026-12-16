package credentials

import (
	"bytes"
	"testing"
)

func TestEnvelopeRoundTrip(t *testing.T) {
	env := NewDevEnvelope()
	user := "u-pm-1"
	plaintext := []byte("sk-proj-supersecretkey123456")

	ct, err := env.Seal(user, plaintext)
	if err != nil {
		t.Fatal(err)
	}
	if bytes.Contains(ct, []byte("supersecret")) {
		t.Fatal("ciphertext leaks plaintext")
	}

	pt, err := env.Open(user, ct)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(pt, plaintext) {
		t.Fatalf("roundtrip mismatch: %s", pt)
	}

	// Different user has a different DEK, so decryption must fail.
	if _, err := env.Open("u-other", ct); err == nil {
		t.Fatal("expected cross-user decrypt to fail")
	}
}

func TestMaskHint(t *testing.T) {
	if got := MaskHint("sk-proj-abcdefghij1234"); got != "sk-…1234" {
		t.Fatalf("unexpected mask: %s", got)
	}
	if got := MaskHint("abc"); got != "****" {
		t.Fatalf("short key should be fully masked: %s", got)
	}
}
