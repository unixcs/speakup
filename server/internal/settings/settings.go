// Package settings 提供运行时开关（settings 表）的读取与缓存。
// 四键：gate_enabled（门禁）/ free_trial_total（免费试用次数）/ review_mode（快速过审）/
// member_ui_visible（会员入口显示，2026-12-10 任务A 审核联动）。
// 后台 Set 写库即刷新进程内缓存，客户端下次请求即感知，无需发版。
package settings

import (
	"database/sql"
	"strconv"
	"sync"
)

// Key is the set of runtime switches stored in the settings table.
const (
	KeyGateEnabled     = "gate_enabled"
	KeyFreeTrialTotal  = "free_trial_total"
	KeyReviewMode      = "review_mode"
	KeyMemberUIVisible = "member_ui_visible" // false = 小程序隐藏会员/付费相关 UI（任务A）
)

// Defaults match the current production behaviour (gate off, one free trial).
const (
	defaultGateEnabled     = false
	defaultFreeTrialTotal  = 1
	defaultReviewMode      = false
	defaultMemberUIVisible = true
)

// FreeTrialMax caps the admin-configurable trial count (防手滑设成天文数字).
const FreeTrialMax = 99

// snapshot is the cached view of the switches.
type snapshot struct {
	gateEnabled     bool
	freeTrialTotal  int
	reviewMode      bool
	memberUIVisible bool
}

var (
	mu   sync.RWMutex
	snap snapshot = snapshot{defaultGateEnabled, defaultFreeTrialTotal, defaultReviewMode, defaultMemberUIVisible}
)

// Store is the minimal DB surface needed (satisfied by *sql.DB).
type Store interface {
	QueryRow(query string, args ...any) *sql.Row
}

func load(db Store) snapshot {
	s := snapshot{defaultGateEnabled, defaultFreeTrialTotal, defaultReviewMode, defaultMemberUIVisible}
	var v string
	if err := db.QueryRow(`SELECT value FROM settings WHERE key=?`, KeyGateEnabled).Scan(&v); err == nil {
		s.gateEnabled = v == "true" || v == "1"
	}
	if err := db.QueryRow(`SELECT value FROM settings WHERE key=?`, KeyFreeTrialTotal).Scan(&v); err == nil {
		if n, err := strconv.Atoi(v); err == nil {
			s.freeTrialTotal = clampInt(n, 0, FreeTrialMax)
		}
	}
	if err := db.QueryRow(`SELECT value FROM settings WHERE key=?`, KeyReviewMode).Scan(&v); err == nil {
		s.reviewMode = v == "true" || v == "1"
	}
	if err := db.QueryRow(`SELECT value FROM settings WHERE key=?`, KeyMemberUIVisible).Scan(&v); err == nil {
		s.memberUIVisible = v == "true" || v == "1"
	}
	return s
}

func clampInt(v, lo, hi int) int {
	if v < lo {
		return lo
	}
	if v > hi {
		return hi
	}
	return v
}

// Ensure seeds the three keys with defaults (idempotent; v6 migration also
// preseeds, this covers DBs created before the migration and keeps behaviour
// identical for rows deleted by hand).
func Ensure(db *sql.DB) error {
	for _, kv := range []struct{ k, v string }{
		{KeyGateEnabled, "false"},
		{KeyFreeTrialTotal, "1"},
		{KeyReviewMode, "false"},
		{KeyMemberUIVisible, "true"},
	} {
		if _, err := db.Exec(`INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)`, kv.k, kv.v); err != nil {
			return err
		}
	}
	return nil
}

// Load refreshes the in-process cache from the DB (called at startup).
func Load(db *sql.DB) error {
	if err := Ensure(db); err != nil {
		return err
	}
	s := load(db)
	mu.Lock()
	snap = s
	mu.Unlock()
	return nil
}

// Invalidate forces the next getter to wait for a Load — used by tests after
// direct DB updates. Admin writes don't need it: Set refreshes the cache.
func Invalidate() {
	mu.Lock()
	snap = snapshot{defaultGateEnabled, defaultFreeTrialTotal, defaultReviewMode, defaultMemberUIVisible}
	mu.Unlock()
}

// gateEnabled / FreeTrialTotal / ReviewMode are the read paths used by
// middleware and the ledger. They return the in-process cache, which Set/Load
// keep in sync with the DB (admin writes take effect on the next request).
func get() snapshot {
	mu.RLock()
	s := snap
	mu.RUnlock()
	return s
}

// GateEnabled reports whether the activation gate is switched on.
func GateEnabled() bool {
	return get().gateEnabled
}

// FreeTrialTotal returns the configured one-off free trial count (0 = none).
func FreeTrialTotal() int {
	return get().freeTrialTotal
}

// ReviewMode reports whether the review (fast-approval) mode is active.
func ReviewMode() bool {
	return get().reviewMode
}

// MemberUIVisible reports whether member/payment related UI should be shown in
// the miniprogram (任务A 审核联动；服务端永远放行，不参与 gateLocked 判定).
func MemberUIVisible() bool {
	return get().memberUIVisible
}

// Set writes a switch and refreshes the cache in the same call.
func Set(db *sql.DB, key, value string) error {
	if _, err := db.Exec(`INSERT INTO settings (key, value) VALUES (?, ?)
		ON CONFLICT(key) DO UPDATE SET value=excluded.value`, key, value); err != nil {
		return err
	}
	s := load(db)
	mu.Lock()
	snap = s
	mu.Unlock()
	return nil
}
