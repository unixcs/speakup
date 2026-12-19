package store

// 五位数用户 ID 全量迁移（2026-12-19 主人拍板改口径：不只新用户，存量也迁）。
// 背景：v18 只抬了自增起点（新用户 10001 起），存量用户保留两位 ID（如 35），
// 「我的」页第三行显示两位数不合预期。本钩子在 Open 时把所有 <10001 的用户 ID
// 及其全部子表引用一次性平移到五位数区间，幂等、免外键冲突、可校验。
//
// 平移规则（无碰撞证明）：shift = max(10000, MAX(users.id))；
// 存量 id (<10001) 平移后最小值 = MIN(id)+shift ≥ shift+1 > MAX(users.id) ≥ 任何现存量 id，
// 故与已是五位数的用户（v18 窗口期新注册）绝不相撞；新 id 上限 = 9999+shift ≤ 59999（sanity cap 内）。
// sqlite_sequence 同步抬到 MAX(id)，保证后续 AUTOINCREMENT 续在最大值之后。
//
// 外键机制：FK 是 per-connection 的，连接池 MaxOpenConns(1)，事务外 PRAGMA OFF →
// 单事务内先改子表再改 users → PRAGMA foreign_key_check 必须零行才 COMMIT（否则回滚）→ PRAGMA ON。
// 失败即返回错误，Open 中止启动（宁可不服务也不带脏数据上线）。

import (
	"database/sql"
	"fmt"
)

// useridShiftFloor 判定「五位数」的地板：>= 此值的 id 视作已迁移。
const useridShiftFloor = 10001

// shiftUserTables 子表清单（REFERENCES users(id) 的全部表 + 无外键的 codes.used_by）。
// 与 p0.go handleAdminUserDelete 的删除清单同源，新增 user_id 表时两处都要加。
var shiftUserTables = []string{
	"sessions",
	"rounds",
	"quota_ledger",
	"checkins",
	"subscriptions",
	"user_daily",
	"module_visits",
	"feedbacks",
	"feedback_images",
}

func ShiftUserIDsToFiveDigits(db *sql.DB) error {
	var minID, maxID sql.NullInt64
	if err := db.QueryRow(`SELECT MIN(id), MAX(id) FROM users`).Scan(&minID, &maxID); err != nil {
		return fmt.Errorf("shift user ids: scan range: %w", err)
	}
	// 空库或已全量五位数 → 幂等跳过（每次启动都会跑这条 SELECT，成本可忽略）
	if !minID.Valid || minID.Int64 >= useridShiftFloor {
		return nil
	}
	oldMax := maxID.Int64
	if oldMax >= 50000 {
		// 现实中不可能（929 用户量远小于此）；防御性拒绝，避免平移出六位数
		return fmt.Errorf("shift user ids: max id %d out of expected range, abort", oldMax)
	}
	shift := oldMax
	if shift < 10000 {
		shift = 10000
	}

	// 关外键（必须在事务外；连接池单连接，关的就是唯一那条连接）
	if _, err := db.Exec(`PRAGMA foreign_keys=OFF`); err != nil {
		return fmt.Errorf("shift user ids: pragma off: %w", err)
	}
	// 任何一步失败都要把外键开回去
	onErr := func(cause error) error {
		if _, e := db.Exec(`PRAGMA foreign_keys=ON`); e != nil {
			cause = fmt.Errorf("%w (additionally failed to re-enable FK: %v)", cause, e)
		}
		return cause
	}

	tx, err := db.Begin()
	if err != nil {
		return onErr(fmt.Errorf("shift user ids: begin: %w", err))
	}
	rollback := func(cause error) error {
		tx.Rollback()
		return onErr(fmt.Errorf("shift user ids: %w", cause))
	}

	// 子表先平移（FK 关闭状态下顺序无谓，保持子表在前更直观）
	for _, t := range shiftUserTables {
		if _, err := tx.Exec(`UPDATE `+t+` SET user_id = user_id + ? WHERE user_id < ?`, shift, useridShiftFloor); err != nil {
			return rollback(fmt.Errorf("shift %s: %w", t, err))
		}
	}
	if _, err := tx.Exec(`UPDATE codes SET used_by = used_by + ? WHERE used_by IS NOT NULL AND used_by < ?`, shift, useridShiftFloor); err != nil {
		return rollback(fmt.Errorf("shift codes.used_by: %w", err))
	}
	if _, err := tx.Exec(`UPDATE users SET id = id + ? WHERE id < ?`, shift, useridShiftFloor); err != nil {
		return rollback(fmt.Errorf("shift users: %w", err))
	}

	// 完整性硬闸：引用关系必须零残留违规，否则回滚（防带脏数据上线）
	violRows, err := tx.Query(`PRAGMA foreign_key_check`)
	if err != nil {
		return rollback(fmt.Errorf("foreign_key_check: %w", err))
	}
	violations := 0
	for violRows.Next() {
		violations++
	}
	violRows.Close()
	if err := violRows.Err(); err != nil {
		return rollback(fmt.Errorf("foreign_key_check iter: %w", err))
	}
	if violations > 0 {
		return rollback(fmt.Errorf("foreign_key_check found %d violations, rolled back", violations))
	}

	// 自增序列抬到平移后的最大值，下一个新用户接在全员之后
	var newMax int64
	if err := tx.QueryRow(`SELECT MAX(id) FROM users`).Scan(&newMax); err != nil {
		return rollback(fmt.Errorf("scan new max: %w", err))
	}
	if _, err := tx.Exec(`UPDATE sqlite_sequence SET seq=? WHERE name='users' AND seq<?`, newMax, newMax); err != nil {
		return rollback(fmt.Errorf("bump sqlite_sequence: %w", err))
	}

	if err := tx.Commit(); err != nil {
		return onErr(fmt.Errorf("shift user ids: commit: %w", err))
	}
	// 恢复外键（连接级，与 DSN 的 foreign_keys(1) 一致），并自证确实恢复
	if _, err := db.Exec(`PRAGMA foreign_keys=ON`); err != nil {
		return fmt.Errorf("shift user ids: pragma on: %w", err)
	}
	var fkOn int64
	if err := db.QueryRow(`PRAGMA foreign_keys`).Scan(&fkOn); err != nil {
		return fmt.Errorf("shift user ids: verify pragma: %w", err)
	}
	if fkOn != 1 {
		return fmt.Errorf("shift user ids: foreign_keys did not re-enable (=%d)", fkOn)
	}
	return nil
}
