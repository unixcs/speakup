// Package store opens the SQLite database, runs ordered migrations and
// provides the shared time helpers (all UTC, local day = Asia/Shanghai).
package store

import (
	"database/sql"
	"fmt"
	"os"
	"path/filepath"
	"time"
	_ "time/tzdata" // embed tzdata so Asia/Shanghai always resolves

	_ "modernc.org/sqlite"
)

// TimeFormat is the single timestamp format used everywhere in the DB and API.
const TimeFormat = "2006-01-02T15:04:05Z"

// DateFormat is the local (Asia/Shanghai) day format.
const DateFormat = "2006-01-02"

var shanghai = mustLoadShanghai()

func mustLoadShanghai() *time.Location {
	loc, err := time.LoadLocation("Asia/Shanghai")
	if err != nil {
		// tzdata is embedded, so this should never happen.
		panic("store: load Asia/Shanghai: " + err.Error())
	}
	return loc
}

// Shanghai returns the local training timezone.
func Shanghai() *time.Location { return shanghai }

// NowUTC returns the current time as a fixed-format UTC string.
func NowUTC() string { return FormatUTC(time.Now()) }

// FormatUTC formats an instant as the fixed UTC string used in the schema.
func FormatUTC(t time.Time) string { return t.UTC().Format(TimeFormat) }

// ParseUTC parses a fixed-format UTC string.
func ParseUTC(s string) (time.Time, error) { return time.Parse(TimeFormat, s) }

// Today returns the current local (Asia/Shanghai) day as YYYY-MM-DD.
func Today() string { return LocalDate(time.Now()) }

// LocalDate converts an instant to the local day string.
func LocalDate(t time.Time) string { return t.In(shanghai).Format(DateFormat) }

// ParseDate parses a local day string.
func ParseDate(s string) (time.Time, error) {
	return time.ParseInLocation(DateFormat, s, shanghai)
}

// AddDays shifts a local day string by n days.
func AddDays(date string, n int) string {
	d, err := ParseDate(date)
	if err != nil {
		return date
	}
	return d.AddDate(0, 0, n).Format(DateFormat)
}

// DayRangeUTC returns the UTC timestamp range covering the local day.
func DayRangeUTC(date string) (string, string) {
	d, err := ParseDate(date)
	if err != nil {
		return "", ""
	}
	return FormatUTC(d), FormatUTC(d.AddDate(0, 0, 1))
}

// NextLocalMidnightUTC returns the next local midnight as a UTC timestamp.
func NextLocalMidnightUTC() string {
	now := time.Now().In(shanghai)
	midnight := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, shanghai).AddDate(0, 0, 1)
	return FormatUTC(midnight)
}

// DaysBetween returns b-a in whole local days.
func DaysBetween(a, b string) int {
	da, errA := ParseDate(a)
	db, errB := ParseDate(b)
	if errA != nil || errB != nil {
		return 0
	}
	return int(db.Sub(da) / (24 * time.Hour))
}

// Open opens (and creates) the SQLite database under dataDir, then migrates it.
func Open(dataDir string) (*sql.DB, error) {
	if dataDir == "" {
		return nil, fmt.Errorf("store: empty data dir")
	}
	abs, err := filepath.Abs(dataDir)
	if err != nil {
		return nil, fmt.Errorf("store: resolve data dir: %w", err)
	}
	if err := os.MkdirAll(abs, 0o755); err != nil {
		return nil, fmt.Errorf("store: create data dir: %w", err)
	}
	if err := os.MkdirAll(filepath.Join(abs, "audio"), 0o755); err != nil {
		return nil, fmt.Errorf("store: create audio dir: %w", err)
	}
	dbPath := filepath.Join(abs, "speakup.db")
	dsn := "file:" + dbPath +
		// 【轮3迁移 P2】5s→15s：v11/v15 表重建 + backfill 长事务占锁，5s 内拿不到锁
		// 即启动失败；放宽给慢盘/升级场景留余量
		"?_pragma=busy_timeout(15000)" +
		"&_pragma=journal_mode(WAL)" +
		"&_pragma=foreign_keys(1)" +
		"&_txlock=immediate"
	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		return nil, fmt.Errorf("store: open: %w", err)
	}
	// Single connection: SQLite is single-writer and this keeps writes serialized.
	db.SetMaxOpenConns(1)
	db.SetMaxIdleConns(1)
	db.SetConnMaxLifetime(0)
	if err := db.Ping(); err != nil {
		db.Close()
		return nil, fmt.Errorf("store: ping: %w", err)
	}
	if err := Migrate(db); err != nil {
		db.Close()
		return nil, err
	}
	// 2026-12-16 图标需求：存量故事一次性随机补齐阅读页小图标（幂等）
	if err := BackfillStoryEmoji(db); err != nil {
		db.Close()
		return nil, fmt.Errorf("store: backfill story emoji: %w", err)
	}
	// 2026-12-19 需求一口径变更（主人拍板）：存量用户 ID 也全量迁五位数（35→10035），
	// 幂等；必须在 BackfillNicknames/BumpUserSeqFloor 之前跑（后续钩子按新 ID 口径工作）
	if err := ShiftUserIDsToFiveDigits(db); err != nil {
		db.Close()
		return nil, fmt.Errorf("store: shift user ids: %w", err)
	}
	// 2026-12-18 需求一：存量空昵称用户一次性随机补齐（幂等）+
	// users 自增起点抬到 10001（新用户 5 位 ID，与迁移后的存量 ID 同口径）
	if err := BackfillNicknames(db); err != nil {
		db.Close()
		return nil, fmt.Errorf("store: backfill nicknames: %w", err)
	}
	if err := BumpUserSeqFloor(db, 10000); err != nil {
		db.Close()
		return nil, fmt.Errorf("store: bump user seq: %w", err)
	}
	return db, nil
}

// AudioDir returns the directory where audio segments are stored.
func AudioDir(dataDir string) string {
	abs, err := filepath.Abs(dataDir)
	if err != nil {
		abs = dataDir
	}
	return filepath.Join(abs, "audio")
}
