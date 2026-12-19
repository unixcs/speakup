// Package auth handles student sessions (wx-login / dev-login) and the
// in-memory admin token table. It never mocks WeChat code2session.
package auth

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"golang.org/x/crypto/bcrypt"

	"github.com/speakup/server/internal/httpx"
	"github.com/speakup/server/internal/store"
)

const (
	sessionTTL = 30 * 24 * time.Hour
	adminTTL   = 12 * time.Hour

	// adminMaxFailures bad passwords per IP inside adminFailWindow are
	// tolerated; the next attempt is rejected with 429. Only failed attempts
	// consume the budget, so a normal (correct) login is never blocked.
	adminMaxFailures = 5
	adminFailWindow  = 15 * time.Minute
)

// Error carries an HTTP status and machine-readable code.
type Error struct {
	Status  int
	Code    string
	Message string
}

func (e *Error) Error() string { return e.Code + ": " + e.Message }

func newError(status int, code, msg string) *Error {
	return &Error{Status: status, Code: code, Message: msg}
}

// Manager wires together the DB, WeChat settings and admin credentials.
type Manager struct {
	db         *sql.DB
	wxAppID    string
	wxSecret   string
	allowDev   bool
	httpClient *http.Client
	devLimiter *httpx.Limiter

	adminHash    []byte // env 引导密码（ADMIN_PASSWORD）；DB 哈希存在时仅作破窗回退
	adminDBHash  atomic.Pointer[[]byte]
	adminLimiter *httpx.Limiter
	adminMu      sync.Mutex
	adminTokens  map[string]time.Time
	noPassword   bool // 免密登录开关：开启后 AdminLogin 不校验密码直接发 token
}

// SetNoPassword 设置免密登录开关（本地/演示环境用）。
func (m *Manager) SetNoPassword(v bool) { m.noPassword = v }

// NoPassword 报告是否开启免密登录，供前端渲染登录页用。
func (m *Manager) NoPassword() bool { return m.noPassword }

// New builds an auth manager. adminPassword may be empty (admin login disabled).
func New(db *sql.DB, wxAppID, wxSecret string, allowDevLogin bool, adminPassword string) (*Manager, error) {
	m := &Manager{
		db:           db,
		wxAppID:      strings.TrimSpace(wxAppID),
		wxSecret:     strings.TrimSpace(wxSecret),
		allowDev:     allowDevLogin,
		httpClient:   &http.Client{Timeout: 10 * time.Second},
		devLimiter:   httpx.NewLimiter(10, time.Hour),
		adminLimiter: httpx.NewLimiter(adminMaxFailures, adminFailWindow),
		adminTokens:  make(map[string]time.Time),
	}
	if adminPassword != "" {
		hash, err := bcrypt.GenerateFromPassword([]byte(adminPassword), bcrypt.DefaultCost)
		if err != nil {
			return nil, fmt.Errorf("auth: hash admin password: %w", err)
		}
		m.adminHash = hash
	}
	return m, nil
}

// WXConfigured reports whether a real WeChat app id is configured.
func (m *Manager) WXConfigured() bool { return m.wxAppID != "" }

// DevLoginEnabled reports whether the demo login endpoint is usable.
func (m *Manager) DevLoginEnabled() bool { return m.allowDev && m.wxAppID == "" }

// AdminEnabled reports whether an admin password was configured (env or DB).
func (m *Manager) AdminEnabled() bool {
	return len(m.adminHash) > 0 || m.adminDBHash.Load() != nil
}

// CompareAdminPassword 导出的密码校验（改密码接口验旧密码用）。
func (m *Manager) CompareAdminPassword(password string) error {
	return m.compareAdminPassword(password)
}

// compareAdminPassword 校验管理员密码：DB 哈希优先，无则回退 env 引导哈希。
func (m *Manager) compareAdminPassword(password string) error {
	if h := m.adminDBHash.Load(); h != nil {
		if bcrypt.CompareHashAndPassword(*h, []byte(password)) == nil {
			return nil
		}
		// DB 哈希存在但没匹配上：不回退 env（避免旧引导密码在改密后继续可用）
		return newError(http.StatusUnauthorized, "bad_password", "密码错误")
	}
	if err := bcrypt.CompareHashAndPassword(m.adminHash, []byte(password)); err != nil {
		return newError(http.StatusUnauthorized, "bad_password", "密码错误")
	}
	return nil
}

// RevokeAdminTokens 吊销全部后台会话（改密码后强制重登）。
func (m *Manager) RevokeAdminTokens() {
	m.adminMu.Lock()
	m.adminTokens = make(map[string]time.Time)
	m.adminMu.Unlock()
}

// LoadAdminDBHash 启动时从 settings 表读回已保存的管理员哈希（无则不动）。
func (m *Manager) LoadAdminDBHash(db *sql.DB) error {
	var val string
	err := db.QueryRow(`SELECT value FROM settings WHERE key='admin_password_hash'`).Scan(&val)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	if strings.TrimSpace(val) != "" {
		m.SetAdminDBHash([]byte(val))
	}
	return nil
}

func randomToken() (string, error) {
	buf := make([]byte, 32)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	return hex.EncodeToString(buf), nil
}

// CreateSession issues a session token for a user.
func (m *Manager) CreateSession(userID int64) (string, error) {
	token, err := randomToken()
	if err != nil {
		return "", fmt.Errorf("auth: random token: %w", err)
	}
	now := time.Now()
	expires := store.FormatUTC(now.Add(sessionTTL))
	if _, err := m.db.Exec(`DELETE FROM sessions WHERE expires_at < ?`, store.FormatUTC(now)); err != nil {
		return "", err
	}
	if _, err := m.db.Exec(`INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)`,
		token, userID, expires); err != nil {
		return "", fmt.Errorf("auth: insert session: %w", err)
	}
	return token, nil
}

// UserByToken resolves a bearer token to a user, rejecting expired sessions.
func (m *Manager) UserByToken(token string) (*store.User, error) {
	if strings.TrimSpace(token) == "" {
		return nil, newError(http.StatusUnauthorized, "unauthorized", "缺少登录凭证")
	}
	var userID int64
	var expires string
	err := m.db.QueryRow(`SELECT user_id, expires_at FROM sessions WHERE token=?`, token).Scan(&userID, &expires)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, newError(http.StatusUnauthorized, "unauthorized", "登录已失效，请重新登录")
	}
	if err != nil {
		return nil, err
	}
	if expires < store.NowUTC() {
		_, _ = m.db.Exec(`DELETE FROM sessions WHERE token=?`, token)
		return nil, newError(http.StatusUnauthorized, "unauthorized", "登录已过期，请重新登录")
	}
	user, err := store.GetUserByID(m.db, userID)
	if err != nil {
		return nil, newError(http.StatusUnauthorized, "unauthorized", "用户不存在")
	}
	return user, nil
}

// Logout deletes a session token.
func (m *Manager) Logout(token string) error {
	_, err := m.db.Exec(`DELETE FROM sessions WHERE token=?`, token)
	return err
}

// DevLogin creates/loads an is_demo user identified by device_id.
func (m *Manager) DevLogin(deviceID, ip string) (string, *store.User, error) {
	if !m.DevLoginEnabled() {
		return "", nil, newError(http.StatusForbidden, "dev_login_disabled", "演示登录未开启")
	}
	deviceID = strings.TrimSpace(deviceID)
	if deviceID == "" || len(deviceID) > 128 {
		return "", nil, newError(http.StatusBadRequest, "invalid_device_id", "device_id 必填且不超过 128 字符")
	}
	if !m.devLimiter.Allow(ip) {
		return "", nil, newError(http.StatusTooManyRequests, "rate_limited", "演示登录过于频繁，请稍后再试")
	}
	if _, err := m.db.Exec(`INSERT INTO users (device_id, is_demo, created_at) VALUES (?, 1, ?)
		ON CONFLICT(device_id) DO UPDATE SET is_demo=1`, deviceID, store.NowUTC()); err != nil {
		return "", nil, err
	}
	user, err := store.GetUserByDeviceID(m.db, deviceID)
	if err != nil {
		return "", nil, err
	}
	// 同 wx-login：空昵称演示用户补随机名（后台列表口径一致，不覆盖已设置昵称）
	if user.Nickname == "" {
		if err := store.UpdateNickname(m.db, user.ID, store.RandomNickname()); err != nil {
			return "", nil, err
		}
		if u2, err := store.GetUserByID(m.db, user.ID); err == nil {
			user = u2
		}
	}
	token, err := m.CreateSession(user.ID)
	if err != nil {
		return "", nil, err
	}
	return token, user, nil
}

type wxSession struct {
	OpenID     string `json:"openid"`
	SessionKey string `json:"session_key"`
	UnionID    string `json:"unionid"`
	ErrCode    int    `json:"errcode"`
	ErrMsg     string `json:"errmsg"`
}

// WxLogin exchanges a mini-program code via the real code2session API.
func (m *Manager) WxLogin(ctx context.Context, code string) (string, *store.User, error) {
	if m.wxAppID == "" || m.wxSecret == "" {
		return "", nil, newError(http.StatusServiceUnavailable, "wx_disabled", "微信登录未配置")
	}
	code = strings.TrimSpace(code)
	if code == "" {
		return "", nil, newError(http.StatusBadRequest, "invalid_code", "code 必填")
	}
	// 审查 F-21：code 长度上限（微信 code 固定长度，超长必非法），超长直接拒绝
	if len(code) > 128 {
		return "", nil, newError(http.StatusBadRequest, "invalid_code", "code 无效")
	}
	q := url.Values{}
	q.Set("appid", m.wxAppID)
	q.Set("secret", m.wxSecret)
	q.Set("js_code", code)
	q.Set("grant_type", "authorization_code")
	req, err := http.NewRequestWithContext(ctx, http.MethodGet,
		"https://api.weixin.qq.com/sns/jscode2session?"+q.Encode(), nil)
	if err != nil {
		return "", nil, err
	}
	resp, err := m.httpClient.Do(req)
	if err != nil {
		return "", nil, newError(http.StatusBadGateway, "wx_unreachable", "微信服务暂时不可用")
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 64<<10))
	if err != nil {
		return "", nil, newError(http.StatusBadGateway, "wx_unreachable", "微信服务暂时不可用")
	}
	var ws wxSession
	if err := json.Unmarshal(body, &ws); err != nil {
		return "", nil, newError(http.StatusBadGateway, "wx_bad_response", "微信返回数据无法解析")
	}
	if ws.ErrCode != 0 || ws.OpenID == "" {
		// 审查 F-21/F-42：微信 ErrMsg 不透传客户端（原文可能暴露内部信息），只落服务端日志
		log.Printf("auth: wx-login upstream error code=%d msg_len=%d", ws.ErrCode, len(ws.ErrMsg))
		return "", nil, newError(http.StatusUnauthorized, "wx_code_invalid", "微信登录失败，请重试")
	}
	if _, err := m.db.Exec(`INSERT INTO users (openid, created_at) VALUES (?, ?)
		ON CONFLICT(openid) DO NOTHING`, ws.OpenID, store.NowUTC()); err != nil {
		return "", nil, err
	}
	user, err := store.GetUserByOpenID(m.db, ws.OpenID)
	if err != nil {
		return "", nil, err
	}
	// 需求一（2026-12-18）：新注册/存量空昵称用户注册即分配随机名（踏实的羚羊口径），
	// 不等下次重启 backfill；幂等（只填空，永不覆盖已设置昵称）。
	if user.Nickname == "" {
		if err := store.UpdateNickname(m.db, user.ID, store.RandomNickname()); err != nil {
			return "", nil, err
		}
		if u2, err := store.GetUserByID(m.db, user.ID); err == nil {
			user = u2
		}
	}
	token, err := m.CreateSession(user.ID)
	if err != nil {
		return "", nil, err
	}
	return token, user, nil
}

// SetAdminDBHash 安装 DB 存储的管理员哈希（settings 表 admin_password_hash），
// 优先于 env 引导密码。nil 清除（回退 env）。
func (m *Manager) SetAdminDBHash(hash []byte) {
	if len(hash) == 0 {
		m.adminDBHash.Store(nil)
		return
	}
	h := make([]byte, len(hash))
	copy(h, hash)
	m.adminDBHash.Store(&h)
}

// AdminLogin verifies the admin password and returns a bearer token. Failed
// attempts are rate limited per client IP (brute-force protection).
func (m *Manager) AdminLogin(password, ip string) (string, error) {
	// 免密模式：本地/演示环境点击即登录，不校验密码、不消耗限流额度。
	if m.noPassword {
		token, err := randomToken()
		if err != nil {
			return "", err
		}
		now := time.Now()
		m.adminMu.Lock()
		m.adminTokens[token] = now.Add(adminTTL)
		m.adminMu.Unlock()
		return token, nil
	}
	if !m.AdminEnabled() {
		return "", newError(http.StatusServiceUnavailable, "admin_disabled", "后台未配置管理员密码")
	}
	if ip == "" {
		ip = "unknown"
	}
	if !m.adminLimiter.AllowNow(ip) {
		return "", newError(http.StatusTooManyRequests, "rate_limited", "密码错误次数过多，请 15 分钟后再试")
	}
	if err := m.compareAdminPassword(password); err != nil {
		m.adminLimiter.Allow(ip) // count only the failure against the window
		return "", err
	}
	token, err := randomToken()
	if err != nil {
		return "", err
	}
	now := time.Now()
	m.adminMu.Lock()
	for t, exp := range m.adminTokens {
		if now.After(exp) {
			delete(m.adminTokens, t)
		}
	}
	m.adminTokens[token] = now.Add(adminTTL)
	m.adminMu.Unlock()
	return token, nil
}

// AdminValid reports whether an admin token is active.
func (m *Manager) AdminValid(token string) bool {
	if token == "" {
		return false
	}
	m.adminMu.Lock()
	defer m.adminMu.Unlock()
	exp, ok := m.adminTokens[token]
	if !ok {
		return false
	}
	if time.Now().After(exp) {
		delete(m.adminTokens, token)
		return false
	}
	return true
}
