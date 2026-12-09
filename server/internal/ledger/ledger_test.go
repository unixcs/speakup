package ledger

import (
	"database/sql"
	"fmt"
	"strings"
	"sync"
	"sync/atomic"
	"testing"

	"github.com/speakup/server/internal/store"
)

func setupDB(t *testing.T) (*sql.DB, int64) {
	t.Helper()
	db, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	t.Cleanup(func() { db.Close() })
	res, err := db.Exec(`INSERT INTO users (created_at) VALUES (?)`, store.NowUTC())
	if err != nil {
		t.Fatalf("insert user: %v", err)
	}
	id, err := res.LastInsertId()
	if err != nil {
		t.Fatalf("user id: %v", err)
	}
	return db, id
}

func charge(t *testing.T, db *sql.DB, userID, roundID int64, today string) bool {
	t.Helper()
	tx, err := db.Begin()
	if err != nil {
		t.Fatalf("begin: %v", err)
	}
	defer tx.Rollback()
	_, ok, err := Charge(tx, userID, roundID, today, DefaultFreeTotal)
	if err != nil {
		t.Fatalf("charge: %v", err)
	}
	if err := tx.Commit(); err != nil {
		t.Fatalf("commit: %v", err)
	}
	return ok
}

func refund(t *testing.T, db *sql.DB, userID, roundID int64, today string) bool {
	t.Helper()
	tx, err := db.Begin()
	if err != nil {
		t.Fatalf("begin: %v", err)
	}
	defer tx.Rollback()
	ok, err := Refund(tx, userID, roundID, today, DefaultFreeTotal)
	if err != nil {
		t.Fatalf("refund: %v", err)
	}
	if err := tx.Commit(); err != nil {
		t.Fatalf("commit: %v", err)
	}
	return ok
}

func TestFreeChargeIsIdempotentAndOneOff(t *testing.T) {
	db, userID := setupDB(t)
	today := store.Today()

	if !charge(t, db, userID, 1, today) {
		t.Fatal("first charge should succeed")
	}
	// Replaying the same round must not consume a second credit nor fail.
	if !charge(t, db, userID, 1, today) {
		t.Fatal("replay of the same round should report success")
	}
	if charge(t, db, userID, 2, today) {
		t.Fatal("second distinct round should be rejected for a free user")
	}
	q, err := Quota(db, userID, today, DefaultFreeTotal)
	if err != nil {
		t.Fatalf("quota: %v", err)
	}
	if q.FreeRemaining != 0 {
		t.Fatalf("free remaining = %d, want 0", q.FreeRemaining)
	}
	var charges int
	if err := db.QueryRow(`SELECT COUNT(1) FROM quota_ledger WHERE round_id=? AND reason='charge'`, 1).Scan(&charges); err != nil {
		t.Fatal(err)
	}
	if charges != 1 {
		t.Fatalf("charge rows = %d, want 1", charges)
	}
}

func TestConcurrentChargeOnlyOneWins(t *testing.T) {
	db, userID := setupDB(t)
	today := store.Today()

	const workers = 12
	var success int32
	var wg sync.WaitGroup
	for i := 0; i < workers; i++ {
		wg.Add(1)
		go func(roundID int64) {
			defer wg.Done()
			tx, err := db.Begin()
			if err != nil {
				return
			}
			defer tx.Rollback()
			_, ok, err := Charge(tx, userID, roundID, today, DefaultFreeTotal)
			if err != nil {
				t.Errorf("charge: %v", err)
				return
			}
			if ok {
				if err := tx.Commit(); err != nil {
					t.Errorf("commit: %v", err)
					return
				}
				atomic.AddInt32(&success, 1)
			}
		}(int64(i + 1))
	}
	wg.Wait()
	if got := atomic.LoadInt32(&success); got != 1 {
		t.Fatalf("successful charges = %d, want 1", got)
	}
	var rows int
	if err := db.QueryRow(`SELECT COUNT(1) FROM quota_ledger WHERE user_id=? AND reason='charge'`, userID).Scan(&rows); err != nil {
		t.Fatal(err)
	}
	if rows != 1 {
		t.Fatalf("ledger charge rows = %d, want 1", rows)
	}
}

func TestRefundIsIdempotent(t *testing.T) {
	db, userID := setupDB(t)
	today := store.Today()

	if !charge(t, db, userID, 1, today) {
		t.Fatal("charge should succeed")
	}
	if !refund(t, db, userID, 1, today) {
		t.Fatal("first refund should succeed")
	}
	if refund(t, db, userID, 1, today) {
		t.Fatal("second refund must be a no-op")
	}
	q, err := Quota(db, userID, today, DefaultFreeTotal)
	if err != nil {
		t.Fatal(err)
	}
	if q.FreeRemaining != 1 {
		t.Fatalf("free remaining after refund = %d, want 1", q.FreeRemaining)
	}
	var refunds int
	if err := db.QueryRow(`SELECT COUNT(1) FROM quota_ledger WHERE round_id=? AND reason='refund'`, 1).Scan(&refunds); err != nil {
		t.Fatal(err)
	}
	if refunds != 1 {
		t.Fatalf("refund rows = %d, want 1", refunds)
	}
}

func TestMemberDailyLimitAndRollover(t *testing.T) {
	db, userID := setupDB(t)
	today := store.Today()
	tomorrow := store.AddDays(today, 1)
	if _, err := db.Exec(`UPDATE users SET member_until=? WHERE id=?`, store.AddDays(today, 30), userID); err != nil {
		t.Fatal(err)
	}

	for i := 0; i < MemberDailyLimit; i++ {
		if !charge(t, db, userID, int64(100+i), today) {
			t.Fatalf("charge %d should succeed", i+1)
		}
	}
	if charge(t, db, userID, 999, today) {
		t.Fatal("11th charge in one day should be rejected")
	}
	q, err := Quota(db, userID, today, DefaultFreeTotal)
	if err != nil {
		t.Fatal(err)
	}
	if !q.IsMember || q.MemberTodayLeft != 0 {
		t.Fatalf("quota = %+v, want member with 0 left", q)
	}
	// Lazy day rollover: the next local day starts at 10 again.
	if !charge(t, db, userID, 1000, tomorrow) {
		t.Fatal("next-day charge should succeed")
	}
	q2, err := Quota(db, userID, tomorrow, DefaultFreeTotal)
	if err != nil {
		t.Fatal(err)
	}
	if q2.MemberTodayLeft != MemberDailyLimit-1 {
		t.Fatalf("next-day member left = %d, want %d", q2.MemberTodayLeft, MemberDailyLimit-1)
	}
}

func TestCrossDayRefundDoesNotRestoreToday(t *testing.T) {
	db, userID := setupDB(t)
	today := store.Today()
	tomorrow := store.AddDays(today, 1)
	if _, err := db.Exec(`UPDATE users SET member_until=? WHERE id=?`, store.AddDays(today, 30), userID); err != nil {
		t.Fatal(err)
	}

	if !charge(t, db, userID, 201, today) {
		t.Fatal("charge day1 should succeed")
	}
	if !refund(t, db, userID, 201, tomorrow) {
		t.Fatal("cross-day refund should be recorded")
	}
	// The refund is for yesterday's charge, so it must not add a free credit today.
	if !charge(t, db, userID, 202, tomorrow) {
		t.Fatal("charge day2 should succeed")
	}
	q, err := Quota(db, userID, tomorrow, DefaultFreeTotal)
	if err != nil {
		t.Fatal(err)
	}
	if q.MemberTodayLeft != MemberDailyLimit-1 {
		t.Fatalf("member left after cross-day refund + charge = %d, want %d", q.MemberTodayLeft, MemberDailyLimit-1)
	}
	var refunds int
	if err := db.QueryRow(`SELECT COUNT(1) FROM quota_ledger WHERE round_id=? AND reason='refund'`, 201).Scan(&refunds); err != nil {
		t.Fatal(err)
	}
	if refunds != 1 {
		t.Fatalf("cross-day refund rows = %d, want 1", refunds)
	}
}

// P1-1: a refunded round must be charged again when the user retries, and the
// ledger keeps one row per attempt: charge(1) / refund(-1) / charge(1).
func TestRetryAfterRefundChargesAgain(t *testing.T) {
	db, userID := setupDB(t)
	today := store.Today()

	if !charge(t, db, userID, 7, today) {
		t.Fatal("first charge should succeed")
	}
	if !refund(t, db, userID, 7, today) {
		t.Fatal("refund should succeed")
	}
	if !charge(t, db, userID, 7, today) {
		t.Fatal("retry after refund must be charged, not silently skipped")
	}
	q, err := Quota(db, userID, today, DefaultFreeTotal)
	if err != nil {
		t.Fatal(err)
	}
	if q.FreeRemaining != 0 {
		t.Fatalf("free remaining after retry = %d, want 0", q.FreeRemaining)
	}

	rows, err := db.Query(`SELECT reason, delta FROM quota_ledger WHERE round_id=? ORDER BY id`, 7)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	var got []string
	for rows.Next() {
		var reason string
		var delta int
		if err := rows.Scan(&reason, &delta); err != nil {
			t.Fatal(err)
		}
		got = append(got, fmt.Sprintf("%s(%d)", reason, delta))
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	want := []string{"charge(1)", "refund(-1)", "charge(1)"}
	if strings.Join(got, ",") != strings.Join(want, ",") {
		t.Fatalf("ledger rows = %v, want %v", got, want)
	}

	// The replay guard still holds within one attempt.
	if !charge(t, db, userID, 7, today) {
		t.Fatal("replay of the retried round must report success")
	}
	var charges int
	if err := db.QueryRow(`SELECT COUNT(1) FROM quota_ledger WHERE round_id=? AND reason='charge'`, 7).Scan(&charges); err != nil {
		t.Fatal(err)
	}
	if charges != 2 {
		t.Fatalf("charge rows = %d, want 2", charges)
	}
	// ...and the second charge is refundable exactly once.
	if !refund(t, db, userID, 7, today) {
		t.Fatal("refund of the retried charge should succeed")
	}
	if refund(t, db, userID, 7, today) {
		t.Fatal("second refund of the same charge must be a no-op")
	}
	q, err = Quota(db, userID, today, DefaultFreeTotal)
	if err != nil {
		t.Fatal(err)
	}
	if q.FreeRemaining != 1 {
		t.Fatalf("free remaining after final refund = %d, want 1", q.FreeRemaining)
	}
}

// A member's daily counter must not double-count when a round is retried.
func TestMemberRetryAfterRefundCountsOnce(t *testing.T) {
	db, userID := setupDB(t)
	today := store.Today()
	if _, err := db.Exec(`UPDATE users SET member_until=? WHERE id=?`, store.AddDays(today, 30), userID); err != nil {
		t.Fatal(err)
	}
	if !charge(t, db, userID, 301, today) {
		t.Fatal("charge should succeed")
	}
	if !refund(t, db, userID, 301, today) {
		t.Fatal("refund should succeed")
	}
	if !charge(t, db, userID, 301, today) {
		t.Fatal("retry after refund must be charged")
	}
	q, err := Quota(db, userID, today, DefaultFreeTotal)
	if err != nil {
		t.Fatal(err)
	}
	if q.MemberTodayLeft != MemberDailyLimit-1 {
		t.Fatalf("member today left = %d, want %d", q.MemberTodayLeft, MemberDailyLimit-1)
	}
}

// grantBonus writes an admin_grant row (the same way handleAdminUserUpdate does).
func grantBonus(t *testing.T, db *sql.DB, userID int64, n int, today string) {
	t.Helper()
	if _, err := db.Exec(`INSERT INTO quota_ledger
		(user_id, round_id, bucket, delta, reason, free_left, member_left_today, local_date, created_at)
		VALUES (?, NULL, 'bonus', ?, 'admin_grant', 0, 0, ?, ?)`, userID, n, today, store.NowUTC()); err != nil {
		t.Fatalf("grant bonus: %v", err)
	}
}

// TestBonusCreditCoversExhaustedTrial verifies the admin-grant waterfall:
// trial exhausted → bonus covers the charge; refund restores the bonus balance.
func TestBonusCreditCoversExhaustedTrial(t *testing.T) {
	db, uid := setupDB(t)
	today := store.Today()
	grantBonus(t, db, uid, 5, today) // 运营赠送 5 次

	// 试用 1 次用掉（DefaultFreeTotal=1），第 2 次应落到 bonus。
	if !charge(t, db, uid, 101, today) {
		t.Fatal("trial charge should succeed")
	}
	if !charge(t, db, uid, 102, today) {
		t.Fatal("bonus charge should cover exhausted trial")
	}
	q, err := Quota(db, uid, today, DefaultFreeTotal)
	if err != nil {
		t.Fatal(err)
	}
	if q.BonusRemaining != 4 {
		t.Fatalf("bonus remaining = %d, want 4", q.BonusRemaining)
	}
	if q.FreeRemaining != 0 {
		t.Fatalf("free remaining = %d, want 0", q.FreeRemaining)
	}

	// 退款按原路恢复 bonus。
	if !refund(t, db, uid, 102, today) {
		t.Fatal("bonus refund should succeed")
	}
	q, _ = Quota(db, uid, today, DefaultFreeTotal)
	if q.BonusRemaining != 5 {
		t.Fatalf("bonus remaining after refund = %d, want 5", q.BonusRemaining)
	}

	// 用光 bonus 后回到 exhausted。
	for i := 0; i < 5; i++ {
		if !charge(t, db, uid, int64(200+i), today) {
			t.Fatalf("bonus charge %d should succeed", i)
		}
	}
	if charge(t, db, uid, 999, today) {
		t.Fatal("charge after bonus exhausted should fail")
	}
}

// TestBonusCoversMemberDailyLimit verifies a member whose daily 10 reviews are
// used up can keep going on admin-granted credits.
func TestBonusCoversMemberDailyLimit(t *testing.T) {
	db, uid := setupDB(t)
	today := store.Today()
	grantBonus(t, db, uid, 3, today)
	if _, err := db.Exec(`UPDATE users SET member_until=? WHERE id=?`, today, uid); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < MemberDailyLimit; i++ {
		if !charge(t, db, uid, int64(300+i), today) {
			t.Fatalf("member charge %d should succeed", i)
		}
	}
	// 会员当日 10 次用完 → bonus 顶上。
	if !charge(t, db, uid, 400, today) {
		t.Fatal("bonus should cover member beyond daily limit")
	}
	q, _ := Quota(db, uid, today, DefaultFreeTotal)
	if q.BonusRemaining != 2 {
		t.Fatalf("bonus remaining = %d, want 2", q.BonusRemaining)
	}
}

// TestBonusGrantSurvivesSchemaRebuild exercises the v11 migration path: the
// table is rebuilt with a CHECK constraint that must accept admin_grant rows.
func TestBonusGrantSurvivesSchemaRebuild(t *testing.T) {
	db, uid := setupDB(t)
	today := store.Today()
	grantBonus(t, db, uid, 9999, today) // 上限值也要能落账
	var n int
	if err := db.QueryRow(`SELECT COUNT(1) FROM quota_ledger WHERE bucket='bonus' AND reason='admin_grant'`).Scan(&n); err != nil {
		t.Fatal(err)
	}
	if n != 1 {
		t.Fatalf("grant rows = %d, want 1", n)
	}
	if _, err := db.Exec(`INSERT INTO quota_ledger
		(user_id, bucket, delta, reason, free_left, member_left_today, local_date, created_at)
		VALUES (?, 'bonus', 2, 'charge', 0, 0, ?, ?)`, uid, today, store.NowUTC()); err == nil {
		t.Fatal("non-grant row with delta>1 must be rejected by CHECK (grant rows only)")
	}
}
