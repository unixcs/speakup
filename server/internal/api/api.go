package api

import (
	"database/sql"
	"encoding/json"
	"errors"
	"io/fs"
	"log"
	"net/http"
	"path"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/speakup/server/internal/asr"
	"github.com/speakup/server/internal/auth"
	"github.com/speakup/server/internal/config"
	"github.com/speakup/server/internal/httpx"
	"github.com/speakup/server/internal/review"
	"github.com/speakup/server/internal/store"
)

// Server holds every dependency used by the HTTP handlers.
type Server struct {
	db       *sql.DB
	cfg      config.Config
	auth     *auth.Manager
	llm      *review.Client
	asr      *asr.Client
	limiter  *httpx.Limiter
	audioDir string

	// Per-user write limiters for the expensive practice endpoints.
	createLimiter *httpx.Limiter
	finishLimiter *httpx.Limiter

	encMu   sync.Mutex
	encSeen map[int64]int
}

// New builds the API server. asrClient 可选（nil/未配置则跳过自动转写）。
func New(db *sql.DB, cfg config.Config, authMgr *auth.Manager, llm *review.Client, audioDir string, asrClient ...*asr.Client) *Server {
	var asrC *asr.Client
	if len(asrClient) > 0 {
		asrC = asrClient[0]
	}
	return &Server{
		db:            db,
		cfg:           cfg,
		auth:          authMgr,
		llm:           llm,
		asr:           asrC,
		limiter:       httpx.NewLimiter(30, time.Minute), // review: 30/min/user
		audioDir:      audioDir,
		createLimiter: httpx.NewLimiter(12, time.Minute),
		finishLimiter: httpx.NewLimiter(12, time.Minute),
		encSeen:       make(map[int64]int),
	}
}

// Router wires every route plus embedded static assets.
func (s *Server) Router(demoFS, adminFS fs.FS) http.Handler {
	mux := http.NewServeMux()

	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) {
		httpx.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "mock_ai": s.cfg.MockAI})
	})

	// Student auth
	mux.HandleFunc("POST /v1/auth/wx-login", s.handleWXLogin)
	mux.HandleFunc("POST /v1/auth/dev-login", s.handleDevLogin)
	mux.HandleFunc("POST /v1/auth/logout", s.handleLogout)
	mux.HandleFunc("GET /v1/me", s.withUser(s.handleMeGet))
	mux.HandleFunc("PUT /v1/me", s.withUser(s.handleMePut))

	// Content
	mux.HandleFunc("GET /v1/home", s.withUser(s.withGate(s.handleHome)))
	mux.HandleFunc("POST /v1/content/daily/swap", s.withUser(s.handleDailySwap))
	mux.HandleFunc("GET /v1/topics", s.withUser(s.withGate(s.handleTopicsList)))
	mux.HandleFunc("GET /v1/topics/random", s.withUser(s.withGate(s.handleTopicRandom)))
	mux.HandleFunc("GET /v1/topics/{id}", s.withUser(s.withGate(s.handleTopicByID)))
	mux.HandleFunc("GET /v1/stories", s.withUser(s.withGate(s.handleStories)))
	mux.HandleFunc("GET /v1/stories/{id}", s.withUser(s.withGate(s.handleStoryByID)))
	mux.HandleFunc("GET /v1/scenes", s.withUser(s.withGate(s.handleScenes)))
	mux.HandleFunc("GET /v1/templates/current", s.withUser(s.handleTemplateCurrent))
	// 门禁状态查询：客户端启动拉取，按 gate_enabled/activated/free_trial_left 渲染未激活卡。
	mux.HandleFunc("GET /v1/gate", s.withUser(s.handleGate))

	// Practice
	mux.HandleFunc("POST /v1/practice/rounds", s.withUser(s.handleRoundCreate))
	mux.HandleFunc("GET /v1/practice/rounds/{id}", s.withUser(s.handleRoundGet))
	mux.HandleFunc("POST /v1/practice/rounds/{id}/abandon", s.withUser(s.handleRoundAbandon))
	mux.HandleFunc("POST /v1/practice/rounds/{id}/finish", s.withUser(s.handleRoundFinish))
	mux.HandleFunc("POST /v1/practice/rounds/{id}/review", s.withUser(s.handleRoundReview))
	mux.HandleFunc("GET /v1/practice/rounds/{id}/audio/{n}", s.withUser(s.handleRoundAudio))
	mux.HandleFunc("POST /v1/practice/rounds/{id}/checkin", s.withUser(s.handleCheckin))

	// Quota / growth / member
	mux.HandleFunc("GET /v1/quota", s.withUser(s.handleQuota))
	mux.HandleFunc("GET /v1/growth/summary", s.withUser(s.handleGrowthSummary))
	mux.HandleFunc("GET /v1/growth/history", s.withUser(s.handleGrowthHistory))
	mux.HandleFunc("GET /v1/growth/checkins", s.withUser(s.handleCheckins))
	mux.HandleFunc("POST /v1/growth/plan/start", s.withUser(s.handlePlanStart))
	mux.HandleFunc("GET /v1/growth/poster", s.withUser(s.handlePoster))
	mux.HandleFunc("GET /v1/growth/encouragement/next", s.withUser(s.handleEncouragement))
	mux.HandleFunc("POST /v1/member/redeem", s.withUser(s.handleRedeem))
	mux.HandleFunc("POST /v1/subscriptions", s.withUser(s.handleSubscription))

	// Admin
	mux.HandleFunc("POST /admin/api/login", s.handleAdminLogin)
	mux.HandleFunc("GET /admin/api/stats", s.withAdmin(s.handleAdminStats))
	mux.HandleFunc("GET /admin/api/reconcile", s.withAdmin(s.handleAdminReconcile))
	mux.HandleFunc("GET /admin/api/users", s.withAdmin(s.handleAdminUsers))
	mux.HandleFunc("GET /admin/api/rounds", s.withAdmin(s.handleAdminRounds))
	mux.HandleFunc("GET /admin/api/topics", s.withAdmin(s.handleAdminTopics))
	mux.HandleFunc("POST /admin/api/topics", s.withAdmin(s.handleAdminTopics))
	mux.HandleFunc("PUT /admin/api/topics/{id}", s.withAdmin(s.handleAdminTopics))
	mux.HandleFunc("DELETE /admin/api/topics/{id}", s.withAdmin(s.handleAdminTopics))
	mux.HandleFunc("GET /admin/api/stories", s.withAdmin(s.handleAdminStories))
	mux.HandleFunc("POST /admin/api/stories", s.withAdmin(s.handleAdminStories))
	mux.HandleFunc("PUT /admin/api/stories/{id}", s.withAdmin(s.handleAdminStories))
	mux.HandleFunc("DELETE /admin/api/stories/{id}", s.withAdmin(s.handleAdminStories))
	mux.HandleFunc("GET /admin/api/scenes", s.withAdmin(s.handleAdminScenes))
	mux.HandleFunc("POST /admin/api/scenes", s.withAdmin(s.handleAdminScenes))
	mux.HandleFunc("PUT /admin/api/scenes/{id}", s.withAdmin(s.handleAdminScenes))
	// 批5 PRD §9：题目复制（批量建题）；草稿流走 PUT publish_draft/discard_draft 动作，不加新路由
	mux.HandleFunc("POST /admin/api/{table}/{id}/copy", s.withAdmin(s.handleAdminCopy))
	mux.HandleFunc("DELETE /admin/api/scenes/{id}", s.withAdmin(s.handleAdminScenes))
	mux.HandleFunc("GET /v1/scene-categories", s.withUser(s.withGate(s.handleSceneCategories)))
	mux.HandleFunc("GET /v1/categories", s.withUser(s.withGate(s.handleCategories)))
	mux.HandleFunc("GET /admin/api/scene-categories", s.withAdmin(s.handleAdminSceneCategories))
	mux.HandleFunc("POST /admin/api/scene-categories", s.withAdmin(s.handleAdminSceneCategories))
	mux.HandleFunc("PUT /admin/api/scene-categories/{id}", s.withAdmin(s.handleAdminSceneCategories))
	mux.HandleFunc("DELETE /admin/api/scene-categories/{id}", s.withAdmin(s.handleAdminSceneCategories))
	// 批3 PRD §3/§9：小类目通用 CRUD（三库，每库≤10，删前迁移）
	mux.HandleFunc("GET /admin/api/categories", s.withAdmin(s.handleAdminCategories))
	mux.HandleFunc("POST /admin/api/categories", s.withAdmin(s.handleAdminCategories))
	mux.HandleFunc("PUT /admin/api/categories/{id}", s.withAdmin(s.handleAdminCategories))
	mux.HandleFunc("DELETE /admin/api/categories/{id}", s.withAdmin(s.handleAdminCategories))
	// 批4 PRD §9：今日推荐专属题池管理
	mux.HandleFunc("GET /admin/api/daily-pool", s.withAdmin(s.handleAdminDailyPool))
	mux.HandleFunc("POST /admin/api/daily-pool", s.withAdmin(s.handleAdminDailyPool))
	mux.HandleFunc("DELETE /admin/api/daily-pool/{id}", s.withAdmin(s.handleAdminDailyPool))
	mux.HandleFunc("GET /admin/api/templates", s.withAdmin(s.handleAdminTemplates))
	mux.HandleFunc("POST /admin/api/templates", s.withAdmin(s.handleAdminTemplates))
	mux.HandleFunc("PUT /admin/api/templates/{id}", s.withAdmin(s.handleAdminTemplates))
	mux.HandleFunc("DELETE /admin/api/templates/{id}", s.withAdmin(s.handleAdminTemplates))
	mux.HandleFunc("POST /admin/api/codes/generate", s.withAdmin(s.handleAdminCodeGenerate))
	mux.HandleFunc("GET /admin/api/codes", s.withAdmin(s.handleAdminCodes))

	// 批次D：审核与门禁面板——三开关 + 免费试用次数（D1/D3/D4）
	mux.HandleFunc("GET /admin/api/settings", s.withAdmin(s.handleAdminSettingsGet))
	mux.HandleFunc("PUT /admin/api/settings", s.withAdmin(s.handleAdminSettingsPut))

	// 商家后台 P0 四件套（2026-12-02）：用户下钻 / 抽检台 / 额度看板 / 每日精选
	mux.HandleFunc("GET /admin/api/users/{id}", s.withAdmin(s.handleAdminUserByID))
	// 订阅与次数管理（2026-12-10）：月卡/年卡/自定义天数/自定义次数/撤销会员
	mux.HandleFunc("PATCH /admin/api/users/{id}", s.withAdmin(s.handleAdminUserUpdate))
	mux.HandleFunc("GET /admin/api/audit/rounds", s.withAdmin(s.handleAdminAuditRounds))
	mux.HandleFunc("PUT /admin/api/rounds/{id}/flag", s.withAdmin(s.handleAdminRoundFlag))
	mux.HandleFunc("GET /admin/api/quota-stats", s.withAdmin(s.handleAdminQuotaStats))
	mux.HandleFunc("GET /admin/api/daily-picks", s.withAdmin(s.handleAdminDailyPicks))
	mux.HandleFunc("POST /admin/api/daily-picks", s.withAdmin(s.handleAdminDailyPicks))
	mux.HandleFunc("PUT /admin/api/daily-picks/{id}", s.withAdmin(s.handleAdminDailyPickByID))
	mux.HandleFunc("DELETE /admin/api/daily-picks/{id}", s.withAdmin(s.handleAdminDailyPickByID))

	// JSON 404 for unknown API paths (more specific than the static handlers).
	mux.HandleFunc("/v1/", func(w http.ResponseWriter, r *http.Request) {
		httpx.Error(w, http.StatusNotFound, "not_found", "接口不存在")
	})
	mux.HandleFunc("/admin/api/", func(w http.ResponseWriter, r *http.Request) {
		httpx.Error(w, http.StatusNotFound, "not_found", "接口不存在")
	})
	// /admin/api without the trailing slash must 404 as JSON too, instead of
	// falling through to the admin SPA fallback.
	mux.HandleFunc("/admin/api", func(w http.ResponseWriter, r *http.Request) {
		httpx.Error(w, http.StatusNotFound, "not_found", "接口不存在")
	})

	// Embedded static apps.
	if demoFS != nil {
		mux.Handle("/", staticHeaders(spaHandler(demoFS, ""), "SAMEORIGIN"))
	}
	if adminFS != nil {
		mux.HandleFunc("GET /admin", func(w http.ResponseWriter, r *http.Request) {
			http.Redirect(w, r, "/admin/", http.StatusFound)
		})
		mux.Handle("/admin/", staticHeaders(spaHandler(adminFS, "/admin"), "DENY"))
	}

	return recoverMW(mux)
}

// staticHeaders hardens static responses: no MIME sniffing, no cross-origin
// framing (the demo page may frame itself, the admin SPA may not).
func staticHeaders(next http.Handler, frameOption string) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("X-Frame-Options", frameOption)
		next.ServeHTTP(w, r)
	})
}

func spaHandler(fsys fs.FS, prefix string) http.Handler {
	fileServer := http.FileServer(http.FS(fsys))
	index, err := fs.ReadFile(fsys, "index.html")
	if err != nil {
		index = []byte("<!doctype html><title>speakup</title>")
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		p := strings.TrimPrefix(r.URL.Path, prefix)
		if p == "" || p == "/" {
			p = "/index.html"
		}
		clean := path.Clean("/" + strings.TrimPrefix(p, "/"))
		if clean == "/" {
			clean = "/index.html"
		}
		if st, statErr := fs.Stat(fsys, strings.TrimPrefix(clean, "/")); statErr == nil && !st.IsDir() {
			http.StripPrefix(prefix, fileServer).ServeHTTP(w, r)
			return
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write(index)
	})
}

func recoverMW(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		defer func() {
			if rec := recover(); rec != nil {
				log.Printf("api: panic on %s %s: %v", r.Method, r.URL.Path, rec)
				httpx.Error(w, http.StatusInternalServerError, "internal_error", "服务暂时不可用")
			}
		}()
		next.ServeHTTP(w, r)
	})
}

type userHandler func(w http.ResponseWriter, r *http.Request, u *store.User)

func bearerToken(r *http.Request) string {
	h := r.Header.Get("Authorization")
	if len(h) > 7 && strings.EqualFold(h[:7], "bearer ") {
		return strings.TrimSpace(h[7:])
	}
	return ""
}

func (s *Server) withUser(h userHandler) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		u, err := s.auth.UserByToken(bearerToken(r))
		if err != nil {
			s.writeAuthError(w, err)
			return
		}
		h(w, r, u)
	}
}

func (s *Server) withAdmin(h http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !s.auth.AdminValid(r.Header.Get("X-Admin-Token")) {
			httpx.Error(w, http.StatusUnauthorized, "admin_unauthorized", "后台登录已失效")
			return
		}
		h(w, r)
	}
}

func (s *Server) writeAuthError(w http.ResponseWriter, err error) {
	var ae *auth.Error
	if errors.As(err, &ae) {
		httpx.Error(w, ae.Status, ae.Code, ae.Message)
		return
	}
	log.Printf("api: auth error: %v", err)
	httpx.Error(w, http.StatusInternalServerError, "internal_error", "服务暂时不可用")
}

func (s *Server) writeErr(w http.ResponseWriter, err error) {
	if errors.Is(err, store.ErrNotFound) {
		httpx.Error(w, http.StatusNotFound, "not_found", "资源不存在")
		return
	}
	log.Printf("api: internal error: %v", err)
	httpx.Error(w, http.StatusInternalServerError, "internal_error", "服务暂时不可用")
}

func decodeBody(w http.ResponseWriter, r *http.Request, dst any) bool {
	r.Body = http.MaxBytesReader(w, r.Body, 1<<20)
	if err := json.NewDecoder(r.Body).Decode(dst); err != nil {
		httpx.Error(w, http.StatusBadRequest, "bad_request", "请求体格式错误")
		return false
	}
	return true
}

func pathID(r *http.Request, name string) (int64, bool) {
	raw := r.PathValue(name)
	id, err := strconv.ParseInt(raw, 10, 64)
	if err != nil || id <= 0 {
		return 0, false
	}
	return id, true
}

// ---------------- auth handlers ----------------

type wxLoginReq struct {
	Code string `json:"code"`
}

func (s *Server) handleWXLogin(w http.ResponseWriter, r *http.Request) {
	var req wxLoginReq
	if !decodeBody(w, r, &req) {
		return
	}
	token, user, err := s.auth.WxLogin(r.Context(), req.Code)
	if err != nil {
		s.writeAuthError(w, err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"token": token, "user": s.userView(user)})
}

type devLoginReq struct {
	DeviceID string `json:"device_id"`
}

func (s *Server) handleDevLogin(w http.ResponseWriter, r *http.Request) {
	var req devLoginReq
	if !decodeBody(w, r, &req) {
		return
	}
	token, user, err := s.auth.DevLogin(req.DeviceID, httpx.ClientIP(r))
	if err != nil {
		s.writeAuthError(w, err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"token": token, "user": s.userView(user)})
}

func (s *Server) handleLogout(w http.ResponseWriter, r *http.Request) {
	token := bearerToken(r)
	if token != "" {
		if err := s.auth.Logout(token); err != nil {
			s.writeErr(w, err)
			return
		}
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) userView(u *store.User) map[string]any {
	today := store.Today()
	return map[string]any{
		"id":              u.ID,
		"nickname":        u.Nickname,
		"is_demo":         u.IsDemo,
		"is_member":       u.IsMember(today),
		"member_until":    u.MemberUntil,
		"plan_start_date": u.PlanStartDate,
		"created_at":      u.CreatedAt,
	}
}

func (s *Server) handleMeGet(w http.ResponseWriter, r *http.Request, u *store.User) {
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"user": s.userView(u)})
}

type mePutReq struct {
	Nickname string `json:"nickname"`
}

func (s *Server) handleMePut(w http.ResponseWriter, r *http.Request, u *store.User) {
	var req mePutReq
	if !decodeBody(w, r, &req) {
		return
	}
	name := strings.TrimSpace(req.Nickname)
	if len([]rune(name)) > 32 {
		name = string([]rune(name)[:32])
	}
	if err := store.UpdateNickname(s.db, u.ID, name); err != nil {
		s.writeErr(w, err)
		return
	}
	u.Nickname = name
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"user": s.userView(u)})
}

// ---------------- admin auth ----------------

type adminLoginReq struct {
	Password string `json:"password"`
}

func (s *Server) handleAdminLogin(w http.ResponseWriter, r *http.Request) {
	var req adminLoginReq
	if !decodeBody(w, r, &req) {
		return
	}
	token, err := s.auth.AdminLogin(req.Password, httpx.ClientIP(r))
	if err != nil {
		s.writeAuthError(w, err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"token": token})
}
