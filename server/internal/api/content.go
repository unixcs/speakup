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
}

type sceneView struct {
	ID          int64           `json:"id"`
	Title       string          `json:"title"`
	Description string          `json:"description"`
	Opener      string          `json:"opener,omitempty"`
	RefAnswer   string          `json:"ref_answer,omitempty"`
	Category    string          `json:"category,omitempty"`
	Tips        json.RawMessage `json:"tips"`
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
	if err := s.Scan(&st.ID, &st.Title, &st.Level, &st.ReadSeconds, &content, &questions, &st.RefAnswer); err != nil {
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
	if err := s.Scan(&sc.ID, &sc.Title, &sc.Description, &sc.Opener, &sc.Category, &tips, &sc.RefAnswer); err != nil {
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
	topic, err := s.dailyContent()
	if err != nil {
		s.writeErr(w, err)
		return
	}
	scenes, err := s.enabledScenes()
	if err != nil {
		s.writeErr(w, err)
		return
	}
	sceneCats, err := s.enabledSceneCategories()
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
		"scenes":           scenes,
		"scene_categories": sceneCats,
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

// dailyContent 返回首页今日推荐：优先查 daily_picks 当日排期（第 9 独立模块，
// 可指定话题/场景/故事，后台排期页维护），当日未配置或内容已下架时回落随机话题。
// 返回 shape 统一为 {module,id,title,desc,...}，兼容小程序 goDaily 的 module 分流。
func (s *Server) dailyContent() (map[string]any, error) {
	today := store.Today()
	var module string
	var refID int64
	err := s.db.QueryRow(`SELECT module, ref_id FROM daily_picks WHERE pick_date=?`, today).
		Scan(&module, &refID)
	if err == nil {
		view := s.pickView(module, refID)
		if view != nil {
			return view, nil
		}
	} else if !errors.Is(err, sql.ErrNoRows) {
		return nil, err
	}
	// 回落：按年日轮换的随机话题（原 dailyTopic 逻辑）
	t, err := s.dailyTopic()
	if err != nil || t == nil {
		return nil, err
	}
	t.RefAnswer = "" // don't leak reference answers on the home card
	return map[string]any{
		"module": "topic", "id": t.ID, "title": t.Title, "body": t.Body,
		"tags": t.Tags, "hint": t.Hint, "icon": "💬",
	}, nil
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
			content, COALESCE(questions,'[]'), COALESCE(ref_answer,'')
			FROM stories WHERE id=? AND enabled=1`, refID).
			Scan(&st.ID, &st.Title, &st.Level, &st.ReadSeconds, &content, &questions, &st.RefAnswer)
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

func (s *Server) dailyTopic() (*topicView, error) {
	rows, err := s.db.Query(`SELECT id, title, body, COALESCE(tags,''), COALESCE(hint,''), COALESCE(ref_answer,'')
		FROM topics WHERE enabled=1 ORDER BY sort, id`)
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
func (s *Server) enabledScenes() ([]sceneView, error) {
	rows, err := s.db.Query(`SELECT id, title, description, COALESCE(opener,''), COALESCE(category,''), COALESCE(tips,'[]'), COALESCE(ref_answer,'')
		FROM scenes WHERE enabled=1 ORDER BY sort, id`)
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

// enabledSceneCategories returns the scene-grid categories (痛点文案在库，后台可改).
func (s *Server) enabledSceneCategories() ([]sceneCategoryView, error) {
	rows, err := s.db.Query(`SELECT id, name, COALESCE(emoji,''), COALESCE(description,'')
		FROM scene_categories WHERE enabled=1 ORDER BY sort, id`)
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
		FROM topics WHERE enabled=1 ORDER BY id LIMIT ?`, limit)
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
	query := `SELECT id, title, body, COALESCE(tags,''), COALESCE(hint,''), COALESCE(ref_answer,'') FROM topics WHERE enabled=1`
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
	rows, err := s.db.Query(`SELECT id, title, COALESCE(level,'入门'), COALESCE(read_seconds,120),
		COALESCE(content,'[]'), COALESCE(questions,'[]'), COALESCE(ref_answer,'')
		FROM stories WHERE enabled=1 ORDER BY sort, id`)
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
	st, err := scanStory(s.db.QueryRow(`SELECT id, title, COALESCE(level,'入门'), COALESCE(read_seconds,120),
		COALESCE(content,'[]'), COALESCE(questions,'[]'), COALESCE(ref_answer,'')
		FROM stories WHERE id=? AND enabled=1`, id))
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
