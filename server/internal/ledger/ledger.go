// Package ledger implements the quota accounting. quota_ledger is the single
// source of truth; users.free_used / users.member_used_today are rebuildable
// caches that this package keeps in sync inside the same transaction.
package ledger

import (
	"database/sql"
	"errors"

	"github.com/speakup/server/internal/store"
)

// MemberDailyLimit is the number of AI reviews a member gets per local day.
const MemberDailyLimit = 10

// DefaultFreeTotal is the fallback one-off free review quota used when the
// settings key is missing/unparseable. The effective value comes from
// settings.FreeTrialTotal (admin-configurable, 0 = no free trial), passed into
// the ledger helpers as freeTotal so the ledger itself stays settings-agnostic.
const DefaultFreeTotal = 1

// Quota is the effective quota snapshot for a user.
type QuotaInfo struct {
	IsMember        bool   `json:"is_member"`
	MemberUntil     string `json:"member_until"`
	FreeRemaining   int    `json:"free_remaining"`
	MemberTodayLeft int    `json:"member_today_left"`
	ResetAt         string `json:"reset_at"`
}

// ChargeResult describes a successful charge.
type ChargeResult struct {
	Bucket          string
	FreeLeft        int
	MemberLeftToday int
}

func clamp(v, lo, hi int) int {
	if v < lo {
		return lo
	}
	if v > hi {
		return hi
	}
	return v
}

func isMemberOn(memberUntil, today string) bool {
	return memberUntil != "" && memberUntil >= today
}

// queryRower is satisfied by both *sql.DB and *sql.Tx.
type queryRower interface {
	QueryRow(query string, args ...any) *sql.Row
}

// freeUsedFromLedger sums free-bucket deltas (refunds restore the free quota
// even when they happen on a later day). freeTotal is the current configured
// trial count; used is clamped to it.
func freeUsedFromLedger(q queryRower, userID int64, freeTotal int) (int, error) {
	var used int
	err := q.QueryRow(`SELECT COALESCE(SUM(delta),0) FROM quota_ledger WHERE user_id=? AND bucket='free'`, userID).Scan(&used)
	if err != nil {
		return 0, err
	}
	return clamp(used, 0, freeTotal), nil
}

// memberUsedOnFromLedger counts member charges on `today` minus today's refunds
// of charges that were themselves made on `today`. Cross-day refunds
// deliberately do not restore today's usage. EXISTS (instead of a JOIN) keeps a
// round's charges/refunds from multiplying each other when a refunded round is
// charged again.
func memberUsedOnFromLedger(q queryRower, userID int64, today string) (int, error) {
	var used int
	err := q.QueryRow(`
		SELECT COALESCE(SUM(CASE
			WHEN l.reason='charge' THEN 1
			WHEN l.reason='refund' AND EXISTS (
				SELECT 1 FROM quota_ledger c
				WHERE c.round_id=l.round_id AND c.bucket=l.bucket
				  AND c.reason='charge' AND c.local_date=?
			) THEN -1
			ELSE 0 END),0)
		FROM quota_ledger l
		WHERE l.user_id=? AND l.bucket='member' AND l.local_date=?`,
		today, userID, today).Scan(&used)
	if err != nil {
		return 0, err
	}
	return clamp(used, 0, MemberDailyLimit), nil
}

func userMemberUntil(tx *sql.Tx, userID int64) (string, error) {
	var memberUntil string
	err := tx.QueryRow(`SELECT COALESCE(member_until,'') FROM users WHERE id=?`, userID).Scan(&memberUntil)
	if errors.Is(err, sql.ErrNoRows) {
		return "", store.ErrNotFound
	}
	return memberUntil, err
}

// Charge consumes one review credit for roundID. It returns ok=false when no
// quota is available (nothing is written in that case). The caller must own the
// transaction; the rounds status UPDATE happens in the same transaction.
// freeTotal is the configured one-off free trial count (settings-driven).
func Charge(tx *sql.Tx, userID, roundID int64, today string, freeTotal int) (*ChargeResult, bool, error) {
	if freeTotal < 0 {
		freeTotal = DefaultFreeTotal
	}
	memberUntil, err := userMemberUntil(tx, userID)
	if err != nil {
		return nil, false, err
	}
	// Idempotency: replaying the same attempt must not charge twice. A round
	// whose charges were all refunded (failed review, janitor timeout) must be
	// charged again when the user retries, so compare charge/refund counts.
	var charges, refunds int
	err = tx.QueryRow(`SELECT
			COALESCE(SUM(CASE WHEN reason='charge' THEN 1 ELSE 0 END),0),
			COALESCE(SUM(CASE WHEN reason='refund' THEN 1 ELSE 0 END),0)
		FROM quota_ledger WHERE round_id=?`, roundID).Scan(&charges, &refunds)
	if err != nil {
		return nil, false, err
	}
	if charges > refunds {
		var existingBucket string
		if err := tx.QueryRow(`SELECT bucket FROM quota_ledger
			WHERE round_id=? AND reason='charge' ORDER BY id DESC LIMIT 1`, roundID).
			Scan(&existingBucket); err != nil {
			return nil, false, err
		}
		freeUsed, ferr := freeUsedFromLedger(tx, userID, freeTotal)
		if ferr != nil {
			return nil, false, ferr
		}
		memberUsed, merr := memberUsedOnFromLedger(tx, userID, today)
		if merr != nil {
			return nil, false, merr
		}
		res := &ChargeResult{Bucket: existingBucket, FreeLeft: freeTotal - freeUsed}
		if isMemberOn(memberUntil, today) {
			res.MemberLeftToday = MemberDailyLimit - memberUsed
		}
		return res, true, nil
	}

	freeUsed, err := freeUsedFromLedger(tx, userID, freeTotal)
	if err != nil {
		return nil, false, err
	}
	memberUsed, err := memberUsedOnFromLedger(tx, userID, today)
	if err != nil {
		return nil, false, err
	}

	member := isMemberOn(memberUntil, today)
	bucket := "free"
	memberLeft := 0
	if member {
		if memberUsed >= MemberDailyLimit {
			return nil, false, nil
		}
		memberUsed++
		bucket = "member"
		memberLeft = MemberDailyLimit - memberUsed
	} else {
		if freeUsed >= freeTotal {
			return nil, false, nil
		}
		freeUsed++
	}

	freeLeft := freeTotal - freeUsed
	if _, err := tx.Exec(`UPDATE users SET free_used=?, member_day=?, member_used_today=? WHERE id=?`,
		freeUsed, today, memberUsed, userID); err != nil {
		return nil, false, err
	}
	if _, err := tx.Exec(`INSERT INTO quota_ledger
		(user_id, round_id, bucket, delta, reason, free_left, member_left_today, local_date, created_at)
		VALUES (?, ?, ?, 1, 'charge', ?, ?, ?, ?)`,
		userID, roundID, bucket, freeLeft, memberLeft, today, store.NowUTC()); err != nil {
		return nil, false, err
	}
	return &ChargeResult{Bucket: bucket, FreeLeft: freeLeft, MemberLeftToday: memberLeft}, true, nil
}

// Refund returns the credit charged for roundID. It is idempotent: at most one
// refund per charge row is written, and replays are no-ops. Cross-day refunds
// are recorded in the ledger but do not restore the current day's member counter.
func Refund(tx *sql.Tx, userID, roundID int64, today string, freeTotal int) (bool, error) {
	if freeTotal < 0 {
		freeTotal = DefaultFreeTotal
	}
	var bucket, chargedDate string
	err := tx.QueryRow(`SELECT bucket, local_date FROM quota_ledger
		WHERE round_id=? AND reason='charge' ORDER BY id DESC LIMIT 1`, roundID).
		Scan(&bucket, &chargedDate)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	// Only refund a charge that has not been refunded yet: a round that was
	// charged, refunded and charged again is refundable once more.
	var charges, refunds int
	if err := tx.QueryRow(`SELECT
			COALESCE(SUM(CASE WHEN reason='charge' THEN 1 ELSE 0 END),0),
			COALESCE(SUM(CASE WHEN reason='refund' THEN 1 ELSE 0 END),0)
		FROM quota_ledger WHERE round_id=? AND bucket=?`, roundID, bucket).
		Scan(&charges, &refunds); err != nil {
		return false, err
	}
	if refunds >= charges {
		return false, nil
	}

	memberUntil, err := userMemberUntil(tx, userID)
	if err != nil {
		return false, err
	}
	freeUsed, err := freeUsedFromLedger(tx, userID, freeTotal)
	if err != nil {
		return false, err
	}
	memberUsed, err := memberUsedOnFromLedger(tx, userID, today)
	if err != nil {
		return false, err
	}

	switch bucket {
	case "free":
		freeUsed = clamp(freeUsed-1, 0, freeTotal)
	case "member":
		if chargedDate == today {
			memberUsed = clamp(memberUsed-1, 0, MemberDailyLimit)
		}
	default:
		return false, nil
	}

	member := isMemberOn(memberUntil, today)
	memberLeft := 0
	if member {
		memberLeft = MemberDailyLimit - memberUsed
		if _, err := tx.Exec(`UPDATE users SET free_used=?, member_day=?, member_used_today=? WHERE id=?`,
			freeUsed, today, memberUsed, userID); err != nil {
			return false, err
		}
	} else {
		if _, err := tx.Exec(`UPDATE users SET free_used=? WHERE id=?`, freeUsed, userID); err != nil {
			return false, err
		}
	}

	if _, err := tx.Exec(`INSERT OR IGNORE INTO quota_ledger
		(user_id, round_id, bucket, delta, reason, free_left, member_left_today, local_date, created_at)
		VALUES (?, ?, ?, -1, 'refund', ?, ?, ?, ?)`,
		userID, roundID, bucket, freeTotal-freeUsed, memberLeft, today, store.NowUTC()); err != nil {
		return false, err
	}
	if _, err := tx.Exec(`UPDATE rounds SET refunded_at=? WHERE id=? AND COALESCE(refunded_at,'')=''`,
		store.NowUTC(), roundID); err != nil {
		return false, err
	}
	return true, nil
}

// Quota computes the effective quota from the ledger. freeTotal is the
// configured one-off free trial count (settings-driven).
func Quota(db *sql.DB, userID int64, today string, freeTotal int) (QuotaInfo, error) {
	if freeTotal < 0 {
		freeTotal = DefaultFreeTotal
	}
	var q QuotaInfo
	if err := db.QueryRow(`SELECT COALESCE(member_until,'') FROM users WHERE id=?`, userID).Scan(&q.MemberUntil); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return q, store.ErrNotFound
		}
		return q, err
	}
	q.IsMember = isMemberOn(q.MemberUntil, today)
	q.ResetAt = store.NextLocalMidnightUTC()

	var freeUsed int
	if err := db.QueryRow(`SELECT COALESCE(SUM(delta),0) FROM quota_ledger WHERE user_id=? AND bucket='free'`, userID).
		Scan(&freeUsed); err != nil {
		return q, err
	}
	q.FreeRemaining = clamp(freeTotal-freeUsed, 0, freeTotal)
	if q.IsMember {
		used, err := memberUsedOnFromLedger(db, userID, today)
		if err != nil {
			return q, err
		}
		q.MemberTodayLeft = clamp(MemberDailyLimit-used, 0, MemberDailyLimit)
	}
	return q, nil
}
