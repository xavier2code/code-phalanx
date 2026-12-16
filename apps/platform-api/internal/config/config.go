// Package config centralizes runtime configuration for the platform control plane.
// All values are environment-driven so the binary can run in dev (docker-compose)
// and in the container platform without code changes.
package config

import (
	"fmt"
	"os"
	"strconv"
	"strings"
	"time"
)

type Config struct {
	ListenAddr string
	Env        string // dev | staging | prod
	LogLevel   string

	DatabaseURL string
	RedisURL    string

	// OAuth / SSO (platform acts as an OAuth2 authorization server for the desktop launcher).
	OAuthIssuer    string
	OAuthClientID  string
	AllowedOrigins []string

	AccessTokenTTL  time.Duration
	RefreshTokenTTL time.Duration

	// Session store selection. "memory" is dev-only and keeps everything in process.
	SessionStore string // memory | redis

	// PM model credential envelope encryption. Master key is hex-encoded 32 bytes.
	KMSMasterKeyHex string

	// Object storage for draft assets (S3-compatible; MinIO in dev).
	S3Endpoint        string
	S3Region          string
	S3Bucket          string
	S3AccessKeyID     string
	S3SecretAccessKey string
	S3UsePathStyle    bool

	// Gitea integration.
	GiteaBaseURL        string
	GiteaWebhookSecret  string
	GiteaBotTokenEnvKey string
}

func getenv(key, def string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return def
}

func getbool(key string, def bool) bool {
	v := os.Getenv(key)
	if v == "" {
		return def
	}
	b, err := strconv.ParseBool(v)
	if err != nil {
		return def
	}
	return b
}

func getdur(key string, def time.Duration) time.Duration {
	v := os.Getenv(key)
	if v == "" {
		return def
	}
	d, err := time.ParseDuration(v)
	if err != nil {
		return def
	}
	return d
}

func Load() (*Config, error) {
	c := &Config{
		ListenAddr:          getenv("LISTEN_ADDR", ":8080"),
		Env:                 getenv("APP_ENV", "dev"),
		LogLevel:            getenv("LOG_LEVEL", "info"),
		DatabaseURL:         getenv("DATABASE_URL", ""),
		RedisURL:            getenv("REDIS_URL", ""),
		OAuthIssuer:         getenv("OAUTH_ISSUER", "http://127.0.0.1:8080"),
		OAuthClientID:       getenv("OAUTH_CLIENT_ID", "pi-desktop"),
		AllowedOrigins:      strings.Split(getenv("ALLOWED_ORIGINS", "http://localhost:5173,http://127.0.0.1:5173"), ","),
		AccessTokenTTL:      getdur("ACCESS_TOKEN_TTL", 15*time.Minute),
		RefreshTokenTTL:     getdur("REFRESH_TOKEN_TTL", 30*24*time.Hour),
		SessionStore:        getenv("SESSION_STORE", "memory"),
		KMSMasterKeyHex:     os.Getenv("KMS_MASTER_KEY_HEX"),
		S3Endpoint:          getenv("S3_ENDPOINT", "http://127.0.0.1:9000"),
		S3Region:            getenv("S3_REGION", "us-east-1"),
		S3Bucket:            getenv("S3_BUCKET", "pi-draft-assets"),
		S3AccessKeyID:       os.Getenv("S3_ACCESS_KEY_ID"),
		S3SecretAccessKey:   os.Getenv("S3_SECRET_ACCESS_KEY"),
		S3UsePathStyle:      getbool("S3_USE_PATH_STYLE", true),
		GiteaBaseURL:        getenv("GITEA_BASE_URL", ""),
		GiteaWebhookSecret:  os.Getenv("GITEA_WEBHOOK_SECRET"),
		GiteaBotTokenEnvKey: getenv("GITEA_BOT_TOKEN_ENV_KEY", "GITEA_BOT_TOKEN"),
	}

	if c.AccessTokenTTL > 30*time.Minute {
		return nil, fmt.Errorf("ACCESS_TOKEN_TTL must be <= 30m (got %s)", c.AccessTokenTTL)
	}
	if c.Env == "prod" {
		if c.DatabaseURL == "" {
			return nil, fmt.Errorf("DATABASE_URL is required in prod")
		}
		if c.SessionStore == "memory" {
			return nil, fmt.Errorf("SESSION_STORE=memory is not allowed in prod; use redis")
		}
		if len(c.KMSMasterKeyHex) != 64 {
			return nil, fmt.Errorf("KMS_MASTER_KEY_HEX (64 hex chars) is required in prod")
		}
	}
	return c, nil
}

// DevDefaults returns a config suitable for local `go run .` without any env.
func DevDefaults() *Config {
	c, _ := Load()
	return c
}
