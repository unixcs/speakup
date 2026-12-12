package api

import (
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/speakup/server/internal/httpx"
	"github.com/speakup/server/internal/ledger"
	"github.com/speakup/server/internal/settings"
	"github.com/speakup/server/internal/store"
)

type topicView struct {
	ID        int64    `json:"id"`
	Title     string   `json:"title"`
	Body      string   `json:"body"`
	Tags      []string `json:"tags"`
	Hint      string   `json:"hint,omitempty"`
	RefAnswer string   `json:"ref_answer,omitempty"`
}

type storyView struct {
	ID          int64           `json:"id"`
	Title       string          `json:"title"`
	Level       string          `json:"level"`
	ReadSeconds int             `json:"read_seconds"`
	Content     json.RawMessage `json:"content"`
	Questions   json.RawMessage `json:"questions"`
	RefAnswer   string          `json:"ref_answer,omitempty"`
	CategoryID  int64           `json:"category_id"`        // 小类目（PRD v2 §3/§9，批3）
	Category    string          `json:"category,omitempty"` // 小类目名称（2026-12-10 对齐审计：复述准备页任务卡 tag，demo 逐字）
}

type sceneView struct {
	ID            int64           `json:"id"`
	Title         string          `json:"title"`
	Description   string          `json:"description"`
	Opener        string          `json:"opener,omitempty"`
	RefAnswer     string          `json:"ref_answer,omitempty"`
	Category      string          `json:"category,omitempty"`
	CategoryID    int64           `json:"category_id"`            // 场景小类目 id（module=scene_job）
	SubCategoryID int64           `json:"sub_category_id"`        // 预留：scene 库二级小类目
	SubCategory   string          `json:"sub_category,omitempty"` // 小类目名称，供小程序列表展示
	Tips          json.RawMessage `json:"tips"`
}

// sceneCategoryView is one tile of the home scene grid; the pain-point copy
// (description) lives in the DB so the admin console can edit it.
type sceneCategoryView struct {
	ID          int64  `json:"id"`
	Name        string `json:"name"`
	Emoji       string `json:"emoji,omitempty"`
	Description string `json:"description"`
}

type templateView struct {
	ID      int64           `json:"id"`
	Name    string          `json:"name"`
	Formula string          `json:"formula"`
	Steps   json.RawMessage `json:"steps"`
}

func listFromText(raw string) []string {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return []string{}
	}
	var arr []string
	if err := json.Unmarshal([]byte(raw), &arr); err == nil {
		return arr
	}
	fields := strings.FieldsFunc(raw, func(r rune) bool {
		switch r {
		case ',', '，', ';', '；', '、', '\n':
			return true
		}
		return false
	})
	out := make([]string, 0, len(fields))
	for _, f := range fields {
		if v := strings.TrimSpace(f); v != "" {
			out = append(out, v)
		}
	}
	return out
}

func rawJSON(raw, fallback string) json.RawMessage {
	raw = strings.TrimSpace(raw)
	if raw != "" && json.Valid([]byte(raw)) {
		return json.RawMessage(raw)
	}
	return json.RawMessage(fallback)
}

func scanTopic(s interface{ Scan(...any) error }) (*topicView, error) {
	var t topicView
	var tags string
	if err := s.Scan(&t.ID, &t.Title, &t.Body, &tags, &t.Hint, &t.RefAnswer); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, store.ErrNotFound
		}
		return nil, err
	}
	t.Tags = listFromText(tags)
	return &t, nil
}

func scanStory(s interface{ Scan(...any) error }) (*storyView, error) {
	var st storyView
	var content, questions string
	if err := s.Scan(&st.ID, &st.Title, &st.Level, &st.ReadSeconds, &content, &questions, &st.RefAnswer, &st.CategoryID, &st.Category); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, store.ErrNotFound
		}
		return nil, err
	}
	st.Content = rawJSON(content, "[]")
	st.Questions = rawJSON(questions, "[]")
	return &st, nil
}

func scanScene(s interface{ Scan(...any) error }) (*sceneView, error) {
	var sc sceneView
	var tips string
	if err := s.Scan(&sc.ID, &sc.Title, &sc.Description, &sc.Opener, &sc.Category, &tips, &sc.RefAnswer,
		&sc.CategoryID, &sc.SubCategoryID, &sc.SubCategory); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, store.ErrNotFound
		}
		return nil, err
	}
	sc.Tips = rawJSON(tips, "[]")
	return &sc, nil
}

func scanTemplate(s interface{ Scan(...any) error }) (*templateView, error) {
	var t templateView
	var steps string
	if err := s.Scan(&t.ID, &t.Name, &t.Formula, &steps); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, store.ErrNotFound
		}
		return nil, err
	}
	t.Steps = rawJSON(steps, "[]")
	return &t, nil
}

func (s *Server) handleHome(w http.ResponseWriter, r *http.Request, u *store.User) {
	today := store.Today()
	streak, err := calcStreak(s.db, u.ID, today)
	if err != nil {
		s.writeErr(w, err)
		return
	}
	q, err := ledger.Quota(s.db, u.ID, today, settings.FreeTrialTotal())
	if err != nil {
		s.writeErr(w, err)
		return
	}
	topic, err := s.dailyContent(u)
	if err != nil {
		s.writeErr(w, err)
		return
	}
	// 性能（第 5 轮 S1）：home 原本全量下发 600 条场景（含 tips/ref_answer，350-500KB），
	// 客户端只用它数每类个数。改为一条 GROUP BY 计数（scene_counts），响应降到 ~5KB。
	// demo 站场景池改走 /v1/scenes（loadScenes 已存在）。题库页/准备页不受影响。
	sceneCounts, err := s.sceneCountsByCategory()
	if err != nil {
		s.writeErr(w, err)
		return
	}
	sceneCats, err := s.enabledSceneCategories()
	if err != nil {
		s.writeErr(w, err)
		return
	}
	newModules, err := s.newModulesFor(u, sceneCats)
	if err != nil {
		s.writeErr(w, err)
		return
	}

	planStarted := u.PlanStartDate != ""
	planDay := 0
	if planStarted {
		planDay = store.DaysBetween(u.PlanStartDate, today) + 1
		if planDay < 1 {
			planDay = 1
		}
		if planDay > 21 {
			planDay = 21
		}
	}
	banner := ""
	switch {
	case q.IsMember:
		banner = "会员每天 10 次 AI 点评，今天还剩 " + strconv.Itoa(q.MemberTodayLeft) + " 次"
	case q.FreeRemaining > 0:
		banner = "免费体验 1 次 AI 点评，录音和重录都不扣次数"
	default:
		banner = "免费次数已用完，开通会员每天 10 次 AI 点评"
	}

	httpx.WriteJSON(w, http.StatusOK, map[string]any{
		"streak":      streak,
		"daily_topic": topic,
		"modules": []map[string]string{
			{"key": "topic", "title": "随机话题", "description": "就一个话题开口说 1–3 分钟"},
			{"key": "story", "title": "复述总结", "description": "读完故事，用自己的话复述"},
		},
		"scene_counts":     sceneCounts,
		"scene_categories": sceneCats,
		"new_modules":      newModules,
		"member_banner": map[string]any{
			"is_member":         q.IsMember,
			"free_remaining":    q.FreeRemaining,
			"member_today_left": q.MemberTodayLeft,
			"text":              banner,
		},
		"plan": map[string]any{
			"started":    planStarted,
			"day":        planDay,
			"total_days": 21,
			"start_date": u.PlanStartDate,
		},
	})
}

// dailyContent 返回首页今日推荐（PRD v2 §2 per-user 口径，旧「全局排期」退位）：
// ① user_daily 有当日记录且题目仍上架 → 原样返回（刷新/重进保持最后看到，含换一题结果）；
// ② 无记录或当前题被下架 → 从 daily_pool 已上架题池随机抽一道落库（下架即时重抽，PRD §2）；
// ③ 池空/全下架 → 回落随机话题（原 dailyTopic 年日轮换逻辑），回落题也落 user_daily，
//
//	保证「换一题保持」语义一致。
//
// 返回 shape 统一为 {module,id,title,desc,...}，兼容小程序 goDaily 的 module 分流。
func (s *Server) dailyContent(u *store.User) (map[string]any, error) {
	today := store.Today()
	var module string
	var refID int64
	err := s.db.QueryRow(`SELECT module, ref_id FROM user_daily WHERE user_id=? AND pick_date=?`,
		u.ID, today).Scan(&module, &refID)
	if err == nil {
		if view := s.pickView(module, refID); view != nil {
			return view, nil
		}
		// 当前题被下架：清掉旧记录立即重抽（PRD v2 §2：不为只有一道题的情况单独设计）
		_, _ = s.db.Exec(`DELETE FROM user_daily WHERE user_id=? AND pick_date=?`, u.ID, today)
	} else if !errors.Is(err, sql.ErrNoRows) {
		return nil, err
	}
	// 批5 修复（2026-12-09）：管理员当日排期 daily_picks 在批2 重构后被绕开，C 端从未消费。
	// 优先级：用户已定题（换题保持）> 当日排期 > 专属题池 > 年日轮换随机（PRD §2/§9 每日推荐管理员可调）。
	if pickMod, pickRef, pok := s.scheduledPick(today); pok {
		if view := s.pickView(pickMod, pickRef); view != nil {
			if uerr := s.upsertUserDaily(u.ID, today, pickMod, pickRef); uerr != nil {
				return nil, uerr
			}
			return view, nil
		}
	}
	if view, perr := s.pickFromDailyPool(u, today, 0); perr == nil && view != nil {
		return view, nil
	} else if perr != nil {
		return nil, perr
	}
	// 回落：按年日轮换的随机话题（原 dailyTopic 逻辑）
	t, err := s.dailyTopic()
	if err != nil || t == nil {
		return nil, err
	}
	t.RefAnswer = "" // don't leak reference answers on the home card
	if uerr := s.upsertUserDaily(u.ID, today, "topic", t.ID); uerr != nil {
		return nil, uerr
	}
	return map[string]any{
		"module": "topic", "id": t.ID, "title": t.Title, "body": t.Body,
		"tags": t.Tags, "hint": t.Hint, "icon": "💬",
	}, nil
}

// scheduledPick 读当日管理员排期（每日精选，daily_picks 同日一条）；
// 单条 QueryRow 不开游标（单连接纪律，批5 排期接入时沿用）。
func (s *Server) scheduledPick(today string) (string, int64, bool) {
	var mod string
	var ref int64
	if err := s.db.QueryRow(`SELECT module, ref_id FROM daily_picks WHERE pick_date=?`, today).Scan(&mod, &ref); err != nil {
		return "", 0, false
	}
	return mod, ref, true
}

// pickFromDailyPool 从专属题池随机抽一道（excludeRef 用于换一题时排除当前题，0=不排除），
// 抽中且仍上架则落 user_daily 并返回卡片视图；池空/候选全下架返回 (nil, nil)。
func (s *Server) pickFromDailyPool(u *store.User, today string, excludeRef int64) (map[string]any, error) {
	// 连接池只有 1 条连接（SQLite 单写者），必须先把候选读进内存、关掉游标，
	// 再逐个 pickView/upsert——边开游标边查库会自死锁（批4 导入真实题池后暴露）。
	type poolItem struct {
		module string
		refID  int64
	}
	rows, err := s.db.Query(`SELECT module, ref_id FROM daily_pool ORDER BY RANDOM()`)
	if err != nil {
		return nil, err
	}
	var cands []poolItem
	for rows.Next() {
		var it poolItem
		if err := rows.Scan(&it.module, &it.refID); err != nil {
			rows.Close()
			return nil, err
		}
		cands = append(cands, it)
	}
	if err := rows.Close(); err != nil {
		return nil, err
	}
	for _, it := range cands {
		if excludeRef > 0 && it.refID == excludeRef {
			continue // 换一题：不紧邻重复（PRD v2 §3）
		}
		view := s.pickView(it.module, it.refID)
		if view == nil {
			continue // 已下架的池项跳过
		}
		if uerr := s.upsertUserDaily(u.ID, today, it.module, it.refID); uerr != nil {
			return nil, uerr
		}
		return view, nil
	}
	return nil, nil
}

// upsertUserDaily 落当日用户抽题记录（换一题/重抽共用）
func (s *Server) upsertUserDaily(userID int64, date, module string, refID int64) error {
	_, err := s.db.Exec(`INSERT INTO user_daily (user_id, pick_date, module, ref_id, updated_at)
		VALUES (?, ?, ?, ?, ?)
		ON CONFLICT(user_id, pick_date)
		DO UPDATE SET module=excluded.module, ref_id=excluded.ref_id, updated_at=excluded.updated_at`,
		userID, date, module, refID, store.NowUTC())
	return err
}

// handleDailySwap 处理 POST /v1/content/daily/swap（PRD v2 §2「换一题」）：
// 仅从今日推荐专属已上架题目中换（专属题池），排除当前题不紧邻重复；换完保持到再次换题或次日；
// 换题不产生练习记录。池空/全下架时回落随机话题（仍排除当前题）。
// handleModuleVisit 记录用户进入某模块题库的时间（New 提醒基准，龙哥需求 11）。
// 键白名单：topic / story / scene:<大类名>。
// validSceneCategory：scene:<类名> 上报键的类目存在性校验（审查 A1）。
// 进程内 60s 缓存：类目变更极少，省掉每次上报的 DB 查；未命中缓存才查库。
func (s *Server) validSceneCategory(name string) bool {
	if name == "" || len(name) > 24 {
		return false
	}
	s.sceneCatMu.Lock()
	defer s.sceneCatMu.Unlock()
	if time.Since(s.sceneCatAt) < 60*time.Second && s.sceneCatSet != nil {
		return s.sceneCatSet[name]
	}
	rows, err := s.db.Query(`SELECT name FROM categories WHERE module='scene' AND enabled=1`)
	if err != nil {
		return false // 查询失败按不存在处理：宁可拒绝一次上报，也不放垃圾入库
	}
	set := make(map[string]bool)
	defer rows.Close()
	for rows.Next() {
		var n string
		if rows.Scan(&n) == nil {
			set[n] = true
		}
	}
	s.sceneCatSet = set
	s.sceneCatAt = time.Now()
	return set[name]
}

func (s *Server) handleModuleVisit(w http.ResponseWriter, r *http.Request, u *store.User) {
	var req struct {
		Module string `json:"module"`
	}
	// 走 decodeBody（含 MaxBytesReader 1MB 上限）：与包内其余 handler 同口径，
	// 别让已登录用户拿超大 body 撑内存（审查修正 6）
	if !decodeBody(w, r, &req) {
		return
	}
	module := strings.TrimSpace(req.Module)
	// 键校验收紧（审查 A1）：scene:<类名> 必须是真实类目（防任意键刷行膨胀），
	// 总长限 32（真实类目名最长 8 字）；再叠 per-user 限速，单用户刷不出持久垃圾
	valid := module == "topic" || module == "story" ||
		(strings.HasPrefix(module, "scene:") && len(module) <= 32 && s.validSceneCategory(module[len("scene:"):]))
	if !valid {
		httpx.Error(w, http.StatusBadRequest, "bad_module", "未知的模块标识")
		return
	}
	if !s.visitLimiter.Allow(strconv.FormatInt(u.ID, 10)) {
		httpx.Error(w, http.StatusTooManyRequests, "rate_limited", "上报过于频繁，请稍后再试")
		return
	}
	if err := store.SetModuleVisit(s.db, u.ID, module, store.FormatUTC(time.Now())); err != nil {
		s.writeErr(w, err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleDailySwap(w http.ResponseWriter, r *http.Request, u *store.User) {
	if !s.swapLimiter.Allow(strconv.FormatInt(u.ID, 10)) {
		httpx.Error(w, http.StatusTooManyRequests, "rate_limited", "换题过于频繁，请稍后再试")
		return
	}
	today := store.Today()
	var curModule string
	var curRef int64
	err := s.db.QueryRow(`SELECT module, ref_id FROM user_daily WHERE user_id=? AND pick_date=?`,
		u.ID, today).Scan(&curModule, &curRef)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		s.writeErr(w, err)
		return
	}
	if view, perr := s.pickFromDailyPool(u, today, curRef); perr != nil {
		s.writeErr(w, perr)
		return
	} else if view != nil {
		httpx.WriteJSON(w, http.StatusOK, map[string]any{"daily": view})
		return
	}
	// 回落：随机话题排除当前题（当前题可能是话题/场景/故事，统一按 ref 排除在话题库内另抽）；
	// 「今日推荐」专属题库同样排除，不与随机话题串题
	query := `SELECT id, title, body, COALESCE(tags,''), COALESCE(hint,''), COALESCE(ref_answer,'')
		FROM topics WHERE enabled=1` + excludeDailyBank
	args := []any{}
	if curRef > 0 {
		query += ` AND id<>?`
		args = append(args, curRef)
	}
	var t topicView
	var tags string
	err = s.db.QueryRow(query+` ORDER BY RANDOM() LIMIT 1`, args...).
		Scan(&t.ID, &t.Title, &t.Body, &tags, &t.Hint, &t.RefAnswer)
	if errors.Is(err, store.ErrNotFound) {
		httpx.Error(w, http.StatusNotFound, "topic_not_found", "暂时没有别的题目了，稍后再试")
		return
	}
	if err != nil {
		s.writeErr(w, err)
		return
	}
	t.Tags = listFromText(tags)
	t.RefAnswer = ""
	if uerr := s.upsertUserDaily(u.ID, today, "topic", t.ID); uerr != nil {
		s.writeErr(w, uerr)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"daily": map[string]any{
		"module": "topic", "id": t.ID, "title": t.Title, "body": t.Body,
		"tags": t.Tags, "hint": t.Hint, "icon": "💬",
	}})
}

// pickView 按模块取单条启用内容；不存在/已下架返回 nil（外层回落）。
func (s *Server) pickView(module string, refID int64) map[string]any {
	switch module {
	case "topic":
		var t topicView
		var tags string
		err := s.db.QueryRow(`SELECT id, title, body, COALESCE(tags,''), COALESCE(hint,''), COALESCE(ref_answer,'')
			FROM topics WHERE id=? AND enabled=1`, refID).
			Scan(&t.ID, &t.Title, &t.Body, &tags, &t.Hint, &t.RefAnswer)
		if err != nil {
			return nil
		}
		t.Tags = listFromText(tags)
		t.RefAnswer = ""
		return map[string]any{
			"module": "topic", "id": t.ID, "title": t.Title, "body": t.Body,
			"tags": t.Tags, "hint": t.Hint, "icon": "💬",
		}
	case "scene":
		var sc sceneView
		var tips string
		err := s.db.QueryRow(`SELECT id, title, description, COALESCE(opener,''), COALESCE(category,''), COALESCE(tips,'[]')
			FROM scenes WHERE id=? AND enabled=1`, refID).
			Scan(&sc.ID, &sc.Title, &sc.Description, &sc.Opener, &sc.Category, &tips)
		if err != nil {
			return nil
		}
		return map[string]any{
			"module": "scene", "id": sc.ID, "title": sc.Title, "desc": sc.Description,
			"opener": sc.Opener, "category": sc.Category, "icon": "🎬",
		}
	case "story":
		var st storyView
		var content, questions string
		err := s.db.QueryRow(`SELECT id, title, COALESCE(level,'入门'), COALESCE(read_seconds,120),
			content, COALESCE(questions,'[]'), COALESCE(ref_answer,''), COALESCE(category_id,0)
			FROM stories WHERE id=? AND enabled=1`, refID).
			Scan(&st.ID, &st.Title, &st.Level, &st.ReadSeconds, &content, &questions, &st.RefAnswer, &st.CategoryID)
		if err != nil {
			return nil
		}
		return map[string]any{
			"module": "story", "id": st.ID, "title": st.Title, "desc": "读完后合上原文，讲清楚冲突、行动和结局。",
			"level": st.Level, "read_seconds": st.ReadSeconds, "icon": "📖",
		}
	}
	return nil
}

// excludeDailyBank SQL 片段：把「今日推荐」专属题库排除出随机抽题/话题列表（九库互不串题，PRD v2 §10）。
// 导入脚本把网站 daily 11 题建为 topics 并挂「今日推荐」类目，专属题池（daily_pool）从这里取。
const excludeDailyBank = " AND NOT EXISTS(SELECT 1 FROM categories dc WHERE dc.module='topic' AND dc.name='今日推荐' AND dc.id=topics.category_id)"

func (s *Server) dailyTopic() (*topicView, error) {
	rows, err := s.db.Query(`SELECT id, title, body, COALESCE(tags,''), COALESCE(hint,''), COALESCE(ref_answer,'')
		FROM topics WHERE enabled=1` + excludeDailyBank + ` ORDER BY sort, id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var list []topicView
	for rows.Next() {
		t, err := scanTopic(rows)
		if err != nil {
			return nil, err
		}
		list = append(list, *t)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if len(list) == 0 {
		return nil, nil
	}
	idx := time.Now().In(store.Shanghai()).YearDay() % len(list)
	t := list[idx]
	t.RefAnswer = "" // don't leak reference answers on the home card
	return &t, nil
}

// sceneCountsByCategory：启用场景按大类计数（审查 S1：home 只需要个数）。
func (s *Server) sceneCountsByCategory() (map[string]int, error) {
	rows, err := s.db.Query(`SELECT COALESCE(category,''), COUNT(*) FROM scenes
		WHERE enabled=1 GROUP BY COALESCE(category,'')`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make(map[string]int)
	for rows.Next() {
		var c string
		var n int
		if err := rows.Scan(&c, &n); err != nil {
			return nil, err
		}
		out[c] = n
	}
	return out, rows.Err()
}

func (s *Server) enabledScenes() ([]sceneView, error) {
	rows, err := s.db.Query(`SELECT s.id, s.title, s.description, COALESCE(s.opener,''), COALESCE(s.category,''),
		COALESCE(s.tips,'[]'), COALESCE(s.ref_answer,''), COALESCE(s.category_id,0), COALESCE(s.sub_category_id,0),
		COALESCE(c.name,'')
		FROM scenes s LEFT JOIN categories c ON c.id = s.category_id
		WHERE s.enabled=1 ORDER BY s.sort, s.id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]sceneView, 0)
	for rows.Next() {
		sc, err := scanScene(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, *sc)
	}
	return out, rows.Err()
}

// newModulesFor 计算首页 8 个模块的「新题」标志（龙哥需求 11）：
// 键口径与 module_visits 同源：'topic' / 'story' / 'scene:<大类名>'。
// 基准 = coalesce(visit, users.created_at)：注册后上架的新题才触发，老题库不对新用户刷屏。
// 只看 enabled=1 行：下架题自动从判定中消失。
func (s *Server) newModulesFor(u *store.User, cats []sceneCategoryView) ([]string, error) {
	visits, err := store.LoadModuleVisits(s.db, u.ID)
	if err != nil {
		return nil, err
	}
	base := func(module string) string {
		if t, ok := visits[module]; ok && t != "" {
			return t
		}
		return u.CreatedAt
	}
	keys := []string{}
	for _, pair := range [][2]string{{"topic", "topics"}, {"story", "stories"}} {
		hit, err := store.CountNewSince(s.db, pair[1], "", base(pair[0]))
		if err != nil {
			return nil, err
		}
		if hit {
			keys = append(keys, pair[0])
		}
	}
	for _, c := range cats {
		key := "scene:" + c.Name
		hit, err := store.CountNewSince(s.db, "scenes", c.Name, base(key))
		if err != nil {
			return nil, err
		}
		if hit {
			keys = append(keys, key)
		}
	}
	return keys, nil
}

// enabledSceneCategories returns the scene-grid categories (痛点文案在库，后台可改).
func (s *Server) enabledSceneCategories() ([]sceneCategoryView, error) {
	// v8 后 scene_categories 退位为兼容别名：读 categories(module='scene')（同一份数据，批3）
	rows, err := s.db.Query(`SELECT c.id, c.name, COALESCE(c.emoji,''), COALESCE(c.description,'')
		FROM categories c
		WHERE c.module='scene' AND c.enabled=1
		  AND (SELECT COUNT(1) FROM scenes s WHERE s.category=c.name AND s.enabled=1) > 0
		ORDER BY c.sort, c.id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]sceneCategoryView, 0)
	for rows.Next() {
		var c sceneCategoryView
		if err := rows.Scan(&c.ID, &c.Name, &c.Emoji, &c.Description); err != nil {
			return nil, err
		}
		out = append(out, c)
	}
	return out, rows.Err()
}

// enabledCategories 按库返回前台可见的小类目（PRD v2 §3/§9：空类目只在后台可见，前台隐藏）。
// module ∈ topic/story/scene/scene_job；scene=六大板块（按 scenes.category 名称匹配），
// scene_job=六场景共用小类目库（按 scenes.category_id 匹配）；parentID>0 取 scene 库二级小类目。
// 可见 = enabled=1 且该层至少有一条已上架题目归属（scene 大类按 scenes.category 名称，scene_job 小类按 scenes.category_id）。
func (s *Server) enabledCategories(module string, parentID int64) ([]map[string]any, error) {
	exists := map[string]string{
		"topic":     "(SELECT COUNT(1) FROM topics t WHERE t.category_id=c.id AND t.enabled=1) > 0",
		"scene":     "(SELECT COUNT(1) FROM scenes s WHERE s.category=c.name AND s.enabled=1) > 0",
		"scene_job": "(SELECT COUNT(1) FROM scenes s WHERE s.category_id=c.id AND s.enabled=1) > 0",
		"story":     "(SELECT COUNT(1) FROM stories st WHERE st.category_id=c.id AND st.enabled=1) > 0",
	}[module]
	if exists == "" {
		return nil, errors.New("invalid module")
	}
	if module == "scene" && parentID > 0 {
		exists = "(SELECT COUNT(1) FROM scenes s WHERE s.sub_category_id=c.id AND s.enabled=1) > 0"
	}
	rows, err := s.db.Query(`SELECT c.id, c.name, COALESCE(c.emoji,''), COALESCE(c.description,'')
		FROM categories c
		WHERE c.module=? AND c.enabled=1 AND c.parent_id=? AND `+exists+`
		ORDER BY c.sort, c.id`, module, parentID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]map[string]any, 0)
	for rows.Next() {
		var id int64
		var name, emoji, desc string
		if err := rows.Scan(&id, &name, &emoji, &desc); err != nil {
			return nil, err
		}
		out = append(out, map[string]any{"id": id, "name": name, "emoji": emoji, "description": desc})
	}
	return out, rows.Err()
}

// handleCategories GET /v1/categories?module=story|scene|topic&parent=N
// （批3：题库页小类目胶囊；批4：parent=N 取场景大类下的二级小类目）
func (s *Server) handleCategories(w http.ResponseWriter, r *http.Request, u *store.User) {
	module := strings.TrimSpace(r.URL.Query().Get("module"))
	switch module {
	case "topic", "scene", "scene_job", "story":
	default:
		httpx.Error(w, http.StatusBadRequest, "invalid_module", "module 必须是 topic/story/scene/scene_job")
		return
	}
	var parent int64
	if v, err := parsePositive(r.URL.Query().Get("parent")); err == nil {
		parent = v
	}
	cats, err := s.enabledCategories(module, parent)
	if err != nil {
		s.writeErr(w, err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"module": module, "parent": parent, "categories": cats})
}

// handleSceneCategories serves the enabled scene-grid categories to the mini-program.
func (s *Server) handleSceneCategories(w http.ResponseWriter, r *http.Request, u *store.User) {
	cats, err := s.enabledSceneCategories()
	if err != nil {
		s.writeErr(w, err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"scene_categories": cats})
}

// handleTopicsList 返回启用话题（前端「自由论述」模块列表页用，2026-12-03 批次C）。
func (s *Server) handleTopicsList(w http.ResponseWriter, r *http.Request, u *store.User) {
	limit := 20
	if v, err := parsePositive(r.URL.Query().Get("limit")); err == nil && v > 0 && v <= 50 {
		limit = int(v)
	}
	rows, err := s.db.Query(`SELECT id, title, body, COALESCE(tags,''), COALESCE(hint,''), COALESCE(ref_answer,'')
		FROM topics WHERE enabled=1`+excludeDailyBank+` ORDER BY id LIMIT ?`, limit)
	if err != nil {
		s.writeErr(w, err)
		return
	}
	defer rows.Close()
	list := make([]topicView, 0, limit)
	for rows.Next() {
		t, err := scanTopic(rows)
		if err != nil {
			s.writeErr(w, err)
			return
		}
		list = append(list, *t)
	}
	if err := rows.Err(); err != nil {
		s.writeErr(w, err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"topics": list, "total": len(list)})
}

func (s *Server) handleTopicRandom(w http.ResponseWriter, r *http.Request, u *store.User) {
	exclude := r.URL.Query().Get("exclude")
	var t *topicView
	var err error
	query := `SELECT id, title, body, COALESCE(tags,''), COALESCE(hint,''), COALESCE(ref_answer,'') FROM topics WHERE enabled=1` + excludeDailyBank
	if id, convErr := parsePositive(exclude); convErr == nil {
		t, err = scanTopic(s.db.QueryRow(query+` AND id<>? ORDER BY RANDOM() LIMIT 1`, id))
	} else {
		t, err = scanTopic(s.db.QueryRow(query + ` ORDER BY RANDOM() LIMIT 1`))
	}
	if errors.Is(err, store.ErrNotFound) {
		httpx.Error(w, http.StatusNotFound, "topic_not_found", "题库暂未配置话题")
		return
	}
	if err != nil {
		s.writeErr(w, err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"topic": t})
}

func parsePositive(raw string) (int64, error) {
	var v int64
	if raw == "" {
		return 0, errors.New("empty")
	}
	for _, c := range raw {
		if c < '0' || c > '9' {
			return 0, errors.New("not a number")
		}
		v = v*10 + int64(c-'0')
	}
	if v <= 0 {
		return 0, errors.New("not positive")
	}
	return v, nil
}

func (s *Server) handleTopicByID(w http.ResponseWriter, r *http.Request, u *store.User) {
	id, ok := pathID(r, "id")
	if !ok {
		httpx.Error(w, http.StatusBadRequest, "bad_id", "无效的话题 id")
		return
	}
	t, err := scanTopic(s.db.QueryRow(`SELECT id, title, body, COALESCE(tags,''), COALESCE(hint,''), COALESCE(ref_answer,'')
		FROM topics WHERE id=? AND enabled=1`, id))
	if errors.Is(err, store.ErrNotFound) {
		httpx.Error(w, http.StatusNotFound, "topic_not_found", "话题不存在")
		return
	}
	if err != nil {
		s.writeErr(w, err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"topic": t})
}

func (s *Server) handleStories(w http.ResponseWriter, r *http.Request, u *store.User) {
	rows, err := s.db.Query(`SELECT s.id, s.title, COALESCE(s.level,'入门'), COALESCE(s.read_seconds,120),
		COALESCE(s.content,'[]'), COALESCE(s.questions,'[]'), COALESCE(s.ref_answer,''), COALESCE(s.category_id,0), COALESCE(c.name,'')
		FROM stories s LEFT JOIN categories c ON c.id = s.category_id
		WHERE s.enabled=1 ORDER BY s.sort, s.id`)
	if err != nil {
		s.writeErr(w, err)
		return
	}
	defer rows.Close()
	out := make([]storyView, 0)
	for rows.Next() {
		st, err := scanStory(rows)
		if err != nil {
			s.writeErr(w, err)
			return
		}
		out = append(out, *st)
	}
	if err := rows.Err(); err != nil {
		s.writeErr(w, err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"stories": out})
}

func (s *Server) handleStoryByID(w http.ResponseWriter, r *http.Request, u *store.User) {
	id, ok := pathID(r, "id")
	if !ok {
		httpx.Error(w, http.StatusBadRequest, "bad_id", "无效的故事 id")
		return
	}
	st, err := scanStory(s.db.QueryRow(`SELECT s.id, s.title, COALESCE(s.level,'入门'), COALESCE(s.read_seconds,120),
		COALESCE(s.content,'[]'), COALESCE(s.questions,'[]'), COALESCE(s.ref_answer,''), COALESCE(s.category_id,0), COALESCE(c.name,'')
		FROM stories s LEFT JOIN categories c ON c.id = s.category_id
		WHERE s.id=? AND s.enabled=1`, id))
	if errors.Is(err, store.ErrNotFound) {
		httpx.Error(w, http.StatusNotFound, "story_not_found", "故事不存在")
		return
	}
	if err != nil {
		s.writeErr(w, err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"story": st})
}

func (s *Server) handleScenes(w http.ResponseWriter, r *http.Request, u *store.User) {
	out, err := s.enabledScenes()
	if err != nil {
		s.writeErr(w, err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"scenes": out})
}

func (s *Server) handleTemplateCurrent(w http.ResponseWriter, r *http.Request, u *store.User) {
	t, err := scanTemplate(s.db.QueryRow(`SELECT id, name, formula, COALESCE(steps,'[]')
		FROM templates WHERE enabled=1 ORDER BY id LIMIT 1`))
	if errors.Is(err, store.ErrNotFound) {
		httpx.Error(w, http.StatusNotFound, "template_not_found", "结构模板暂未配置")
		return
	}
	if err != nil {
		s.writeErr(w, err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"template": t})
}
