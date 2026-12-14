package redaction

import (
	_ "embed"
	"encoding/json"
	"strings"
	"testing"
)

//go:embed rules/golden-vectors.json
var goldenVectorsJSON []byte

type goldenVectors struct {
	BlockedPaths []string `json:"blockedPaths"`
	AllowedPaths []string `json:"allowedPaths"`
	TextCases    []struct {
		Name              string `json:"name"`
		Input             string `json:"input"`
		ExpectContains    string `json:"expectContains"`
		ExpectNotContains string `json:"expectNotContains"`
	} `json:"textCases"`
}

func TestGoldenVectors(t *testing.T) {
	eng, err := NewDefaultEngine()
	if err != nil {
		t.Fatalf("NewDefaultEngine: %v", err)
	}
	var gv goldenVectors
	if err := json.Unmarshal(goldenVectorsJSON, &gv); err != nil {
		t.Fatalf("parse golden vectors: %v", err)
	}

	for _, p := range gv.BlockedPaths {
		if !eng.IsPathBlocked(p) {
			t.Errorf("expected path blocked: %s", p)
		}
	}
	for _, p := range gv.AllowedPaths {
		if eng.IsPathBlocked(p) {
			t.Errorf("expected path allowed: %s", p)
		}
	}
	for _, tc := range gv.TextCases {
		res := eng.RedactText(tc.Input)
		if res.RedactedCount == 0 {
			t.Errorf("%s: expected redaction count > 0", tc.Name)
		}
		if !strings.Contains(res.Text, tc.ExpectContains) {
			t.Errorf("%s: output %q missing %q", tc.Name, res.Text, tc.ExpectContains)
		}
		if strings.Contains(res.Text, tc.ExpectNotContains) {
			t.Errorf("%s: output %q leaked %q", tc.Name, res.Text, tc.ExpectNotContains)
		}
	}
}
