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
	// pendingGrace 是「已出报告但未打卡」轮次的保留窗口（PRD v2 §6：未打卡报告只在当前
	// 会话内可看，离开不可恢复）。窗口之后即作废 + 清音频/报告，避免数据残留。48h 足够
	// 覆盖“推后台几小时后回来报告页还在栈里”的场景，同时不长期占用存储。
	pendingGrace = 48 * time.Hour
	// deadRoundGrace 是废弃轮次（void/failed，committed=0）的落库保留窗口（审查第5轮 A3：
	// rounds 原先只增不删，每行带 1-4KB 快照，千级用户一年 1.5M 行/2-5GB）。90 天留足
	// 客服排查窗口，之后物理删除；索引 ix_rounds_status_upd 覆盖本查询。
	deadRoundGrace = 90 * 24 * time.Hour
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
		if n2, perr := SweepPending(db, pendingGrace); perr != nil {
			log.Printf("janitor: pending sweep: %v", perr)
		} else if n2 > 0 {
			log.Printf("janitor: voided %d uncommitted report round(s)", n2)
		}
		if n3, derr := SweepDeadRounds(db, deadRoundGrace); derr != nil {
			log.Printf("janitor: dead-round sweep: %v", derr)
		} else if n3 > 0 {
			log.Printf("janitor: pruned %d dead round(s)", n3)
		}
		if n4, uerr := SweepStaleUserDaily(db); uerr != nil {
			log.Printf("janitor: user_daily sweep: %v", uerr)
		} else if n4 > 0 {
			log.Printf("janitor: pruned %d stale user_daily row(s)", n4)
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

// SweepPending voids rounds that produced a report but were never checked in
// (PRD v2 批2：完成打卡才正式保存；未打卡报告离开会话后不可恢复)。After voiding,
// the audio files are picked up by SweepAudio on a later pass (failed/void grace)
// and the report row is deleted so the growth口径 stays consistent.
func SweepPending(db *sql.DB, grace time.Duration) (int, error) {
	threshold := store.FormatUTC(time.Now().Add(-grace))
	res, err := db.Exec(`UPDATE rounds SET status='void', audio_files='', updated_at=?
		WHERE status IN ('recorded','reviewed') AND committed=0 AND updated_at < ?`,
		store.NowUTC(), threshold)
	if err != nil {
		return 0, err
	}
	n, _ := res.RowsAffected()
	if n > 0 {
		// 报告与录音一并回收：audio_files 已清空（文件本体留给 SweepAudio 的失败/作废清理），
		// 报告行直接删除，历史/统计接口本来就只认 committed=1。
		if _, derr := db.Exec(`DELETE FROM reports WHERE round_id IN
			(SELECT id FROM rounds WHERE status='void' AND committed=0 AND updated_at < ?)`, threshold); derr != nil {
			return int(n), derr
		}
	}
	return int(n), nil
}

// SweepDeadRounds 物理删除废弃轮次（审查第 5 轮 A3）：void/failed 且未打卡的行带
// topic_snapshot/transcript 常驻膨胀；committed=1 的历史轮不动（成长记录）。
func SweepDeadRounds(db *sql.DB, grace time.Duration) (int, error) {
	threshold := store.FormatUTC(time.Now().Add(-grace))
	// 先回收残留报告（正常路径 SweepPending 已删，这里兜底 failed 态）
	if _, err := db.Exec(`DELETE FROM reports WHERE round_id IN
		(SELECT id FROM rounds WHERE status IN ('void','failed') AND committed=0 AND updated_at < ?)`, threshold); err != nil {
		return 0, err
	}
	res, err := db.Exec(`DELETE FROM rounds
		WHERE status IN ('void','failed') AND committed=0 AND updated_at < ?`, threshold)
	if err != nil {
		return 0, err
	}
	n, _ := res.RowsAffected()
	return int(n), nil
}

// SweepStaleUserDaily 清过期用户日推荐行（user_daily 每用户每日 1 行只增不删，
// 与 rounds 同模式）。保留当天与昨天（换题「结果保持到再次换题或次日」语义）。
func SweepStaleUserDaily(db *sql.DB) (int, error) {
	today := store.Today()
	res, err := db.Exec(`DELETE FROM user_daily WHERE pick_date < date(?, '-1 day')`, today)
	if err != nil {
		return 0, err
	}
	n, _ := res.RowsAffected()
	return int(n), nil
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
