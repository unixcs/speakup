// Package config loads runtime configuration from environment variables.
package config

import (
	"log"
	"os"
	"strconv"
	"strings"
)

// Config is the full runtime configuration. Defaults follow docs/ARCHITECTURE.md.
type Config struct {
	Port            string
	DataDir         string
	AdminPassword   string
	AdminNoPassword bool // 免密登录：开启后后台点击即登录，不校验密码（仅本地/演示用）
	AIBaseURL       string
	AIAPIKey        string
	AIModel         string
	ASRBaseURL      string
	ASRAPIKey       string
	ASRModel        string
	AllowDevLogin   bool
	WXAppID         string
	WXSecret        string
	MockAI          bool
	// AdminPath 后台 SPA 与 API 的挂载前缀（隐藏路径，主人需求 3）。
	// 默认 /admin 兼容本地/演示；生产部署设为长随机路径（如 /admin-8xk2mfhq93vw）。
	AdminPath string
}

// Load reads configuration from the process environment.
func Load() Config {
	return Config{
		Port:            env("PORT", "8060"),
		DataDir:         env("DATA_DIR", "./data"),
		AdminPassword:   env("ADMIN_PASSWORD", ""),
		AdminNoPassword: envBool("ADMIN_NO_PASSWORD", false),
		AIBaseURL:       strings.TrimRight(env("AI_BASE_URL", ""), "/"),
		AIAPIKey:        env("AI_API_KEY", ""),
		AIModel:         env("AI_MODEL", "gpt-4o-mini"),
		ASRBaseURL:      strings.TrimRight(env("ASR_BASE_URL", ""), "/"),
		ASRAPIKey:       env("ASR_API_KEY", ""),
		ASRModel:        env("ASR_MODEL", "FunAudioLLM/SenseVoiceSmall"),
		AllowDevLogin:   envBool("ALLOW_DEV_LOGIN", false),
		WXAppID:         env("WX_APPID", ""),
		WXSecret:        env("WX_SECRET", ""),
		MockAI:          envBool("MOCK_AI", false),
		AdminPath:       normalizeAdminPath(env("ADMIN_PATH", "/admin")),
	}
}

// normalizeAdminPath 校验后台前缀：必须以 / 开头、不以 / 结尾，字符限小写字母数字和短横线，
// 长度 1–64。非法值直接回退 /admin（ServeMux pattern 拼错会 panic，宁回退勿崩）。
func normalizeAdminPath(p string) string {
	p = strings.TrimSpace(p)
	if !strings.HasPrefix(p, "/") || strings.HasSuffix(p, "/") || len(p) < 1 || len(p) > 64 {
		log.Printf("[config] ADMIN_PATH=%q 非法（需 / 开头、结尾不带 /、1-64 字符），回退 /admin —— 隐藏路径失效，请尽快修正", p)
		return "/admin"
	}
	for _, r := range p[1:] {
		if (r < 'a' || r > 'z') && (r < '0' || r > '9') && r != '-' {
			log.Printf("[config] ADMIN_PATH=%q 含非法字符（限小写字母/数字/短横线），回退 /admin —— 隐藏路径失效，请尽快修正", p)
			return "/admin"
		}
	}
	return p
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
