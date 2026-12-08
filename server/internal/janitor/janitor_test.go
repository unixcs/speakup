package janitor

import (
	"database/sql"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/speakup/server/internal/ledger"
	"github.com/speakup/server/internal/store"
)

func setup(t *testing.T) (*sql.DB, int64, int64) {
	t.Helper()
	db, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	t.Cleanup(func() { db.Close() })
	res, err := db.Exec(`INSERT INTO users (created_at) VALUES (?)`, store.NowUTC())
	if err != nil {
		t.Fatalf("insert user: %v", err)
	}
	userID, _ := res.LastInsertId()
	old := store.FormatUTC(time.Now().Add(-5 * time.Minute))
	res, err = db.Exec(`INSERT INTO rounds (user_id, round_no, module, ref_id, topic_snapshot, status,
		attempt_count, created_at, updated_at) VALUES (?, 1, 'topic', 1, '{}', 'reviewing', 1, ?, ?)`,
		userID, old, old)
	if err != nil {
		t.Fatalf("insert round: %v", err)
	}
	roundID, _ := res.LastInsertId()
	tx, err := db.Begin()
	if err != nil {
		t.Fatalf("begin: %v", err)
	}
	defer tx.Rollback()
	if _, ok, err := ledger.Charge(tx, userID, roundID, store.Today(), ledger.DefaultFreeTotal); err != nil || !ok {
		t.Fatalf("charge ok=%v err=%v", ok, err)
	}
	if err := tx.Commit(); err != nil {
		t.Fatalf("commit: %v", err)
	}
	return db, userID, roundID
}

func TestSweepReclaimsStaleReviewingAndRefunds(t *testing.T) {
	db, userID, roundID := setup(t)
	today := store.Today()

	q, err := ledger.Quota(db, userID, today, ledger.DefaultFreeTotal)
	if err != nil {
		t.Fatalf("quota: %v", err)
	}
	if q.FreeRemaining != 0 {
		t.Fatalf("free remaining before sweep = %d, want 0", q.FreeRemaining)
	}

	// A fresh reviewing round must not be touched.
	fresh := store.NowUTC()
	res, err := db.Exec(`INSERT INTO rounds (user_id, round_no, module, ref_id, topic_snapshot, status,
		attempt_count, created_at, updated_at) VALUES (?, 2, 'topic', 1, '{}', 'reviewing', 1, ?, ?)`,
		userID, fresh, fresh)
	if err != nil {
		t.Fatalf("insert fresh round: %v", err)
	}
	freshID, _ := res.LastInsertId()

	n, err := Sweep(db, 180*time.Second)
	if err != nil {
		t.Fatalf("Sweep: %v", err)
	}
	if n != 1 {
		t.Fatalf("swept = %d, want 1", n)
	}
	var status, errorCode, refunded string
	if err := db.QueryRow(`SELECT status, COALESCE(error_code,''), COALESCE(refunded_at,'') FROM rounds WHERE id=?`, roundID).
		Scan(&status, &errorCode, &refunded); err != nil {
		t.Fatal(err)
	}
	if status != "failed" || errorCode != "review_timeout" || refunded == "" {
		t.Fatalf("round = %s/%s/refunded=%q", status, errorCode, refunded)
	}
	var freshStatus string
	if err := db.QueryRow(`SELECT status FROM rounds WHERE id=?`, freshID).Scan(&freshStatus); err != nil {
		t.Fatal(err)
	}
	if freshStatus != "reviewing" {
		t.Fatalf("fresh round status = %q, want reviewing", freshStatus)
	}
	q, err = ledger.Quota(db, userID, today, ledger.DefaultFreeTotal)
	if err != nil {
		t.Fatal(err)
	}
	if q.FreeRemaining != 1 {
		t.Fatalf("free remaining after sweep = %d, want 1", q.FreeRemaining)
	}
	// Idempotent: nothing left to reclaim.
	n, err = Sweep(db, 180*time.Second)
	if err != nil || n != 0 {
		t.Fatalf("second sweep n=%d err=%v, want 0 nil", n, err)
	}
}

// P1-3: the periodic sweep reclaims the audio of long-dead (failed/void) rounds
// and leaves fresh ones alone.
func TestSweepAudioRemovesDeadRoundsOnly(t *testing.T) {
	db, userID, _ := setup(t)
	audioDir := t.TempDir()

	write := func(name string) string {
		full := filepath.Join(audioDir, name)
		if err := os.WriteFile(full, []byte("ID3fake"), 0o600); err != nil {
			t.Fatalf("write audio: %v", err)
		}
		return name
	}
	old := write("old-01.mp3")
	fresh := write("fresh-01.mp3")
	names, _ := json.Marshal([]string{old})
	freshNames, _ := json.Marshal([]string{fresh})
	past := store.FormatUTC(time.Now().Add(-48 * time.Hour))
	now := store.NowUTC()
	if _, err := db.Exec(`INSERT INTO rounds (user_id, round_no, module, ref_id, topic_snapshot, status,
		audio_files, created_at, updated_at) VALUES (?, 10, 'topic', 1, '{}', 'failed', ?, ?, ?)`,
		userID, string(names), past, past); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`INSERT INTO rounds (user_id, round_no, module, ref_id, topic_snapshot, status,
		audio_files, created_at, updated_at) VALUES (?, 11, 'topic', 1, '{}', 'failed', ?, ?, ?)`,
		userID, string(freshNames), now, now); err != nil {
		t.Fatal(err)
	}

	removed, err := SweepAudio(db, audioDir, 24*time.Hour)
	if err != nil {
		t.Fatalf("SweepAudio: %v", err)
	}
	if removed != 1 {
		t.Fatalf("removed = %d, want 1", removed)
	}
	if _, err := os.Stat(filepath.Join(audioDir, old)); !os.IsNotExist(err) {
		t.Fatalf("old audio still present (err=%v)", err)
	}
	if _, err := os.Stat(filepath.Join(audioDir, fresh)); err != nil {
		t.Fatalf("fresh audio must survive: %v", err)
	}
	var left string
	if err := db.QueryRow(`SELECT COALESCE(audio_files,'') FROM rounds WHERE round_no=10 AND user_id=?`, userID).Scan(&left); err != nil {
		t.Fatal(err)
	}
	if left != "" {
		t.Fatalf("audio_files = %q, want empty", left)
	}
}
