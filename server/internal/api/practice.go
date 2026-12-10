package api

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"math"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
	"unicode"

	"github.com/speakup/server/internal/asr"
	"github.com/speakup/server/internal/httpx"
	"github.com/speakup/server/internal/ledger"
	"github.com/speakup/server/internal/mp3"
	"github.com/speakup/server/internal/review"
	"github.com/speakup/server/internal/settings"
	"github.com/speakup/server/internal/store"
)

const (
	maxUploadBytes = 20 << 20
	maxTranscript  = 8000
	minTranscript  = 10
	// minDurationSec：2026-12-08 PRD v2 拍板——旧 2026-12-03「下限 30s」口径作废，可提交门槛统一下调至 10s
	// （建议表达 30–180s 仅为文案口径，服务端只卡 10s 硬门槛）；上限 3min 由客户端自动停止。
	minDurationSec = 10
	// maxEstimatedSeconds caps the 48 kbps fallback estimate: a payload whose
	// duration can only be guessed must not be allowed to claim an arbitrary
	// length (the estimate is bytes/bitrate, so it is trivially inflatable).
	maxEstimatedSeconds = 200
	// durationTolerance absorbs per-segment onStop jitter on real devices.
	durationTolerance = 3.0
)

type snapshot struct {
	Module      string          `json:"module"`
	Title       string          `json:"title"`
	Body        string          `json:"body"`
	Custom      int             `json:"custom,omitempty"` // 自选材料标记（SCHEMA 12-15 行：后台区分用）
	Tags        string          `json:"tags,omitempty"`
	Hint        string          `json:"hint,omitempty"`
	RefAnswer   string          `json:"ref_answer,omitempty"`
	RefNote     string          `json:"ref_note,omitempty"`
	Level       string          `json:"level,omitempty"`
	ReadSeconds int             `json:"read_seconds,omitempty"`
	Content     json.RawMessage `json:"content,omitempty"`
	Questions   json.RawMessage `json:"questions,omitempty"`
	Description string          `json:"description,omitempty"`
	Opener      string          `json:"opener,omitempty"`
	Tips        json.RawMessage `json:"tips,omitempty"`
	Formula     string          `json:"formula,omitempty"`
	Steps       json.RawMessage `json:"steps,omitempty"`
}

type round struct {
	ID            int64
	UserID        int64
	RoundNo       int
	Module        string
	RefID         int64
	TopicSnapshot string
	Status        string
	DurationSec   int
	AudioFiles    string
	Transcript    string
	Invalid       bool
	ErrorCode     string
	AttemptCount  int
	RefundedAt    string
	Committed     bool
	Source        string
	CreatedAt     string
	UpdatedAt     string
}

const roundColumns = `id, user_id, round_no, module, ref_id, topic_snapshot, status,
	COALESCE(duration_sec,0), COALESCE(audio_files,''), COALESCE(transcript,''), COALESCE(invalid,0),
	COALESCE(error_code,''), COALESCE(attempt_count,0), COALESCE(refunded_at,''), created_at, updated_at,
	COALESCE(committed,0), COALESCE(source,'')`

func scanRound(s interface{ Scan(...any) error }) (*round, error) {
	var rd round
	var invalid, committed int
	err := s.Scan(&rd.ID, &rd.UserID, &rd.RoundNo, &rd.Module, &rd.RefID, &rd.TopicSnapshot, &rd.Status,
		&rd.DurationSec, &rd.AudioFiles, &rd.Transcript, &invalid, &rd.ErrorCode, &rd.AttemptCount,
		&rd.RefundedAt, &rd.CreatedAt, &rd.UpdatedAt, &committed, &rd.Source)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, store.ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	rd.Invalid = invalid != 0
	rd.Committed = committed != 0
	return &rd, nil
}

func (s *Server) loadRound(id, userID int64) (*round, error) {
	return scanRound(s.db.QueryRow(`SELECT `+roundColumns+` FROM rounds WHERE id=? AND user_id=?`, id, userID))
}

func (s *Server) loadRoundByID(id int64) (*round, error) {
	return scanRound(s.db.QueryRow(`SELECT `+roundColumns+` FROM rounds WHERE id=?`, id))
}

func audioNames(raw string) []string {
	if strings.TrimSpace(raw) == "" {
		return nil
	}
	var names []string
	if err := json.Unmarshal([]byte(raw), &names); err != nil {
		return nil
	}
	return names
}

// removeAudio deletes the round's on-disk audio segments. Names are
// server-generated; anything that is not a bare filename is skipped so a
// corrupted column can never escape the audio directory.
func (s *Server) removeAudio(raw string) {
	for _, name := range audioNames(raw) {
		if name == "" || filepath.Base(name) != name {
			continue
		}
		if err := os.Remove(filepath.Join(s.audioDir, name)); err != nil && !errors.Is(err, os.ErrNotExist) {
			log.Printf("api: remove audio %s: %v", name, err)
		}
	}
}

func (s *Server) roundView(rd *round) map[string]any {
	var snap snapshot
	_ = json.Unmarshal([]byte(rd.TopicSnapshot), &snap)
	view := map[string]any{
		"id":             rd.ID,
		"user_id":        rd.UserID,
		"round_no":       rd.RoundNo,
		"module":         rd.Module,
		"ref_id":         rd.RefID,
		"status":         rd.Status,
		"duration_sec":   rd.DurationSec,
		"transcript":     rd.Transcript,
		"invalid":        rd.Invalid,
		"attempt_count":  rd.AttemptCount,
		"audio_segments": len(audioNames(rd.AudioFiles)),
		"topic_title":    snap.Title,
		"topic_snapshot": json.RawMessage(rd.TopicSnapshot),
		"refunded":       rd.RefundedAt != "",
		"retryable":      rd.Status == "failed" && rd.AttemptCount < 3,
		"created_at":     rd.CreatedAt,
		"updated_at":     rd.UpdatedAt,
	}
	if rd.ErrorCode != "" {
		view["error_code"] = rd.ErrorCode
	}
	return view
}

func (s *Server) loadSnapshot(module string, refID int64) (*snapshot, error) {
	switch module {
	case "topic":
		var snap snapshot
		var tags, hint, refAnswer string
		err := s.db.QueryRow(`SELECT title, body, COALESCE(tags,''), COALESCE(hint,''), COALESCE(ref_answer,'')
			FROM topics WHERE id=? AND enabled=1`, refID).Scan(&snap.Title, &snap.Body, &tags, &hint, &refAnswer)
		if errors.Is(err, sql.ErrNoRows) {
			return nil, store.ErrNotFound
		}
		if err != nil {
			return nil, err
		}
		snap.Module, snap.Tags, snap.Hint, snap.RefAnswer, snap.RefNote = module, tags, hint, refAnswer, hint
		return &snap, nil
	case "story":
		var snap snapshot
		var content, questions string
		err := s.db.QueryRow(`SELECT title, COALESCE(level,'入门'), COALESCE(read_seconds,120),
			COALESCE(content,'[]'), COALESCE(questions,'[]'), COALESCE(ref_answer,'')
			FROM stories WHERE id=? AND enabled=1`, refID).
			Scan(&snap.Title, &snap.Level, &snap.ReadSeconds, &content, &questions, &snap.RefAnswer)
		if errors.Is(err, sql.ErrNoRows) {
			return nil, store.ErrNotFound
		}
		if err != nil {
			return nil, err
		}
		snap.Module = module
		snap.Content = rawJSON(content, "[]")
		snap.Questions = rawJSON(questions, "[]")
		snap.Body = content
		return &snap, nil
	case "scene":
		var snap snapshot
		var tips, refAnswer string
		// ref_answer（v5 起后台可录入的场景示范回答）要进快照：review 用它做参考依据，报告页展示
		err := s.db.QueryRow(`SELECT title, description, COALESCE(opener,''), COALESCE(tips,'[]'), COALESCE(ref_answer,'')
			FROM scenes WHERE id=? AND enabled=1`, refID).
			Scan(&snap.Title, &snap.Description, &snap.Opener, &tips, &refAnswer)
		if errors.Is(err, sql.ErrNoRows) {
			return nil, store.ErrNotFound
		}
		if err != nil {
			return nil, err
		}
		snap.Module = module
		snap.Tips = rawJSON(tips, "[]")
		snap.Body = snap.Description
		snap.RefAnswer = refAnswer
		snap.RefNote = tips
		return &snap, nil
	case "structure":
		var snap snapshot
		var steps string
		err := s.db.QueryRow(`SELECT name, formula, COALESCE(steps,'[]') FROM templates WHERE id=? AND enabled=1`, refID).
			Scan(&snap.Title, &snap.Formula, &steps)
		if errors.Is(err, sql.ErrNoRows) {
			return nil, store.ErrNotFound
		}
		if err != nil {
			return nil, err
		}
		snap.Module = module
		snap.Steps = rawJSON(steps, "[]")
		snap.Body = snap.Formula
		snap.RefNote = snap.Formula
		return &snap, nil
	}
	return nil, fmt.Errorf("unknown module %q", module)
}

type createRoundReq struct {
	Module  string `json:"module"`
	RefID   int64  `json:"ref_id"`
	Title   string `json:"title"`
	Article string `json:"article"`
	// 来源路由（PRD v2 §10）：今日推荐入口传 "daily"，题库/自选不传。白名单外的值一律丢弃。
	Source string `json:"source"`
}

// 自选材料（复述自己的材料，2026-12-07 龙哥拍板，PRD §2.2 / SCHEMA 12-15 行）：
// module='story' + ref_id<=0，材料全文仅存 topic_snapshot（custom=1 标记），
// 不入 stories 表、不入公共题库；正文仅本次练习使用，报告由 snapshot.Body 喂 LLM。
const (
	customTitleMaxRunes   = 80
	customBodyMinRunes    = 30
	customBodyMaxRunes    = 800
	customBodyMaxRawBytes = 1 << 16 // 64KB 原文上限（正文最多 800 非空白字，标点空白宽松余量）
)

// 非空白字符计数：与客户端（demo count = article.replace(/\s/g,”).length）同口径
func countNonSpace(s string) int {
	n := 0
	for _, r := range s {
		if !unicode.IsSpace(r) {
			n++
		}
	}
	return n
}

// buildCustomSnapshot 构造自选材料快照；校验失败返回用户可读的错误码。
// truncateRunes 按 rune 数截断（审查 A2：materials/check 预检入口限长，
// 与 buildCustomSnapshot 的 customTitleMaxRunes/customBodyMaxRunes 同口径）。
func truncateRunes(s string, max int) string {
	if max <= 0 {
		return ""
	}
	r := []rune(s)
	if len(r) <= max {
		return s
	}
	return string(r[:max])
}

func buildCustomSnapshot(req createRoundReq) (*snapshot, string, string) {
	title := strings.TrimSpace(req.Title)
	body := strings.TrimSpace(req.Article)
	if len(title) > customTitleMaxRunes*4 || len(body) > customBodyMaxRawBytes {
		return nil, "invalid_article", "材料过长"
	}
	if n := countNonSpace(body); n < customBodyMinRunes || n > customBodyMaxRunes {
		return nil, "invalid_article", fmt.Sprintf("材料正文需为 %d–%d 字，目前 %d 字。", customBodyMinRunes, customBodyMaxRunes, n)
	}
	if len([]rune(title)) > customTitleMaxRunes {
		return nil, "invalid_title", "材料标题最多 80 字"
	}
	// 材料按段落拆开存 Content（客户端 story 快照的 paragraphs 口径），Body 存全文喂点评
	paras := strings.FieldsFunc(body, func(r rune) bool { return r == '\n' || r == '\r' })
	if len(paras) == 0 {
		paras = []string{body}
	}
	contentJSON, _ := json.Marshal(paras)
	snap := &snapshot{
		Module:      "story",
		Title:       title,
		Body:        body,
		Custom:      1,
		Content:     contentJSON,
		ReadSeconds: 60,
	}
	return snap, "", ""
}

// roundSource 白名单化客户端传入的来源（PRD v2 §10）：只认今日推荐入口 daily，其余归空。
func roundSource(raw string) string {
	if strings.TrimSpace(raw) == "daily" {
		return "daily"
	}
	return ""
}

// handleMaterialCheck 导入材料违规预检（龙哥需求 12）：复用建轮次同款 checkModeration
// （标题+正文都审），把原本录音阶段才首次出现的违规提醒提前到导入页「开始练习」处。
// 422 的 message/category/excerpt/suggestion 与建轮次口径完全一致。
// 网络层失败由客户端 fail-open（服务端建轮次时还有一次兜底检查）。
func (s *Server) handleMaterialCheck(w http.ResponseWriter, r *http.Request, u *store.User) {
	// 审查 A2：预检是纯 CPU（词表扫描+正则），原本无限制——单 token 50rps×1MB 就能
	// 打满多核。先限速，再把长度截到与建轮次自定义材料同口径（标题 80/正文 800）。
	if !s.checkLimiter.Allow(strconv.FormatInt(u.ID, 10)) {
		httpx.Error(w, http.StatusTooManyRequests, "rate_limited", "检测过于频繁，请稍后再试")
		return
	}
	var req struct {
		Title   string `json:"title"`
		Article string `json:"article"`
	}
	if !decodeBody(w, r, &req) {
		return
	}
	req.Title = truncateRunes(req.Title, 80)
	req.Article = truncateRunes(req.Article, 800)
	if v := checkModeration(req.Title, req.Article); v != nil {
		httpx.ErrorWithDetails(w, http.StatusUnprocessableEntity, "material_violation",
			moderationMessage(v), map[string]any{
				"category":   v.Category,
				"excerpt":    v.Excerpt,
				"suggestion": v.Suggestion,
			})
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleRoundCreate(w http.ResponseWriter, r *http.Request, u *store.User) {
	if !s.createLimiter.Allow(strconv.FormatInt(u.ID, 10)) {
		httpx.Error(w, http.StatusTooManyRequests, "rate_limited", "创建轮次过于频繁，请稍后再试")
		return
	}
	var req createRoundReq
	if !decodeBody(w, r, &req) {
		return
	}
	module := strings.TrimSpace(req.Module)
	switch module {
	case "topic", "story", "scene":
	default:
		// structure 收紧（审查 B3）：小程序不产 structure 轮次，growth/history 的
		// EXISTS 分支也不含 templates——留着只会成为不可见轮次+快照泄露面
		httpx.Error(w, http.StatusBadRequest, "invalid_module", "module 必须是 topic/story/scene")
		return
	}
	if req.RefID > 0 && s.gateLocked(u) {
		// 门禁（审查 S1）：锁定态（试用耗尽）不能借建轮次读题——loadSnapshot 会把
		// 题干+参考答案全量装进 roundView 下发，等价于绕过内容路由的 withGate。
		// 自选材料（ref_id<=0）不拦：练用户自己的内容不算泄露题库。
		httpx.Error(w, http.StatusForbidden, "gate_locked", "请先激活会员，解锁全部练习内容")
		return
	}
	var snap *snapshot
	if req.RefID <= 0 {
		// 自选材料：只有 story 模块允许 ref_id<=0（其它模块没有这个形态）
		if module != "story" {
			httpx.Error(w, http.StatusBadRequest, "invalid_ref", "ref_id 无效")
			return
		}
		var ecode, emsg string
		snap, ecode, emsg = buildCustomSnapshot(req)
		if snap == nil {
			httpx.Error(w, http.StatusBadRequest, ecode, emsg)
			return
		}
		// 批次G：六类违规审核（色情低俗/暴力恐怖/违法违规/仇恨歧视/政治敏感/侵权抄袭），
		// 标题与正文都审；命中 422 material_violation，details 带类别/原文片段/修改建议。
		if v := checkModeration(snap.Title, snap.Body); v != nil {
			httpx.ErrorWithDetails(w, http.StatusUnprocessableEntity, "material_violation",
				moderationMessage(v), map[string]any{
					"category":   v.Category,
					"excerpt":    v.Excerpt,
					"suggestion": v.Suggestion,
				})
			return
		}
	} else {
		var err error
		snap, err = s.loadSnapshot(module, req.RefID)
		if errors.Is(err, store.ErrNotFound) {
			httpx.Error(w, http.StatusNotFound, "content_not_found", "训练内容不存在或已下架")
			return
		}
		if err != nil {
			s.writeErr(w, err)
			return
		}
	}

	// Existing active round wins for the SAME topic: recording/recorded returns it, reviewing is 409.
	// A leftover round for a DIFFERENT topic (user backed out of another question without
	// submitting) is voided first — returning it would make the client upload this question's
	// audio to the old question's round and review/charge against the wrong snapshot.
	existing, err := s.activeRound(u.ID)
	if err != nil {
		s.writeErr(w, err)
		return
	}
	if existing != nil {
		sameTopic := existing.Module == module && existing.RefID == req.RefID
		// 自选材料（ref_id<=0）每次导入都是新材料：同 ref_id(=0) 不代表同材料，
		// 旧活跃轮次一律作废重建，否则新材料录音会传到旧材料的轮次上、按旧快照点评。
		custom := req.RefID <= 0
		if existing.Status == "reviewing" || (sameTopic && !custom) {
			s.respondActive(w, existing)
			return
		}
		voided, err := s.voidRound(existing)
		if err != nil {
			s.writeErr(w, err)
			return
		}
		if !voided {
			// Lost a race (the round just moved on): only a reviewing round may block.
			latest, err := s.activeRound(u.ID)
			if err != nil {
				s.writeErr(w, err)
				return
			}
			if latest != nil && latest.Status == "reviewing" {
				s.respondActive(w, latest)
				return
			}
		}
	}

	snapJSON, err := json.Marshal(snap)
	if err != nil {
		s.writeErr(w, err)
		return
	}
	now := store.NowUTC()
	tx, err := s.db.Begin()
	if err != nil {
		s.writeErr(w, err)
		return
	}
	defer tx.Rollback()
	var roundNo int
	if err := tx.QueryRow(`SELECT COALESCE(MAX(round_no),0)+1 FROM rounds WHERE user_id=?`, u.ID).Scan(&roundNo); err != nil {
		s.writeErr(w, err)
		return
	}
	res, err := tx.Exec(`INSERT INTO rounds (user_id, round_no, module, ref_id, topic_snapshot, status, source, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, 'recording', ?, ?, ?)`, u.ID, roundNo, module, req.RefID, string(snapJSON), roundSource(req.Source), now, now)
	if err != nil {
		// Lost a race against another create: return whatever is active now.
		tx.Rollback()
		if active, aerr := s.activeRound(u.ID); aerr == nil && active != nil {
			s.respondActive(w, active)
			return
		}
		s.writeErr(w, err)
		return
	}
	id, err := res.LastInsertId()
	if err != nil {
		s.writeErr(w, err)
		return
	}
	if err := tx.Commit(); err != nil {
		s.writeErr(w, err)
		return
	}
	rd, err := s.loadRoundByID(id)
	if err != nil {
		s.writeErr(w, err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"round": s.roundView(rd)})
}

func (s *Server) activeRound(userID int64) (*round, error) {
	rd, err := scanRound(s.db.QueryRow(`SELECT `+roundColumns+` FROM rounds
		WHERE user_id=? AND status IN ('recording','recorded','reviewing') ORDER BY id DESC LIMIT 1`, userID))
	if errors.Is(err, store.ErrNotFound) {
		return nil, nil
	}
	return rd, err
}

func (s *Server) respondActive(w http.ResponseWriter, rd *round) {
	if rd.Status == "reviewing" {
		httpx.Error(w, http.StatusConflict, "round_in_progress", "已有一轮正在点评中，请稍后查看报告")
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"round": s.roundView(rd)})
}

func (s *Server) handleRoundGet(w http.ResponseWriter, r *http.Request, u *store.User) {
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
	resp := map[string]any{
		"round":     s.roundView(rd),
		"refunded":  rd.RefundedAt != "",
		"retryable": rd.Status == "failed" && rd.AttemptCount < 3,
	}
	report, err := s.loadReport(rd.ID)
	if err != nil {
		s.writeErr(w, err)
		return
	}
	if report != nil {
		resp["report"] = report
	}
	httpx.WriteJSON(w, http.StatusOK, resp)
}

func (s *Server) loadReport(roundID int64) (map[string]any, error) {
	var total, degraded, latency int
	var badge, dims, praise, improvement, quote, nextTip, refAnswer, refNote, model, createdAt string
	err := s.db.QueryRow(`SELECT total, badge, dims, COALESCE(degraded,0), praise, improvement,
		COALESCE(quote,''), COALESCE(next_tip,''), COALESCE(ref_answer,''), COALESCE(ref_note,''),
		COALESCE(model,''), COALESCE(latency_ms,0), created_at
		FROM reports WHERE round_id=?`, roundID).
		Scan(&total, &badge, &dims, &degraded, &praise, &improvement, &quote, &nextTip, &refAnswer, &refNote, &model, &latency, &createdAt)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var parsedDims []review.Dim
	_ = json.Unmarshal([]byte(dims), &parsedDims)
	rep := map[string]any{
		"total":       total,
		"badge":       badge,
		"dims":        parsedDims,
		"degraded":    degraded != 0,
		"praise":      praise,
		"improvement": improvement,
		"quote":       quote,
		"next_tip":    nextTip,
		"ref_answer":  refAnswer,
		"ref_note":    refNote,
		"model":       model,
		"latency_ms":  latency,
		"created_at":  createdAt,
	}
	// 练习报告设置（2026-12-10 后台需求 5）：后台关闭的区块直接从响应里删掉，
	// 小程序报告页按字段缺省隐藏（wx:if !== undefined），无需发版即时生效。
	for _, pair := range []struct {
		key string
		on  bool
	}{
		{"praise", settings.ReportShowPraise()},
		{"improvement", settings.ReportShowImprovement()},
		{"quote", settings.ReportShowQuote()},
		{"next_tip", settings.ReportShowNextTip()},
		{"ref_answer", settings.ReportShowRefAnswer()},
		{"ref_note", settings.ReportShowRefAnswer()},
	} {
		if !pair.on {
			delete(rep, pair.key)
		}
	}
	return rep, nil
}

func (s *Server) handleRoundAbandon(w http.ResponseWriter, r *http.Request, u *store.User) {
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
	voided, err := s.voidRound(rd)
	if err != nil {
		s.writeErr(w, err)
		return
	}
	if voided {
		httpx.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
		return
	}
	httpx.Error(w, http.StatusConflict, "not_abandonable", "当前轮次不可放弃（点评中或已完成）")
}

// voidRound abandons a recording/recorded round and drops its audio in the same flow.
// Returns false when the round was no longer in an abandonable state (race with finish/review).
func (s *Server) voidRound(rd *round) (bool, error) {
	res, err := s.db.Exec(`UPDATE rounds SET status='void', updated_at=?
		WHERE id=? AND user_id=? AND status IN ('recording','recorded')`, store.NowUTC(), rd.ID, rd.UserID)
	if err != nil {
		return false, err
	}
	n, _ := res.RowsAffected()
	if n != 1 {
		return false, nil
	}
	s.removeAudio(rd.AudioFiles)
	if rd.AudioFiles != "" {
		if _, err := s.db.Exec(`UPDATE rounds SET audio_files='' WHERE id=?`, rd.ID); err != nil {
			log.Printf("api: clear audio_files for round %d: %v", rd.ID, err)
		}
	}
	return true, nil
}

func (s *Server) handleRoundFinish(w http.ResponseWriter, r *http.Request, u *store.User) {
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
	if rd.Status != "recording" && rd.Status != "recorded" {
		httpx.Error(w, http.StatusConflict, "not_finishable", "当前轮次不能提交录音")
		return
	}
	// Uploads are expensive: 12 finishes per minute per user is plenty.
	if !s.finishLimiter.Allow(strconv.FormatInt(u.ID, 10)) {
		httpx.Error(w, http.StatusTooManyRequests, "rate_limited", "提交过于频繁，请稍后再试")
		return
	}

	r.Body = http.MaxBytesReader(w, r.Body, maxUploadBytes)
	if err := r.ParseMultipartForm(8 << 20); err != nil {
		var maxErr *http.MaxBytesError
		if errors.As(err, &maxErr) {
			httpx.Error(w, http.StatusRequestEntityTooLarge, "payload_too_large", "音频总大小不能超过 20MB")
			return
		}
		httpx.Error(w, http.StatusBadRequest, "bad_multipart", "上传数据格式错误")
		return
	}
	defer r.MultipartForm.RemoveAll()

	files := r.MultipartForm.File["audio"]
	if len(files) == 0 {
		files = r.MultipartForm.File["audio[]"]
	}
	if len(files) == 0 {
		httpx.Error(w, http.StatusUnprocessableEntity, "audio_required", "请至少上传一段录音")
		return
	}

	var bufs [][]byte
	var totalSeconds float64
	estimated := false
	for _, fh := range files {
		f, err := fh.Open()
		if err != nil {
			httpx.Error(w, http.StatusBadRequest, "bad_audio", "音频文件无法读取")
			return
		}
		buf, err := io.ReadAll(io.LimitReader(f, maxUploadBytes+1))
		f.Close()
		if err != nil {
			httpx.Error(w, http.StatusBadRequest, "bad_audio", "音频文件无法读取")
			return
		}
		if len(buf) == 0 {
			httpx.Error(w, http.StatusUnprocessableEntity, "audio_required", "音频文件为空")
			return
		}
		sec, perr := mp3.Seconds(buf)
		if perr != nil {
			sec = mp3.Estimate48kbps(int64(len(buf)))
			if sec > maxEstimatedSeconds {
				httpx.Errorf(w, http.StatusUnprocessableEntity, "too_long",
					"录音文件无法解析且体积过大（估算 %.0f 秒），请缩短录音后重试", sec)
				return
			}
			estimated = true
		}
		totalSeconds += sec
		bufs = append(bufs, buf)
	}
	if estimated && totalSeconds > maxEstimatedSeconds {
		httpx.Errorf(w, http.StatusUnprocessableEntity, "too_long",
			"录音总时长过长（估算 %.0f 秒），请缩短录音后重试", totalSeconds)
		return
	}

	if totalSeconds < minDurationSec {
		// Keep the round re-recordable; record the failed validation trace.
		_, _ = s.db.Exec(`UPDATE rounds SET invalid=1, duration_sec=?, updated_at=? WHERE id=? AND user_id=? AND status IN ('recording','recorded')`,
			mp3.Clamp(totalSeconds), store.NowUTC(), id, u.ID)
		httpx.Errorf(w, http.StatusUnprocessableEntity, "too_short",
			"录音至少需要 %d 秒（服务端实测 %.1f 秒）", minDurationSec, totalSeconds)
		return
	}

	clientDur := 0.0
	if raw := strings.TrimSpace(r.FormValue("client_duration_sec")); raw != "" {
		if v, err := strconv.ParseFloat(raw, 64); err == nil && v > 0 {
			clientDur = v
		}
	}
	if estimated {
		// The 48 kbps fallback is only an upper-bound guess, so a missing or
		// invalid client duration leaves no trustworthy number at all.
		if clientDur <= 0 {
			httpx.Error(w, http.StatusUnprocessableEntity, "duration_mismatch",
				"无法确认录音时长（音频无法精确解析且未上报时长），请重新录制")
			return
		}
	} else if clientDur > 0 && math.Abs(clientDur-totalSeconds) > durationTolerance {
		httpx.Errorf(w, http.StatusUnprocessableEntity, "duration_mismatch",
			"客户端时长与服务端实测不一致（客户端 %.1f 秒，服务端 %.1f 秒）", clientDur, totalSeconds)
		return
	}

	transcript := review.SanitizeTranscript(strings.TrimSpace(r.FormValue("transcript")))
	runes := []rune(transcript)
	// 2026-12-03 批次C：ASR 可用时允许 transcript 为空（服务端 review 前自动转写）；
	// 但「传了又不达标」仍拒绝，mock 模式与未配 ASR 时行为不变。
	asrCapable := s.asr != nil && s.asr.Enabled() && !s.cfg.MockAI
	if len(runes) < minTranscript && !(asrCapable && len(runes) == 0) {
		httpx.Error(w, http.StatusUnprocessableEntity, "empty_transcript", "转写文本过短，请重新录制并完整表达")
		return
	}
	truncated := false
	if len(runes) > maxTranscript {
		runes = runes[:maxTranscript]
		transcript = string(runes)
		truncated = true
	}

	// Validation passed: replace the round's audio segments on disk.
	// MkdirAll：audio 目录被运维/测试脚本误删时不至于 500（防御性重建）。
	if err := os.MkdirAll(s.audioDir, 0o755); err != nil {
		s.writeErr(w, err)
		return
	}
	s.removeAudio(rd.AudioFiles)
	names := make([]string, 0, len(bufs))
	for i, buf := range bufs {
		name := fmt.Sprintf("%d-%02d.mp3", rd.ID, i+1)
		if err := os.WriteFile(filepath.Join(s.audioDir, name), buf, 0o600); err != nil {
			s.writeErr(w, err)
			return
		}
		names = append(names, name)
	}
	namesJSON, _ := json.Marshal(names)

	res, err := s.db.Exec(`UPDATE rounds SET status='recorded', invalid=0, duration_sec=?, audio_files=?,
		transcript=?, error_code='', updated_at=? WHERE id=? AND user_id=? AND status IN ('recording','recorded')`,
		mp3.Clamp(totalSeconds), string(namesJSON), transcript, store.NowUTC(), id, u.ID)
	if err != nil {
		s.writeErr(w, err)
		return
	}
	if n, _ := res.RowsAffected(); n != 1 {
		httpx.Error(w, http.StatusConflict, "not_finishable", "当前轮次状态已变化，请刷新")
		return
	}
	rd, err = s.loadRound(id, u.ID)
	if err != nil {
		s.writeErr(w, err)
		return
	}
	resp := map[string]any{"round": s.roundView(rd)}
	if estimated {
		resp["duration_estimated"] = true
	}
	if truncated {
		resp["truncated"] = true
	}
	httpx.WriteJSON(w, http.StatusOK, resp)
}

func (s *Server) handleRoundReview(w http.ResponseWriter, r *http.Request, u *store.User) {
	id, ok := pathID(r, "id")
	if !ok {
		httpx.Error(w, http.StatusBadRequest, "bad_id", "无效的轮次 id")
		return
	}
	if !s.limiter.Allow(strconv.FormatInt(u.ID, 10)) {
		httpx.Error(w, http.StatusTooManyRequests, "rate_limited", "点评请求过于频繁，请稍后再试")
		return
	}
	today := store.Today()
	now := store.NowUTC()
	tx, err := s.db.Begin()
	if err != nil {
		s.writeErr(w, err)
		return
	}
	defer tx.Rollback()

	res, err := tx.Exec(`UPDATE rounds SET status='reviewing', attempt_count=attempt_count+1, error_code='', updated_at=?
		WHERE id=? AND user_id=? AND status IN ('recorded','failed') AND attempt_count<3`, now, id, u.ID)
	if err != nil {
		s.writeErr(w, err)
		return
	}
	n, _ := res.RowsAffected()
	if n != 1 {
		tx.Rollback()
		rd, lerr := s.loadRound(id, u.ID)
		if errors.Is(lerr, store.ErrNotFound) {
			httpx.Error(w, http.StatusNotFound, "round_not_found", "轮次不存在")
			return
		}
		if lerr != nil {
			s.writeErr(w, lerr)
			return
		}
		code := "not_reviewable"
		msg := "当前轮次不能提交点评"
		if rd.Status == "reviewing" {
			code, msg = "already_reviewing", "这一轮已经在点评中"
		} else if rd.AttemptCount >= 3 {
			code, msg = "retry_limit", "这一轮点评重试次数已用完"
		}
		httpx.Error(w, http.StatusConflict, code, msg)
		return
	}
	if _, ok, err := ledger.Charge(tx, u.ID, id, today, settings.FreeTrialTotal()); err != nil {
		s.writeErr(w, err)
		return
	} else if !ok {
		tx.Rollback()
		httpx.Error(w, http.StatusPaymentRequired, "quota_exhausted", "点评额度已用完")
		return
	}
	if err := tx.Commit(); err != nil {
		s.writeErr(w, err)
		return
	}
	rd, err := s.loadRound(id, u.ID)
	if err != nil {
		s.writeErr(w, err)
		return
	}
	go s.runReview(rd)
	httpx.WriteJSON(w, http.StatusOK, map[string]any{
		"round":              s.roundView(rd),
		"poll_after_ms":      2000,
		"attempt_started_at": now,
	})
}

func (s *Server) runReview(rd *round) {
	var snap snapshot
	_ = json.Unmarshal([]byte(rd.TopicSnapshot), &snap)

	// 2026-12-03 批次C：transcript 为空时自动转写（录音→文字→AI 点评链路）。
	// ASR 失败＝FailRound 退款，录音保留，用户可手动补转写后重试。
	transcript := rd.Transcript
	if strings.TrimSpace(transcript) == "" && s.asr != nil && s.asr.Enabled() {
		text, err := s.transcribeRound(rd)
		if err != nil {
			code := asr.CodeOf(err)
			log.Printf("review: round %d asr failed: %s (%v)", rd.ID, code, err)
			if _, ferr := review.FailRound(s.db, rd.ID, code); ferr != nil {
				log.Printf("review: round %d refund after asr failure: %v", rd.ID, ferr)
			}
			return
		}
		transcript = review.SanitizeTranscript(text)
		if _, err := s.db.Exec(`UPDATE rounds SET transcript=?, updated_at=? WHERE id=?`,
			transcript, store.NowUTC(), rd.ID); err != nil {
			log.Printf("review: round %d save transcript: %v", rd.ID, err)
		}
	}

	ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
	defer cancel()
	rep, latency, model, err := s.llm.Generate(ctx, review.Request{
		Module:      rd.Module,
		Title:       snap.Title,
		Body:        snap.Body,
		RefAnswer:   snap.RefAnswer,
		Transcript:  transcript,
		DurationSec: rd.DurationSec,
	})
	if err != nil {
		code := review.CodeOf(err)
		log.Printf("review: round %d failed: %s (%v)", rd.ID, code, err)
		if _, ferr := review.FailRound(s.db, rd.ID, code); ferr != nil {
			log.Printf("review: round %d refund failed: %v", rd.ID, ferr)
		}
		// 失败轮次保留音频供重试/试听；janitor 24h 后兜底清理（PRD：音频只存储不计算）
		return
	}
	rep.RefAnswer = snap.RefAnswer
	rep.RefNote = snap.RefNote
	if err := s.saveReport(rd.ID, rep, latency, model); err != nil {
		log.Printf("review: round %d save report: %v", rd.ID, err)
		if _, ferr := review.FailRound(s.db, rd.ID, "report_save_failed"); ferr != nil {
			log.Printf("review: round %d refund after save failure: %v", rd.ID, ferr)
		}
	}
}

// transcribeRound 转写轮次的全部音频段并按序拼接（一般 1-2 段）。
func (s *Server) transcribeRound(rd *round) (string, error) {
	names := audioNames(rd.AudioFiles)
	parts := make([]string, 0, len(names))
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	for i, name := range names {
		data, err := os.ReadFile(filepath.Join(s.audioDir, name))
		if err != nil {
			return "", &asr.Error{Code: asr.CodeBadAudio, Err: err}
		}
		text, err := s.asr.Transcribe(ctx, data, name)
		if err != nil {
			return "", err
		}
		parts = append(parts, text)
		log.Printf("review: round %d segment %d/%d transcribed (%d bytes)", rd.ID, i+1, len(names), len(data))
	}
	return strings.Join(parts, "\n"), nil
}

func (s *Server) saveReport(roundID int64, rep *review.Report, latencyMS int, model string) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	res, err := tx.Exec(`UPDATE rounds SET status='reviewed', error_code='', updated_at=? WHERE id=? AND status='reviewing'`,
		store.NowUTC(), roundID)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n != 1 {
		// Not an error (the round was failed/voided meanwhile), but never silent.
		log.Printf("api: save report skipped: round %d is no longer reviewing", roundID)
		return nil
	}
	dimsJSON, err := json.Marshal(rep.Dims)
	if err != nil {
		return err
	}
	degraded := 0
	if rep.Degraded {
		degraded = 1
	}
	if _, err := tx.Exec(`INSERT INTO reports
		(round_id, total, badge, dims, degraded, praise, improvement, quote, next_tip,
		 ref_answer, ref_note, prompt_version, latency_ms, model, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(round_id) DO UPDATE SET
			total=excluded.total, badge=excluded.badge, dims=excluded.dims, degraded=excluded.degraded,
			praise=excluded.praise, improvement=excluded.improvement, quote=excluded.quote,
			next_tip=excluded.next_tip, ref_answer=excluded.ref_answer, ref_note=excluded.ref_note,
			prompt_version=excluded.prompt_version, latency_ms=excluded.latency_ms, model=excluded.model`,
		roundID, rep.Total, rep.Badge, string(dimsJSON), degraded, rep.Praise, rep.Improvement, rep.Quote,
		rep.NextTip, rep.RefAnswer, rep.RefNote, review.PromptVersion, latencyMS, model, store.NowUTC()); err != nil {
		return err
	}
	return tx.Commit()
}

func (s *Server) handleRoundAudio(w http.ResponseWriter, r *http.Request, u *store.User) {
	id, ok := pathID(r, "id")
	if !ok {
		httpx.Error(w, http.StatusBadRequest, "bad_id", "无效的轮次 id")
		return
	}
	n, ok := pathID(r, "n")
	if !ok {
		httpx.Error(w, http.StatusBadRequest, "bad_segment", "无效的音频段号")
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
	names := audioNames(rd.AudioFiles)
	if int(n) < 1 || int(n) > len(names) {
		httpx.Error(w, http.StatusNotFound, "audio_not_found", "音频不存在")
		return
	}
	name := names[n-1]
	if name == "" || filepath.Base(name) != name {
		httpx.Error(w, http.StatusNotFound, "audio_not_found", "音频不存在")
		return
	}
	full := filepath.Join(s.audioDir, name)
	f, err := os.Open(full)
	if err != nil {
		httpx.Error(w, http.StatusNotFound, "audio_not_found", "音频不存在")
		return
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil {
		s.writeErr(w, err)
		return
	}
	w.Header().Set("Content-Type", "audio/mpeg")
	w.Header().Set("Cache-Control", "private, max-age=3600")
	http.ServeContent(w, r, name, st.ModTime(), f)
}
