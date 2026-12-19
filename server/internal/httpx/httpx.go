// Package httpx holds HTTP helpers shared by all handlers: JSON/error
// responses, body limits and a per-key token bucket limiter.
package httpx

import (
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"os"
	"strings"
	"sync"
	"time"
)

// ErrorBody is the unified error envelope: {"error":{"code","message"}}.
type ErrorBody struct {
	Error ErrorDetail `json:"error"`
}

// ErrorDetail is the inner error object. Details is an optional structured
// payload (e.g. moderation results) — omitted when empty so existing error
// shapes stay byte-identical.
type ErrorDetail struct {
	Code    string         `json:"code"`
	Message string         `json:"message"`
	Details map[string]any `json:"details,omitempty"`
}

// Error writes the unified error envelope.
func Error(w http.ResponseWriter, status int, code, message string) {
	WriteJSON(w, status, ErrorBody{Error: ErrorDetail{Code: code, Message: message}})
}

// ErrorWithDetails is Error with an optional structured details payload
// (e.g. 自选材料审核结果：category/excerpt/suggestion).
func ErrorWithDetails(w http.ResponseWriter, status int, code, message string, details map[string]any) {
	WriteJSON(w, status, ErrorBody{Error: ErrorDetail{Code: code, Message: message, Details: details}})
}

// Errorf is Error with message formatting.
func Errorf(w http.ResponseWriter, status int, code, format string, args ...any) {
	Error(w, status, code, fmt.Sprintf(format, args...))
}

// WriteJSON writes a JSON response with the given status.
func WriteJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	enc := json.NewEncoder(w)
	enc.SetEscapeHTML(true)
	_ = enc.Encode(v)
}

// DecodeJSON decodes a request body, rejecting unknown-field typos is not
// required; an empty body decodes as no-op for optional payloads.
func DecodeJSON(r *http.Request, dst any) error {
	if r.Body == nil {
		return nil
	}
	dec := json.NewDecoder(r.Body)
	return dec.Decode(dst)
}

type bucket struct {
	tokens float64
	last   time.Time
}

// Limiter is a token bucket keyed by an arbitrary string (user id / IP).
type Limiter struct {
	mu      sync.Mutex
	rate    float64 // tokens per second
	burst   float64
	window  time.Duration // 配置窗口（GC 阈值取 max(10min, window)，防 24h 窗口被 10min GC 架空——对抗审查 P1-3，2026-12-19）
	buckets map[string]*bucket
	lastGC  time.Time
}

// NewLimiter allows `count` events per `per` window with burst=count.
func NewLimiter(count int, per time.Duration) *Limiter {
	if count <= 0 {
		count = 1
	}
	if per <= 0 {
		per = time.Minute
	}
	return &Limiter{
		rate:    float64(count) / per.Seconds(),
		burst:   float64(count),
		window:  per,
		buckets: make(map[string]*bucket),
		lastGC:  time.Now(),
	}
}

// Allow consumes one token for key, returning false when exhausted.
func (l *Limiter) Allow(key string) bool {
	now := time.Now()
	l.mu.Lock()
	defer l.mu.Unlock()
	b, ok := l.buckets[key]
	if !ok {
		b = &bucket{tokens: l.burst, last: now}
		l.buckets[key] = b
	}
	elapsed := now.Sub(b.last).Seconds()
	if elapsed > 0 {
		b.tokens += elapsed * l.rate
		if b.tokens > l.burst {
			b.tokens = l.burst
		}
		b.last = now
	}
	if b.tokens < 1 {
		return false
	}
	b.tokens--
	// GC 阈值 = max(10分钟, 配置窗口)：空闲超过阈值才整桶回收。
	// 窗口 < 10min（如 1min 接口）保持原 10min 回收节奏；长窗口（如 24h 意见反馈）
	// 不再被 10min GC 重置成「歇 10 分钟就满血」，保证 count/per 语义真实生效。
	gcAfter := 10 * time.Minute
	if l.window > gcAfter {
		gcAfter = l.window
	}
	if now.Sub(l.lastGC) > gcAfter {
		for k, v := range l.buckets {
			if now.Sub(v.last) > gcAfter {
				delete(l.buckets, k)
			}
		}
		l.lastGC = now
	}
	return true
}

// AllowNow is like Allow but reports whether a token is available without
// consuming it, so callers can count only the events they consider failures.
func (l *Limiter) AllowNow(key string) bool {
	now := time.Now()
	l.mu.Lock()
	defer l.mu.Unlock()
	b, ok := l.buckets[key]
	if !ok {
		return true
	}
	tokens := b.tokens
	if elapsed := now.Sub(b.last).Seconds(); elapsed > 0 {
		tokens += elapsed * l.rate
		if tokens > l.burst {
			tokens = l.burst
		}
	}
	return tokens >= 1
}

// ClientIP returns the TCP peer address from r.RemoteAddr, with the port
// stripped. X-Forwarded-For is deliberately ignored: it is client-controlled
// and trusting it would let anyone bypass the IP-keyed rate limiters.
//
// TRUST_PROXY=1（审查 A5）：部署在受信反代（nginx）后时 RemoteAddr 恒为代理 IP，
// 登录限速会退化成全局桶——任何人 5 次错密码可锁死管理员（持续 DoS）。此时改读
// nginx 设置的 X-Real-IP（$remote_addr 直接覆盖，客户端伪造不了）。直连部署保持
// 默认 0，维持「忽略代理头」的安全口径。
var trustProxy = os.Getenv("TRUST_PROXY") == "1"

func ClientIP(r *http.Request) string {
	if trustProxy {
		if xri := strings.TrimSpace(r.Header.Get("X-Real-IP")); xri != "" {
			if ip := net.ParseIP(xri); ip != nil {
				return ip.String()
			}
		}
	}
	host := strings.TrimSpace(r.RemoteAddr)
	if host == "" {
		return "unknown"
	}
	if h, _, err := net.SplitHostPort(host); err == nil && h != "" {
		return h
	}
	return strings.Trim(host, "[]")
}
