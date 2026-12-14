package redaction

import (
	_ "embed"
	"encoding/json"
	"fmt"
	"path/filepath"
	"regexp"
	"strings"
)

//go:embed rules/path-blacklist.json
var pathBlacklistJSON []byte

//go:embed rules/secret-patterns.json
var secretPatternsJSON []byte

type pathBlacklist struct {
	ExactNames   []string `json:"exactNames"`
	Prefixes     []string `json:"prefixes"`
	Extensions   []string `json:"extensions"`
	PathSegments []string `json:"pathSegments"`
	NameContains []string `json:"nameContains"`
}

type secretPatternRule struct {
	Type  string `json:"type"`
	Regex string `json:"regex"`
}

type secretPatternsConfig struct {
	Patterns []secretPatternRule `json:"patterns"`
}

type compiledPattern struct {
	ruleType string
	re       *regexp.Regexp
}

type Engine struct {
	blacklist pathBlacklist
	patterns  []compiledPattern
}

type RedactResult struct {
	Text          string
	RedactedCount int
	MatchedTypes  []string
}

func NewDefaultEngine() (*Engine, error) {
	var bl pathBlacklist
	if err := json.Unmarshal(pathBlacklistJSON, &bl); err != nil {
		return nil, fmt.Errorf("parse path-blacklist.json: %w", err)
	}
	var sp secretPatternsConfig
	if err := json.Unmarshal(secretPatternsJSON, &sp); err != nil {
		return nil, fmt.Errorf("parse secret-patterns.json: %w", err)
	}

	compiled := make([]compiledPattern, 0, len(sp.Patterns))
	for _, p := range sp.Patterns {
		re, err := regexp.Compile(p.Regex)
		if err != nil {
			return nil, fmt.Errorf("compile regex %s: %w", p.Type, err)
		}
		compiled = append(compiled, compiledPattern{ruleType: p.Type, re: re})
	}
	return &Engine{blacklist: bl, patterns: compiled}, nil
}

// IsPathBlocked checks whether a local file path must never be uploaded or synced.
func (e *Engine) IsPathBlocked(rawPath string) bool {
	normalized := strings.ToLower(strings.ReplaceAll(rawPath, "\\", "/"))
	base := strings.ToLower(filepath.Base(normalized))

	for _, exact := range e.blacklist.ExactNames {
		if base == strings.ToLower(exact) {
			return true
		}
	}
	for _, prefix := range e.blacklist.Prefixes {
		if strings.HasPrefix(base, strings.ToLower(prefix)) {
			return true
		}
	}
	for _, ext := range e.blacklist.Extensions {
		if strings.HasSuffix(base, strings.ToLower(ext)) {
			return true
		}
	}
	for _, seg := range e.blacklist.PathSegments {
		segNorm := strings.ToLower(strings.ReplaceAll(seg, "\\", "/"))
		if strings.Contains(normalized, segNorm) {
			return true
		}
	}
	for _, token := range e.blacklist.NameContains {
		if strings.Contains(base, strings.ToLower(token)) {
			return true
		}
	}
	return false
}

// RedactText scans text against secret patterns and replaces matches with [REDACTED:<type>].
func (e *Engine) RedactText(input string) RedactResult {
	out := input
	total := 0
	seen := make(map[string]struct{})
	matched := make([]string, 0)

	for _, p := range e.patterns {
		matches := p.re.FindAllStringIndex(out, -1)
		if len(matches) == 0 {
			continue
		}
		total += len(matches)
		if _, ok := seen[p.ruleType]; !ok {
			seen[p.ruleType] = struct{}{}
			matched = append(matched, p.ruleType)
		}
		replacement := fmt.Sprintf("[REDACTED:%s]", p.ruleType)
		out = p.re.ReplaceAllString(out, replacement)
	}
	return RedactResult{
		Text:          out,
		RedactedCount: total,
		MatchedTypes:  matched,
	}
}
