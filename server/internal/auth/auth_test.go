package auth

import (
	"database/sql"
	"errors"
	"net/http"
	"testing"

	"github.com/speakup/server/internal/store"
)

func newTestManager(t *testing.T) *Manager {
	t.Helper()
	db, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	t.Cleanup(func() { db.Close() })
	m, err := New(db, "", "", false, "correct-horse")
	if err != nil {
		t.Fatalf("auth.New: %v", err)
	}
	return m
}

// seedAdminRow 用 bcrypt 给测试库种一行 admin 凭证，再装入 Manager（模拟启动装载）。
func seedAdminRow(t *testing.T, m *Manager, db *sql.DB, password string) {
	t.Helper()
	if err := store.SeedAdminUsers(db, password); err != nil {
		t.Fatalf("seed admin row: %v", err)
	}
	if err := m.LoadAdminUser(db); err != nil {
		t.Fatalf("load admin user: %v", err)
	}
}

func statusOf(t *testing.T, err error) int {
	t.Helper()
	var ae *Error
	if !errors.As(err, &ae) {
		t.Fatalf("error %v is not an *auth.Error", err)
	}
	return ae.Status
}

// P1-4: admin password guessing is limited per IP (5 failures / 15 min).
func TestAdminLoginLimitsFailedAttempts(t *testing.T) {
	m := newTestManager(t)

	for i := 0; i < adminMaxFailures; i++ {
		token, err := m.AdminLogin("admin", "nope", "10.0.0.1")
		if err == nil || token != "" {
			t.Fatalf("attempt %d should fail", i+1)
		}
		if got := statusOf(t, err); got != http.StatusUnauthorized {
			t.Fatalf("attempt %d status = %d, want 401", i+1, got)
		}
	}
	if _, err := m.AdminLogin("admin", "nope", "10.0.0.1"); statusOf(t, err) != http.StatusTooManyRequests {
		t.Fatalf("6th failure status = %d, want 429", statusOf(t, err))
	}
	// While blocked, even the correct password is rejected for that IP.
	if _, err := m.AdminLogin("admin", "correct-horse", "10.0.0.1"); statusOf(t, err) != http.StatusTooManyRequests {
		t.Fatalf("blocked IP status = %d, want 429", statusOf(t, err))
	}

	// Another IP is unaffected, and successful logins never consume the budget.
	for i := 0; i < 8; i++ {
		token, err := m.AdminLogin("admin", "correct-horse", "10.0.0.2")
		if err != nil || token == "" {
			t.Fatalf("login %d from a clean IP failed: %v", i+1, err)
		}
		if !m.AdminValid(token) {
			t.Fatalf("token from login %d not valid", i+1)
		}
	}
}

func TestAdminLoginDisabledWithoutPassword(t *testing.T) {
	db, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	t.Cleanup(func() { db.Close() })
	m, err := New(db, "", "", false, "")
	if err != nil {
		t.Fatalf("auth.New: %v", err)
	}
	if _, err := m.AdminLogin("admin", "anything", "10.0.0.9"); statusOf(t, err) != http.StatusServiceUnavailable {
		t.Fatalf("status = %d, want 503", statusOf(t, err))
	}
}

// v19 行凭证正本：行存在时只认表；username 缺省兼容老请求体；不匹配也吃限流预算。
func TestAdminLoginRowCredential(t *testing.T) {
	m := newTestManager(t)
	db, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	t.Cleanup(func() { db.Close() })
	seedAdminRow(t, m, db, "row-password-2026")

	// 行密码命中（env 密码 different-horse 应被拒：有行不回退 env）
	if _, err := m.AdminLogin("admin", "row-password-2026", "10.0.0.1"); err != nil {
		t.Fatalf("row login failed: %v", err)
	}
	var ae *Error
	if _, err := m.AdminLogin("admin", "correct-horse", "10.0.0.1"); !errors.As(err, &ae) || ae.Code != "bad_credentials" {
		t.Fatalf("env password must not work when row exists, got %v", err)
	}
	// username 缺省 = admin（老请求体 {password}）
	if _, err := m.AdminLogin("", "row-password-2026", "10.0.0.2"); err != nil {
		t.Fatalf("default username login failed: %v", err)
	}
	// username 不匹配：bad_credentials + 限流预算照吃
	for i := 0; i < adminMaxFailures; i++ {
		_, _ = m.AdminLogin("root", "row-password-2026", "10.0.0.3")
	}
	if _, err := m.AdminLogin("root", "row-password-2026", "10.0.0.3"); statusOf(t, err) != http.StatusTooManyRequests {
		t.Fatalf("wrong-username attempts must consume budget, status = %d", statusOf(t, err))
	}
}

// 破窗回退：无行时 env 引导密码可登；行凭证清除（SetAdminCred nil）后回 env。
func TestAdminLoginEnvFallback(t *testing.T) {
	m := newTestManager(t)
	if _, err := m.AdminLogin("admin", "correct-horse", "10.0.0.1"); err != nil {
		t.Fatalf("env fallback login failed: %v", err)
	}
	// 破窗模拟：删行 + 重新装载（模拟重启）
	db, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	t.Cleanup(func() { db.Close() })
	seedAdminRow(t, m, db, "row-password-2026")
	if _, err := db.Exec(`DELETE FROM admin_users`); err != nil {
		t.Fatalf("delete admin row: %v", err)
	}
	if err := m.LoadAdminUser(db); err != nil {
		t.Fatalf("reload after delete: %v", err)
	}
	if _, err := m.AdminLogin("admin", "correct-horse", "10.0.0.4"); err != nil {
		t.Fatalf("env re-fallback after break-glass delete failed: %v", err)
	}
}
