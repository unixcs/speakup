// Package janitor reclaims rounds stuck in `reviewing` (crash/restart,
// dropped goroutine), refunds their quota through the shared failure path and
// garbage-collects audio files of dead (failed/void) rounds.
package janitor

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"log"
	"os"
	"path/filepath"
	"time"

	"github.com/speakup/server/internal/review"
	"github.com/speakup/server/internal/store"
)

const (
	defaultInterval = 60 * time.Second
	defaultStale    = 180 * time.Second
	// audioGrace keeps failed/void audio around briefly (support/debugging)
	// before the periodic sweep removes it.
	audioGrace = 24 * time.Hour
)

// Start runs one sweep immediately and then every interval until ctx is done.
func Start(ctx context.Context, db *sql.DB, audioDir string) {
	StartWith(ctx, db, audioDir, defaultInterval, defaultStale)
}

// StartWith is Start with explicit cadence, used by tests.
func StartWith(ctx context.Context, db *sql.DB, audioDir string, interval, stale time.Duration) {
	if interval <= 0 {
		interval = defaultInterval
	}
	if stale <= 0 {
		stale = defaultStale
	}
	sweep := func() {
		n, err := Sweep(db, stale)
		if err != nil {
			log.Printf("janitor: sweep: %v", err)
		} else if n > 0 {
			log.Printf("janitor: reclaimed %d stale reviewing round(s)", n)
		}
		if audioDir != "" {
			removed, aerr := SweepAudio(db, audioDir, audioGrace)
			if aerr != nil {
				log.Printf("janitor: audio sweep: %v", aerr)
			} else if removed > 0 {
				log.Printf("janitor: removed audio of %d dead round(s)", removed)
			}
		}
	}
	sweep()
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			sweep()
		}
	}
}

// Sweep fails and refunds rounds that have been reviewing longer than stale.
func Sweep(db *sql.DB, stale time.Duration) (int, error) {
	threshold := store.FormatUTC(time.Now().Add(-stale))
	total := 0
	for {
		ids, err := staleIDs(db, threshold, 100)
		if err != nil {
			return total, err
		}
		if len(ids) == 0 {
			return total, nil
		}
		progressed := 0
		for _, id := range ids {
			changed, err := review.FailRound(db, id, "review_timeout")
			if err != nil {
				return total, err
			}
			if changed {
				progressed++
				total++
			}
		}
		if progressed == 0 {
			return total, nil
		}
	}
}

// SweepAudio deletes the audio segments of failed/void rounds whose last update
// is older than grace, then clears the round's audio_files column. Returns the
// number of rounds whose audio was reclaimed.
func SweepAudio(db *sql.DB, audioDir string, grace time.Duration) (int, error) {
	if audioDir == "" {
		return 0, nil
	}
	threshold := store.FormatUTC(time.Now().Add(-grace))
	rows, err := db.Query(`SELECT id, COALESCE(audio_files,'') FROM rounds
		WHERE status IN ('failed','void') AND updated_at < ? AND COALESCE(audio_files,'') <> ''
		LIMIT 200`, threshold)
	if err != nil {
		return 0, err
	}
	type dead struct {
		id    int64
		names []string
	}
	var batch []dead
	for rows.Next() {
		var id int64
		var raw string
		if err := rows.Scan(&id, &raw); err != nil {
			rows.Close()
			return 0, err
		}
		var names []string
		if err := json.Unmarshal([]byte(raw), &names); err != nil {
			names = nil
		}
		batch = append(batch, dead{id: id, names: names})
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return 0, err
	}

	removed := 0
	for _, d := range batch {
		for _, name := range d.names {
			if name == "" || filepath.Base(name) != name {
				continue
			}
			if err := os.Remove(filepath.Join(audioDir, name)); err != nil && !errors.Is(err, os.ErrNotExist) {
				log.Printf("janitor: remove audio %s: %v", name, err)
			}
		}
		if _, err := db.Exec(`UPDATE rounds SET audio_files='' WHERE id=?`, d.id); err != nil {
			return removed, err
		}
		removed++
	}
	return removed, nil
}

func staleIDs(db *sql.DB, threshold string, limit int) ([]int64, error) {
	rows, err := db.Query(`SELECT id FROM rounds WHERE status='reviewing' AND updated_at < ? LIMIT ?`, threshold, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var ids []int64
	for rows.Next() {
		var id int64
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		ids = append(ids, id)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return ids, nil
}
