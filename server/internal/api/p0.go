package api

// 商家后台 P0 四件套（2026-12-02 拍板）：
//   ① 用户详情下钻   GET /admin/api/users/{id}
//   ② AI 点评抽检台  GET /admin/api/audit/rounds · PUT /admin/api/rounds/{id}/flag
//   ③ 额度与兑换看板 GET /admin/api/quota-stats
//   ④ 每日精选排期   GET/POST /admin/api/daily-picks · PUT/DELETE /admin/api/daily-picks/{id}
// C 端消费：content.go dailyContent() 读 daily_picks，未配置日回落随机话题。

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"time"

	"github.com/speakup/server/internal/httpx"
	"github.com/speakup/server/internal/ledger"
	"github.com/speakup/server/internal/settings"
	"github.com/speakup/server/internal/store"
)

// ms/mi 单值封装：decodeMap 的 body 由前端表单产生，缺字段按零值处理。
func ms(m map[string]any, key string) string {
	v, _ := mapString(m, key)
	return v
}

func mi(m map[string]any, key string) int64 {
	v, _ := mapInt(m, key)
	return int64(v)
}

// err 统一错误响应（code+message 信封）。
func (s *Server) err(w http.ResponseWriter, status int, code, message string) {
	httpx.Error(w, status, code, message)
}

// ---------------- ④ 每日精选 ----------------

// validateDailyPickRef 校验 module+ref_id 指向的内容存在且启用，返回标题。
// ⚠ 会占用一条 db 连接：不得在 rows.Next() 循环内调用（单连接池会自死锁），列表场景用 JOIN 取标题。
func (s *Server) validateDailyPickRef(module string, refID int64) (string, error) {
	var title string
	var err error
	switch module {
	case "topic":
		err = s.db.QueryRow(`SELECT title FROM topics WHERE id=? AND enabled=1`, refID).Scan(&title)
	case "scene":
		err = s.db.QueryRow(`SELECT title FROM scenes WHERE id=? AND enabled=1`, refID).Scan(&title)
	case "story":
		err = s.db.QueryRow(`SELECT title FROM stories WHERE id=? AND enabled=1`, refID).Scan(&title)
	default:
		return "", errors.New("module 必须是 topic / scene / story")
	}
	if errors.Is(err, sql.ErrNoRows) {
		return "", errors.New("内容不存在或已下架，请确认 ref_id")
	}
	return title, err
}

func (s *Server) handleAdminDailyPicks(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		// 标题用单条 JOIN 取：连接池只有 1 条连接（store.Open SetMaxOpenConns(1)），
		// 在 rows.Next() 循环里再发起查询（如 validateDailyPickRef）会排队等自己释放游标，永久死锁。
		rows, err := s.db.Query(`SELECT p.id, p.pick_date, p.module, p.ref_id, COALESCE(p.note,''),
			p.created_at, p.updated_at,
			COALESCE(t.title, sc.title, st.title, '')
			FROM daily_picks p
			LEFT JOIN topics t   ON p.module='topic'  AND t.id=p.ref_id  AND t.enabled=1
			LEFT JOIN scenes sc  ON p.module='scene'  AND sc.id=p.ref_id AND sc.enabled=1
			LEFT JOIN stories st ON p.module='story' AND st.id=p.ref_id AND st.enabled=1
			ORDER BY p.pick_date DESC LIMIT 120`)
		if err != nil {
			s.writeErr(w, err)
			return
		}
		defer rows.Close()
		out := make([]map[string]any, 0)
		for rows.Next() {
			var id, refID int64
			var pickDate, module, note, createdAt, updatedAt, title string
			if err := rows.Scan(&id, &pickDate, &module, &refID, &note, &createdAt, &updatedAt, &title); err != nil {
				s.writeErr(w, err)
				return
			}
			out = append(out, map[string]any{
				"id": id, "pick_date": pickDate, "module": module, "ref_id": refID,
				"note": note, "title": title, "created_at": createdAt, "updated_at": updatedAt,
			})
		}
		if err := rows.Err(); err != nil {
			s.writeErr(w, err)
			return
		}
		httpx.WriteJSON(w, http.StatusOK, map[string]any{"items": out})

	case http.MethodPost:
		m, ok := decodeMap(w, r)
		if !ok {
			return
		}
		pickDate := ms(m, "pick_date")
		module := ms(m, "module")
		refID := mi(m, "ref_id")
		note := ms(m, "note")
		if pickDate == "" {
			pickDate = store.Today()
		}
		if !validDate(pickDate) {
			s.err(w, http.StatusBadRequest, "invalid_date", "pick_date 需要 YYYY-MM-DD 格式")
			return
		}
		if refID <= 0 {
			s.err(w, http.StatusBadRequest, "invalid_ref", "ref_id 必须大于 0")
			return
		}
		if _, err := s.validateDailyPickRef(module, refID); err != nil {
			s.err(w, http.StatusBadRequest, "invalid_ref", err.Error())
			return
		}
		now := store.FormatUTC(time.Now())
		_, err := s.db.Exec(`INSERT INTO daily_picks (pick_date, module, ref_id, note, created_at, updated_at)
			VALUES (?,?,?,?,?,?)
			ON CONFLICT(pick_date) DO UPDATE SET module=excluded.module, ref_id=excluded.ref_id,
				note=excluded.note, updated_at=excluded.updated_at`,
			pickDate, module, refID, note, now, now)
		if err != nil {
			s.writeErr(w, err)
			return
		}
		var id int64
		_ = s.db.QueryRow(`SELECT id FROM daily_picks WHERE pick_date=?`, pickDate).Scan(&id)
		httpx.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "id": id, "pick_date": pickDate})

	default:
		s.err(w, http.StatusMethodNotAllowed, "method_not_allowed", "use GET or POST")
	}
}

func (s *Server) handleAdminDailyPickByID(w http.ResponseWriter, r *http.Request) {
	id, _ := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if id <= 0 {
		s.err(w, http.StatusBadRequest, "invalid_id", "bad id")
		return
	}
	switch r.Method {
	case http.MethodPut:
		m, ok := decodeMap(w, r)
		if !ok {
			return
		}
		module := ms(m, "module")
		refID := mi(m, "ref_id")
		note := ms(m, "note")
		if refID <= 0 {
			s.err(w, http.StatusBadRequest, "invalid_ref", "ref_id 必须大于 0")
			return
		}
		if _, err := s.validateDailyPickRef(module, refID); err != nil {
			s.err(w, http.StatusBadRequest, "invalid_ref", err.Error())
			return
		}
		res, err := s.db.Exec(`UPDATE daily_picks SET module=?, ref_id=?, note=?, updated_at=? WHERE id=?`,
			module, refID, note, store.FormatUTC(time.Now()), id)
		if err != nil {
			s.writeErr(w, err)
			return
		}
		if n, _ := res.RowsAffected(); n == 0 {
			s.err(w, http.StatusNotFound, "not_found", "排期不存在")
			return
		}
		httpx.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})

	case http.MethodDelete:
		res, err := s.db.Exec(`DELETE FROM daily_picks WHERE id=?`, id)
		if err != nil {
			s.writeErr(w, err)
			return
		}
		if n, _ := res.RowsAffected(); n == 0 {
			s.err(w, http.StatusNotFound, "not_found", "排期不存在")
			return
		}
		httpx.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})

	default:
		s.err(w, http.StatusMethodNotAllowed, "method_not_allowed", "use PUT or DELETE")
	}
}

func validDate(s string) bool {
	if len(s) != 10 || s[4] != '-' || s[7] != '-' {
		return false
	}
	_, err := time.Parse("2006-01-02", s)
	return err == nil
}

// ---------------- ① 用户详情下钻 ----------------

func (s *Server) handleAdminUserByID(w http.ResponseWriter, r *http.Request) {
	id, _ := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if id <= 0 {
		s.err(w, http.StatusBadRequest, "invalid_id", "bad id")
		return
	}
	today := store.Today()
	var openid, deviceID, nickname, memberUntil, memberDay, planStart, createdAt string
	var isDemo, freeUsed, memberUsed int64
	err := s.db.QueryRow(`SELECT id, COALESCE(openid,''), COALESCE(device_id,''), COALESCE(is_demo,0),
		COALESCE(nickname,''), COALESCE(member_until,''), COALESCE(free_used,0), COALESCE(member_day,''),
		COALESCE(member_used_today,0), COALESCE(plan_start_date,''), created_at
		FROM users WHERE id=?`, id).Scan(&id, &openid, &deviceID, &isDemo, &nickname, &memberUntil,
		&freeUsed, &memberDay, &memberUsed, &planStart, &createdAt)
	if errors.Is(err, sql.ErrNoRows) {
		s.err(w, http.StatusNotFound, "not_found", "用户不存在")
		return
	}
	if err != nil {
		s.writeErr(w, err)
		return
	}

	// 练习史：最近 20 轮
	roundRows, err := s.db.Query(`SELECT `+roundColumns+` FROM rounds WHERE user_id=? ORDER BY id DESC LIMIT 20`, id)
	if err != nil {
		s.writeErr(w, err)
		return
	}
	defer roundRows.Close()
	rounds := make([]map[string]any, 0)
	for roundRows.Next() {
		rd, err := scanRound(roundRows)
		if err != nil {
			s.writeErr(w, err)
			return
		}
		rounds = append(rounds, s.roundView(rd))
	}
	if err := roundRows.Err(); err != nil {
		s.writeErr(w, err)
		return
	}

	// 额度流水：最近 20 条
	var roundsTotal int
	if err := s.db.QueryRow(`SELECT COUNT(1) FROM rounds WHERE user_id=?`, id).Scan(&roundsTotal); err != nil {
		s.writeErr(w, err)
		return
	}
	ledgerRows, err := s.db.Query(`SELECT id, COALESCE(round_id,0), bucket, delta, reason,
		free_left, member_left_today, local_date, created_at
		FROM quota_ledger WHERE user_id=? ORDER BY id DESC LIMIT 20`, id)
	if err != nil {
		s.writeErr(w, err)
		return
	}
	defer ledgerRows.Close()
	ledger := make([]map[string]any, 0)
	for ledgerRows.Next() {
		var lid, lRound int64
		var bucket, reason, lDate, lCreated string
		var delta, freeLeft, memberLeft int
		if err := ledgerRows.Scan(&lid, &lRound, &bucket, &delta, &reason, &freeLeft, &memberLeft, &lDate, &lCreated); err != nil {
			s.writeErr(w, err)
			return
		}
		ledger = append(ledger, map[string]any{
			"id": lid, "round_id": lRound, "bucket": bucket, "delta": delta, "reason": reason,
			"free_left": freeLeft, "member_left_today": memberLeft, "local_date": lDate, "created_at": lCreated,
		})
	}
	if err := ledgerRows.Err(); err != nil {
		s.writeErr(w, err)
		return
	}

	var checkinsTotal int
	if err := s.db.QueryRow(`SELECT COUNT(1) FROM checkins WHERE user_id=?`, id).Scan(&checkinsTotal); err != nil {
		s.writeErr(w, err)
		return
	}

	// 管理员赠送次数余量（grant 总量减净消耗，与 /v1/quota 的 bonus_remaining 同口径）。
	var bonusRemaining int
	if err := s.db.QueryRow(`SELECT
			COALESCE(SUM(CASE WHEN reason='admin_grant' THEN delta ELSE 0 END),0)
			- COALESCE(SUM(CASE WHEN reason!='admin_grant' THEN delta ELSE 0 END),0)
		FROM quota_ledger WHERE user_id=? AND bucket='bonus'`, id).Scan(&bonusRemaining); err != nil {
		s.writeErr(w, err)
		return
	}
	if bonusRemaining < 0 {
		bonusRemaining = 0
	}

	httpx.WriteJSON(w, http.StatusOK, map[string]any{
		"user": map[string]any{
			"id": id, "openid": openid, "device_id": deviceID, "is_demo": isDemo != 0,
			"nickname": nickname, "member_until": memberUntil,
			"is_member":         memberUntil != "" && memberUntil >= today,
			"free_used":         freeUsed,
			"member_day":        memberDay,
			"member_used_today": memberUsed,
			"bonus_remaining":   bonusRemaining,
			"plan_start_date":   planStart, "created_at": createdAt,
		},
		"stats": map[string]any{
			"rounds_total":   roundsTotal,
			"checkins_total": checkinsTotal,
		},
		"rounds": rounds,
		"ledger": ledger,
	})
}

// ---------------- 订阅与次数管理（2026-12-10） ----------------

// adminUserUpdateReq 全字段可选，按需组合：
//   - member_days: N（1–3650）追加会员天数，非会员从今天起算，已是会员从现有到期日叠加续期；
//   - member_set: "YYYY-MM-DD" 直接指定到期日（与 member_days 互斥）；
//   - member_revoke: true 撤销会员（member_until 清空）；
//   - grant_quota: 已退役（轮3迁移+轮4契约双审 P1 同源确认）——PR#23 起 ledger.Charge
//     永不消费 bonus，赠送落账即死账（显示有余量却永远用不了）；非 0 值直接 400 拒绝，
//     字段保留解析是为了给出明确的 quota_retired 错误。
type adminUserUpdateReq struct {
	MemberDays   int64  `json:"member_days"`
	MemberSet    string `json:"member_set"`
	MemberRevoke bool   `json:"member_revoke"`
	GrantQuota   int64  `json:"grant_quota"`
}

func (s *Server) handleAdminUserUpdate(w http.ResponseWriter, r *http.Request) {
	id, _ := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if id <= 0 {
		s.err(w, http.StatusBadRequest, "invalid_id", "bad id")
		return
	}
	var req adminUserUpdateReq
	if !decodeBody(w, r, &req) {
		return
	}
	today := store.Today()

	// 预检请求组合：revoke 与 days/set 互斥；days 与 set 互斥；至少一个动作。
	if req.MemberDays > 0 && req.MemberSet != "" {
		s.err(w, http.StatusBadRequest, "conflict", "member_days 与 member_set 只能二选一")
		return
	}
	if req.MemberRevoke && (req.MemberDays > 0 || req.MemberSet != "") {
		s.err(w, http.StatusBadRequest, "conflict", "member_revoke 不能与 member_days/member_set 同时使用")
		return
	}
	if req.MemberDays < 0 || req.MemberDays > 3650 {
		s.err(w, http.StatusBadRequest, "invalid_days", "追加天数需在 1–3650 之间")
		return
	}
	if req.MemberSet != "" {
		if _, err := time.Parse("2006-01-02", req.MemberSet); err != nil {
			s.err(w, http.StatusBadRequest, "invalid_date", "member_set 需为 YYYY-MM-DD 格式")
			return
		}
	}
	// 【轮3迁移 P1 + 轮4契约 P1】grant_quota 退役拒绝：直调 API 造不出死账
	if req.GrantQuota != 0 {
		s.err(w, http.StatusBadRequest, "quota_retired", "赠送次数功能已下线，请改用会员天数/到期日")
		return
	}
	if req.MemberDays == 0 && req.MemberSet == "" && !req.MemberRevoke {
		s.err(w, http.StatusBadRequest, "empty_request", "至少提供一个操作：member_days / member_set / member_revoke")
		return
	}

	tx, err := s.db.Begin()
	if err != nil {
		s.writeErr(w, err)
		return
	}
	defer tx.Rollback()

	// 锁定行并读当前到期日（single-conn 规则：事务内不做并发查询）。
	var current string
	err = tx.QueryRow(`SELECT COALESCE(member_until,'') FROM users WHERE id=?`, id).Scan(&current)
	if errors.Is(err, sql.ErrNoRows) {
		s.err(w, http.StatusNotFound, "not_found", "用户不存在")
		return
	}
	if err != nil {
		s.writeErr(w, err)
		return
	}

	// 会员天数：追加续期（叠加到现有到期日；已过期/未开过则从今天起算）。
	// 审查 F-55：口径与兑换码统一——含起算日共 N 天（到期日 = base + N - 1）；
	// 永久会员（9999 哨兵）不再叠加，防止 AddDays 越过 9999 破坏哨兵语义。
	if req.MemberDays > 0 && current < "9999" {
		base := current
		if base == "" || base < today {
			base = today
		}
		newUntil := store.AddDays(base, int(req.MemberDays)-1)
		if _, err := tx.Exec(`UPDATE users SET member_until=?, plan_start_date=CASE WHEN plan_start_date='' THEN ? ELSE plan_start_date END WHERE id=?`,
			newUntil, today, id); err != nil {
			s.writeErr(w, err)
			return
		}
		current = newUntil
	}

	// 直接指定到期日。
	if req.MemberSet != "" {
		if _, err := tx.Exec(`UPDATE users SET member_until=?, plan_start_date=CASE WHEN plan_start_date='' THEN ? ELSE plan_start_date END WHERE id=?`,
			req.MemberSet, today, id); err != nil {
			s.writeErr(w, err)
			return
		}
		current = req.MemberSet
	}

	// 撤销会员。
	if req.MemberRevoke {
		if _, err := tx.Exec(`UPDATE users SET member_until='' WHERE id=?`, id); err != nil {
			s.writeErr(w, err)
			return
		}
		current = ""
	}

	// 【轮3迁移 P1】赠送次数落账块随 grant_quota 退役一并删除；历史 bonus 流水
	// 仍在响应 quota.bonus_remaining（ledger.Quota 口径）可见存量。
	if err := tx.Commit(); err != nil {
		s.writeErr(w, err)
		return
	}

	// 响应：调整后的用户快照 + 实时余量（C 端 /v1/quota 同口径）。
	q, err := ledger.Quota(s.db, id, today, settings.FreeTrialTotal())
	if err != nil {
		s.writeErr(w, err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{
		"ok": true,
		"user": map[string]any{
			"id": id, "member_until": current, "is_member": current != "" && current >= today,
		},
		"quota": map[string]any{
			"is_member":         q.IsMember,
			"member_until":      q.MemberUntil,
			"free_remaining":    q.FreeRemaining,
			"member_today_left": q.MemberTodayLeft,
			"bonus_remaining":   q.BonusRemaining,
		},
	})
}

// handleAdminUserDelete 物理删除用户及其全部关联数据（不可逆）。
// 顺序遵循外键依赖：先删子表（reports/quota_ledger/checkins/module_visits/
// user_daily/subscriptions/sessions/rounds），再清 codes.used_by 引用，最后删 users。
// 音频文件在事务提交后清理，避免删库失败时误删文件。
func (s *Server) handleAdminUserDelete(w http.ResponseWriter, r *http.Request) {
	id, _ := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if id <= 0 {
		s.err(w, http.StatusBadRequest, "invalid_id", "bad id")
		return
	}

	tx, err := s.db.Begin()
	if err != nil {
		s.writeErr(w, err)
		return
	}
	defer tx.Rollback()

	// 确认用户存在，并取昵称用于回执（不阻塞删除决策）。
	var nickname string
	err = tx.QueryRow(`SELECT COALESCE(nickname,'') FROM users WHERE id=?`, id).Scan(&nickname)
	if errors.Is(err, sql.ErrNoRows) {
		s.err(w, http.StatusNotFound, "not_found", "用户不存在或已被删除")
		return
	}
	if err != nil {
		s.writeErr(w, err)
		return
	}

	// 收集该用户所有轮次的音频文件名，提交成功后统一从磁盘清理。
	audioRows, err := tx.Query(`SELECT COALESCE(audio_files,'') FROM rounds WHERE user_id=?`, id)
	if err != nil {
		s.writeErr(w, err)
		return
	}
	audioFiles := make([]string, 0)
	for audioRows.Next() {
		var raw string
		if err := audioRows.Scan(&raw); err != nil {
			audioRows.Close()
			s.writeErr(w, err)
			return
		}
		if raw != "" {
			audioFiles = append(audioFiles, raw)
		}
	}
	audioRows.Close()
	if err := audioRows.Err(); err != nil {
		s.writeErr(w, err)
		return
	}

	// 收集该用户反馈截图的文件 key（快照后随行一并从磁盘清理；v18 意见反馈，2026-12-19）。
	fbImgRows, err := tx.Query(`SELECT key FROM feedback_images WHERE user_id=?`, id)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		s.writeErr(w, err)
		return
	}
	fbImgKeys := make([]string, 0)
	if fbImgRows != nil {
		for fbImgRows.Next() {
			var k string
			if err := fbImgRows.Scan(&k); err != nil {
				fbImgRows.Close()
				s.writeErr(w, err)
				return
			}
			if k != "" {
				fbImgKeys = append(fbImgKeys, k)
			}
		}
		fbImgRows.Close()
		if err := fbImgRows.Err(); err != nil {
			s.writeErr(w, err)
			return
		}
	}

	// 加固（2026-12-16 复核）：物理删除前把用户全部关联行快照落盘到
	// <dataDir>/deleted-users/<id>-<UTC时间戳>.json；快照写失败即中止删除，
	// 保证误删可追溯、可人工恢复。
	snap, err := snapshotUserTx(tx, id)
	if err != nil {
		s.writeErr(w, err)
		return
	}
	snapDir := filepath.Join(filepath.Dir(s.audioDir), "deleted-users")
	if err := os.MkdirAll(snapDir, 0o700); err != nil {
		s.writeErr(w, err)
		return
	}
	snapPath := filepath.Join(snapDir, fmt.Sprintf("%d-%s.json", id, time.Now().UTC().Format("20060102T150405Z")))
	if err := os.WriteFile(snapPath, snap, 0o600); err != nil {
		s.writeErr(w, err)
		return
	}

	// 按外键依赖顺序删除子表。
	stmts := []struct {
		sql  string
		args []any
	}{
		{`DELETE FROM reports WHERE round_id IN (SELECT id FROM rounds WHERE user_id=?)`, []any{id}},
		{`DELETE FROM quota_ledger WHERE user_id=?`, []any{id}},
		{`DELETE FROM checkins WHERE user_id=?`, []any{id}},
		{`DELETE FROM module_visits WHERE user_id=?`, []any{id}},
		{`DELETE FROM user_daily WHERE user_id=?`, []any{id}},
		{`DELETE FROM subscriptions WHERE user_id=?`, []any{id}},
		{`DELETE FROM sessions WHERE user_id=?`, []any{id}},
		{`DELETE FROM rounds WHERE user_id=?`, []any{id}},
		// codes.used_by 无外键，但语义上清空，避免指向已删用户；兑换码本身保留其核销状态。
		{`UPDATE codes SET used_by=NULL WHERE used_by=?`, []any{id}},
		// v18 意见反馈（2026-12-19）：feedbacks/feedback_images 均指 users(id) 无 CASCADE，
		// 不清则删除用户撞外键 500；截图 key 行随删，磁盘文件提交后另行清理。
		{`DELETE FROM feedbacks WHERE user_id=?`, []any{id}},
		{`DELETE FROM feedback_images WHERE user_id=?`, []any{id}},
		{`DELETE FROM users WHERE id=?`, []any{id}},
	}
	for _, st := range stmts {
		if _, err := tx.Exec(st.sql, st.args...); err != nil {
			s.writeErr(w, err)
			return
		}
	}

	if err := tx.Commit(); err != nil {
		os.Remove(snapPath) // 【轮4 P2】commit 失败不留孤儿 PII 快照文件
		s.writeErr(w, err)
		return
	}

	// 提交成功后再删磁盘音频与反馈截图，避免事务失败误删。
	for _, raw := range audioFiles {
		s.removeAudio(raw)
	}
	for _, k := range fbImgKeys {
		if shapeOK := feedbackKeyShape(k); shapeOK {
			os.Remove(filepath.Join(filepath.Dir(s.audioDir), "feedback", k))
		}
	}

	httpx.WriteJSON(w, http.StatusOK, map[string]any{
		"ok": true, "id": id, "nickname": nickname,
	})
}

// snapshotUserTx 在删除事务内导出用户全部关联行为 JSON 快照（与即将删除的
// 数据同视角，含 codes 核销引用）。reports 无 user_id 列，经 rounds 关联导出。
func snapshotUserTx(tx *sql.Tx, id int64) ([]byte, error) {
	queries := map[string]string{
		"users":           `SELECT * FROM users WHERE id=?`,
		"rounds":          `SELECT * FROM rounds WHERE user_id=?`,
		"reports":         `SELECT * FROM reports WHERE round_id IN (SELECT id FROM rounds WHERE user_id=?)`,
		"quota_ledger":    `SELECT * FROM quota_ledger WHERE user_id=?`,
		"checkins":        `SELECT * FROM checkins WHERE user_id=?`,
		"module_visits":   `SELECT * FROM module_visits WHERE user_id=?`,
		"user_daily":      `SELECT * FROM user_daily WHERE user_id=?`,
		"subscriptions":   `SELECT * FROM subscriptions WHERE user_id=?`,
		"sessions":        `SELECT * FROM sessions WHERE user_id=?`,
		"codes_used_by":   `SELECT * FROM codes WHERE used_by=?`,
		"feedbacks":       `SELECT * FROM feedbacks WHERE user_id=?`,
		"feedback_images": `SELECT * FROM feedback_images WHERE user_id=?`,
	}
	snap := make(map[string]any, len(queries))
	for name, query := range queries {
		rows, err := tx.Query(query, id)
		if err != nil {
			return nil, fmt.Errorf("snapshot %s: %w", name, err)
		}
		list, err := rowsToMaps(rows)
		if err != nil {
			return nil, fmt.Errorf("snapshot %s: %w", name, err)
		}
		snap[name] = list
	}
	return json.Marshal(snap)
}

func rowsToMaps(rows *sql.Rows) ([]map[string]any, error) {
	defer rows.Close()
	cols, err := rows.Columns()
	if err != nil {
		return nil, err
	}
	var out []map[string]any
	for rows.Next() {
		vals := make([]any, len(cols))
		ptrs := make([]any, len(cols))
		for i := range vals {
			ptrs[i] = &vals[i]
		}
		if err := rows.Scan(ptrs...); err != nil {
			return nil, err
		}
		m := make(map[string]any, len(cols))
		for i, c := range cols {
			m[c] = vals[i]
		}
		out = append(out, m)
	}
	return out, rows.Err()
}

// ---------------- ② AI 点评抽检台 ----------------

// handleAdminAuditRounds 返回已完成点评的轮次 + 报告全文（五维/好评/改进），
// 供后台巡检 AI 点评质量；flag 筛选：all / none / ok / bad。
func (s *Server) handleAdminAuditRounds(w http.ResponseWriter, r *http.Request) {
	limit := queryInt(r, "limit", 30, 200)
	offset := queryInt(r, "offset", 0, 0)
	flag := r.URL.Query().Get("flag")

	where := `WHERE r.status='reviewed'`
	switch flag {
	case "none":
		where += ` AND COALESCE(r.admin_flag,'')=''`
	case "ok", "bad":
		where += ` AND COALESCE(r.admin_flag,'')=?`
	}
	args := []any{}
	if flag == "ok" || flag == "bad" {
		args = append(args, flag)
	}
	args = append(args, limit, offset)

	// roundColumns 展开为 16 列，后接报告 10 列，一次 Scan 读完整行
	rows, err := s.db.Query(`SELECT r.id, r.user_id, r.round_no, r.module, r.ref_id, r.topic_snapshot, r.status,
			COALESCE(r.duration_sec,0), COALESCE(r.audio_files,''), COALESCE(r.transcript,''), COALESCE(r.invalid,0),
			COALESCE(r.error_code,''), COALESCE(r.attempt_count,0), COALESCE(r.refunded_at,''), r.created_at, r.updated_at,
			COALESCE(r.admin_flag,''),
			COALESCE(rep.total,0), COALESCE(rep.badge,''), COALESCE(rep.dims,'[]'),
			COALESCE(rep.praise,''), COALESCE(rep.improvement,''), COALESCE(rep.quote,''),
			COALESCE(rep.next_tip,''), COALESCE(rep.model,''), COALESCE(rep.latency_ms,0)
		FROM rounds r LEFT JOIN reports rep ON rep.round_id=r.id `+where+
		` ORDER BY r.id DESC LIMIT ? OFFSET ?`, args...)
	if err != nil {
		s.writeErr(w, err)
		return
	}
	defer rows.Close()
	out := make([]map[string]any, 0)
	for rows.Next() {
		var rd round
		var invalid int
		var adminFlag string
		var total int
		var badge, dims, praise, improvement, quote, nextTip, model string
		var latency int
		if err := rows.Scan(&rd.ID, &rd.UserID, &rd.RoundNo, &rd.Module, &rd.RefID, &rd.TopicSnapshot, &rd.Status,
			&rd.DurationSec, &rd.AudioFiles, &rd.Transcript, &invalid, &rd.ErrorCode, &rd.AttemptCount,
			&rd.RefundedAt, &rd.CreatedAt, &rd.UpdatedAt,
			&adminFlag,
			&total, &badge, &dims, &praise, &improvement, &quote, &nextTip, &model, &latency); err != nil {
			s.writeErr(w, err)
			return
		}
		rd.Invalid = invalid != 0
		view := s.roundView(&rd)
		view["admin_flag"] = adminFlag
		view["report"] = map[string]any{
			"total": total, "badge": badge, "dims": rawJSON(dims, "[]"),
			"praise": praise, "improvement": improvement, "quote": quote,
			"next_tip": nextTip, "model": model, "latency_ms": latency,
		}
		out = append(out, view)
	}
	if err := rows.Err(); err != nil {
		s.writeErr(w, err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"rounds": out, "limit": limit, "offset": offset})
}

// handleAdminRoundFlag 设置/清除抽检标注（” / ok / bad），仅巡检用不影响 C 端。
func (s *Server) handleAdminRoundFlag(w http.ResponseWriter, r *http.Request) {
	id, _ := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if id <= 0 {
		s.err(w, http.StatusBadRequest, "invalid_id", "bad id")
		return
	}
	m, ok := decodeMap(w, r)
	if !ok {
		return
	}
	flag := ms(m, "flag")
	if flag != "" && flag != "ok" && flag != "bad" {
		s.err(w, http.StatusBadRequest, "invalid_flag", "flag 只能是空 / ok / bad")
		return
	}
	res, err := s.db.Exec(`UPDATE rounds SET admin_flag=?, updated_at=? WHERE id=?`,
		flag, store.FormatUTC(time.Now()), id)
	if err != nil {
		s.writeErr(w, err)
		return
	}
	if n, _ := res.RowsAffected(); n == 0 {
		s.err(w, http.StatusNotFound, "not_found", "轮次不存在")
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "flag": flag})
}

// ---------------- ③ 额度与兑换看板 ----------------

// handleAdminQuotaStats 额度/兑换全局观测：今日账本动账、码库状态、
// 免费额度余额分布、今日高频消耗用户（防赠送额度失控）。
func (s *Server) handleAdminQuotaStats(w http.ResponseWriter, r *http.Request) {
	today := store.Today()
	start, end := store.DayRangeUTC(today)
	out := map[string]any{"date": today}

	var charges, refunds, grants int
	if err := s.db.QueryRow(`SELECT
			COALESCE(SUM(CASE WHEN reason='charge' THEN 1 ELSE 0 END),0),
			COALESCE(SUM(CASE WHEN reason='refund' THEN 1 ELSE 0 END),0),
			COALESCE(SUM(CASE WHEN reason NOT IN ('charge','refund') THEN 1 ELSE 0 END),0)
		FROM quota_ledger WHERE created_at>=? AND created_at<?`, start, end).
		Scan(&charges, &refunds, &grants); err != nil {
		s.writeErr(w, err)
		return
	}
	out["today"] = map[string]any{
		"charges": charges, "refunds": refunds, "grants": grants,
		"net_consume": charges - refunds,
	}

	var unused, used, voided int
	if err := s.db.QueryRow(`SELECT
			COALESCE(SUM(CASE WHEN status='unused' THEN 1 ELSE 0 END),0),
			COALESCE(SUM(CASE WHEN status='used' THEN 1 ELSE 0 END),0),
			COALESCE(SUM(CASE WHEN status='void' THEN 1 ELSE 0 END),0)
		FROM codes`).Scan(&unused, &used, &voided); err != nil {
		s.writeErr(w, err)
		return
	}
	out["codes"] = map[string]any{"unused": unused, "used": used, "void": voided}

	var activeMembers, freeUsers int
	if err := s.db.QueryRow(`SELECT
			COALESCE(SUM(CASE WHEN member_until!='' AND member_until>=? THEN 1 ELSE 0 END),0),
			COALESCE(SUM(CASE WHEN member_until='' OR member_until<? THEN 1 ELSE 0 END),0)
		FROM users WHERE is_demo=0`, today, today).Scan(&activeMembers, &freeUsers); err != nil {
		s.writeErr(w, err)
		return
	}
	var freeLeftSum int
	// free_used 缓存列仅用于后台统计速览；配额真相在 quota_ledger（reconcile 比对）。
	// 试用总量走 settings 动态值（批次D：free_trial_total 可配）。
	freeTotal := settings.FreeTrialTotal()
	if err := s.db.QueryRow(`SELECT COALESCE(SUM(CASE WHEN free_used<? THEN ?-free_used ELSE 0 END),0)
		FROM users WHERE is_demo=0`, freeTotal, freeTotal).Scan(&freeLeftSum); err != nil {
		s.writeErr(w, err)
		return
	}
	out["users"] = map[string]any{
		"active_members": activeMembers, "free_users": freeUsers,
		"free_remaining_total": freeLeftSum,
	}

	// 今日高频消耗：轮次 ≥5 的用户（防刷 / 异常放大预警）
	type heavyUser struct {
		ID       int64  `json:"user_id"`
		Nickname string `json:"nickname"`
		Rounds   int    `json:"today_rounds"`
	}
	heavy := make([]heavyUser, 0)
	hRows, err := s.db.Query(`SELECT u.id, COALESCE(u.nickname,''), COUNT(1) AS n
		FROM rounds r JOIN users u ON u.id=r.user_id
		WHERE u.is_demo=0 AND r.created_at>=? AND r.created_at<?
		GROUP BY u.id HAVING n>=5 ORDER BY n DESC LIMIT 10`, start, end)
	if err == nil {
		defer hRows.Close()
		for hRows.Next() {
			var h heavyUser
			if err := hRows.Scan(&h.ID, &h.Nickname, &h.Rounds); err == nil {
				heavy = append(heavy, h)
			}
		}
	}
	out["heavy_users"] = heavy

	// 最近核销 20 条
	redeems := make([]map[string]any, 0)
	cRows, err := s.db.Query(`SELECT c.code, c.days, COALESCE(c.used_by,0), c.used_at
		FROM codes c WHERE c.status='used' ORDER BY c.used_at DESC LIMIT 20`)
	if err == nil {
		defer cRows.Close()
		for cRows.Next() {
			var code string
			var days int
			var usedBy int64
			var usedAt string
			if err := cRows.Scan(&code, &days, &usedBy, &usedAt); err == nil {
				redeems = append(redeems, map[string]any{
					"code": code, "days": days, "used_by": usedBy, "used_at": usedAt,
				})
			}
		}
	}
	out["recent_redeems"] = redeems

	httpx.WriteJSON(w, http.StatusOK, out)
}
