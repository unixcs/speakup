package api

import (
	"bytes"
	"crypto/rand"
	"database/sql"
	"encoding/json"
	"errors"
	"io"
	"math/big"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/speakup/server/internal/httpx"
	"github.com/speakup/server/internal/store"
)

func queryInt(r *http.Request, name string, def, max int) int {
	raw := r.URL.Query().Get(name)
	if raw == "" {
		return def
	}
	v, err := strconv.Atoi(raw)
	if err != nil || v < 0 {
		return def
	}
	if max > 0 && v > max {
		return max
	}
	return v
}

func (s *Server) handleAdminStats(w http.ResponseWriter, r *http.Request) {
	today := store.Today()
	start, end := store.DayRangeUTC(today)
	weekAgo := store.FormatUTC(time.Now().Add(-7 * 24 * time.Hour))

	var newUsers, todayRounds, reviewed, failed, activeUsers int
	if err := s.db.QueryRow(`SELECT COUNT(1) FROM users WHERE is_demo=0 AND created_at>=? AND created_at<?`,
		start, end).Scan(&newUsers); err != nil {
		s.writeErr(w, err)
		return
	}
	if err := s.db.QueryRow(`SELECT COUNT(1) FROM rounds r JOIN users u ON u.id=r.user_id
		WHERE u.is_demo=0 AND r.created_at>=? AND r.created_at<?`, start, end).Scan(&todayRounds); err != nil {
		s.writeErr(w, err)
		return
	}
	if err := s.db.QueryRow(`SELECT COUNT(1) FROM rounds r JOIN users u ON u.id=r.user_id
		WHERE u.is_demo=0 AND r.status='reviewed' AND r.updated_at>=? AND r.updated_at<?`,
		start, end).Scan(&reviewed); err != nil {
		s.writeErr(w, err)
		return
	}
	if err := s.db.QueryRow(`SELECT COUNT(1) FROM rounds r JOIN users u ON u.id=r.user_id
		WHERE u.is_demo=0 AND r.status='failed' AND r.updated_at>=? AND r.updated_at<?`,
		start, end).Scan(&failed); err != nil {
		s.writeErr(w, err)
		return
	}
	if err := s.db.QueryRow(`SELECT COUNT(DISTINCT r.user_id) FROM rounds r JOIN users u ON u.id=r.user_id
		WHERE u.is_demo=0 AND r.created_at>=?`, weekAgo).Scan(&activeUsers); err != nil {
		s.writeErr(w, err)
		return
	}
	rate := 0.0
	if reviewed+failed > 0 {
		rate = float64(reviewed) / float64(reviewed+failed)
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{
		"today_new_users": newUsers,
		"today_rounds":    todayRounds,
		"review_ok_rate":  rate,
		"active_users":    activeUsers,
		"reviewed_today":  reviewed,
		"failed_today":    failed,
	})
}

type reconcileMismatch struct {
	UserID int64  `json:"user_id"`
	Field  string `json:"field"`
	Cache  int    `json:"cache"`
	Ledger int    `json:"ledger"`
}

func (s *Server) handleAdminReconcile(w http.ResponseWriter, r *http.Request) {
	today := store.Today()
	rows, err := s.db.Query(`
		SELECT u.id,
			COALESCE(u.free_used,0),
			COALESCE((SELECT SUM(delta) FROM quota_ledger l WHERE l.user_id=u.id AND l.bucket='free'),0),
			COALESCE(u.member_day,''),
			COALESCE(u.member_used_today,0),
			COALESCE((
				SELECT SUM(CASE
					WHEN l.reason='charge' THEN 1
					WHEN l.reason='refund' AND c.local_date=? THEN -1
					ELSE 0 END)
				FROM quota_ledger l
				LEFT JOIN quota_ledger c ON c.round_id=l.round_id AND c.bucket=l.bucket AND c.reason='charge'
				WHERE l.user_id=u.id AND l.bucket='member' AND l.local_date=?
			),0)
		FROM users u ORDER BY u.id`, today, today)
	if err != nil {
		s.writeErr(w, err)
		return
	}
	defer rows.Close()
	mismatches := make([]reconcileMismatch, 0)
	checked := 0
	for rows.Next() {
		var id, cacheFree, ledgerFree, cacheMember, ledgerMember int64
		var memberDay string
		if err := rows.Scan(&id, &cacheFree, &ledgerFree, &memberDay, &cacheMember, &ledgerMember); err != nil {
			s.writeErr(w, err)
			return
		}
		checked++
		if cacheFree != ledgerFree {
			mismatches = append(mismatches, reconcileMismatch{UserID: id, Field: "free_used", Cache: int(cacheFree), Ledger: int(ledgerFree)})
		}
		if memberDay == today && cacheMember != ledgerMember {
			mismatches = append(mismatches, reconcileMismatch{UserID: id, Field: "member_used_today", Cache: int(cacheMember), Ledger: int(ledgerMember)})
		}
	}
	if err := rows.Err(); err != nil {
		s.writeErr(w, err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{
		"ok":         len(mismatches) == 0,
		"checked":    checked,
		"mismatches": mismatches,
	})
}

func (s *Server) handleAdminUsers(w http.ResponseWriter, r *http.Request) {
	limit := queryInt(r, "limit", 50, 200)
	offset := queryInt(r, "offset", 0, 0)
	// q：昵称/设备号/openid/用户 ID 服务端搜索（下钻入口：接到反馈 30 秒定位到人）
	q := strings.TrimSpace(r.URL.Query().Get("q"))
	base := `SELECT id, COALESCE(openid,''), COALESCE(device_id,''), COALESCE(is_demo,0),
		COALESCE(nickname,''), COALESCE(member_until,''), COALESCE(free_used,0), COALESCE(member_day,''),
		COALESCE(member_used_today,0), COALESCE(plan_start_date,''), created_at
		FROM users`
	var rows *sql.Rows
	var err error
	if q != "" {
		like := "%" + q + "%"
		rows, err = s.db.Query(base+` WHERE COALESCE(nickname,'') LIKE ? OR COALESCE(device_id,'') LIKE ?
			OR COALESCE(openid,'') LIKE ? OR CAST(id AS TEXT)=?
			ORDER BY id DESC LIMIT ? OFFSET ?`, like, like, like, q, limit, offset)
	} else {
		rows, err = s.db.Query(base+` ORDER BY id DESC LIMIT ? OFFSET ?`, limit, offset)
	}
	if err != nil {
		s.writeErr(w, err)
		return
	}
	defer rows.Close()
	today := store.Today()
	out := make([]map[string]any, 0)
	for rows.Next() {
		var id, isDemo, freeUsed, memberUsed int64
		var openid, deviceID, nickname, memberUntil, memberDay, planStart, createdAt string
		if err := rows.Scan(&id, &openid, &deviceID, &isDemo, &nickname, &memberUntil, &freeUsed, &memberDay,
			&memberUsed, &planStart, &createdAt); err != nil {
			s.writeErr(w, err)
			return
		}
		out = append(out, map[string]any{
			"id":                id,
			"openid":            openid,
			"device_id":         deviceID,
			"is_demo":           isDemo != 0,
			"nickname":          nickname,
			"member_until":      memberUntil,
			"is_member":         memberUntil != "" && memberUntil >= today,
			"free_used":         freeUsed,
			"member_day":        memberDay,
			"member_used_today": memberUsed,
			"plan_start_date":   planStart,
			"created_at":        createdAt,
		})
	}
	if err := rows.Err(); err != nil {
		s.writeErr(w, err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"users": out, "limit": limit, "offset": offset})
}

func (s *Server) handleAdminRounds(w http.ResponseWriter, r *http.Request) {
	limit := queryInt(r, "limit", 50, 200)
	offset := queryInt(r, "offset", 0, 0)
	userID := queryInt(r, "user_id", 0, 0)
	var rows *sql.Rows
	var err error
	if userID > 0 {
		rows, err = s.db.Query(`SELECT `+roundColumns+` FROM rounds WHERE user_id=? ORDER BY id DESC LIMIT ? OFFSET ?`,
			userID, limit, offset)
	} else {
		rows, err = s.db.Query(`SELECT `+roundColumns+` FROM rounds ORDER BY id DESC LIMIT ? OFFSET ?`, limit, offset)
	}
	if err != nil {
		s.writeErr(w, err)
		return
	}
	defer rows.Close()
	out := make([]map[string]any, 0)
	for rows.Next() {
		rd, err := scanRound(rows)
		if err != nil {
			s.writeErr(w, err)
			return
		}
		out = append(out, s.roundView(rd))
	}
	if err := rows.Err(); err != nil {
		s.writeErr(w, err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"rounds": out, "limit": limit, "offset": offset})
}

// ---------------- content CRUD ----------------

func decodeMap(w http.ResponseWriter, r *http.Request) (map[string]any, bool) {
	var m map[string]any
	if !decodeBody(w, r, &m) {
		return nil, false
	}
	if m == nil {
		m = map[string]any{}
	}
	return m, true
}

func mapString(m map[string]any, key string) (string, bool) {
	v, ok := m[key]
	if !ok {
		return "", false
	}
	if v == nil {
		return "", true
	}
	s, ok := v.(string)
	if !ok {
		return "", false
	}
	return strings.TrimSpace(s), true
}

func mapInt(m map[string]any, key string) (int, bool) {
	v, ok := m[key]
	if !ok || v == nil {
		return 0, false
	}
	switch n := v.(type) {
	case float64:
		return int(n), true
	case bool:
		if n {
			return 1, true
		}
		return 0, true
	case string:
		i, err := strconv.Atoi(strings.TrimSpace(n))
		if err != nil {
			return 0, false
		}
		return i, true
	}
	return 0, false
}

func mapJSON(m map[string]any, key string) (string, bool) {
	v, ok := m[key]
	if !ok {
		return "", false
	}
	if v == nil {
		return "", true
	}
	if s, ok := v.(string); ok {
		return s, true
	}
	b, err := json.Marshal(v)
	if err != nil {
		return "", false
	}
	return string(b), true
}

// adminListQuery 运行列表查询并扫描为通用 map 行（自定义列表端点共用）。
func (s *Server) adminListQuery(query string, args ...any) ([]map[string]any, error) {
	rows, err := s.db.Query(query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	cols, err := rows.Columns()
	if err != nil {
		return nil, err
	}
	out := make([]map[string]any, 0)
	for rows.Next() {
		vals := make([]any, len(cols))
		ptrs := make([]any, len(cols))
		for i := range vals {
			ptrs[i] = &vals[i]
		}
		if err := rows.Scan(ptrs...); err != nil {
			return nil, err
		}
		item := make(map[string]any, len(cols))
		for i, col := range cols {
			switch v := vals[i].(type) {
			case []byte:
				item[col] = string(v)
			default:
				item[col] = v
			}
		}
		out = append(out, item)
	}
	return out, rows.Err()
}

// adminWriteList 写出 {<key>: items, items: items} 双键响应（旧面板按表名键取数）。
func (s *Server) adminWriteList(w http.ResponseWriter, key string, items []map[string]any, err error) {
	if err != nil {
		s.writeErr(w, err)
		return
	}
	resp := map[string]any{"items": items}
	resp[key] = items
	httpx.WriteJSON(w, http.StatusOK, resp)
}

func (s *Server) adminList(w http.ResponseWriter, r *http.Request, table string) {
	query := "SELECT * FROM " + table
	switch table {
	case "topics":
		query = `SELECT id, title, body, COALESCE(tags,'') AS tags, COALESCE(hint,'') AS hint, COALESCE(ref_answer,'') AS ref_answer,
			COALESCE(category_id,0) AS category_id, COALESCE(enabled,1) AS enabled, COALESCE(sort,0) AS sort,
			COALESCE(draft_json,'') AS draft_json, created_at FROM topics ORDER BY sort, id`
	case "stories":
		query = `SELECT id, title, COALESCE(level,'入门') AS level, COALESCE(read_seconds,120) AS read_seconds, content,
			COALESCE(questions,'[]') AS questions, COALESCE(ref_answer,'') AS ref_answer, COALESCE(category_id,0) AS category_id,
			COALESCE(enabled,1) AS enabled, COALESCE(sort,0) AS sort, COALESCE(draft_json,'') AS draft_json, created_at
			FROM stories ORDER BY sort, id`
	case "scenes":
		query = `SELECT id, title, description, COALESCE(opener,'') AS opener, COALESCE(category,'') AS category, COALESCE(tips,'[]') AS tips,
			COALESCE(ref_answer,'') AS ref_answer, COALESCE(category_id,0) AS category_id, COALESCE(sub_category_id,0) AS sub_category_id,
			COALESCE(enabled,1) AS enabled, COALESCE(sort,0) AS sort, COALESCE(draft_json,'') AS draft_json, created_at FROM scenes`
		// 需求 1/2（2026-12-10）：六板块共用 scenes 表按 category 过滤视图；不带 category 时回全量（兼容原场景管理直链）
		if c := strings.TrimSpace(r.URL.Query().Get("category")); c != "" {
			query += ` WHERE category=?`
			rows, err := s.adminListQuery(query+` ORDER BY sort, id`, c)
			if err != nil {
				s.writeErr(w, err)
				return
			}
			resp := map[string]any{"items": rows, "scenes": rows, "category": c}
			httpx.WriteJSON(w, http.StatusOK, resp)
			return
		}
		query += ` ORDER BY sort, id`
	case "scene_categories":
		// v8 后读 categories(module='scene')（旧表退位为兼容别名，批3）
		query = `SELECT id, name, COALESCE(emoji,'') AS emoji, COALESCE(description,'') AS description,
			COALESCE(enabled,1) AS enabled, COALESCE(sort,0) AS sort, created_at FROM categories
			WHERE module='scene' AND parent_id=0 ORDER BY sort, id`
	case "categories":
		query = `SELECT id, module, name, COALESCE(emoji,'') AS emoji, COALESCE(description,'') AS description,
			COALESCE(parent_id,0) AS parent_id, COALESCE(enabled,1) AS enabled, COALESCE(sort,0) AS sort, created_at
			FROM categories ORDER BY module, parent_id, sort, id`
	case "templates":
		query = `SELECT id, name, formula, steps, COALESCE(enabled,1) AS enabled, created_at FROM templates ORDER BY id`
	}
	rows, err := s.adminListQuery(query)
	if err != nil {
		s.writeErr(w, err)
		return
	}
	resp := map[string]any{"items": rows}
	resp[table] = rows
	httpx.WriteJSON(w, http.StatusOK, resp)
}

var crudColumns = map[string]map[string]string{
	"topics": {
		"title": "title", "body": "body", "tags": "tags", "hint": "hint",
		"ref_answer": "ref_answer", "category_id": "category_id", "enabled": "enabled", "sort": "sort",
	},
	"stories": {
		"title": "title", "level": "level", "read_seconds": "read_seconds", "content": "content",
		"questions": "questions", "ref_answer": "ref_answer", "category_id": "category_id", "enabled": "enabled", "sort": "sort",
	},
	"scenes": {
		"title": "title", "description": "description", "opener": "opener", "category": "category", "tips": "tips",
		"ref_answer": "ref_answer", "category_id": "category_id", "sub_category_id": "sub_category_id",
		"enabled": "enabled", "sort": "sort",
	},
	"scene_categories": {
		"name": "name", "emoji": "emoji", "description": "description",
		"enabled": "enabled", "sort": "sort",
	},
	// PRD v2 批3/批4：小类目通用表（三库各自 ≤10 个，稳定 ID，删前先迁移题目；parent_id 两级化）
	"categories": {
		"module": "module", "name": "name", "emoji": "emoji", "description": "description",
		"parent_id": "parent_id", "enabled": "enabled", "sort": "sort",
	},
	"templates": {
		"name": "name", "formula": "formula", "steps": "steps", "enabled": "enabled",
	},
}

var jsonColumns = map[string]bool{
	"content": true, "questions": true, "tips": true, "steps": true,
}

// categoryModuleOf maps admin content table to 小类目 module（PRD v2 §9：topic/story/scene）。
func categoryModuleOf(table string) string {
	switch table {
	case "topics":
		return "topic"
	case "stories":
		return "story"
	case "scenes":
		return "scene"
	}
	return ""
}

// rejectUncategorized PRD §9：新增题目必须选所属板块和小类目，未归类不能上架。
// 返回 true 表示已写响应（调用方直接 return）。
func (s *Server) rejectUncategorized(w http.ResponseWriter, table string, catID, enabled int) bool {
	if enabled != 1 {
		return false
	}
	if catID <= 0 {
		httpx.Error(w, http.StatusBadRequest, "uncategorized", "请先选择小类目再上架（未归类不能上架）")
		return true
	}
	module := categoryModuleOf(table)
	var cm string
	if err := s.db.QueryRow(`SELECT module FROM categories WHERE id=?`, catID).Scan(&cm); err != nil || cm != module {
		httpx.Error(w, http.StatusBadRequest, "bad_category", "小类目不存在或不属于该板块")
		return true
	}
	return false
}

// resolveSceneCategoryID：老面板只传 category 名称时，按名解析 category_id（批3 兼容）；
// 已显式传 category_id 的请求不动。
func (s *Server) resolveSceneCategoryID(m map[string]any) {
	if v, ok := mapInt(m, "category_id"); ok && v > 0 {
		return
	}
	name, ok := mapString(m, "category")
	if !ok || strings.TrimSpace(name) == "" {
		return
	}
	var id int64
	if err := s.db.QueryRow(`SELECT id FROM categories WHERE module='scene' AND name=?`,
		strings.TrimSpace(name)).Scan(&id); err == nil {
		m["category_id"] = float64(id)
	}
}

// validateSceneSub 批4：场景小类目（大类内二级）校验——
// 大类下已启用二级小类目时，场景必须挂一个小类目（PRD §9 未归类不能上架的库内延伸）；
// 挂了则必须属于该大类。
func (s *Server) validateSceneSub(w http.ResponseWriter, catID, subID int) bool {
	if catID <= 0 {
		return false // 大类校验已由 rejectUncategorized 负责
	}
	var subs int
	if err := s.db.QueryRow(`SELECT COUNT(1) FROM categories WHERE module='scene' AND parent_id=? AND enabled=1`,
		catID).Scan(&subs); err != nil {
		subs = 0
	}
	if subs == 0 {
		return false // 该大类还没建二级小类目：不强制
	}
	if subID <= 0 {
		httpx.Error(w, http.StatusBadRequest, "subcategory_required", "该大类下已划分小类目，请为场景选择所属小类目")
		return true
	}
	var parent int64
	if err := s.db.QueryRow(`SELECT COALESCE(parent_id,0) FROM categories WHERE id=? AND module='scene'`, subID).
		Scan(&parent); err != nil || parent != int64(catID) {
		httpx.Error(w, http.StatusBadRequest, "bad_subcategory", "小类目不存在或不属于所选大类")
		return true
	}
	return false
}

func (s *Server) handleAdminContent(w http.ResponseWriter, r *http.Request, table string) {
	switch r.Method {
	case http.MethodGet:
		s.adminList(w, r, table)
		return
	case http.MethodPost, http.MethodPut:
	default:
		httpx.Error(w, http.StatusMethodNotAllowed, "method_not_allowed", "不支持的方法")
		return
	}
	allowed := crudColumns[table]
	m, ok := decodeMap(w, r)
	if !ok {
		return
	}
	if table == "scenes" {
		s.resolveSceneCategoryID(m)
	}
	if r.Method == http.MethodPut {
		id, ok := pathID(r, "id")
		if !ok {
			httpx.Error(w, http.StatusBadRequest, "bad_id", "无效的 id")
			return
		}
		// 批3 PRD §9：categories 的 module 不可变；题目表上架校验用「叠加后」的最终态判断
		curEnabled, curCat, curSub := 1, 0, 0
		if table == "categories" {
			var rowModule string
			if err := s.db.QueryRow(`SELECT COALESCE(enabled,1), module FROM categories WHERE id=?`, id).
				Scan(&curEnabled, &rowModule); err != nil {
				httpx.Error(w, http.StatusNotFound, "not_found", "记录不存在")
				return
			}
			if mod, present := mapString(m, "module"); present && mod != rowModule {
				httpx.Error(w, http.StatusBadRequest, "module_immutable", "小类目所属板块不可变更")
				return
			}
		} else if module := categoryModuleOf(table); module != "" {
			curSub = 0
			q := "SELECT COALESCE(enabled,1), COALESCE(category_id,0)"
			if table == "scenes" {
				q += ", COALESCE(sub_category_id,0)"
			}
			q += " FROM " + table + " WHERE id=?"
			if table == "scenes" {
				if err := s.db.QueryRow(q, id).Scan(&curEnabled, &curCat, &curSub); err != nil {
					httpx.Error(w, http.StatusNotFound, "not_found", "记录不存在")
					return
				}
			} else if err := s.db.QueryRow(q, id).Scan(&curEnabled, &curCat); err != nil {
				httpx.Error(w, http.StatusNotFound, "not_found", "记录不存在")
				return
			}
		}
		// 批5 PRD §9 草稿流：已上架内容的编辑先落草稿（学员继续看旧版），
		// 面板预览确认后 publish_draft 发布新版本；publish/discard 是显式动作，enabled/sort 运营开关直接生效。
		if module := categoryModuleOf(table); module != "" {
			if _, wantPublish := m["publish_draft"]; wantPublish {
				s.adminPublishDraft(w, table, id, allowed)
				return
			}
			if _, wantDiscard := m["discard_draft"]; wantDiscard {
				s.adminDiscardDraft(w, table, id)
				return
			}
			if curEnabled == 1 && hasDraftableField(m, allowed) {
				if s.adminMaybeSaveDraft(w, table, id, m, allowed, curCat, curSub) {
					return
				}
			}
			if err := s.validateTagsLimit(w, table, m); err != nil {
				return
			}
		}
		args := make([]any, 0, len(allowed)+1)
		sets := make([]string, 0, len(allowed))
		for key, col := range allowed {
			if _, present := m[key]; !present {
				continue
			}
			if jsonColumns[key] {
				v, valid := mapJSON(m, key)
				if !valid {
					httpx.Error(w, http.StatusBadRequest, "bad_field", "字段 "+key+" 格式错误")
					return
				}
				sets = append(sets, col+"=?")
				args = append(args, v)
				continue
			}
			if key == "enabled" || key == "sort" || key == "read_seconds" || key == "category_id" || key == "parent_id" || key == "sub_category_id" {
				v, valid := mapInt(m, key)
				if !valid {
					httpx.Error(w, http.StatusBadRequest, "bad_field", "字段 "+key+" 必须是数字")
					return
				}
				sets = append(sets, col+"=?")
				args = append(args, v)
				continue
			}
			v, valid := mapString(m, key)
			if !valid {
				httpx.Error(w, http.StatusBadRequest, "bad_field", "字段 "+key+" 必须是字符串")
				return
			}
			sets = append(sets, col+"=?")
			args = append(args, v)
		}
		if len(sets) == 0 {
			httpx.Error(w, http.StatusBadRequest, "no_fields", "没有可更新的字段")
			return
		}
		// 叠加 payload 到当前态后校验：重新上架（enabled→1）必须有归属类目
		effEnabled, effCat := curEnabled, curCat
		if v, ok := mapInt(m, "enabled"); ok {
			effEnabled = v
		}
		if v, ok := mapInt(m, "category_id"); ok {
			effCat = v
		}
		if table != "categories" && s.rejectUncategorized(w, table, effCat, effEnabled) {
			return
		}
		if table == "scenes" {
			effSub := curSub
			if v, ok := mapInt(m, "sub_category_id"); ok {
				effSub = v
			}
			if s.validateSceneSub(w, effCat, effSub) {
				return
			}
		}
		args = append(args, id)
		res, err := s.db.Exec("UPDATE "+table+" SET "+strings.Join(sets, ", ")+" WHERE id=?", args...)
		if err != nil {
			s.writeErr(w, err)
			return
		}
		if n, _ := res.RowsAffected(); n != 1 {
			httpx.Error(w, http.StatusNotFound, "not_found", "记录不存在")
			return
		}
		if table == "scenes" {
			if v, ok := mapInt(m, "category_id"); ok && v > 0 {
				_, _ = s.db.Exec(`UPDATE scenes SET category=COALESCE((SELECT name FROM categories WHERE id=?), category) WHERE id=?`, v, id)
			}
		}
		httpx.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "id": id})
		return
	}

	// POST create
	if module := categoryModuleOf(table); module != "" {
		if err := s.validateTagsLimit(w, table, m); err != nil {
			return
		}
	}
	cols := make([]string, 0, len(allowed)+1)
	placeholders := make([]string, 0, len(allowed)+1)
	args := make([]any, 0, len(allowed)+1)
	for key, col := range allowed {
		val, present := m[key]
		if !present {
			continue
		}
		switch {
		case jsonColumns[key]:
			v, valid := mapJSON(m, key)
			if !valid {
				httpx.Error(w, http.StatusBadRequest, "bad_field", "字段 "+key+" 格式错误")
				return
			}
			val = v
		case key == "enabled" || key == "sort" || key == "read_seconds" || key == "category_id" || key == "parent_id" || key == "sub_category_id":
			v, valid := mapInt(m, key)
			if !valid {
				httpx.Error(w, http.StatusBadRequest, "bad_field", "字段 "+key+" 必须是数字")
				return
			}
			val = v
		default:
			v, valid := mapString(m, key)
			if !valid {
				httpx.Error(w, http.StatusBadRequest, "bad_field", "字段 "+key+" 必须是字符串")
				return
			}
			val = v
		}
		if val == nil || val == "" {
			continue
		}
		cols = append(cols, col)
		placeholders = append(placeholders, "?")
		args = append(args, val)
	}
	switch table {
	case "topics":
		if title, _ := mapString(m, "title"); title == "" {
			httpx.Error(w, http.StatusBadRequest, "missing_title", "title 必填")
			return
		}
		if body, _ := mapString(m, "body"); body == "" {
			httpx.Error(w, http.StatusBadRequest, "missing_body", "body 必填")
			return
		}
	case "stories":
		if title, _ := mapString(m, "title"); title == "" {
			httpx.Error(w, http.StatusBadRequest, "missing_title", "title 必填")
			return
		}
		if _, ok := m["content"]; !ok {
			httpx.Error(w, http.StatusBadRequest, "missing_content", "content 必填")
			return
		}
	case "scenes":
		if title, _ := mapString(m, "title"); title == "" {
			httpx.Error(w, http.StatusBadRequest, "missing_title", "title 必填")
			return
		}
		if description, _ := mapString(m, "description"); description == "" {
			httpx.Error(w, http.StatusBadRequest, "missing_description", "description 必填")
			return
		}
	case "scene_categories":
		if name, _ := mapString(m, "name"); name == "" {
			httpx.Error(w, http.StatusBadRequest, "missing_name", "name 必填")
			return
		}
		if description, _ := mapString(m, "description"); description == "" {
			httpx.Error(w, http.StatusBadRequest, "missing_description", "description 必填")
			return
		}
	case "categories":
		// PRD v2 批3：小类目必须挂靠三库之一；每库 ≤10 个
		mod, _ := mapString(m, "module")
		switch mod {
		case "topic", "scene", "story":
		default:
			httpx.Error(w, http.StatusBadRequest, "invalid_module", "module 必须是 topic/story/scene")
			return
		}
		if name, _ := mapString(m, "name"); name == "" {
			httpx.Error(w, http.StatusBadRequest, "missing_name", "name 必填")
			return
		}
		var n int
		if err := s.db.QueryRow(`SELECT COUNT(1) FROM categories WHERE module=?`, mod).Scan(&n); err == nil && n >= 10 {
			httpx.Error(w, http.StatusConflict, "category_limit", "每个板块最多 10 个小类目（PRD v2 §3）")
			return
		}
		// 批4 两级化：parent_id>0 → 父类目必须同库且是库级（只允许两级）
		if pv, ok := mapInt(m, "parent_id"); ok && pv > 0 {
			var pm string
			var pp int64
			if err := s.db.QueryRow(`SELECT module, COALESCE(parent_id,0) FROM categories WHERE id=?`, pv).
				Scan(&pm, &pp); err != nil || pm != mod || pp != 0 {
				httpx.Error(w, http.StatusBadRequest, "bad_parent", "父级类目不存在、不同库或不是库级类目")
				return
			}
		}
	case "templates":
		if name, _ := mapString(m, "name"); name == "" {
			httpx.Error(w, http.StatusBadRequest, "missing_name", "name 必填")
			return
		}
		if formula, _ := mapString(m, "formula"); formula == "" {
			httpx.Error(w, http.StatusBadRequest, "missing_formula", "formula 必填")
			return
		}
	}
	cols = append(cols, "created_at")
	placeholders = append(placeholders, "?")
	args = append(args, store.NowUTC())
	// 批3 PRD §9：新增题目未归类不能上架（enabled 缺省视为上架）
	if module := categoryModuleOf(table); module != "" {
		catID := 0
		if v, ok := mapInt(m, "category_id"); ok {
			catID = v
		}
		enabled := 1
		if v, ok := mapInt(m, "enabled"); ok {
			enabled = v
		}
		if s.rejectUncategorized(w, table, catID, enabled) {
			return
		}
		if table == "scenes" {
			subID := 0
			if v, ok := mapInt(m, "sub_category_id"); ok {
				subID = v
			}
			if s.validateSceneSub(w, catID, subID) {
				return
			}
		}
	}
	res, err := s.db.Exec("INSERT INTO "+table+" ("+strings.Join(cols, ", ")+") VALUES ("+strings.Join(placeholders, ", ")+")", args...)
	if err != nil {
		s.writeErr(w, err)
		return
	}
	id, _ := res.LastInsertId()
	// scenes 的 category 文本与 category_id 同步（C 端兼容渲染旧字段）
	if table == "scenes" {
		if v, ok := mapInt(m, "category_id"); ok && v > 0 {
			_, _ = s.db.Exec(`UPDATE scenes SET category=COALESCE((SELECT name FROM categories WHERE id=?), category) WHERE id=?`, v, id)
		}
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "id": id})
}

func (s *Server) handleAdminDelete(w http.ResponseWriter, r *http.Request, table string) {
	id, ok := pathID(r, "id")
	if !ok {
		httpx.Error(w, http.StatusBadRequest, "bad_id", "无效的 id")
		return
	}
	res, err := s.db.Exec("UPDATE "+table+" SET enabled=0 WHERE id=?", id)
	if err != nil {
		s.writeErr(w, err)
		return
	}
	if n, _ := res.RowsAffected(); n != 1 {
		httpx.Error(w, http.StatusNotFound, "not_found", "记录不存在")
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "id": id})
}

func (s *Server) handleAdminTopics(w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodDelete {
		s.handleAdminDelete(w, r, "topics")
		return
	}
	s.handleAdminContent(w, r, "topics")
}

func (s *Server) handleAdminStories(w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodDelete {
		s.handleAdminDelete(w, r, "stories")
		return
	}
	s.handleAdminContent(w, r, "stories")
}

func (s *Server) handleAdminScenes(w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodDelete {
		s.handleAdminDelete(w, r, "scenes")
		return
	}
	s.handleAdminContent(w, r, "scenes")
}

// ---- 批5 PRD §9 草稿流 ----

// draftActions 排除运营开关：只改这些字段的 PUT 不进草稿，直接生效。
var draftExempt = map[string]bool{"enabled": true, "sort": true, "publish_draft": true, "discard_draft": true}

func hasDraftableField(m map[string]any, allowed map[string]string) bool {
	for key := range m {
		if _, isCol := allowed[key]; isCol && !draftExempt[key] {
			return true
		}
	}
	return false
}

// validateTagsLimit PRD §9：标签（topics.tags）最多五个；返回 nil 表示通过或无需校验。
func (s *Server) validateTagsLimit(w http.ResponseWriter, table string, m map[string]any) error {
	if table != "topics" {
		return nil
	}
	raw, present := mapString(m, "tags")
	if !present {
		return nil
	}
	if len(listFromText(raw)) > 5 {
		httpx.Error(w, http.StatusBadRequest, "too_many_tags", "标签最多 5 个")
		return errHandled
	}
	return nil
}

var errHandled = errors.New("response already written")

// adminMaybeSaveDraft：已上架题目（enabled=1）带内容字段修改 → 存草稿不生效；
// 返回 true 表示已接管响应。草稿内容用与正式保存相同的校验（归类/子类目/标签数），发布时不再二次卡关。
func (s *Server) adminMaybeSaveDraft(w http.ResponseWriter, table string, id int64, m map[string]any, allowed map[string]string, curCat, curSub int) bool {
	draft := make(map[string]any, len(m))
	for key := range m {
		if _, isCol := allowed[key]; isCol && !draftExempt[key] {
			draft[key] = m[key]
		}
	}
	if len(draft) == 0 {
		return false
	}
	// 草稿态校验：叠加草稿到当前态后的归类/子类目（上架态继续生效）
	effCat := curCat
	if v, ok := mapInt(draft, "category_id"); ok {
		effCat = v
	}
	if s.rejectUncategorized(w, table, effCat, 1) {
		return true
	}
	if table == "scenes" {
		effSub := curSub
		if v, ok := mapInt(draft, "sub_category_id"); ok {
			effSub = v
		}
		if s.validateSceneSub(w, effCat, effSub) {
			return true
		}
	}
	if err := s.validateTagsLimit(w, table, draft); err != nil {
		return true
	}
	blob, err := json.Marshal(draft)
	if err != nil {
		s.writeErr(w, err)
		return true
	}
	if _, err := s.db.Exec("UPDATE "+table+" SET draft_json=? WHERE id=?", string(blob), id); err != nil {
		s.writeErr(w, err)
		return true
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "id": id, "draft_saved": true})
	return true
}

// adminPublishDraft：把草稿字段写回正式列并清空草稿（PRD：预览确认后发布新版本）。
// draftFieldLimits：发布前文本字段长度上限（rune 数，审查 A6）。按内容实际容量定：
// 标题 100，正文/内容 5000，提示/描述 2000——超过的都是录入错误而非正常数据。
var draftFieldLimits = map[string]int{
	"title":       100,
	"body":        5000,
	"content":     20000,
	"hint":        2000,
	"description": 2000,
	"opener":      2000,
	"ref_answer":  10000,
}

func (s *Server) adminPublishDraft(w http.ResponseWriter, table string, id int64, allowed map[string]string) {
	var blob string
	if err := s.db.QueryRow("SELECT COALESCE(draft_json,'') FROM "+table+" WHERE id=?", id).Scan(&blob); err != nil || blob == "" {
		httpx.Error(w, http.StatusNotFound, "no_draft", "没有待发布的草稿")
		return
	}
	var draft map[string]any
	if err := json.Unmarshal([]byte(blob), &draft); err != nil {
		httpx.Error(w, http.StatusInternalServerError, "bad_draft", "草稿数据损坏，请丢弃后重新编辑")
		return
	}
	// 发布前校验（审查 A6）：标题必填非空 + 文本字段长度上限，别让空标题/超长内容
	// 直接上架到学员端（保存侧只验归类/标签，直调 API 可绕过前端 required）
	if title, _ := draft["title"].(string); strings.TrimSpace(title) == "" {
		httpx.Error(w, http.StatusBadRequest, "empty_title", "草稿标题为空，发布前请先补上标题")
		return
	}
	for key, limit := range draftFieldLimits {
		if raw, ok := draft[key].(string); ok && len([]rune(raw)) > limit {
			httpx.Error(w, http.StatusBadRequest, "field_too_long", "草稿字段过长（"+key+"），请精简后再发布")
			return
		}
	}
	sets := make([]string, 0, len(draft)+1)
	args := make([]any, 0, len(draft)+1)
	for key, col := range allowed {
		val, present := draft[key]
		if !present {
			continue
		}
		if jsonColumns[key] {
			enc, err := json.Marshal(val)
			if err != nil {
				s.writeErr(w, err)
				return
			}
			val = string(enc)
		}
		sets = append(sets, col+"=?")
		args = append(args, val)
	}
	if len(sets) == 0 {
		httpx.Error(w, http.StatusBadRequest, "no_fields", "草稿没有可发布字段")
		return
	}
	sets = append(sets, "draft_json=''")
	args = append(args, id)
	res, err := s.db.Exec("UPDATE "+table+" SET "+strings.Join(sets, ", ")+" WHERE id=?", args...)
	if err != nil {
		s.writeErr(w, err)
		return
	}
	if n, _ := res.RowsAffected(); n != 1 {
		httpx.Error(w, http.StatusNotFound, "not_found", "记录不存在")
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "id": id, "published": true})
}

// adminDiscardDraft：丢弃草稿，正式内容不变。
func (s *Server) adminDiscardDraft(w http.ResponseWriter, table string, id int64) {
	res, err := s.db.Exec("UPDATE "+table+" SET draft_json='' WHERE id=?", id)
	if err != nil {
		s.writeErr(w, err)
		return
	}
	if n, _ := res.RowsAffected(); n != 1 {
		httpx.Error(w, http.StatusNotFound, "not_found", "记录不存在")
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "id": id, "discarded": true})
}

var copyTables = map[string]string{"topics": "话题", "stories": "故事", "scenes": "场景"}

// handleAdminCopy PRD §9 批5：复制题目（新建副本，enabled=0 下架态，标题加后缀，方便批量建题）。
func (s *Server) handleAdminCopy(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		httpx.Error(w, http.StatusMethodNotAllowed, "method_not_allowed", "不支持的方法")
		return
	}
	table := r.PathValue("table")
	label, ok := copyTables[table]
	if !ok {
		httpx.Error(w, http.StatusNotFound, "not_found", "不支持复制的类型")
		return
	}
	id, ok := pathID(r, "id")
	if !ok {
		httpx.Error(w, http.StatusBadRequest, "bad_id", "无效的 id")
		return
	}
	cols := make([]string, 0, len(crudColumns[table]))
	for _, col := range crudColumns[table] {
		cols = append(cols, col)
	}
	sort.Slice(cols, func(i, j int) bool { return cols[i] < cols[j] })
	query := "SELECT " + strings.Join(cols, ", ") + " FROM " + table + " WHERE id=?"
	vals := make([]any, len(cols))
	ptrs := make([]any, len(cols))
	for i := range vals {
		ptrs[i] = &vals[i]
	}
	if err := s.db.QueryRow(query, id).Scan(ptrs...); err != nil {
		httpx.Error(w, http.StatusNotFound, "content_not_found", "原题不存在")
		return
	}
	insertCols := make([]string, 0, len(cols)+1)
	placeholders := make([]string, 0, len(cols)+1)
	args := make([]any, 0, len(cols)+1)
	for i, col := range cols {
		v := vals[i]
		if b, isBytes := v.([]byte); isBytes {
			v = string(b)
		}
		if col == "title" {
			if str, isStr := v.(string); isStr {
				v = str + "（副本）"
			}
		}
		if col == "enabled" {
			v = 0 // 副本一律下架态，避免未审核内容直接面向学员
		}
		insertCols = append(insertCols, col)
		placeholders = append(placeholders, "?")
		args = append(args, v)
	}
	// 三表 created_at 均 TEXT NOT NULL 无默认值，复制时补当前时间
	insertCols = append(insertCols, "created_at")
	placeholders = append(placeholders, "?")
	args = append(args, store.NowUTC())
	res, err := s.db.Exec("INSERT INTO "+table+" ("+strings.Join(insertCols, ", ")+") VALUES ("+strings.Join(placeholders, ", ")+")", args...)
	if err != nil {
		s.writeErr(w, err)
		return
	}
	newID, _ := res.LastInsertId()
	httpx.WriteJSON(w, http.StatusCreated, map[string]any{"ok": true, "id": newID, "copied_from": id, "label": label})
}

// handleAdminDailyPool 批4：今日推荐专属题池管理（PRD §9：题池由管理员管理；抽取/换题只在本池内）。
// GET 列表（带内容标题回显）；POST {module, ref_id} 入池（内容必须存在且已上架）；DELETE /{id} 出池。
func (s *Server) handleAdminDailyPool(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		items, err := s.adminListQuery(`SELECT p.id, p.module, p.ref_id, COALESCE(p.note,'') AS note, p.created_at,
			COALESCE(tp.title, sp.title, stp.title, '') AS title,
			COALESCE(tp.enabled, sp.enabled, stp.enabled, 0) AS enabled
			FROM daily_pool p
			LEFT JOIN topics tp ON p.module='topic' AND tp.id=p.ref_id
			LEFT JOIN scenes sp ON p.module='scene' AND sp.id=p.ref_id
			LEFT JOIN stories stp ON p.module='story' AND stp.id=p.ref_id
			ORDER BY p.module, p.ref_id`)
		s.adminWriteList(w, "daily_pool", items, err)
		return
	case http.MethodPost:
		m, ok := decodeMap(w, r)
		if !ok {
			return
		}
		mod, _ := mapString(m, "module")
		switch mod {
		case "topic", "scene", "story":
		default:
			httpx.Error(w, http.StatusBadRequest, "invalid_module", "module 必须是 topic/story/scene")
			return
		}
		refID, ok := mapInt(m, "ref_id")
		if !ok || refID <= 0 {
			httpx.Error(w, http.StatusBadRequest, "bad_ref", "ref_id 必填且为正数")
			return
		}
		table := map[string]string{"topic": "topics", "scene": "scenes", "story": "stories"}[mod]
		var enabled int
		if err := s.db.QueryRow("SELECT COALESCE(enabled,1) FROM "+table+" WHERE id=?", refID).Scan(&enabled); err != nil {
			httpx.Error(w, http.StatusNotFound, "content_not_found", "题目不存在")
			return
		}
		if enabled != 1 {
			httpx.Error(w, http.StatusBadRequest, "content_disabled", "题目未上架，不能入池")
			return
		}
		res, err := s.db.Exec(`INSERT OR IGNORE INTO daily_pool (module, ref_id, created_at) VALUES (?, ?, ?)`,
			mod, refID, store.NowUTC())
		if err != nil {
			s.writeErr(w, err)
			return
		}
		if n, _ := res.RowsAffected(); n == 0 {
			httpx.Error(w, http.StatusConflict, "in_pool", "该题目已在题池里")
			return
		}
		id, _ := res.LastInsertId()
		httpx.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "id": id})
		return
	case http.MethodDelete:
		id, ok := pathID(r, "id")
		if !ok {
			httpx.Error(w, http.StatusBadRequest, "bad_id", "无效的 id")
			return
		}
		res, err := s.db.Exec(`DELETE FROM daily_pool WHERE id=?`, id)
		if err != nil {
			s.writeErr(w, err)
			return
		}
		if n, _ := res.RowsAffected(); n != 1 {
			httpx.Error(w, http.StatusNotFound, "not_found", "记录不存在")
			return
		}
		httpx.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "id": id})
		return
	default:
		httpx.Error(w, http.StatusMethodNotAllowed, "method_not_allowed", "不支持的方法")
	}
}

// handleAdminCategories 批3：小类目通用 CRUD（三库各自 ≤10，PRD §3/§9）。
// GET 列表（可 ?module= 过滤）；POST/PUT 走通用校验（module 白名单 + 每库 ≤10 + module 不可变）。
func (s *Server) handleAdminCategories(w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodDelete {
		s.handleAdminCategoryDelete(w, r)
		return
	}
	if r.Method == http.MethodGet {
		if mod := strings.TrimSpace(r.URL.Query().Get("module")); mod != "" {
			switch mod {
			case "topic", "scene", "story":
				items, lerr := s.adminListQuery(`SELECT id, module, name, COALESCE(emoji,'') AS emoji, COALESCE(description,'') AS description,
					COALESCE(parent_id,0) AS parent_id, COALESCE(enabled,1) AS enabled, COALESCE(sort,0) AS sort, created_at FROM categories
					WHERE module=? ORDER BY parent_id, sort, id`, mod)
				s.adminWriteList(w, "categories", items, lerr)
				return
			default:
				httpx.Error(w, http.StatusBadRequest, "invalid_module", "module 必须是 topic/story/scene")
				return
			}
		}
	}
	s.handleAdminContent(w, r, "categories")
}

// handleAdminCategoryDelete PRD §9：删除含题目的小类目之前，必须先将所有题目迁移到其他小类目。
// 「删除」 = 下架（enabled=0）；仍有已上架题目归属时拒绝，返回 409 category_in_use。
func (s *Server) handleAdminCategoryDelete(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(r, "id")
	if !ok {
		httpx.Error(w, http.StatusBadRequest, "bad_id", "无效的 id")
		return
	}
	var module string
	if err := s.db.QueryRow(`SELECT module FROM categories WHERE id=?`, id).Scan(&module); err != nil {
		httpx.Error(w, http.StatusNotFound, "not_found", "记录不存在")
		return
	}
	inUse := map[string]string{
		"topic": "topics", "scene": "scenes", "story": "stories",
	}[module]
	var n int
	q := "SELECT COUNT(1) FROM " + inUse + " WHERE category_id=? AND COALESCE(enabled,1)=1"
	args := []any{id}
	if module == "scene" {
		// 批4 两级化：场景库删类目还要查挂在它下面的二级小类目场景
		q = "SELECT (SELECT COUNT(1) FROM scenes WHERE category_id=? AND COALESCE(enabled,1)=1)" +
			" + (SELECT COUNT(1) FROM scenes WHERE sub_category_id=? AND COALESCE(enabled,1)=1)"
		args = append(args, id)
	}
	if err := s.db.QueryRow(q, args...).Scan(&n); err != nil {
		s.writeErr(w, err)
		return
	}
	if n > 0 {
		httpx.Error(w, http.StatusConflict, "category_in_use",
			"该小类目下还有已上架题目，请先迁移到其他小类目再删除（PRD v2 §9）")
		return
	}
	res, err := s.db.Exec(`UPDATE categories SET enabled=0 WHERE id=?`, id)
	if err != nil {
		s.writeErr(w, err)
		return
	}
	if m, _ := res.RowsAffected(); m != 1 {
		httpx.Error(w, http.StatusNotFound, "not_found", "记录不存在")
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "id": id})
}

// handleAdminSceneCategories 旧路由兼容别名（批3）：读写在 categories 表（module 固定 'scene'），
// admin 面板无需改造；DELETE 走删前迁移校验。
func (s *Server) handleAdminSceneCategories(w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodDelete {
		s.handleAdminCategoryDelete(w, r)
		return
	}
	if r.Method == http.MethodGet {
		items, lerr := s.adminListQuery(`SELECT id, name, COALESCE(emoji,'') AS emoji,
			COALESCE(description,'') AS description, COALESCE(enabled,1) AS enabled, COALESCE(sort,0) AS sort, created_at
			FROM categories WHERE module='scene' AND parent_id=0 ORDER BY sort, id`)
		s.adminWriteList(w, "scene_categories", items, lerr)
		return
	}
	// POST/PUT：注入 module=scene 后走通用 categories 校验
	m, ok := decodeMap(w, r)
	if !ok {
		return
	}
	m["module"] = "scene"
	body, err := json.Marshal(m)
	if err != nil {
		s.writeErr(w, err)
		return
	}
	r.Body = io.NopCloser(bytes.NewReader(body))
	s.handleAdminContent(w, r, "categories")
}

func (s *Server) handleAdminTemplates(w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodDelete {
		s.handleAdminDelete(w, r, "templates")
		return
	}
	s.handleAdminContent(w, r, "templates")
}

// ---------------- counts（九大板块菜单题数角标） ----------------

// handleAdminCounts：后台左侧九大板块 + 内容库的题目计数（一次请求全部回）。
// 场景按 category 六分（2026-12-10 后台需求 1/2：六板块=同表按类目过滤视图）。
func (s *Server) handleAdminCounts(w http.ResponseWriter, r *http.Request) {
	out := map[string]any{}
	var n int
	for _, pair := range []struct{ key, sql string }{
		{"topics", `SELECT COUNT(*) FROM topics WHERE enabled=1`},
		{"stories", `SELECT COUNT(*) FROM stories WHERE enabled=1`},
		{"daily_pool", `SELECT COUNT(*) FROM daily_pool`}, // 映射表无 enabled 列，全量计
		{"templates", `SELECT COUNT(*) FROM templates WHERE enabled=1`},
	} {
		if err := s.db.QueryRow(pair.sql).Scan(&n); err != nil {
			s.writeErr(w, err)
			return
		}
		out[pair.key] = n
	}
	rows, err := s.db.Query(`SELECT COALESCE(category,''), COUNT(*) FROM scenes WHERE enabled=1 GROUP BY COALESCE(category,'')`)
	if err != nil {
		s.writeErr(w, err)
		return
	}
	defer rows.Close()
	scenes := map[string]int{}
	total := 0
	for rows.Next() {
		var c string
		var cnt int
		if err := rows.Scan(&c, &cnt); err != nil {
			s.writeErr(w, err)
			return
		}
		scenes[c] = cnt
		total += cnt
	}
	if err := rows.Err(); err != nil {
		s.writeErr(w, err)
		return
	}
	out["scenes"] = total
	out["scenes_by_category"] = scenes
	httpx.WriteJSON(w, http.StatusOK, out)
}

// ---------------- codes ----------------

type codeGenerateReq struct {
	Days    int    `json:"days"`
	Count   int    `json:"count"`
	BatchID string `json:"batch_id"`
}

const codeAlphabet = "0123456789"

func randomCode(length int) (string, error) {
	buf := make([]byte, length)
	max := big.NewInt(int64(len(codeAlphabet)))
	for i := range buf {
		n, err := rand.Int(rand.Reader, max)
		if err != nil {
			return "", err
		}
		buf[i] = codeAlphabet[n.Int64()]
	}
	return string(buf), nil
}

func (s *Server) handleAdminCodeGenerate(w http.ResponseWriter, r *http.Request) {
	var req codeGenerateReq
	if !decodeBody(w, r, &req) {
		return
	}
	// days=0 = 永久会员（2026-12-10 后台需求 6）：redeem 端写哨兵 member_until=9999-12-31，
	// 小程序「我的」页显示「会员有效期永久」。
	if req.Days < 0 || req.Days > 3650 {
		httpx.Error(w, http.StatusBadRequest, "invalid_days", "days 必须在 0–3650 之间（0=永久）")
		return
	}
	if req.Count <= 0 {
		req.Count = 1
	}
	if req.Count > 200 {
		httpx.Error(w, http.StatusBadRequest, "too_many", "单次最多生成 200 个兑换码")
		return
	}
	batchID := strings.TrimSpace(req.BatchID)
	if batchID == "" {
		suffix, err := randomCode(4)
		if err != nil {
			s.writeErr(w, err)
			return
		}
		batchID = "B" + time.Now().In(store.Shanghai()).Format("20060102") + "-" + suffix
	}
	created := make([]string, 0, req.Count)
	for i := 0; i < req.Count; i++ {
		for attempt := 0; attempt < 20; attempt++ {
			code, err := randomCode(12)
			if err != nil {
				s.writeErr(w, err)
				return
			}
			res, err := s.db.Exec(`INSERT OR IGNORE INTO codes (code, days, batch_id, created_at) VALUES (?, ?, ?, ?)`,
				code, req.Days, batchID, store.NowUTC())
			if err != nil {
				s.writeErr(w, err)
				return
			}
			if n, _ := res.RowsAffected(); n == 1 {
				created = append(created, code)
				break
			}
		}
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{
		"batch_id": batchID,
		"codes":    created,
		"count":    len(created),
	})
}

func (s *Server) handleAdminCodes(w http.ResponseWriter, r *http.Request) {
	limit := queryInt(r, "limit", 100, 500)
	offset := queryInt(r, "offset", 0, 0)
	rows, err := s.db.Query(`SELECT code, days, COALESCE(batch_id,''), COALESCE(expires_at,''), status,
		COALESCE(used_by,0), COALESCE(used_at,''), created_at FROM codes ORDER BY created_at DESC LIMIT ? OFFSET ?`,
		limit, offset)
	if err != nil {
		s.writeErr(w, err)
		return
	}
	defer rows.Close()
	out := make([]map[string]any, 0)
	for rows.Next() {
		var code, batch, expires, status, usedAt, createdAt string
		var days, usedBy int64
		if err := rows.Scan(&code, &days, &batch, &expires, &status, &usedBy, &usedAt, &createdAt); err != nil {
			s.writeErr(w, err)
			return
		}
		out = append(out, map[string]any{
			"code":       code,
			"days":       days,
			"batch_id":   batch,
			"expires_at": expires,
			"status":     status,
			"used_by":    usedBy,
			"used_at":    usedAt,
			"created_at": createdAt,
		})
	}
	if err := rows.Err(); err != nil {
		s.writeErr(w, err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"codes": out, "limit": limit, "offset": offset})
}
