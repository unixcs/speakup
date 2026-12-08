package auth

import (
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
		token, err := m.AdminLogin("nope", "10.0.0.1")
		if err == nil || token != "" {
			t.Fatalf("attempt %d should fail", i+1)
		}
		if got := statusOf(t, err); got != http.StatusUnauthorized {
			t.Fatalf("attempt %d status = %d, want 401", i+1, got)
		}
	}
	if _, err := m.AdminLogin("nope", "10.0.0.1"); statusOf(t, err) != http.StatusTooManyRequests {
		t.Fatalf("6th failure status = %d, want 429", statusOf(t, err))
	}
	// While blocked, even the correct password is rejected for that IP.
	if _, err := m.AdminLogin("correct-horse", "10.0.0.1"); statusOf(t, err) != http.StatusTooManyRequests {
		t.Fatalf("blocked IP status = %d, want 429", statusOf(t, err))
	}

	// Another IP is unaffected, and successful logins never consume the budget.
	for i := 0; i < 8; i++ {
		token, err := m.AdminLogin("correct-horse", "10.0.0.2")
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
	if _, err := m.AdminLogin("anything", "10.0.0.9"); statusOf(t, err) != http.StatusServiceUnavailable {
		t.Fatalf("status = %d, want 503", statusOf(t, err))
	}
}
