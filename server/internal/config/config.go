// Package config loads runtime configuration from environment variables.
package config

import (
	"os"
	"strconv"
	"strings"
)

// Config is the full runtime configuration. Defaults follow docs/ARCHITECTURE.md.
type Config struct {
	Port          string
	DataDir       string
	AdminPassword string
	AIBaseURL     string
	AIAPIKey      string
	AIModel       string
	ASRBaseURL    string
	ASRAPIKey     string
	ASRModel      string
	AllowDevLogin bool
	WXAppID       string
	WXSecret      string
	MockAI        bool
}

// Load reads configuration from the process environment.
func Load() Config {
	return Config{
		Port:          env("PORT", "8060"),
		DataDir:       env("DATA_DIR", "./data"),
		AdminPassword: env("ADMIN_PASSWORD", ""),
		AIBaseURL:     strings.TrimRight(env("AI_BASE_URL", ""), "/"),
		AIAPIKey:      env("AI_API_KEY", ""),
		AIModel:       env("AI_MODEL", "gpt-4o-mini"),
		ASRBaseURL:    strings.TrimRight(env("ASR_BASE_URL", ""), "/"),
		ASRAPIKey:     env("ASR_API_KEY", ""),
		ASRModel:      env("ASR_MODEL", "FunAudioLLM/SenseVoiceSmall"),
		AllowDevLogin: envBool("ALLOW_DEV_LOGIN", false),
		WXAppID:       env("WX_APPID", ""),
		WXSecret:      env("WX_SECRET", ""),
		MockAI:        envBool("MOCK_AI", false),
	}
}

func env(key, def string) string {
	if v, ok := os.LookupEnv(key); ok {
		return v
	}
	return def
}

func envBool(key string, def bool) bool {
	v, ok := os.LookupEnv(key)
	if !ok || strings.TrimSpace(v) == "" {
		return def
	}
	b, err := strconv.ParseBool(strings.TrimSpace(v))
	if err != nil {
		return def
	}
	return b
}
