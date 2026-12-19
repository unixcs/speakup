package store

// 五位数用户 ID 全量迁移测试（2026-12-19 主人拍板：存量也迁）。
// 覆盖：纯旧库（全 <10001）/ 混合库（v18 窗口期已有 10001+ 新用户）/ 空库幂等 / 重复执行幂等 / 外键一致性。

import (
	"database/sql"
	"fmt"
	"testing"
)

// insertShiftUser 造一个指定 id 的用户 + 最小子表树（sessions/rounds/checkins/module_visits/feedbacks）。
func insertShiftUser(t *testing.T, db *sql.DB, uid int64) {
	t.Helper()
	if _, err := db.Exec(`INSERT INTO users (id, nickname, created_at) VALUES (?, '', ?)`, uid, NowUTC()); err != nil {
		t.Fatalf("insert user %d: %v", uid, err)
	}
	if _, err := db.Exec(`INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)`,
		"tok-"+fmt.Sprint(uid), uid, "2099-01-01T00:00:00Z"); err != nil {
		t.Fatalf("insert session %d: %v", uid, err)
	}
	if _, err := db.Exec(`INSERT INTO rounds (user_id, round_no, module, ref_id, topic_snapshot, status, created_at, updated_at)
		VALUES (?, 1, 'topic', 0, '迁移测试快照', 'reviewed', ?, ?)`, uid, NowUTC(), NowUTC()); err != nil {
		t.Fatalf("insert round %d: %v", uid, err)
	}
	var roundID int64
	if err := db.QueryRow(`SELECT id FROM rounds WHERE user_id=?`, uid).Scan(&roundID); err != nil {
		t.Fatalf("scan round %d: %v", uid, err)
	}
	if _, err := db.Exec(`INSERT INTO quota_ledger (user_id, round_id, bucket, delta, reason, free_left, member_left_today, local_date, created_at)
		VALUES (?, ?, 'free', 1, 'charge', 0, 0, '2026-12-19', ?)`, uid, roundID, NowUTC()); err != nil {
		t.Fatalf("insert ledger %d: %v", uid, err)
	}
	if _, err := db.Exec(`INSERT INTO checkins (user_id, date, round_id, created_at) VALUES (?, '2026-12-19', ?, ?)`, uid, roundID, NowUTC()); err != nil {
		t.Fatalf("insert checkin %d: %v", uid, err)
	}
	if _, err := db.Exec(`INSERT INTO subscriptions (user_id, template_id, accepted, created_at) VALUES (?, 'tpl-shift', 1, ?)`, uid, NowUTC()); err != nil {
		t.Fatalf("insert subscription %d: %v", uid, err)
	}
	if _, err := db.Exec(`INSERT INTO user_daily (user_id, pick_date, module, ref_id, updated_at) VALUES (?, '2026-12-19', 'topic', 0, ?)`, uid, NowUTC()); err != nil {
		t.Fatalf("insert user_daily %d: %v", uid, err)
	}
	if _, err := db.Exec(`INSERT INTO module_visits (user_id, module, visited_at) VALUES (?, 'topic', ?)`, uid, NowUTC()); err != nil {
		t.Fatalf("insert visit %d: %v", uid, err)
	}
	if _, err := db.Exec(`INSERT INTO feedbacks (user_id, nickname, type, content, created_at) VALUES (?, '旧昵称', 'bug', '迁移测试反馈内容', ?)`, uid, NowUTC()); err != nil {
		t.Fatalf("insert feedback %d: %v", uid, err)
	}
	if _, err := db.Exec(`INSERT INTO feedback_images (key, user_id, created_at) VALUES (?, ?, ?)`,
		fmt.Sprintf("%032x.png", uid), uid, NowUTC()); err != nil {
		t.Fatalf("insert feedback_image %d: %v", uid, err)
	}
	if _, err := db.Exec(`INSERT INTO codes (code, days, status, used_by, created_at) VALUES (?, 30, 'used', ?, ?)`,
		"SHIFT-"+fmt.Sprint(uid), uid, NowUTC()); err != nil {
		t.Fatalf("insert code %d: %v", uid, err)
	}
}

// countInt 查单个聚合值。
func countInt(t *testing.T, db *sql.DB, query string, args ...any) int {
	t.Helper()
	var n int
	if err := db.QueryRow(query, args...).Scan(&n); err != nil {
		t.Fatalf("query %s: %v", query, err)
	}
	return n
}

// verifyShifted 校验 uid 从 from 平移到 to：用户行 + 全部子表引用一致。
func verifyShifted(t *testing.T, db *sql.DB, from, to int64) {
	t.Helper()
	if got := countInt(t, db, `SELECT COUNT(*) FROM users WHERE id=?`, to); got != 1 {
		t.Fatalf("user %d -> %d: users count = %d", from, to, got)
	}
	if got := countInt(t, db, `SELECT COUNT(*) FROM users WHERE id=?`, from); got != 0 {
		t.Fatalf("old id %d still present", from)
	}
	for _, q := range []string{
		`SELECT COUNT(*) FROM sessions WHERE user_id=?`,
		`SELECT COUNT(*) FROM rounds WHERE user_id=?`,
		`SELECT COUNT(*) FROM quota_ledger WHERE user_id=?`,
		`SELECT COUNT(*) FROM checkins WHERE user_id=?`,
		`SELECT COUNT(*) FROM subscriptions WHERE user_id=?`,
		`SELECT COUNT(*) FROM user_daily WHERE user_id=?`,
		`SELECT COUNT(*) FROM module_visits WHERE user_id=?`,
		`SELECT COUNT(*) FROM feedbacks WHERE user_id=?`,
		`SELECT COUNT(*) FROM feedback_images WHERE user_id=?`,
	} {
		if got := countInt(t, db, q, to); got != 1 {
			t.Fatalf("child count for %d = %d (query %s)", to, got, q)
		}
	}
	if got := countInt(t, db, `SELECT COUNT(*) FROM codes WHERE used_by=?`, to); got != 1 {
		t.Fatalf("codes.used_by for %d = %d", to, got)
	}
}

// TestShiftUserIDsLegacy 纯旧库：全 <10001 → 全量 +10000，子表跟随，序列抬升。
func TestShiftUserIDsLegacy(t *testing.T) {
	db := openTestStore(t)
	insertShiftUser(t, db, 35)
	insertShiftUser(t, db, 7)
	insertShiftUser(t, db, 99)

	if err := ShiftUserIDsToFiveDigits(db); err != nil {
		t.Fatalf("shift: %v", err)
	}
	verifyShifted(t, db, 35, 10035)
	verifyShifted(t, db, 7, 10007)
	verifyShifted(t, db, 99, 10099)

	// 自增序列必须 ≥ 最大新 id（下一个新用户接在 10100 之后）
	var seq int64
	if err := db.QueryRow(`SELECT seq FROM sqlite_sequence WHERE name='users'`).Scan(&seq); err != nil {
		t.Fatalf("scan seq: %v", err)
	}
	if seq < 10099 {
		t.Fatalf("sqlite_sequence = %d, want >= 10099", seq)
	}

	// 重复执行：幂等 no-op（min id 已 >= 10001）
	if err := ShiftUserIDsToFiveDigits(db); err != nil {
		t.Fatalf("second shift: %v", err)
	}
	if got := countInt(t, db, `SELECT COUNT(*) FROM users WHERE id=?`, 10035); got != 1 {
		t.Fatalf("idempotency: user 10035 count = %d", got)
	}

	// 外键完整性最终校验
	viol := 0
	if rows, err := db.Query(`PRAGMA foreign_key_check`); err != nil {
		t.Fatalf("foreign_key_check: %v", err)
	} else {
		for rows.Next() {
			viol++
		}
		rows.Close()
	}
	if viol != 0 {
		t.Fatalf("foreign_key_check violations = %d", viol)
	}
}

// TestShiftUserIDsMixed 混合库：存量 35 与 v18 窗口期新用户 10001/10002 共存 →
// 存量平移到 > 所有现存量之上，互不相撞（shift = max(id)）。
func TestShiftUserIDsMixed(t *testing.T) {
	db := openTestStore(t)
	insertShiftUser(t, db, 35)
	// v18 窗口期已注册的五位数用户
	for _, uid := range []int64{10001, 10002} {
		if _, err := db.Exec(`INSERT INTO users (id, nickname, created_at) VALUES (?, '新用户', ?)`, uid, NowUTC()); err != nil {
			t.Fatalf("insert new user %d: %v", uid, err)
		}
	}

	if err := ShiftUserIDsToFiveDigits(db); err != nil {
		t.Fatalf("shift: %v", err)
	}
	// 旧 max=10002 → shift=10002 → 35 → 10037（>10002，无碰撞）
	verifyShifted(t, db, 35, 10037)
	if got := countInt(t, db, `SELECT COUNT(*) FROM users WHERE id IN (10001,10002)`); got != 2 {
		t.Fatalf("new-range users disturbed: %d", got)
	}
	// 全员五位数
	if got := countInt(t, db, `SELECT COUNT(*) FROM users WHERE id < 10001`); got != 0 {
		t.Fatalf("users below floor remain: %d", got)
	}
	// 新用户插入接在最大 id 之后
	if _, err := db.Exec(`INSERT INTO users (nickname, created_at) VALUES ('续注册', ?)`, NowUTC()); err != nil {
		t.Fatalf("insert next user: %v", err)
	}
	// 新用户插入接在最大 id 之后
	var nextID int64
	if err := db.QueryRow(`SELECT MAX(id) FROM users`).Scan(&nextID); err != nil {
		t.Fatalf("scan next: %v", err)
	}
	if nextID <= 10037 {
		t.Fatalf("next user id %d should exceed 10037", nextID)
	}
}

// TestShiftUserIDsEmpty 空库/新库：无 <10001 用户 → no-op 不报错。
func TestShiftUserIDsEmpty(t *testing.T) {
	db := openTestStore(t)
	if err := ShiftUserIDsToFiveDigits(db); err != nil {
		t.Fatalf("shift on empty: %v", err)
	}
}

// TestShiftUserIDsRollback 回滚路径：孤儿引用（FK OFF 下手工造）→ foreign_key_check
// 硬闸拦下 → 报错 abort，且库回滚到迁移前原样（宁可不服务不带脏数据上线）。
func TestShiftUserIDsRollback(t *testing.T) {
	db := openTestStore(t)
	insertShiftUser(t, db, 35)

	// 造一条指向不存在用户的孤儿 session（模拟历史脏数据）
	if _, err := db.Exec(`PRAGMA foreign_keys=OFF`); err != nil {
		t.Fatalf("pragma off: %v", err)
	}
	if _, err := db.Exec(`INSERT INTO sessions (token, user_id, expires_at) VALUES ('orphan', 31415, '2099-01-01T00:00:00Z')`); err != nil {
		t.Fatalf("insert orphan: %v", err)
	}
	if _, err := db.Exec(`PRAGMA foreign_keys=ON`); err != nil {
		t.Fatalf("pragma on: %v", err)
	}

	// 迁移必须失败（hard gate），且 35 未被平移、孤儿仍在
	if err := ShiftUserIDsToFiveDigits(db); err == nil {
		t.Fatalf("shift should abort on FK violations")
	}
	if got := countInt(t, db, `SELECT COUNT(*) FROM users WHERE id=35`); got != 1 {
		t.Fatalf("user 35 should remain untouched after rollback, got %d", got)
	}
	if got := countInt(t, db, `SELECT COUNT(*) FROM sessions WHERE user_id=31415`); got != 1 {
		t.Fatalf("orphan session should remain after rollback, got %d", got)
	}
	// 外键已恢复开启
	var fkOn int64
	if err := db.QueryRow(`PRAGMA foreign_keys`).Scan(&fkOn); err != nil || fkOn != 1 {
		t.Fatalf("foreign_keys should be back on: %v %d", err, fkOn)
	}
}

// openTestStore 打开一个迁移到最新版本的内存外临时库。
func openTestStore(t *testing.T) *sql.DB {
	t.Helper()
	dir := t.TempDir()
	db, err := Open(dir)
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	t.Cleanup(func() { db.Close() })
	return db
}
