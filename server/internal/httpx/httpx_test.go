package httpx

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

// P1-5: the rate limiters key on the real TCP peer, never on client-supplied
// X-Forwarded-For.
func TestClientIPIgnoresForwardedFor(t *testing.T) {
	r := httptest.NewRequest(http.MethodGet, "/", nil)
	r.RemoteAddr = "203.0.113.9:5555"
	r.Header.Set("X-Forwarded-For", "1.2.3.4, 5.6.7.8")
	if got := ClientIP(r); got != "203.0.113.9" {
		t.Fatalf("ClientIP = %q, want 203.0.113.9", got)
	}

	r.RemoteAddr = "[2001:db8::1]:443"
	if got := ClientIP(r); got != "2001:db8::1" {
		t.Fatalf("ClientIP = %q, want 2001:db8::1", got)
	}

	r.RemoteAddr = ""
	if got := ClientIP(r); got != "unknown" {
		t.Fatalf("ClientIP = %q, want unknown", got)
	}
}

func TestLimiterAllowNowDoesNotConsume(t *testing.T) {
	l := NewLimiter(2, 3600_000_000_000) // 2 tokens per hour
	for i := 0; i < 2; i++ {
		if !l.AllowNow("k") || !l.Allow("k") {
			t.Fatalf("token %d should be available", i+1)
		}
	}
	if l.AllowNow("k") {
		t.Fatal("AllowNow must report exhaustion")
	}
	if l.Allow("k") {
		t.Fatal("Allow must report exhaustion")
	}
	if !l.AllowNow("other") {
		t.Fatal("unknown keys start with a full bucket")
	}
}
