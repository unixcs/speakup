package api

import (
	"database/sql"
	"encoding/json"
	"errors"
	"math"
	"net/http"
	"strings"
	"time"

	"github.com/speakup/server/internal/httpx"
	"github.com/speakup/server/internal/store"
)

var encouragements = []string{
	"今天开口的一分钟，比昨天多了一点底气。",
	"表达不是天赋，是一次次说完整练出来的。",
	"先把话说清楚，再把话说漂亮。",
	"卡住的时候，换一个角度继续讲就好。",
	"你不需要完美，只需要比上一轮更具体。",
	"每天一分钟，三个月后就是完全不同的自己。",
	"说完比说好重要，先完成再优化。",
	"把今天想说的话，认真讲给自己听一遍。",
}

func calcStreak(db *sql.DB, userID int64, today string) (int, error) {
	rows, err := db.Query(`SELECT date FROM checkins WHERE user_id=? ORDER BY date DESC`, userID)
	if err != nil {
		return 0, err
	}
	defer rows.Close()
	var dates []string
	for rows.Next() {
		var d string
		if err := rows.Scan(&d); err != nil {
			return 0, err
		}
		dates = append(dates, d)
	}
	if err := rows.Err(); err != nil {
		return 0, err
	}
	if len(dates) == 0 {
		return 0, nil
	}
	cursor := today
	if dates[0] < today {
		cursor = store.AddDays(today, -1)
	}
	streak := 0
	for _, d := range dates {
		if d > cursor {
			continue
		}
		if d != cursor {
			break
		}
		streak++
		cursor = store.AddDays(cursor, -1)
	}
	return streak, nil
}

func (s *Server) checkinStats(userID int64, today string) (streak, totalDays int, err error) {
	streak, err = calcStreak(s.db, userID, today)
	if err != nil {
		return 0, 0, err
	}
	if err = s.db.QueryRow(`SELECT COUNT(DISTINCT date) FROM checkins WHERE user_id=?`, userID).Scan(&totalDays); err != nil {
		return 0, 0, err
	}
	return streak, totalDays, nil
}

func (s *Server) handleCheckin(w http.ResponseWriter, r *http.Request, u *store.User) {
	id, ok := pathID(r, "id")
	if !ok {
		httpx.Error(w, http.StatusBadRequest, "bad_id", "无效的轮次 id")
		return
	}
	rd, err := s.loadRound(id, u.ID)
	if errors.Is(err, store.ErrNotFound) {
		httpx.Error(w, http.StatusNotFound, "round_not_found", "轮次不存在")
		return
	}
	if err != nil {
		s.writeErr(w, err)
		return
	}
	if rd.Status != "reviewed" {
		httpx.Error(w, http.StatusConflict, "not_reviewed", "点评完成后才能打卡")
		return
	}
	today := store.Today()
	res, err := s.db.Exec(`INSERT OR IGNORE INTO checkins (user_id, date, round_id, created_at) VALUES (?, ?, ?, ?)`,
		u.ID, today, rd.ID, store.NowUTC())
	if err != nil {
		s.writeErr(w, err)
		return
	}
	n, _ := res.RowsAffected()
	// PRD v2 §6/§7：打卡成功 = 本轮正式保存（报告/录音/练习记录/已练状态从此刻起进入成长口径）。
	// 幂等：重复打卡不重复置位也不报错（checkins UNIQUE(user_id,date) 已挡当日重复）。
	if _, cerr := s.db.Exec(`UPDATE rounds SET committed=1 WHERE id=? AND user_id=? AND committed=0`,
		rd.ID, u.ID); cerr != nil {
		s.writeErr(w, cerr)
		return
	}
	streak, totalDays, err := s.checkinStats(u.ID, today)
	if err != nil {
		s.writeErr(w, err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{
		"streak":     streak,
		"total_days": totalDays,
		"already":    n == 0,
	})
}

func (s *Server) handleGrowthSummary(w http.ResponseWriter, r *http.Request, u *store.User) {
	today := store.Today()
	month := r.URL.Query().Get("month")
	if month == "" {
		month = time.Now().In(store.Shanghai()).Format("2006-01")
	}
	start, err := time.ParseInLocation("2006-01", month, store.Shanghai())
	if err != nil {
		httpx.Error(w, http.StatusBadRequest, "invalid_month", "month 格式应为 YYYY-MM")
		return
	}
	end := start.AddDate(0, 1, 0)
	startStr := start.Format(store.DateFormat)
	endStr := end.Format(store.DateFormat)

	rows, err := s.db.Query(`SELECT date FROM checkins WHERE user_id=? AND date>=? AND date<?`,
		u.ID, startStr, endStr)
	if err != nil {
		s.writeErr(w, err)
		return
	}
	checked := make(map[string]bool)
	for rows.Next() {
		var d string
		if err := rows.Scan(&d); err != nil {
			rows.Close()
			s.writeErr(w, err)
			return
		}
		checked[d] = true
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		s.writeErr(w, err)
		return
	}

	streak, err := calcStreak(s.db, u.ID, today)
	if err != nil {
		s.writeErr(w, err)
		return
	}
	var totalRounds int
	// PRD v2 §7：统计以「完成打卡」保存成功为触发点，只认 committed=1（打卡后由 handleCheckin 置位）
	if err := s.db.QueryRow(`SELECT COUNT(1) FROM rounds WHERE user_id=? AND status='reviewed' AND committed=1`, u.ID).Scan(&totalRounds); err != nil {
		s.writeErr(w, err)
		return
	}
	var avg float64
	if err := s.db.QueryRow(`SELECT COALESCE(AVG(rp.total),0) FROM reports rp
		JOIN rounds rd ON rd.id=rp.round_id WHERE rd.user_id=? AND rd.committed=1`, u.ID).Scan(&avg); err != nil {
		s.writeErr(w, err)
		return
	}

	planStart := u.PlanStartDate
	planEnd := ""
	planDay := 0
	if planStart != "" {
		planEnd = store.AddDays(planStart, 20)
		planDay = store.DaysBetween(planStart, today) + 1
		if planDay < 1 {
			planDay = 1
		}
		if planDay > 21 {
			planDay = 21
		}
	}
	// 累计打卡天数（去重后的自然日数）；「我的」页展示用。注意与 plan.total_days（计划总天数）区分
	var checkinDays int
	if err := s.db.QueryRow(`SELECT COUNT(DISTINCT date) FROM checkins WHERE user_id=?`, u.ID).Scan(&checkinDays); err != nil {
		s.writeErr(w, err)
		return
	}
	calendar := make([]map[string]any, 0, 31)
	for d := start; d.Before(end); d = d.AddDate(0, 0, 1) {
		date := d.Format(store.DateFormat)
		inPlan := planStart != "" && date >= planStart && date <= planEnd
		calendar = append(calendar, map[string]any{
			"date":     date,
			"checked":  checked[date],
			"is_today": date == today,
			"in_plan":  inPlan,
			"future":   date > today,
		})
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{
		"month":        month,
		"streak":       streak,
		"total_rounds": totalRounds,
		"checkin_days": checkinDays,
		"avg_score":    int(math.Round(avg)),
		"calendar":     calendar,
		"plan": map[string]any{
			"started":    planStart != "",
			"day":        planDay,
			"total_days": 21,
			"start_date": planStart,
		},
	})
}

// handleCheckins returns the set of ref_ids the user has CHECKED IN for in a
// module — 2026-12-07 龙哥拍板：「已练」= 完成打卡（不是 reviewed）。题库页的已练
// 筛选/标记用本接口；growth/history 的 reviewed 口径继续并存。
//   - module 缺省 / all → 不按模块过滤（话题+故事+场景一起去重）
//   - 打卡轮次 ref_id<=0（自选材料）没有公共题目可标记，自然被排除
func (s *Server) handleCheckins(w http.ResponseWriter, r *http.Request, u *store.User) {
	module := strings.TrimSpace(r.URL.Query().Get("module"))
	q := `SELECT DISTINCT rd.ref_id FROM checkins c
		JOIN rounds rd ON rd.id = c.round_id
		WHERE c.user_id=? AND rd.ref_id > 0`
	args := []any{u.ID}
	if module != "" && module != "all" {
		q += ` AND rd.module=?`
		args = append(args, module)
	}
	rows, err := s.db.Query(q, args...)
	if err != nil {
		s.writeErr(w, err)
		return
	}
	defer rows.Close()
	ids := make([]int64, 0)
	for rows.Next() {
		var id int64
		if err := rows.Scan(&id); err != nil {
			s.writeErr(w, err)
			return
		}
		ids = append(ids, id)
	}
	if err := rows.Err(); err != nil {
		s.writeErr(w, err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"ref_ids": ids})
}

// handleGrowthHistory returns the user's COMMITTED rounds (latest first) to
// power the growth page module-filtered history list.
// PRD v2 §6/§10：① 只列完成打卡的轮次（committed=1）；② 自选材料（ref_id=0）不在历史列表
// 产生可打开条目；③ 普通题库题目被管理员下架后，旧历史报告不再从历史入口可查（EXISTS 过滤）。
func (s *Server) handleGrowthHistory(w http.ResponseWriter, r *http.Request, u *store.User) {
	module := strings.TrimSpace(r.URL.Query().Get("module"))
	q := `SELECT rd.id, rd.module, rd.ref_id, rd.topic_snapshot, rd.created_at, COALESCE(rp.total,0)
		FROM rounds rd
		JOIN reports rp ON rp.round_id = rd.id
		WHERE rd.user_id=? AND rd.status='reviewed' AND rd.committed=1 AND rd.ref_id > 0
		AND (
			(rd.module='topic' AND EXISTS(SELECT 1 FROM topics t WHERE t.id=rd.ref_id AND t.enabled=1))
			OR (rd.module='scene' AND EXISTS(SELECT 1 FROM scenes sc WHERE sc.id=rd.ref_id AND sc.enabled=1))
			OR (rd.module='story' AND EXISTS(SELECT 1 FROM stories st WHERE st.id=rd.ref_id AND st.enabled=1))
		)`
	args := []any{u.ID}
	if module != "" && module != "all" {
		q += ` AND rd.module=?`
		args = append(args, module)
	}
	q += ` ORDER BY rd.id DESC LIMIT 200`
	rows, err := s.db.Query(q, args...)
	if err != nil {
		s.writeErr(w, err)
		return
	}
	defer rows.Close()
	out := make([]map[string]any, 0)
	var snap struct {
		Title string `json:"title"`
	}
	for rows.Next() {
		var id, refID int64
		var roundModule, snapJSON, createdAt string
		var total int
		if err := rows.Scan(&id, &roundModule, &refID, &snapJSON, &createdAt, &total); err != nil {
			s.writeErr(w, err)
			return
		}
		title := ""
		if json.Unmarshal([]byte(snapJSON), &snap) == nil {
			title = snap.Title
		}
		date := ""
		if t, perr := time.Parse(store.TimeFormat, createdAt); perr == nil {
			date = t.In(store.Shanghai()).Format(store.DateFormat)
		}
		out = append(out, map[string]any{
			"id": id, "module": roundModule, "ref_id": refID, "title": title,
			"total": total, "created_at": createdAt, "date": date,
		})
	}
	if err := rows.Err(); err != nil {
		s.writeErr(w, err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"history": out})
}

func (s *Server) handlePlanStart(w http.ResponseWriter, r *http.Request, u *store.User) {
	today := store.Today()
	if _, err := s.db.Exec(`UPDATE users SET plan_start_date=? WHERE id=? AND COALESCE(plan_start_date,'')=''`,
		today, u.ID); err != nil {
		s.writeErr(w, err)
		return
	}
	start := u.PlanStartDate
	if start == "" {
		if err := s.db.QueryRow(`SELECT COALESCE(plan_start_date,'') FROM users WHERE id=?`, u.ID).Scan(&start); err != nil {
			s.writeErr(w, err)
			return
		}
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"plan_start_date": start})
}

func (s *Server) handlePoster(w http.ResponseWriter, r *http.Request, u *store.User) {
	today := store.Today()
	streak, err := calcStreak(s.db, u.ID, today)
	if err != nil {
		s.writeErr(w, err)
		return
	}
	var totalRounds, totalSeconds int
	// PRD v2 §7：只计完成打卡的轮次（未打卡报告不算正式练习，不计时长）
	if err := s.db.QueryRow(`SELECT COUNT(1), COALESCE(SUM(duration_sec),0) FROM rounds
		WHERE user_id=? AND status='reviewed' AND committed=1`, u.ID).Scan(&totalRounds, &totalSeconds); err != nil {
		s.writeErr(w, err)
		return
	}
	var avg float64
	if err := s.db.QueryRow(`SELECT COALESCE(AVG(rp.total),0) FROM reports rp
		JOIN rounds rd ON rd.id=rp.round_id WHERE rd.user_id=? AND rd.committed=1`, u.ID).Scan(&avg); err != nil {
		s.writeErr(w, err)
		return
	}
	var checkinDays int
	if err := s.db.QueryRow(`SELECT COUNT(DISTINCT date) FROM checkins WHERE user_id=?`, u.ID).Scan(&checkinDays); err != nil {
		s.writeErr(w, err)
		return
	}
	badges := []map[string]any{
		{"key": "persistence", "name": "坚持打卡", "earned": checkinDays >= 1},
		{"key": "progress", "name": "表达进步", "earned": avg >= 70},
		{"key": "brave", "name": "勇敢开口", "earned": totalRounds >= 1},
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{
		"streak":        streak,
		"total_rounds":  totalRounds,
		"total_minutes": int(math.Round(float64(totalSeconds) / 60.0)),
		"avg_score":     int(math.Round(avg)),
		"badges":        badges,
		"encouragement": s.nextEncouragement(u.ID),
	})
}

func (s *Server) nextEncouragement(userID int64) string {
	s.encMu.Lock()
	defer s.encMu.Unlock()
	idx := s.encSeen[userID]
	s.encSeen[userID] = idx + 1
	if len(s.encSeen) > 10000 {
		// Bounded memory: the counter is only a rotation cursor, so dropping it
		// for everyone is harmless once it grows past 10k users.
		s.encSeen = make(map[int64]int)
		idx = 0
	}
	if idx >= len(encouragements) {
		idx %= len(encouragements)
	}
	return encouragements[idx]
}

func (s *Server) handleEncouragement(w http.ResponseWriter, r *http.Request, u *store.User) {
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"text": s.nextEncouragement(u.ID)})
}
