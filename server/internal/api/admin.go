package api

import (
	"bytes"
	"crypto/rand"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math/big"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/speakup/server/internal/httpx"
	"github.com/speakup/server/internal/store"
)

// maxReorderIDs 题库/类目拖拽排序单次可提交的条目上限。
// 后台置顶会把当前板块全部题目的 id 一次性提交给 reorder 接口；
// 求职面试板块已超 600 题，旧的 500 上限会导致置顶失败。统一放宽到 5000，
// 覆盖所有带排序按钮的板块（六场景 + 复述总结 + 各板块小类目）。
const maxReorderIDs = 5000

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
					WHEN l.reason='refund' AND EXISTS (
						SELECT 1 FROM quota_ledger c
						WHERE c.round_id=l.round_id AND c.bucket=l.bucket
						  AND c.reason='charge' AND c.local_date=?
					) THEN -1
					ELSE 0 END)
				FROM quota_ledger l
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
		// 【轮4 P2】LIKE 元字符转义：q 含 %/_/\ 时会意外全表匹配（"%" 等价无条件）。
		// ESCAPE '\' 字面化；CAST(id AS TEXT)=? 精确匹配用原串不转义。
		esc := strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`).Replace(q)
		like := "%" + esc + "%"
		rows, err = s.db.Query(base+` WHERE COALESCE(nickname,'') LIKE ? ESCAPE '\' OR COALESCE(device_id,'') LIKE ? ESCAPE '\'
			OR COALESCE(openid,'') LIKE ? ESCAPE '\' OR CAST(id AS TEXT)=?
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
		// v14：带出小类目名与标签颜色（note），页内表单/编辑弹窗可回填彩色标签
		query = `SELECT t.id, t.title, t.body, COALESCE(t.tags,'') AS tags, COALESCE(t.hint,'') AS hint, COALESCE(t.ref_answer,'') AS ref_answer,
			COALESCE(t.category_id,0) AS category_id, COALESCE(c.name,'') AS category, COALESCE(t.note,'') AS note,
			COALESCE(t.enabled,1) AS enabled, COALESCE(t.sort,0) AS sort,
			COALESCE(t.draft_json,'') AS draft_json, t.created_at
			FROM topics t LEFT JOIN categories c ON c.id = t.category_id ORDER BY t.sort, t.id`
	case "stories":
		query = `SELECT s.id, s.title, COALESCE(s.level,'入门') AS level, COALESCE(s.read_seconds,120) AS read_seconds, s.content,
			COALESCE(s.questions,'[]') AS questions, COALESCE(s.ref_answer,'') AS ref_answer, COALESCE(s.category_id,0) AS category_id,
			COALESCE(c.name,'') AS category, COALESCE(s.emoji,'') AS emoji,
			COALESCE(s.enabled,1) AS enabled, COALESCE(s.sort,0) AS sort, COALESCE(s.draft_json,'') AS draft_json, s.created_at
			FROM stories s LEFT JOIN categories c ON c.id = s.category_id ORDER BY s.sort, s.id`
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
		"questions": "questions", "ref_answer": "ref_answer", "emoji": "emoji",
		"category_id": "category_id", "enabled": "enabled", "sort": "sort",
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
		"parent_id": "parent_id", "enabled": "enabled", "sort": "sort", "board": "board",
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
	// scenes 一张表承载六板块：求职面试板块用独立小类目库 scene_job，同样视为本板块类目
	if err := s.db.QueryRow(`SELECT module FROM categories WHERE id=?`, catID).Scan(&cm); err != nil ||
		(cm != module && !(table == "scenes" && cm == "scene_job")) {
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
	// 2026-12-16 阅读页小图标：stories 的 emoji 归一——池内值原样收，空/非法/新建缺省一律随机；
	// PUT 未携带 emoji 时保持原值不动（列表开关等局部更新不重摇图标）。
	if table == "stories" {
		if v, present := m["emoji"]; present || r.Method == http.MethodPost {
			// 审查轮1 P1-1：池外非空值/非法类型 400 bad_emoji（原静默重摇吞掉管理员指定值）
			e, eErr := store.NormalizeStoryEmoji(v)
			if eErr != nil {
				httpx.Error(w, http.StatusBadRequest, "bad_emoji", eErr.Error())
				return
			}
			m["emoji"] = e
		}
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
		if table == "categories" {
			var cm, cb string
			_ = s.db.QueryRow(`SELECT module, COALESCE(board,'') FROM categories WHERE id=?`, id).Scan(&cm, &cb)
			// board 归属校验：body 或 query 带了 board 时必须匹配类目当前归属，防跨板块改名/改属性
			reqBoard := ""
			if v, ok := mapString(m, "board"); ok {
				reqBoard = strings.TrimSpace(v)
			}
			if reqBoard == "" {
				if b := strings.TrimSpace(r.URL.Query().Get("board")); b != "" {
					reqBoard = b
				}
			}
			if reqBoard != "" && reqBoard != cb {
				httpx.Error(w, http.StatusForbidden, "board_mismatch", "小类目不属于当前板块")
				return
			}
			// 改名不能与同库同板块下另一类目重名（唯一键 module,board,name 的友好校验）
			if nv, ok := mapString(m, "name"); ok && strings.TrimSpace(nv) != "" {
				var dup int64
				_ = s.db.QueryRow(`SELECT id FROM categories WHERE module=? AND COALESCE(board,'')=? AND name=? AND id<>?`,
					cm, cb, strings.TrimSpace(nv), id).Scan(&dup)
				if dup > 0 {
					httpx.Error(w, http.StatusConflict, "duplicate_name", "本板块已有同名小类目")
					return
				}
			}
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
		case "topic", "scene", "story", "scene_job":
		default:
			httpx.Error(w, http.StatusBadRequest, "invalid_module", "module 必须是 topic/story/scene/scene_job")
			return
		}
		// board（可选）：scene_job 小类目按板块隔离，查重与限额都限定在同一 board 内
		board, _ := mapString(m, "board")
		board = strings.TrimSpace(board)
		if name, _ := mapString(m, "name"); name == "" {
			httpx.Error(w, http.StatusBadRequest, "missing_name", "name 必填")
			return
		}
		// 同名小类目：已停用的直接启用（返回原 id），启用中的返回 409，避免唯一索引报 500
		if name, _ := mapString(m, "name"); strings.TrimSpace(name) != "" {
			name = strings.TrimSpace(name)
			var existID int64
			var existEnabled int
			err := s.db.QueryRow(`SELECT id, COALESCE(enabled,1) FROM categories WHERE module=? AND name=? AND COALESCE(board,'')=?`, mod, name, board).
				Scan(&existID, &existEnabled)
			if err == nil {
				if existEnabled == 1 {
					httpx.WriteJSON(w, http.StatusConflict, map[string]any{
						"error": map[string]any{"code": "duplicate_name", "message": "同名小类目已存在"}, "id": existID,
					})
					return
				}
				if _, uerr := s.db.Exec(`UPDATE categories SET enabled=1 WHERE id=?`, existID); uerr != nil {
					s.writeErr(w, uerr)
					return
				}
				httpx.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "id": existID, "reused": true})
				return
			}
		}
		var n int
		// 只统计启用中的小类目：删掉（停用）的小类目不再占名额，删了就能加新的
		if err := s.db.QueryRow(`SELECT COUNT(1) FROM categories WHERE module=? AND COALESCE(board,'')=? AND COALESCE(enabled,1)=1`, mod, board).Scan(&n); err == nil && n >= 10 {
			httpx.Error(w, http.StatusConflict, "category_limit", "每个板块最多 10 个启用中的小类目，可先删除不用的再加（PRD v2 §3）")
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
	// 上架题目（enabled!=0）到某小类目时，若该类目停用则自动启用，避免「有新题却隐藏」。
	if catID, ok := mapInt(m, "category_id"); ok && catID > 0 {
		enabled := 1
		if v, ok := mapInt(m, "enabled"); ok {
			enabled = v
		}
		if enabled != 0 {
			if mod := categoryModuleOf(table); mod != "" {
				if table == "scenes" {
					mod = "scene_job" // 场景板块的小类目库是 scene_job，而非 scene（scene 是板块大类）
				}
				s.activateCategoryOnWrite(mod, int64(catID))
			}
		}
	}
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
	// 复述总结：记下这道题所属的小类目，删完题目后如果该类目已无启用题，连同停用。
	storyCat := int64(0)
	if table == "stories" {
		_ = s.db.QueryRow(`SELECT COALESCE(category_id,0) FROM stories WHERE id=?`, id).Scan(&storyCat)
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
	if table == "stories" && storyCat > 0 {
		var left int
		if err := s.db.QueryRow(`SELECT COUNT(1) FROM stories WHERE category_id=? AND COALESCE(enabled,1)=1`,
			storyCat).Scan(&left); err == nil && left == 0 {
			_, _ = s.db.Exec(`UPDATE categories SET enabled=0 WHERE id=? AND module='story'`, storyCat)
		}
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

// handleAdminPurge 后台物理删除：与 handleAdminDelete（软下架 enabled=0）不同，这里真正 DELETE FROM。
// 仅允许删除【已下架】(enabled=0) 的题目，避免误删在架内容；同时清理今日推荐池里对该题的软引用，
// 保证「首页今日推荐/换一道题」不会抽到已不存在的 ref_id。
var purgeTables = map[string]string{
	"topics":  "topic",
	"stories": "story",
	"scenes":  "scene",
}

func (s *Server) handleAdminPurge(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodDelete {
		httpx.Error(w, http.StatusMethodNotAllowed, "method_not_allowed", "不支持的方法")
		return
	}
	table := r.PathValue("table")
	id, ok := pathID(r, "id")
	if !ok {
		httpx.Error(w, http.StatusBadRequest, "bad_id", "无效的 id")
		return
	}
	// 今日推荐池条目：池本身只是 module+ref_id 配置（无 enabled 列），
	// 删除即物理移出题池；C 端首页不再抽到它。底层题目本体不受影响。
	if table == "daily-pool" {
		res, err := s.db.Exec(`DELETE FROM daily_pool WHERE id=?`, id)
		if err != nil {
			s.writeErr(w, err)
			return
		}
		if n, _ := res.RowsAffected(); n != 1 {
			httpx.Error(w, http.StatusNotFound, "not_found", "记录不存在")
			return
		}
		httpx.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "id": id, "purged": true})
		return
	}
	module, ok := purgeTables[table]
	if !ok {
		httpx.Error(w, http.StatusNotFound, "not_found", "不支持物理删除的类型")
		return
	}
	// 安全护栏：只允许物理删除已下架题目；在架题目必须先下架。
	var enabled int
	if err := s.db.QueryRow(`SELECT COALESCE(enabled,1) FROM `+table+` WHERE id=?`, id).Scan(&enabled); err != nil {
		httpx.Error(w, http.StatusNotFound, "not_found", "记录不存在")
		return
	}
	if enabled != 0 {
		httpx.Error(w, http.StatusConflict, "still_enabled", "题目仍在上架，请先下架再删除")
		return
	}
	// 复述总结：记下所属小类目，删完题目后若无启用题，连同停用（与软下架逻辑一致）。
	storyCat := int64(0)
	if table == "stories" {
		_ = s.db.QueryRow(`SELECT COALESCE(category_id,0) FROM stories WHERE id=?`, id).Scan(&storyCat)
	}
	res, err := s.db.Exec(`DELETE FROM `+table+` WHERE id=?`, id)
	if err != nil {
		s.writeErr(w, err)
		return
	}
	if n, _ := res.RowsAffected(); n != 1 {
		httpx.Error(w, http.StatusNotFound, "not_found", "记录不存在")
		return
	}
	// 清理今日推荐池里的软引用（池是 module+ref_id，无外键），避免残留失效条目。
	_, _ = s.db.Exec(`DELETE FROM daily_pool WHERE module=? AND ref_id=?`, module, id)
	if table == "stories" && storyCat > 0 {
		var left int
		if err := s.db.QueryRow(`SELECT COUNT(1) FROM stories WHERE category_id=? AND COALESCE(enabled,1)=1`,
			storyCat).Scan(&left); err == nil && left == 0 {
			_, _ = s.db.Exec(`UPDATE categories SET enabled=0 WHERE id=? AND module='story'`, storyCat)
		}
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "id": id, "purged": true})
}

// handleAdminDailyPool 批4：今日推荐专属题池管理（PRD §9：题池由管理员管理；抽取/换题只在本池内）。
// GET 列表（带内容标题回显）；POST {module, ref_id} 入池（内容必须存在且已上架）；DELETE /{id} 出池。
// handleDailyPoolPublish 今日推荐内嵌「新增题目」一键上架：
// 建一条不挂小类目的 topic（enabled=1）并加入专属题池，一步完成。
// 专属题池由 pickView 按 enabled 判定，不走三库分类浏览，故无需 category_id；
// 此接口绕开通用建题的 rejectUncategorized 校验，但仅用于今日推荐入口，不影响三库规则。
func (s *Server) handleDailyPoolPublish(w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodPut {
		s.updateDailyPoolTopic(w, r)
		return
	}
	if r.Method != http.MethodPost {
		httpx.Error(w, http.StatusMethodNotAllowed, "method_not_allowed", "不支持的方法")
		return
	}
	m, ok := decodeMap(w, r)
	if !ok {
		return
	}
	title, _ := mapString(m, "title")
	title = strings.TrimSpace(title)
	if title == "" {
		httpx.Error(w, http.StatusBadRequest, "bad_title", "题目标题不能为空")
		return
	}
	body, _ := mapString(m, "body")
	if strings.TrimSpace(body) == "" {
		body = title
	}
	tags, _ := mapString(m, "tags")
	hint, _ := mapString(m, "hint")
	refAnswer, _ := mapString(m, "ref_answer")
	tagColors, _ := mapString(m, "tag_colors") // 标签颜色 JSON，存池项 note

	// 建题：category_id 保持默认 0，enabled=1（专属题池按 enabled 取用）
	res, err := s.db.Exec(`INSERT INTO topics (title, body, tags, hint, ref_answer, enabled, sort, category_id, created_at)
		VALUES (?, ?, ?, ?, ?, 1, 0, 0, ?)`,
		title, body, tags, hint, refAnswer, store.NowUTC())
	if err != nil {
		s.writeErr(w, err)
		return
	}
	topicID, err := res.LastInsertId()
	if err != nil {
		s.writeErr(w, err)
		return
	}
	if _, err := s.db.Exec(`INSERT INTO daily_pool (module, ref_id, note, created_at) VALUES ('topic', ?, ?, ?)`,
		topicID, tagColors, store.NowUTC()); err != nil {
		s.writeErr(w, err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "id": topicID})
}

// handleDailyPoolBatchPublish 批量上架：接收 items:[{title,hint,tags,tag_colors,...}]，
// 逐条建无小类目 topic + 入池。hint 为今日推荐方向提示（最多 4 行，选填）。
// 单条失败不阻断其它，返回成功数与失败明细。
func (s *Server) handleDailyPoolBatchPublish(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		httpx.Error(w, http.StatusMethodNotAllowed, "method_not_allowed", "不支持的方法")
		return
	}
	m, ok := decodeMap(w, r)
	if !ok {
		return
	}
	raw, exists := m["items"]
	if !exists {
		httpx.Error(w, http.StatusBadRequest, "bad_items", "缺少 items")
		return
	}
	arr, ok := raw.([]any)
	if !ok || len(arr) == 0 {
		httpx.Error(w, http.StatusBadRequest, "bad_items", "items 必须是非空数组")
		return
	}
	if len(arr) > 500 {
		httpx.Error(w, http.StatusBadRequest, "too_many", "单次最多 500 条")
		return
	}

	created := 0
	failed := []map[string]any{}
	tx, err := s.db.Begin()
	if err != nil {
		s.writeErr(w, err)
		return
	}
	for idx, v := range arr {
		item, ok := v.(map[string]any)
		if !ok {
			failed = append(failed, map[string]any{"row": idx + 1, "reason": "格式错误"})
			continue
		}
		title, _ := asString(item["title"])
		title = strings.TrimSpace(title)
		if title == "" {
			failed = append(failed, map[string]any{"row": idx + 1, "reason": "标题为空"})
			continue
		}
		body, _ := asString(item["body"])
		if strings.TrimSpace(body) == "" {
			body = title
		}
		tags, _ := asString(item["tags"])
		tagColors, _ := asString(item["tag_colors"])
		hint, _ := asString(item["hint"])
		// 今日推荐方向提示最多 4 行（与手动表单/随机话题一致），超出截断
		if hs := strings.Split(strings.ReplaceAll(hint, "\r\n", "\n"), "\n"); len(hs) > 4 {
			hint = strings.Join(hs[:4], "\n")
		}
		res, err := tx.Exec(`INSERT INTO topics (title, body, tags, hint, ref_answer, enabled, sort, category_id, created_at)
			VALUES (?, ?, ?, ?, ?, 1, 0, 0, ?)`, title, body, tags, hint, "", store.NowUTC())
		if err != nil {
			failed = append(failed, map[string]any{"row": idx + 1, "reason": "建题失败"})
			continue
		}
		topicID, err := res.LastInsertId()
		if err != nil {
			failed = append(failed, map[string]any{"row": idx + 1, "reason": "取 ID 失败"})
			continue
		}
		if _, err := tx.Exec(`INSERT INTO daily_pool (module, ref_id, note, created_at) VALUES ('topic', ?, ?, ?)`,
			topicID, tagColors, store.NowUTC()); err != nil {
			failed = append(failed, map[string]any{"row": idx + 1, "reason": "入池失败"})
			continue
		}
		created++
	}
	if err := tx.Commit(); err != nil {
		s.writeErr(w, err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{
		"ok": true, "created": created, "total": len(arr), "failed": failed,
	})
}

// ============ 复述总结 · 内嵌新增/批量上架 ============
// 与今日推荐共用交互，但不使用题目标签；内容字段为正文 + 最多3个引导讲述关键点。
// 新故事 category_id=0、enabled=1，C 端 handleStories 只按 enabled 过滤，故学员端可见。

// storyStringArray 把正文/引导讲述关键点统一转成 JSON 字符串数组。
// 兼容前端传数组、JSON 字符串、普通多行文本；questions 最多保留 max 项（max<=0 表示不限）。
func storyStringArray(v any, max int) string {
	items := make([]string, 0)
	add := func(s string) {
		s = strings.TrimSpace(s)
		if s != "" {
			items = append(items, s)
		}
	}
	switch t := v.(type) {
	case nil:
	case string:
		s := strings.TrimSpace(t)
		if strings.HasPrefix(s, "[") {
			var arr []any
			if json.Unmarshal([]byte(s), &arr) == nil {
				for _, x := range arr {
					if str, ok := asString(x); ok {
						add(str)
					}
				}
			}
		} else {
			for _, line := range strings.Split(s, "\n") {
				add(strings.TrimRight(line, "\r"))
			}
		}
	case []any:
		for _, x := range t {
			if str, ok := asString(x); ok {
				add(str)
			}
		}
	default:
		if str, ok := asString(v); ok {
			add(str)
		}
	}
	if max > 0 && len(items) > max {
		items = items[:max]
	}
	b, _ := json.Marshal(items)
	return string(b)
}

func storyLevel(m map[string]any) string {
	level, _ := mapString(m, "level")
	switch level {
	case "入门", "进阶", "高级":
		return level
	default:
		return "入门"
	}
}

func storyReadSeconds(m map[string]any) int {
	sec, ok := mapInt(m, "read_seconds")
	if !ok || sec <= 0 {
		return 120
	}
	if sec > 3600 {
		return 3600
	}
	return sec
}

// storyCategoryFrom 解析复述总结的小类目：category_id 优先，其次 category / category_name 名称（只匹配 story 库已有类目）。
// 返回 (id, "") 可用；返回 (0, "") 表示请求没带；返回 (0, msg) 表示不合法。
func (s *Server) storyCategoryFrom(m map[string]any) (int64, string) {
	if v, ok := mapInt(m, "category_id"); ok && v > 0 {
		var mod string
		if err := s.db.QueryRow(`SELECT module FROM categories WHERE id=?`, v).Scan(&mod); err != nil || mod != "story" {
			return 0, "小类目不存在或不属于复述总结"
		}
		return int64(v), ""
	}
	name, _ := mapString(m, "category")
	if strings.TrimSpace(name) == "" {
		name, _ = mapString(m, "category_name")
	}
	name = strings.TrimSpace(name)
	if name == "" {
		return 0, ""
	}
	var id int64
	if err := s.db.QueryRow(`SELECT id FROM categories WHERE module='story' AND name=? ORDER BY enabled DESC LIMIT 1`, name).Scan(&id); err != nil {
		return 0, "小类目「" + name + "」不存在"
	}
	return id, ""
}

// handleStoryQuickPublish POST 新建故事；PUT 编辑故事（按 id / story_id）。
// 复述总结上架必须选小类目（PRD §9），未归类不能上架。
func (s *Server) handleStoryQuickPublish(w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodPut {
		s.updateStoryQuick(w, r)
		return
	}
	if r.Method != http.MethodPost {
		httpx.Error(w, http.StatusMethodNotAllowed, "method_not_allowed", "不支持的方法")
		return
	}
	m, ok := decodeMap(w, r)
	if !ok {
		return
	}
	title, _ := mapString(m, "title")
	title = strings.TrimSpace(title)
	if title == "" {
		httpx.Error(w, http.StatusBadRequest, "bad_title", "题目标题不能为空")
		return
	}
	content := storyStringArray(m["content"], 0)
	if content == "[]" {
		httpx.Error(w, http.StatusBadRequest, "bad_content", "正文不能为空")
		return
	}
	catID, catErr := s.storyCategoryFrom(m)
	if catErr != "" {
		httpx.Error(w, http.StatusBadRequest, "bad_category", catErr)
		return
	}
	if catID <= 0 {
		httpx.Error(w, http.StatusBadRequest, "uncategorized", "请先选择小类目再上架（未归类不能上架）")
		return
	}
	questions := storyStringArray(m["questions"], 3)
	refAnswer, _ := mapString(m, "ref_answer")
	// 2026-12-16 阅读页小图标：缺省随机；池外非空值 400 bad_emoji（审查轮1 P1-1）
	emoji, eErr := store.NormalizeStoryEmoji(m["emoji"])
	if eErr != nil {
		httpx.Error(w, http.StatusBadRequest, "bad_emoji", eErr.Error())
		return
	}
	res, err := s.db.Exec(`INSERT INTO stories
		(title, level, read_seconds, content, questions, ref_answer, emoji, enabled, sort, category_id, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, 1, 0, ?, ?)`,
		title, storyLevel(m), storyReadSeconds(m), content, questions, refAnswer, emoji, catID, store.NowUTC())
	if err != nil {
		s.writeErr(w, err)
		return
	}
	id, _ := res.LastInsertId()
	s.activateCategoryOnWrite("story", catID)
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "id": id, "category_id": catID})
}

func (s *Server) updateStoryQuick(w http.ResponseWriter, r *http.Request) {
	m, ok := decodeMap(w, r)
	if !ok {
		return
	}
	id, okID := mapInt(m, "id")
	if !okID || id <= 0 {
		id, okID = mapInt(m, "story_id")
	}
	if !okID || id <= 0 {
		httpx.Error(w, http.StatusBadRequest, "bad_id", "故事 id 无效")
		return
	}
	title, _ := mapString(m, "title")
	title = strings.TrimSpace(title)
	if title == "" {
		httpx.Error(w, http.StatusBadRequest, "bad_title", "题目标题不能为空")
		return
	}
	content := storyStringArray(m["content"], 0)
	if content == "[]" {
		httpx.Error(w, http.StatusBadRequest, "bad_content", "正文不能为空")
		return
	}
	questions := storyStringArray(m["questions"], 3)
	refAnswer, _ := mapString(m, "ref_answer")
	curCat := int64(0)
	_ = s.db.QueryRow(`SELECT COALESCE(category_id,0) FROM stories WHERE id=?`, id).Scan(&curCat)
	catID, catErr := s.storyCategoryFrom(m)
	if catErr != "" {
		httpx.Error(w, http.StatusBadRequest, "bad_category", catErr)
		return
	}
	if catID <= 0 {
		catID = curCat
	}
	if catID <= 0 {
		httpx.Error(w, http.StatusBadRequest, "uncategorized", "请先选择小类目再上架（未归类不能上架）")
		return
	}
	// 2026-12-16 阅读页小图标：payload 带 emoji 才改（池内收，空/非法随机），不带保持原值
	setEmoji := ""
	args := []any{title, storyLevel(m), storyReadSeconds(m), content, questions, refAnswer}
	if v, present := m["emoji"]; present {
		// 审查轮1 P1-1：池外非空值/非法类型 400，不再静默重摇
		e, eErr := store.NormalizeStoryEmoji(v)
		if eErr != nil {
			httpx.Error(w, http.StatusBadRequest, "bad_emoji", eErr.Error())
			return
		}
		setEmoji = ", emoji=?"
		args = append(args, e)
	}
	args = append(args, catID, id)
	res, err := s.db.Exec(`UPDATE stories SET title=?, level=?, read_seconds=?, content=?, questions=?, ref_answer=?`+setEmoji+`, category_id=? WHERE id=?`,
		args...)
	if err != nil {
		s.writeErr(w, err)
		return
	}
	if n, _ := res.RowsAffected(); n != 1 {
		httpx.Error(w, http.StatusNotFound, "not_found", "故事不存在")
		return
	}
	s.activateCategoryOnWrite("story", catID)
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "id": id})
}

// batchStoryCategory 批量上架解析小类目：支持 category_id / category / category_name；
// 名称未收录时自动创建（story 库上限 10 个）。返回 (0, "原因") 表示该行不合法。
func (s *Server) batchStoryCategory(tx *sql.Tx, item map[string]any) (int64, string) {
	if v, ok := mapInt(item, "category_id"); ok && v > 0 {
		var mod string
		if err := tx.QueryRow(`SELECT module FROM categories WHERE id=?`, v).Scan(&mod); err != nil || mod != "story" {
			return 0, "小类目不存在"
		}
		return int64(v), ""
	}
	name, _ := asString(item["category"])
	if strings.TrimSpace(name) == "" {
		name, _ = asString(item["category_name"])
	}
	name = strings.TrimSpace(name)
	if name == "" {
		return 0, "未选择小类目"
	}
	var id int64
	if err := tx.QueryRow(`SELECT id FROM categories WHERE module='story' AND name=? ORDER BY enabled DESC LIMIT 1`, name).Scan(&id); err == nil {
		return id, ""
	}
	var n int
	_ = tx.QueryRow(`SELECT COUNT(1) FROM categories WHERE module='story'`).Scan(&n)
	if n >= 10 {
		return 0, "小类目已达上限 10 个"
	}
	res, ierr := tx.Exec(`INSERT INTO categories (module, name, emoji, description, sort, enabled, created_at)
		VALUES ('story', ?, '', '', ?, 1, ?)`, name, n+1, store.NowUTC())
	if ierr != nil {
		return 0, "小类目创建失败"
	}
	id, _ = res.LastInsertId()
	return id, ""
}

// handleStoryBatchPublish 接收 items:[{title,content,questions,category}]，事务批量上架故事。
// 每行必须带小类目：category_id 或 category 名称（名称未收录时自动建类目）。
func (s *Server) handleStoryBatchPublish(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		httpx.Error(w, http.StatusMethodNotAllowed, "method_not_allowed", "不支持的方法")
		return
	}
	m, ok := decodeMap(w, r)
	if !ok {
		return
	}
	raw, exists := m["items"]
	if !exists {
		httpx.Error(w, http.StatusBadRequest, "bad_items", "缺少 items")
		return
	}
	arr, ok := raw.([]any)
	if !ok || len(arr) == 0 {
		httpx.Error(w, http.StatusBadRequest, "bad_items", "items 必须是非空数组")
		return
	}
	if len(arr) > 500 {
		httpx.Error(w, http.StatusBadRequest, "too_many", "单次最多 500 条")
		return
	}
	created := 0
	failed := []map[string]any{}
	tx, err := s.db.Begin()
	if err != nil {
		s.writeErr(w, err)
		return
	}
	for idx, v := range arr {
		item, ok := v.(map[string]any)
		if !ok {
			failed = append(failed, map[string]any{"row": idx + 1, "reason": "格式错误"})
			continue
		}
		title, _ := asString(item["title"])
		title = strings.TrimSpace(title)
		if title == "" {
			failed = append(failed, map[string]any{"row": idx + 1, "reason": "标题为空"})
			continue
		}
		content := storyStringArray(item["content"], 0)
		if content == "[]" {
			failed = append(failed, map[string]any{"row": idx + 1, "reason": "正文为空"})
			continue
		}
		questions := storyStringArray(item["questions"], 3)
		refAnswer, _ := asString(item["ref_answer"])
		// 2026-12-16：缺省随机；池外非空值行级拒绝（审查轮1 P1-1）
		emoji, eErr := store.NormalizeStoryEmoji(item["emoji"])
		if eErr != nil {
			failed = append(failed, map[string]any{"row": idx + 1, "reason": "图标值不合法"})
			continue
		}
		catID, catReason := s.batchStoryCategory(tx, item)
		if catReason != "" {
			failed = append(failed, map[string]any{"row": idx + 1, "reason": catReason})
			continue
		}
		if _, err := tx.Exec(`INSERT INTO stories
			(title, level, read_seconds, content, questions, ref_answer, emoji, enabled, sort, category_id, created_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, 1, 0, ?, ?)`,
			title, storyLevel(item), storyReadSeconds(item), content, questions, refAnswer, emoji, catID, store.NowUTC()); err != nil {
			failed = append(failed, map[string]any{"row": idx + 1, "reason": "写入失败"})
			continue
		}
		_, _ = tx.Exec(`UPDATE categories SET enabled=1 WHERE id=? AND module='story'`, catID)
		created++
	}
	if err := tx.Commit(); err != nil {
		s.writeErr(w, err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{
		"ok": true, "created": created, "total": len(arr), "failed": failed,
	})
}

// asString 宽松地把 interface{} 转字符串（批量接口用）。
func asString(v any) (string, bool) {
	switch t := v.(type) {
	case string:
		return t, true
	case nil:
		return "", false
	default:
		b, _ := json.Marshal(t)
		return string(b), true
	}
}

// updateDailyPoolTopic 编辑已入池的今日推荐题目：改标题/标签/颜色，不碰小类目与 enabled。
// pool_id 为 daily_pool 记录 id；据此找 ref_id 定位题目。颜色以 JSON 存池项 note。
func (s *Server) updateDailyPoolTopic(w http.ResponseWriter, r *http.Request) {
	m, ok := decodeMap(w, r)
	if !ok {
		return
	}
	poolID, ok := mapInt(m, "pool_id")
	if !ok || poolID <= 0 {
		httpx.Error(w, http.StatusBadRequest, "bad_pool_id", "pool_id 无效")
		return
	}
	var module string
	var refID int64
	if err := s.db.QueryRow(`SELECT module, ref_id FROM daily_pool WHERE id=?`, poolID).
		Scan(&module, &refID); err != nil {
		httpx.Error(w, http.StatusNotFound, "not_found", "题池记录不存在")
		return
	}
	title, _ := mapString(m, "title")
	title = strings.TrimSpace(title)
	if title == "" {
		httpx.Error(w, http.StatusBadRequest, "bad_title", "题目标题不能为空")
		return
	}
	body, _ := mapString(m, "body")
	if strings.TrimSpace(body) == "" {
		body = title
	}
	tags, _ := mapString(m, "tags")
	tagColors, _ := mapString(m, "tag_colors") // JSON 数组字符串，原样存 note

	// 目前仅支持编辑话题类（今日推荐内嵌表单建的都是 topic）；其它类型按 ref 更新 title/tags
	table := map[string]string{"topic": "topics", "scene": "scenes", "story": "stories"}[module]
	if table == "" {
		httpx.Error(w, http.StatusBadRequest, "bad_module", "不支持的题目类型")
		return
	}
	if module == "topic" {
		// 今日推荐新增 4 个方向提示（2026-12-17）：hint 写回 topics.hint；未提交则保持原值
		hint, hasHint := mapString(m, "hint")
		if !hasHint {
			// P2-1（轮前审查）：回读现值出错要报错返回，不能静默丢错后把空 hint 写库
			if err := s.db.QueryRow(`SELECT COALESCE(hint,'') FROM topics WHERE id=?`, refID).Scan(&hint); err != nil {
				s.writeErr(w, err)
				return
			}
		}
		if _, err := s.db.Exec(`UPDATE topics SET title=?, body=?, tags=?, hint=? WHERE id=?`,
			title, body, tags, hint, refID); err != nil {
			s.writeErr(w, err)
			return
		}
	} else if _, err := s.db.Exec(`UPDATE `+table+` SET title=?, body=?, tags=? WHERE id=?`,
		title, body, tags, refID); err != nil {
		s.writeErr(w, err)
		return
	}
	if _, err := s.db.Exec(`UPDATE daily_pool SET note=? WHERE id=?`, tagColors, poolID); err != nil {
		s.writeErr(w, err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "id": poolID})
}

func (s *Server) handleAdminDailyPool(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		items, err := s.adminListQuery(`SELECT p.id, p.module, p.ref_id, COALESCE(p.note,'') AS note, p.created_at,
			COALESCE(tp.title, sp.title, stp.title, '') AS title,
			COALESCE(tp.tags,'') AS tags,
			COALESCE(tp.hint,'') AS hint,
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
			case "topic", "scene", "story", "scene_job":
				// board 参数（可选）：六场景板块小类目按 board 隔离；不传则返回该库全部。
				q := `SELECT id, module, name, COALESCE(emoji,'') AS emoji, COALESCE(description,'') AS description,
					COALESCE(parent_id,0) AS parent_id, COALESCE(enabled,1) AS enabled, COALESCE(sort,0) AS sort,
					COALESCE(board,'') AS board, created_at FROM categories
					WHERE module=?`
				args := []any{mod}
				if b, ok := r.URL.Query()["board"]; ok {
					q += ` AND COALESCE(board,'')=?`
					args = append(args, strings.TrimSpace(b[0]))
				}
				q += ` ORDER BY parent_id, sort, id`
				items, lerr := s.adminListQuery(q, args...)
				s.adminWriteList(w, "categories", items, lerr)
				return
			default:
				httpx.Error(w, http.StatusBadRequest, "invalid_module", "module 必须是 topic/story/scene/scene_job")
				return
			}
		}
	}
	s.handleAdminContent(w, r, "categories")
}

// activateCategoryOnWrite 题目上架到某小类目时，若该类目处于停用态则自动启用。
// 限定 module 归属，避免 id 误命中其它库的类目。用于根治「停用类目里进了新题却仍隐藏」的问题。
// 仅在实际写入 enabled=1 的题目成功后调用；草稿/下架路径不调用。
func (s *Server) activateCategoryOnWrite(module string, categoryID int64) {
	if categoryID <= 0 {
		return
	}
	_, _ = s.db.Exec(`UPDATE categories SET enabled=1 WHERE id=? AND module=?`, categoryID, module)
}

// handleAdminCategoryDelete PRD §9：删除含题目的小类目之前，必须先将所有题目迁移到其他小类目。
// 「删除」 = 下架（enabled=0）；仍有已上架题目归属时拒绝，返回 409 category_in_use。
func (s *Server) handleAdminCategoryDelete(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(r, "id")
	if !ok {
		httpx.Error(w, http.StatusBadRequest, "bad_id", "无效的 id")
		return
	}
	var module, curBoard string
	if err := s.db.QueryRow(`SELECT module, COALESCE(board,'') FROM categories WHERE id=?`, id).Scan(&module, &curBoard); err != nil {
		httpx.Error(w, http.StatusNotFound, "not_found", "记录不存在")
		return
	}
	// board 归属校验（可选）：传了 board 时必须匹配，防止跨板块删除
	if b, ok := r.URL.Query()["board"]; ok && strings.TrimSpace(b[0]) != curBoard {
		httpx.Error(w, http.StatusForbidden, "board_mismatch", "小类目不属于当前板块")
		return
	}
	inUse := map[string]string{
		"topic": "topics", "scene": "scenes", "story": "stories", "scene_job": "scenes",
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
	// 口径与列表一致：全部条目数（含下架），角标数 = 列表「共 N 条」
	for _, pair := range []struct{ key, sql string }{
		{"topics", `SELECT COUNT(*) FROM topics`},
		{"stories", `SELECT COUNT(*) FROM stories`},
		{"daily_pool", `SELECT COUNT(*) FROM daily_pool`}, // 映射表无 enabled 列
		{"templates", `SELECT COUNT(*) FROM templates`},
	} {
		if err := s.db.QueryRow(pair.sql).Scan(&n); err != nil {
			s.writeErr(w, err)
			return
		}
		out[pair.key] = n
	}
	rows, err := s.db.Query(`SELECT COALESCE(category,''), COUNT(*) FROM scenes GROUP BY COALESCE(category,'')`)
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

// handleAdminCodeDelete 物理删除单个兑换码。
// 已使用的码也允许删除（管理员二次确认后）：删除只移除兑换码记录，不影响已核销用户已有的会员权益。
func (s *Server) handleAdminCodeDelete(w http.ResponseWriter, r *http.Request) {
	code := strings.TrimSpace(r.PathValue("code"))
	if code == "" {
		httpx.Error(w, http.StatusBadRequest, "bad_code", "兑换码不能为空")
		return
	}
	// 【轮3迁移 P2】SELECT+DELETE 包进同一事务：消除「查到存在但删除时已被并发
	// 核销/删除」的窗口；核销审计随快照保留（原裸删已用码致 used_by/used_at 丢失）。
	tx, err := s.db.Begin()
	if err != nil {
		s.writeErr(w, err)
		return
	}
	defer tx.Rollback()
	var days int64
	var batchID, expires, status, usedAt string
	var usedBy int64
	err = tx.QueryRow(`SELECT days, COALESCE(batch_id,''), COALESCE(expires_at,''), status, COALESCE(used_by,0), COALESCE(used_at,'') FROM codes WHERE code=?`, code).
		Scan(&days, &batchID, &expires, &status, &usedBy, &usedAt)
	if errors.Is(err, sql.ErrNoRows) {
		httpx.Error(w, http.StatusNotFound, "code_not_found", "兑换码不存在或已被删除")
		return
	}
	if err != nil {
		s.writeErr(w, err)
		return
	}
	// 快照落盘（写失败即中止删除，与用户物理删除同加固口径）：整行 + 删除时间戳。
	snap, err := json.Marshal(map[string]any{
		"deleted_at": store.NowUTC(),
		"code":       code,
		"days":       days,
		"batch_id":   batchID,
		"expires_at": expires,
		"status":     status,
		"used_by":    usedBy,
		"used_at":    usedAt,
	})
	if err != nil {
		s.writeErr(w, err)
		return
	}
	snapDir := filepath.Join(filepath.Dir(s.audioDir), "deleted-codes")
	if err := os.MkdirAll(snapDir, 0o700); err != nil {
		s.writeErr(w, err)
		return
	}
	// code 来自 URL path（任意串）：文件名只留安全字符，其余压成 _；纳秒时间戳防同秒覆盖
	safe := strings.Map(func(rn rune) rune {
		if (rn >= '0' && rn <= '9') || (rn >= 'a' && rn <= 'z') || (rn >= 'A' && rn <= 'Z') || rn == '-' || rn == '_' {
			return rn
		}
		return '_'
	}, code)
	snapPath := filepath.Join(snapDir, fmt.Sprintf("%s-%s.json", safe, time.Now().UTC().Format("20060102T150405.000000000Z")))
	if err := os.WriteFile(snapPath, snap, 0o600); err != nil {
		s.writeErr(w, err)
		return
	}
	res, err := tx.Exec(`DELETE FROM codes WHERE code=?`, code)
	if err != nil {
		s.writeErr(w, err)
		return
	}
	if n, _ := res.RowsAffected(); n == 0 {
		os.Remove(snapPath) // 并发已删：不留孤儿快照
		httpx.Error(w, http.StatusNotFound, "code_not_found", "兑换码不存在或已被删除")
		return
	}
	if err := tx.Commit(); err != nil {
		os.Remove(snapPath) // 【轮4 P2】commit 失败不留孤儿快照
		s.writeErr(w, err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{
		"ok": true, "code": code, "status": status, "used_by": usedBy, "used_at": usedAt,
	})
}

// ===== 随机话题（topics）页内快捷上架 =====
// 与「今日推荐 / 复述总结」同一套页内表单：标题 + 正文 + 小类目 + 最多 3 个彩色标签。
// 随机话题是内容库本体（不像今日推荐是指针池），因此直接建 topics 记录，上架即可被抽题使用。

// topicCategoryFrom 解析小类目：支持 category_id / category（名称）；module 必须为 topic。
func (s *Server) topicCategoryFrom(m map[string]any) (int64, string) {
	if v, ok := mapInt(m, "category_id"); ok && v > 0 {
		var mod string
		if err := s.db.QueryRow(`SELECT module FROM categories WHERE id=?`, v).Scan(&mod); err != nil || mod != "topic" {
			return 0, "小类目不存在或不属于随机话题"
		}
		return int64(v), ""
	}
	name, _ := mapString(m, "category")
	if strings.TrimSpace(name) == "" {
		name, _ = mapString(m, "category_name")
	}
	name = strings.TrimSpace(name)
	if name == "" {
		return 0, ""
	}
	var id int64
	if err := s.db.QueryRow(`SELECT id FROM categories WHERE module='topic' AND name=? ORDER BY enabled DESC LIMIT 1`, name).Scan(&id); err != nil {
		return 0, "小类目「" + name + "」不存在"
	}
	return id, ""
}

// batchTopicCategory 批量上架解析小类目；名称未收录时自动建类目（topic 库上限 10 个）。
// 随机话题已去掉小类目：未填时返回 (0, "") 表示不归类。
func (s *Server) batchTopicCategory(tx *sql.Tx, item map[string]any) (int64, string) {
	if v, ok := mapInt(item, "category_id"); ok && v > 0 {
		var mod string
		if err := tx.QueryRow(`SELECT module FROM categories WHERE id=?`, v).Scan(&mod); err != nil || mod != "topic" {
			return 0, "小类目不存在"
		}
		return int64(v), ""
	}
	name, _ := asString(item["category"])
	if strings.TrimSpace(name) == "" {
		name, _ = asString(item["category_name"])
	}
	name = strings.TrimSpace(name)
	if name == "" {
		return 0, ""
	}
	var id int64
	if err := tx.QueryRow(`SELECT id FROM categories WHERE module='topic' AND name=? ORDER BY enabled DESC LIMIT 1`, name).Scan(&id); err == nil {
		return id, ""
	}
	var n int
	_ = tx.QueryRow(`SELECT COUNT(1) FROM categories WHERE module='topic'`).Scan(&n)
	if n >= 10 {
		return 0, "小类目已达上限 10 个"
	}
	res, ierr := tx.Exec(`INSERT INTO categories (module, name, emoji, description, sort, enabled, created_at)
		VALUES ('topic', ?, '', '', ?, 1, ?)`, name, n+1, store.NowUTC())
	if ierr != nil {
		return 0, "小类目创建失败"
	}
	id, _ = res.LastInsertId()
	return id, ""
}

// handleTopicQuickPublish POST 新建话题；PUT 编辑话题（按 id / topic_id）。
func (s *Server) handleTopicQuickPublish(w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodPut {
		s.updateTopicQuick(w, r)
		return
	}
	if r.Method != http.MethodPost {
		httpx.Error(w, http.StatusMethodNotAllowed, "method_not_allowed", "不支持的方法")
		return
	}
	m, ok := decodeMap(w, r)
	if !ok {
		return
	}
	title, _ := mapString(m, "title")
	title = strings.TrimSpace(title)
	if title == "" {
		httpx.Error(w, http.StatusBadRequest, "bad_title", "题目标题不能为空")
		return
	}
	// 随机话题已去掉正文与小类目：body 缺省用标题兜底（topics.body 非空），category_id 允许 0。
	body, _ := mapString(m, "body")
	body = strings.TrimSpace(body)
	if body == "" {
		body = title
	}
	catID, catErr := s.topicCategoryFrom(m)
	if catErr != "" {
		httpx.Error(w, http.StatusBadRequest, "bad_category", catErr)
		return
	}
	tags, _ := mapString(m, "tags")
	tagColors, _ := mapString(m, "tag_colors")
	hint, _ := mapString(m, "hint")
	refAnswer, _ := mapString(m, "ref_answer")
	res, err := s.db.Exec(`INSERT INTO topics
		(title, body, tags, hint, ref_answer, enabled, sort, category_id, note, created_at)
		VALUES (?, ?, ?, ?, ?, 1, 0, ?, ?, ?)`,
		title, body, tags, hint, refAnswer, catID, tagColors, store.NowUTC())
	if err != nil {
		s.writeErr(w, err)
		return
	}
	id, _ := res.LastInsertId()
	s.activateCategoryOnWrite("topic", catID)
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "id": id, "category_id": catID})
}

func (s *Server) updateTopicQuick(w http.ResponseWriter, r *http.Request) {
	m, ok := decodeMap(w, r)
	if !ok {
		return
	}
	id, okID := mapInt(m, "id")
	if !okID || id <= 0 {
		id, okID = mapInt(m, "topic_id")
	}
	if !okID || id <= 0 {
		httpx.Error(w, http.StatusBadRequest, "bad_id", "话题 id 无效")
		return
	}
	title, _ := mapString(m, "title")
	title = strings.TrimSpace(title)
	if title == "" {
		httpx.Error(w, http.StatusBadRequest, "bad_title", "题目标题不能为空")
		return
	}
	// 随机话题已去掉正文与小类目：未提交正文时保持原值，未选小类目时保持原值（允许 0）。
	var curBody string
	_ = s.db.QueryRow(`SELECT COALESCE(body,'') FROM topics WHERE id=?`, id).Scan(&curBody)
	body, _ := mapString(m, "body")
	body = strings.TrimSpace(body)
	if body == "" {
		body = curBody
	}
	curCat := int64(0)
	_ = s.db.QueryRow(`SELECT COALESCE(category_id,0) FROM topics WHERE id=?`, id).Scan(&curCat)
	catID, catErr := s.topicCategoryFrom(m)
	if catErr != "" {
		httpx.Error(w, http.StatusBadRequest, "bad_category", catErr)
		return
	}
	if catID <= 0 {
		catID = curCat
	}
	tags, _ := mapString(m, "tags")
	tagColors, _ := mapString(m, "tag_colors")
	// 页内编辑只改标题/正文/小类目/标签：未提交的 hint / ref_answer 保持原值，避免被清空
	var curHint, curRef, curNote, curTags string
	_ = s.db.QueryRow(`SELECT COALESCE(hint,''), COALESCE(ref_answer,''), COALESCE(note,''), COALESCE(tags,'') FROM topics WHERE id=?`, id).
		Scan(&curHint, &curRef, &curNote, &curTags)
	hint, _ := mapString(m, "hint")
	refAnswer, _ := mapString(m, "ref_answer")
	if _, has := m["hint"]; !has {
		hint = curHint
	}
	if _, has := m["ref_answer"]; !has {
		refAnswer = curRef
	}
	if _, has := m["tag_colors"]; !has {
		tagColors = curNote
	}
	if _, has := m["tags"]; !has {
		tags = curTags
	}
	res, err := s.db.Exec(`UPDATE topics SET title=?, body=?, tags=?, hint=?, ref_answer=?, category_id=?, note=? WHERE id=?`,
		title, body, tags, hint, refAnswer, catID, tagColors, id)
	if err != nil {
		s.writeErr(w, err)
		return
	}
	if n, _ := res.RowsAffected(); n != 1 {
		httpx.Error(w, http.StatusNotFound, "not_found", "话题不存在")
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "id": id})
}

// handleTopicBatchPublish 批量上架话题：items:[{title,body,category,category_id,tags,tag_colors}]。
// 单条失败不阻断其它，返回成功数与失败明细（行号从 1 开始）。
func (s *Server) handleTopicBatchPublish(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		httpx.Error(w, http.StatusMethodNotAllowed, "method_not_allowed", "不支持的方法")
		return
	}
	m, ok := decodeMap(w, r)
	if !ok {
		return
	}
	raw, exists := m["items"]
	if !exists {
		httpx.Error(w, http.StatusBadRequest, "bad_items", "缺少 items")
		return
	}
	arr, ok := raw.([]any)
	if !ok || len(arr) == 0 {
		httpx.Error(w, http.StatusBadRequest, "bad_items", "items 必须是非空数组")
		return
	}
	if len(arr) > 500 {
		httpx.Error(w, http.StatusBadRequest, "too_many", "单次最多 500 条")
		return
	}
	created := 0
	failed := []map[string]any{}
	tx, err := s.db.Begin()
	if err != nil {
		s.writeErr(w, err)
		return
	}
	for idx, v := range arr {
		item, ok := v.(map[string]any)
		if !ok {
			failed = append(failed, map[string]any{"row": idx + 1, "reason": "格式错误"})
			continue
		}
		title, _ := asString(item["title"])
		title = strings.TrimSpace(title)
		if title == "" {
			failed = append(failed, map[string]any{"row": idx + 1, "reason": "标题为空"})
			continue
		}
		// 随机话题已去掉正文：缺省用标题兜底，保证 topics.body 非空
		body, _ := asString(item["body"])
		body = strings.TrimSpace(body)
		if body == "" {
			body = title
		}
		catID, catReason := s.batchTopicCategory(tx, item)
		if catReason != "" {
			failed = append(failed, map[string]any{"row": idx + 1, "reason": catReason})
			continue
		}
		tags, _ := asString(item["tags"])
		tagColors, _ := asString(item["tag_colors"])
		hint, _ := asString(item["hint"])
		refAnswer, _ := asString(item["ref_answer"])
		if _, err := tx.Exec(`INSERT INTO topics
			(title, body, tags, hint, ref_answer, enabled, sort, category_id, note, created_at)
			VALUES (?, ?, ?, ?, ?, 1, 0, ?, ?, ?)`,
			title, body, tags, hint, refAnswer, catID, tagColors, store.NowUTC()); err != nil {
			failed = append(failed, map[string]any{"row": idx + 1, "reason": "写入失败"})
			continue
		}
		_, _ = tx.Exec(`UPDATE categories SET enabled=1 WHERE id=? AND module='topic'`, catID)
		created++
	}
	if err := tx.Commit(); err != nil {
		s.writeErr(w, err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{
		"ok": true, "created": created, "total": len(arr), "failed": failed,
	})
}

// ===== 求职面试（scene_job）· 页内快捷上架 =====
// 求职面试板块完整复用「复述总结」的页内表单：标题 + 正文 + 小类目 + 最多 3 个引导讲述关键点。
// 数据仍落在 scenes 表（category='求职面试'，五板块共用一张表），
// 正文存 description，引导讲述关键点存 tips（JSON 字符串数组）；
// 小类目走独立库 module='scene_job'，与其他板块的小类目互不干扰。

// sceneBoardOf 取板块名：body 里 board 优先，缺省固定「求职面试」。
func sceneBoardOf(m map[string]any) string {
	name, _ := mapString(m, "board")
	name = strings.TrimSpace(name)
	if name == "" {
		return "求职面试"
	}
	return name
}

// sceneJobCategoryFrom 解析场景板块小类目：category_id 优先，其次 category 名称（只认 scene_job 库、指定板块）。
// board 为空时兼容旧调用（不按板块过滤）。(id, "") 可用；(0, "") 表示未带；(0, msg) 表示不合法。
func (s *Server) sceneJobCategoryFrom(m map[string]any, board string) (int64, string) {
	board = strings.TrimSpace(board)
	if v, ok := mapInt(m, "category_id"); ok && v > 0 {
		var mod, catBoard string
		if err := s.db.QueryRow(`SELECT module, COALESCE(board,'') FROM categories WHERE id=?`, v).Scan(&mod, &catBoard); err != nil || mod != "scene_job" {
			return 0, "小类目不存在或不属于场景板块"
		}
		if board != "" && catBoard != board {
			return 0, "小类目不属于当前板块"
		}
		return int64(v), ""
	}
	name, _ := mapString(m, "category")
	if strings.TrimSpace(name) == "" {
		name, _ = mapString(m, "category_name")
	}
	name = strings.TrimSpace(name)
	if name == "" {
		return 0, ""
	}
	var id int64
	var err error
	if board != "" {
		err = s.db.QueryRow(`SELECT id FROM categories WHERE module='scene_job' AND name=? AND COALESCE(board,'')=? ORDER BY enabled DESC LIMIT 1`, name, board).Scan(&id)
	} else {
		err = s.db.QueryRow(`SELECT id FROM categories WHERE module='scene_job' AND name=? ORDER BY enabled DESC LIMIT 1`, name).Scan(&id)
	}
	if err != nil {
		return 0, "小类目「" + name + "」不存在"
	}
	return id, ""
}

// batchSceneJobCategory 批量上架用：名称未收录时自动建类目（每板块上限 10 个启用）。
func (s *Server) batchSceneJobCategory(tx *sql.Tx, item map[string]any, board string) (int64, string) {
	board = strings.TrimSpace(board)
	if v, ok := mapInt(item, "category_id"); ok && v > 0 {
		var mod, catBoard string
		if err := tx.QueryRow(`SELECT module, COALESCE(board,'') FROM categories WHERE id=?`, v).Scan(&mod, &catBoard); err != nil || mod != "scene_job" {
			return 0, "小类目不存在"
		}
		if board != "" && catBoard != board {
			return 0, "小类目不属于当前板块"
		}
		return int64(v), ""
	}
	name, _ := asString(item["category"])
	if strings.TrimSpace(name) == "" {
		name, _ = asString(item["category_name"])
	}
	name = strings.TrimSpace(name)
	if name == "" {
		return 0, "未选择小类目"
	}
	var id int64
	var err error
	if board != "" {
		err = tx.QueryRow(`SELECT id FROM categories WHERE module='scene_job' AND name=? AND COALESCE(board,'')=? ORDER BY enabled DESC LIMIT 1`, name, board).Scan(&id)
	} else {
		err = tx.QueryRow(`SELECT id FROM categories WHERE module='scene_job' AND name=? ORDER BY enabled DESC LIMIT 1`, name).Scan(&id)
	}
	if err == nil {
		return id, ""
	}
	var n int
	if board != "" {
		_ = tx.QueryRow(`SELECT COUNT(1) FROM categories WHERE module='scene_job' AND COALESCE(board,'')=? AND COALESCE(enabled,1)=1`, board).Scan(&n)
	} else {
		_ = tx.QueryRow(`SELECT COUNT(1) FROM categories WHERE module='scene_job' AND COALESCE(enabled,1)=1`).Scan(&n)
	}
	if n >= 10 {
		return 0, "小类目已达上限 10 个"
	}
	res, ierr := tx.Exec(`INSERT INTO categories (module, name, emoji, description, sort, enabled, created_at, board)
		VALUES ('scene_job', ?, '', '', ?, 1, ?)`, name, n+1, store.NowUTC(), board)
	if ierr != nil {
		return 0, "小类目创建失败"
	}
	id, _ = res.LastInsertId()
	return id, ""
}

// handleSceneQuickPublish POST 新建求职面试题；PUT 编辑（按 id）。
func (s *Server) handleSceneQuickPublish(w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodPut {
		s.updateSceneQuick(w, r)
		return
	}
	if r.Method != http.MethodPost {
		httpx.Error(w, http.StatusMethodNotAllowed, "method_not_allowed", "不支持的方法")
		return
	}
	m, ok := decodeMap(w, r)
	if !ok {
		return
	}
	title, _ := mapString(m, "title")
	title = strings.TrimSpace(title)
	if title == "" {
		httpx.Error(w, http.StatusBadRequest, "bad_title", "题目标题不能为空")
		return
	}
	body, _ := mapString(m, "description")
	if strings.TrimSpace(body) == "" {
		body, _ = mapString(m, "body")
	}
	body = strings.TrimSpace(body)
	if body == "" {
		httpx.Error(w, http.StatusBadRequest, "bad_body", "正文不能为空")
		return
	}
	catID, catErr := s.sceneJobCategoryFrom(m, sceneBoardOf(m))
	if catErr != "" {
		httpx.Error(w, http.StatusBadRequest, "bad_category", catErr)
		return
	}
	if catID <= 0 {
		httpx.Error(w, http.StatusBadRequest, "uncategorized", "请先选择小类目再上架（未归类不能上架）")
		return
	}
	tips := storyStringArray(m["tips"], 3)
	if tips == "[]" {
		tips = storyStringArray(m["questions"], 3)
	}
	// 求职面试（2026-12-11）：正文=场景描述，新增「面试官问」(opener) 与「参考回应」(ref_answer)
	opener, _ := mapString(m, "opener")
	if strings.TrimSpace(opener) == "" {
		opener, _ = mapString(m, "question")
	}
	opener = strings.TrimSpace(opener)
	refAnswer, _ := mapString(m, "ref_answer")
	refAnswer = strings.TrimSpace(refAnswer)
	board := sceneBoardOf(m)
	res, err := s.db.Exec(`INSERT INTO scenes
		(title, description, opener, tips, ref_answer, enabled, sort, category, category_id, created_at)
		VALUES (?, ?, ?, ?, ?, 1, 0, ?, ?, ?)`,
		title, body, opener, tips, refAnswer, board, catID, store.NowUTC())
	if err != nil {
		s.writeErr(w, err)
		return
	}
	id, _ := res.LastInsertId()
	s.activateCategoryOnWrite("scene_job", catID)
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "id": id, "category_id": catID})
}

func (s *Server) updateSceneQuick(w http.ResponseWriter, r *http.Request) {
	m, ok := decodeMap(w, r)
	if !ok {
		return
	}
	id, okID := mapInt(m, "id")
	if !okID || id <= 0 {
		id, okID = mapInt(m, "scene_id")
	}
	if !okID || id <= 0 {
		httpx.Error(w, http.StatusBadRequest, "bad_id", "题目 id 无效")
		return
	}
	title, _ := mapString(m, "title")
	title = strings.TrimSpace(title)
	if title == "" {
		httpx.Error(w, http.StatusBadRequest, "bad_title", "题目标题不能为空")
		return
	}
	body, _ := mapString(m, "description")
	if strings.TrimSpace(body) == "" {
		body, _ = mapString(m, "body")
	}
	body = strings.TrimSpace(body)
	if body == "" {
		httpx.Error(w, http.StatusBadRequest, "bad_body", "正文不能为空")
		return
	}
	var curCat int64
	_ = s.db.QueryRow(`SELECT COALESCE(category_id,0) FROM scenes WHERE id=?`, id).Scan(&curCat)
	catID, catErr := s.sceneJobCategoryFrom(m, sceneBoardOf(m))
	if catErr != "" {
		httpx.Error(w, http.StatusBadRequest, "bad_category", catErr)
		return
	}
	if catID <= 0 {
		catID = curCat
	}
	if catID <= 0 {
		httpx.Error(w, http.StatusBadRequest, "uncategorized", "请先选择小类目再上架（未归类不能上架）")
		return
	}
	tips := storyStringArray(m["tips"], 3)
	if tips == "[]" {
		tips = storyStringArray(m["questions"], 3)
	}
	var curOpener, curRef string
	_ = s.db.QueryRow(`SELECT COALESCE(opener,''), COALESCE(ref_answer,'') FROM scenes WHERE id=?`, id).Scan(&curOpener, &curRef)
	opener, hasOpener := mapString(m, "opener")
	if !hasOpener {
		opener = curOpener
	} else {
		opener = strings.TrimSpace(opener)
	}
	refAnswer, hasRef := mapString(m, "ref_answer")
	if !hasRef {
		refAnswer = curRef
	} else {
		refAnswer = strings.TrimSpace(refAnswer)
	}
	res, err := s.db.Exec(`UPDATE scenes SET title=?, description=?, opener=?, tips=?, category_id=?, category=?, ref_answer=? WHERE id=?`,
		title, body, opener, tips, catID, sceneBoardOf(m), refAnswer, id)
	if err != nil {
		s.writeErr(w, err)
		return
	}
	if n, _ := res.RowsAffected(); n == 0 {
		httpx.Error(w, http.StatusNotFound, "not_found", "题目不存在")
		return
	}
	s.activateCategoryOnWrite("scene_job", catID)
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "id": id})
}

// handleSceneBatchPublish 批量上架求职面试题：items:[{title,description/body,questions/tips,category,category_id}]。
// 单条失败不阻断其它，返回成功数与失败明细（行号从 1 开始）。
func (s *Server) handleSceneBatchPublish(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		httpx.Error(w, http.StatusMethodNotAllowed, "method_not_allowed", "不支持的方法")
		return
	}
	m, ok := decodeMap(w, r)
	if !ok {
		return
	}
	raw, exists := m["items"]
	if !exists {
		httpx.Error(w, http.StatusBadRequest, "bad_items", "缺少 items")
		return
	}
	arr, ok := raw.([]any)
	if !ok || len(arr) == 0 {
		httpx.Error(w, http.StatusBadRequest, "bad_items", "items 必须是非空数组")
		return
	}
	if len(arr) > 500 {
		httpx.Error(w, http.StatusBadRequest, "too_many", "单次最多 500 条")
		return
	}
	board := sceneBoardOf(m)
	created := 0
	failed := []map[string]any{}
	tx, err := s.db.Begin()
	if err != nil {
		s.writeErr(w, err)
		return
	}
	for idx, v := range arr {
		item, ok := v.(map[string]any)
		if !ok {
			failed = append(failed, map[string]any{"row": idx + 1, "reason": "格式错误"})
			continue
		}
		title, _ := asString(item["title"])
		title = strings.TrimSpace(title)
		if title == "" {
			failed = append(failed, map[string]any{"row": idx + 1, "reason": "标题为空"})
			continue
		}
		body, _ := asString(item["description"])
		if strings.TrimSpace(body) == "" {
			body, _ = asString(item["body"])
		}
		body = strings.TrimSpace(body)
		if body == "" {
			failed = append(failed, map[string]any{"row": idx + 1, "reason": "正文为空"})
			continue
		}
		catID, catReason := s.batchSceneJobCategory(tx, item, board)
		if catReason != "" {
			failed = append(failed, map[string]any{"row": idx + 1, "reason": catReason})
			continue
		}
		tips := storyStringArray(item["tips"], 3)
		if tips == "[]" {
			tips = storyStringArray(item["questions"], 3)
		}
		opener, _ := asString(item["opener"])
		if strings.TrimSpace(opener) == "" {
			opener, _ = asString(item["question"])
		}
		opener = strings.TrimSpace(opener)
		refAnswer, _ := asString(item["ref_answer"])
		refAnswer = strings.TrimSpace(refAnswer)
		if _, err := tx.Exec(`INSERT INTO scenes
			(title, description, opener, tips, ref_answer, enabled, sort, category, category_id, created_at)
			VALUES (?, ?, ?, ?, ?, 1, 0, ?, ?, ?)`,
			title, body, opener, tips, refAnswer, board, catID, store.NowUTC()); err != nil {
			failed = append(failed, map[string]any{"row": idx + 1, "reason": "写入失败"})
			continue
		}
		_, _ = tx.Exec(`UPDATE categories SET enabled=1 WHERE id=? AND module='scene_job'`, catID)
		created++
	}
	if err := tx.Commit(); err != nil {
		s.writeErr(w, err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{
		"ok": true, "created": created, "total": len(arr), "failed": failed,
	})
}

// handleSceneReorder 题库顺序（方案 A）：接收 {category, ids:[...]}，按传入顺序把该板块题目 sort 写为 0,1,2...
// 与小程序 /v1/scenes 的 ORDER BY sort,id 对齐。ids 必须全部属于同一 category，防止跨板块串数据。
func (s *Server) handleSceneReorder(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		httpx.Error(w, http.StatusMethodNotAllowed, "method_not_allowed", "不支持的方法")
		return
	}
	m, ok := decodeMap(w, r)
	if !ok {
		return
	}
	category, _ := mapString(m, "category")
	if category == "" {
		category, _ = mapString(m, "board")
	}
	category = strings.TrimSpace(category)
	if category == "" {
		httpx.Error(w, http.StatusBadRequest, "bad_category", "缺少板块 category")
		return
	}
	raw, exists := m["ids"]
	if !exists {
		httpx.Error(w, http.StatusBadRequest, "bad_ids", "缺少 ids")
		return
	}
	arr, ok := raw.([]any)
	if !ok || len(arr) == 0 {
		httpx.Error(w, http.StatusBadRequest, "bad_ids", "ids 必须是非空数组")
		return
	}
	if len(arr) > maxReorderIDs {
		httpx.Error(w, http.StatusBadRequest, "too_many", "单次最多 5000 条")
		return
	}
	ids := make([]int64, 0, len(arr))
	seen := map[int64]bool{}
	for _, v := range arr {
		var id int64
		switch n := v.(type) {
		case float64:
			id = int64(n)
		case string:
			i, err := strconv.ParseInt(strings.TrimSpace(n), 10, 64)
			if err != nil {
				httpx.Error(w, http.StatusBadRequest, "bad_ids", "ids 含无效值")
				return
			}
			id = i
		default:
			httpx.Error(w, http.StatusBadRequest, "bad_ids", "ids 含无效值")
			return
		}
		if id <= 0 || seen[id] {
			httpx.Error(w, http.StatusBadRequest, "bad_ids", "ids 含重复或无效 id")
			return
		}
		seen[id] = true
		ids = append(ids, id)
	}
	tx, err := s.db.Begin()
	if err != nil {
		s.writeErr(w, err)
		return
	}
	// 归属校验：所有 id 必须都在该板块下，避免一个板块的排序误改另一板块
	for _, id := range ids {
		var cat string
		if err := tx.QueryRow(`SELECT COALESCE(category,'') FROM scenes WHERE id=?`, id).Scan(&cat); err != nil || cat != category {
			tx.Rollback()
			httpx.Error(w, http.StatusBadRequest, "bad_scope", "题目 id 与板块不匹配")
			return
		}
	}
	for i, id := range ids {
		if _, err := tx.Exec(`UPDATE scenes SET sort=? WHERE id=?`, i, id); err != nil {
			tx.Rollback()
			s.writeErr(w, err)
			return
		}
	}
	if err := tx.Commit(); err != nil {
		s.writeErr(w, err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "updated": len(ids), "category": category})
}

// handleStoryReorder 复述总结题库顺序：接收 {ids:[...]}，按传入顺序把 stories 表 sort 写为 0,1,2...
// 与小程序 /v1/stories 的 ORDER BY sort,id 对齐。stories 为独立表，与场景六板块互不影响。
func (s *Server) handleStoryReorder(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		httpx.Error(w, http.StatusMethodNotAllowed, "method_not_allowed", "不支持的方法")
		return
	}
	m, ok := decodeMap(w, r)
	if !ok {
		return
	}
	raw, exists := m["ids"]
	if !exists {
		httpx.Error(w, http.StatusBadRequest, "bad_ids", "缺少 ids")
		return
	}
	arr, ok := raw.([]any)
	if !ok || len(arr) == 0 {
		httpx.Error(w, http.StatusBadRequest, "bad_ids", "ids 必须是非空数组")
		return
	}
	if len(arr) > maxReorderIDs {
		httpx.Error(w, http.StatusBadRequest, "too_many", "单次最多 5000 条")
		return
	}
	ids := make([]int64, 0, len(arr))
	seen := map[int64]bool{}
	for _, v := range arr {
		var id int64
		switch n := v.(type) {
		case float64:
			id = int64(n)
		case string:
			i, err := strconv.ParseInt(strings.TrimSpace(n), 10, 64)
			if err != nil {
				httpx.Error(w, http.StatusBadRequest, "bad_ids", "ids 含无效值")
				return
			}
			id = i
		default:
			httpx.Error(w, http.StatusBadRequest, "bad_ids", "ids 含无效值")
			return
		}
		if id <= 0 || seen[id] {
			httpx.Error(w, http.StatusBadRequest, "bad_ids", "ids 含重复或无效 id")
			return
		}
		seen[id] = true
		ids = append(ids, id)
	}
	tx, err := s.db.Begin()
	if err != nil {
		s.writeErr(w, err)
		return
	}
	// 归属校验：所有 id 必须真实存在于 stories 表，避免误改其他表数据
	for _, id := range ids {
		var n int
		if err := tx.QueryRow(`SELECT COUNT(1) FROM stories WHERE id=?`, id).Scan(&n); err != nil || n == 0 {
			tx.Rollback()
			httpx.Error(w, http.StatusBadRequest, "bad_scope", "故事 id 不存在")
			return
		}
	}
	for i, id := range ids {
		if _, err := tx.Exec(`UPDATE stories SET sort=? WHERE id=?`, i, id); err != nil {
			tx.Rollback()
			s.writeErr(w, err)
			return
		}
	}
	if err := tx.Commit(); err != nil {
		s.writeErr(w, err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "updated": len(ids)})
}

func (s *Server) handleCategoryReorder(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		httpx.Error(w, http.StatusMethodNotAllowed, "method_not_allowed", "不支持的方法")
		return
	}
	m, ok := decodeMap(w, r)
	if !ok {
		return
	}
	module, _ := mapString(m, "module")
	module = strings.TrimSpace(module)
	switch module {
	case "topic", "scene", "scene_job", "story":
	default:
		httpx.Error(w, http.StatusBadRequest, "bad_module", "module 必须是 topic/story/scene/scene_job")
		return
	}
	parent, _ := mapInt(m, "parent")
	if parent < 0 {
		parent = 0
	}
	board, _ := mapString(m, "board")
	board = strings.TrimSpace(board)
	raw, exists := m["ids"]
	if !exists {
		httpx.Error(w, http.StatusBadRequest, "bad_ids", "缺少 ids")
		return
	}
	arr, ok := raw.([]any)
	if !ok || len(arr) == 0 {
		httpx.Error(w, http.StatusBadRequest, "bad_ids", "ids 必须是非空数组")
		return
	}
	if len(arr) > maxReorderIDs {
		httpx.Error(w, http.StatusBadRequest, "too_many", "单次最多 5000 条")
		return
	}
	ids := make([]int64, 0, len(arr))
	seen := map[int64]bool{}
	for _, v := range arr {
		var id int64
		switch n := v.(type) {
		case float64:
			id = int64(n)
		case string:
			i, err := strconv.ParseInt(strings.TrimSpace(n), 10, 64)
			if err != nil {
				httpx.Error(w, http.StatusBadRequest, "bad_ids", "ids 含无效值")
				return
			}
			id = i
		default:
			httpx.Error(w, http.StatusBadRequest, "bad_ids", "ids 含无效值")
			return
		}
		if id <= 0 || seen[id] {
			httpx.Error(w, http.StatusBadRequest, "bad_ids", "ids 含重复或无效 id")
			return
		}
		seen[id] = true
		ids = append(ids, id)
	}
	tx, err := s.db.Begin()
	if err != nil {
		s.writeErr(w, err)
		return
	}
	// 归属校验：所有 id 必须都在同一库、同一层级、同一 board，避免跨库/跨级/跨板块调序
	for _, id := range ids {
		var cm, cb string
		var cp int64
		if err := tx.QueryRow(`SELECT module, COALESCE(board,''), COALESCE(parent_id,0) FROM categories WHERE id=?`, id).
			Scan(&cm, &cb, &cp); err != nil || cm != module || cp != int64(parent) || cb != board {
			tx.Rollback()
			httpx.Error(w, http.StatusBadRequest, "bad_scope", "类目 id 与库/层级/板块不匹配")
			return
		}
	}
	for i, id := range ids {
		if _, err := tx.Exec(`UPDATE categories SET sort=? WHERE id=?`, i, id); err != nil {
			tx.Rollback()
			s.writeErr(w, err)
			return
		}
	}
	if err := tx.Commit(); err != nil {
		s.writeErr(w, err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "updated": len(ids), "module": module, "parent": parent})
}

// handleAdminFeedbackList GET /admin/api/feedback?status=&type=&q=&limit=&offset=
// 意见反馈后台列表（2026-12-18 需求三）：未处理优先，再按时间倒序；q 搜内容/昵称/用户ID/联系方式。
func (s *Server) handleAdminFeedbackList(w http.ResponseWriter, r *http.Request) {
	limit := queryInt(r, "limit", 50, 200)
	offset := queryInt(r, "offset", 0, 0)
	status := strings.TrimSpace(r.URL.Query().Get("status"))
	typ := strings.TrimSpace(r.URL.Query().Get("type"))
	q := strings.TrimSpace(r.URL.Query().Get("q"))
	if status != "" && !store.FeedbackStatuses[status] {
		httpx.Error(w, http.StatusBadRequest, "bad_status", "无效的状态过滤值")
		return
	}
	if typ != "" && !store.FeedbackTypes[typ] {
		httpx.Error(w, http.StatusBadRequest, "bad_type", "无效的类型过滤值")
		return
	}
	rows, err := store.ListFeedbacks(s.db, status, typ, q, limit, offset)
	if err != nil {
		s.writeErr(w, err)
		return
	}
	open, processing, resolved, err := store.CountFeedbacksByStatus(s.db)
	if err != nil {
		s.writeErr(w, err)
		return
	}
	items := make([]map[string]any, 0, len(rows))
	for _, f := range rows {
		items = append(items, feedbackView(f))
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{
		"feedbacks": items,
		"counts":    map[string]int{"open": open, "processing": processing, "resolved": resolved},
	})
}

// handleAdminFeedbackPatch PATCH /admin/api/feedback/{id}：状态流转。
func (s *Server) handleAdminFeedbackPatch(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(r, "id")
	if !ok {
		httpx.Error(w, http.StatusBadRequest, "bad_id", "无效的反馈 id")
		return
	}
	var req struct {
		Status string `json:"status"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 16<<10)).Decode(&req); err != nil {
		httpx.Error(w, http.StatusBadRequest, "bad_json", "请求数据格式错误")
		return
	}
	status := strings.TrimSpace(req.Status)
	if !store.FeedbackStatuses[status] {
		httpx.Error(w, http.StatusBadRequest, "bad_status", "状态只能是 open/processing/resolved")
		return
	}
	if err := store.UpdateFeedbackStatus(s.db, id, status); err != nil {
		if errors.Is(err, store.ErrNotFound) {
			httpx.Error(w, http.StatusNotFound, "feedback_not_found", "反馈不存在")
			return
		}
		s.writeErr(w, err)
		return
	}
	f, err := store.GetFeedbackByID(s.db, id)
	if err != nil {
		s.writeErr(w, err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "feedback": feedbackView(f)})
}

// feedbackView 后台响应形状（images JSON 字符串就地解析成数组）。
func feedbackView(f *store.Feedback) map[string]any {
	images := []string{}
	if f.Images != "" {
		_ = json.Unmarshal([]byte(f.Images), &images)
	}
	return map[string]any{
		"id":            f.ID,
		"user_id":       f.UserID,
		"nickname":      f.Nickname,
		"type":          f.Type,
		"category":      f.Category,
		"content":       f.Content,
		"contact":       f.Contact,
		"allow_contact": f.AllowContact,
		"images":        images,
		"status":        f.Status,
		"created_at":    f.CreatedAt,
	}
}
