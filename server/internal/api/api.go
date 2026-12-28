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
	"unicode/utf8"

	"github.com/speakup/server/internal/asr"
	"github.com/speakup/server/internal/auth"
	"github.com/speakup/server/internal/config"
	"github.com/speakup/server/internal/httpx"
	"github.com/speakup/server/internal/review"
	"github.com/speakup/server/internal/store"
	"golang.org/x/crypto/bcrypt"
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
	visitLimiter  *httpx.Limiter
	sceneCatMu    sync.Mutex
	sceneCatSet   map[string]bool
	sceneCatAt    time.Time
	checkLimiter  *httpx.Limiter
	swapLimiter   *httpx.Limiter
	// 审查 F-05：queue/commit 虽为只读预取/确认落库，但 queue 每次全池扫描取卡面、
	// commit 写 user_daily，未激活用户也能无限刷（单 SQLite 连接易被放大打满）。
	queueLimiter  *httpx.Limiter
	commitLimiter *httpx.Limiter

	// 审查 F-20/F-19/F-21/F-26：写入口限流补全
	wxLoginLimiter  *httpx.Limiter // wx-login 按 IP（F-21）
	redeemLimiter   *httpx.Limiter // 兑换码防枚举（F-26）
	subLimiter      *httpx.Limiter // 订阅上报防刷表（F-19）
	meLimiter       *httpx.Limiter // PUT /v1/me（F-20）
	nicknameLimiter *httpx.Limiter // GET /v1/nickname/random（v0.2.62 与 PUT /v1/me 分桶：连点「换一个」曾共烧 10/min 桶致 429 假死）
	pwLimiter       *httpx.Limiter // 后台改密旧密码校验（F-23）

	// 意见反馈（2026-12-18 需求三）：提交 5 条/天/人、传图 20 张/天/人（防灌水/刷盘）
	feedbackLimiter      *httpx.Limiter
	feedbackImageLimiter *httpx.Limiter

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
		// 审查 A1/A2/B2：三个新接口原本只挂 withUser 无限速——visit 可刷表膨胀、
		// materials/check 纯 CPU 可被打满、swap 全池 RANDOM 扫描独占写槽
		visitLimiter:    httpx.NewLimiter(10, time.Minute),
		checkLimiter:    httpx.NewLimiter(10, time.Minute),
		swapLimiter:     httpx.NewLimiter(10, time.Minute),
		queueLimiter:    httpx.NewLimiter(20, time.Minute),
		commitLimiter:   httpx.NewLimiter(20, time.Minute),
		wxLoginLimiter:  httpx.NewLimiter(10, time.Minute),
		redeemLimiter:   httpx.NewLimiter(5, time.Minute),
		subLimiter:      httpx.NewLimiter(3, time.Minute),
		meLimiter:       httpx.NewLimiter(10, time.Minute),
		nicknameLimiter: httpx.NewLimiter(30, time.Minute),
		pwLimiter:       httpx.NewLimiter(5, 15*time.Minute),

		feedbackLimiter:      httpx.NewLimiter(5, 24*time.Hour),
		feedbackImageLimiter: httpx.NewLimiter(20, 24*time.Hour),

		encSeen: make(map[int64]int),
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
	// 批1 v2（2026-12-16 龙哥拍板）：/v1/home 摘出门禁——首页是橱窗，未激活用户
	// 也要能渲染今日推荐/模块卡/场景小类（练习动作由前端动作门拦截，
	// 建轮次读题仍被 practice.go S1 内部 gate 硬拦）。
	mux.HandleFunc("GET /v1/home", s.withUser(s.handleHome))
	mux.HandleFunc("POST /v1/content/daily/swap", s.withUser(s.handleDailySwap))
	// 今日推荐预取队列（沉浸式滑动换题）：只读预取 + 显式确认落库，两段式。
	// queue 不写 user_daily（预取即落库会导致卡面与服务端不一致，见 daily_queue.go 注释）。
	mux.HandleFunc("GET /v1/content/daily/queue", s.withUser(s.handleDailyQueue))
	mux.HandleFunc("POST /v1/content/daily/commit", s.withUser(s.handleDailyCommit))
	mux.HandleFunc("GET /v1/topics", s.withUser(s.withGate(s.handleTopicsList)))
	mux.HandleFunc("GET /v1/topics/random", s.withUser(s.withGate(s.handleTopicRandom)))
	mux.HandleFunc("GET /v1/topics/{id}", s.withUser(s.withGate(s.handleTopicByID)))
	mux.HandleFunc("GET /v1/stories", s.withUser(s.withGate(s.handleStories)))
	mux.HandleFunc("GET /v1/stories/{id}", s.withUser(s.withGate(s.handleStoryByID)))
	mux.HandleFunc("GET /v1/scenes", s.withUser(s.withGate(s.handleScenes)))
	mux.HandleFunc("GET /v1/templates/current", s.withUser(s.withGate(s.handleTemplateCurrent))) // 审查 F-27：内容接口补门禁
	// 门禁状态查询：客户端启动拉取，按 gate_enabled/activated/free_trial_left 渲染未激活卡。
	mux.HandleFunc("GET /v1/gate", s.withUser(s.handleGate))

	// 批B（2026-12-16）：内容型公开端点——界面文案/公告（启动拉取，未登录也要能渲染）
	// 与三份协议全文（agreement 页按需拉取）。无鉴权：未登录用户同样看得到。
	mux.HandleFunc("GET /v1/app-config", s.handleAppConfig)
	mux.HandleFunc("GET /v1/agreements", s.handleAgreements)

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
	mux.HandleFunc("GET /v1/growth/practiced", s.withUser(s.handlePracticed)) // 需求 15/T3.3：已练=reviewed（不要求打卡）
	mux.HandleFunc("POST /v1/growth/plan/start", s.withUser(s.handlePlanStart))
	mux.HandleFunc("GET /v1/growth/poster", s.withUser(s.handlePoster))
	mux.HandleFunc("GET /v1/growth/encouragement/next", s.withUser(s.handleEncouragement))
	mux.HandleFunc("POST /v1/member/redeem", s.withUser(s.handleRedeem))
	mux.HandleFunc("POST /v1/subscriptions", s.withUser(s.handleSubscription))
	mux.HandleFunc("POST /v1/modules/visit", s.withUser(s.handleModuleVisit))
	mux.HandleFunc("POST /v1/materials/check", s.withUser(s.handleMaterialCheck))
	mux.HandleFunc("GET /v1/scene-categories", s.withUser(s.withGate(s.handleSceneCategories)))
	mux.HandleFunc("GET /v1/categories", s.withUser(s.withGate(s.handleCategories)))

	// 意见反馈（2026-12-18 需求三）：自建反馈页 1:1 复刻微信官方，提交落商家后台
	mux.HandleFunc("POST /v1/feedback", s.withUser(s.handleFeedbackSubmit))
	mux.HandleFunc("POST /v1/feedback/image", s.withUser(s.handleFeedbackImageUpload))
	mux.HandleFunc("GET /v1/nickname/random", s.withUser(s.handleNicknameRandom))

	// Admin：独立 adminMux + 前缀变量（主人需求 3，隐藏路径）。生产部署 ADMIN_PATH=/admin-<随机串>，
	// 未配置前缀一律 404 落 demo SPA（不暴露后台存在）。内部相对路径 /api/...，逐条对照旧表迁移。
	prefix := s.cfg.AdminPath
	if prefix == "" {
		prefix = "/admin" // 零值 config（测试）防御：空 pattern 会让 ServeMux panic
	}
	adminMux := http.NewServeMux()
	adminMux.HandleFunc("GET /api/login-mode", s.handleAdminLoginMode)
	adminMux.HandleFunc("POST /api/login", s.handleAdminLogin)
	adminMux.HandleFunc("PUT /api/password", s.withAdmin(s.handleAdminPassword))
	adminMux.HandleFunc("GET /api/stats", s.withAdmin(s.handleAdminStats))
	adminMux.HandleFunc("GET /api/reconcile", s.withAdmin(s.handleAdminReconcile))
	adminMux.HandleFunc("GET /api/users", s.withAdmin(s.handleAdminUsers))
	adminMux.HandleFunc("GET /api/rounds", s.withAdmin(s.handleAdminRounds))
	adminMux.HandleFunc("GET /api/topics", s.withAdmin(s.handleAdminTopics))
	adminMux.HandleFunc("POST /api/topics", s.withAdmin(s.handleAdminTopics))
	adminMux.HandleFunc("PUT /api/topics/{id}", s.withAdmin(s.handleAdminTopics))
	adminMux.HandleFunc("DELETE /api/topics/{id}", s.withAdmin(s.handleAdminTopics))
	adminMux.HandleFunc("GET /api/stories", s.withAdmin(s.handleAdminStories))
	adminMux.HandleFunc("POST /api/stories", s.withAdmin(s.handleAdminStories))
	adminMux.HandleFunc("PUT /api/stories/{id}", s.withAdmin(s.handleAdminStories))
	adminMux.HandleFunc("DELETE /api/stories/{id}", s.withAdmin(s.handleAdminStories))
	// 复述总结内嵌新增：复用今日推荐交互，但不使用题目标签，字段为正文 + 3个引导讲述关键点。
	adminMux.HandleFunc("POST /api/stories/publish", s.withAdmin(s.handleStoryQuickPublish))
	adminMux.HandleFunc("PUT /api/stories/publish", s.withAdmin(s.handleStoryQuickPublish))
	adminMux.HandleFunc("POST /api/stories/batch-publish", s.withAdmin(s.handleStoryBatchPublish))
	// 求职面试板块：复用「复述总结」页内表单（标题+正文+小类目+3 引导讲述关键点），落在 scenes 表
	adminMux.HandleFunc("POST /api/scenes/publish", s.withAdmin(s.handleSceneQuickPublish))
	adminMux.HandleFunc("PUT /api/scenes/publish", s.withAdmin(s.handleSceneQuickPublish))
	adminMux.HandleFunc("POST /api/scenes/batch-publish", s.withAdmin(s.handleSceneBatchPublish))
	// 题库顺序（方案 A）：整板块按传入 ids 顺序批量写 sort，与小程序 /v1/scenes 的 ORDER BY sort,id 对齐
	adminMux.HandleFunc("POST /api/scenes/reorder", s.withAdmin(s.handleSceneReorder))
	// 复述总结题库顺序：整库按传入 ids 顺序批量写 stories.sort，与小程序 /v1/stories 的 ORDER BY sort,id 对齐
	adminMux.HandleFunc("POST /api/stories/reorder", s.withAdmin(s.handleStoryReorder))
	// 小类目调序：同库同层按传入 ids 顺序批量写 categories.sort，与小程序 /v1/categories 的 ORDER BY sort,id 对齐
	adminMux.HandleFunc("POST /api/categories/reorder", s.withAdmin(s.handleCategoryReorder))
	// 随机话题：页内表单快捷上架 / 编辑 / 批量上传（与今日推荐、复述总结同一套交互）
	adminMux.HandleFunc("POST /api/topics/publish", s.withAdmin(s.handleTopicQuickPublish))
	adminMux.HandleFunc("PUT /api/topics/publish", s.withAdmin(s.handleTopicQuickPublish))
	adminMux.HandleFunc("POST /api/topics/batch-publish", s.withAdmin(s.handleTopicBatchPublish))
	adminMux.HandleFunc("GET /api/scenes", s.withAdmin(s.handleAdminScenes))
	adminMux.HandleFunc("POST /api/scenes", s.withAdmin(s.handleAdminScenes))
	adminMux.HandleFunc("PUT /api/scenes/{id}", s.withAdmin(s.handleAdminScenes))
	// 批5 PRD §9：题目复制（批量建题）；草稿流走 PUT publish_draft/discard_draft 动作，不加新路由
	adminMux.HandleFunc("POST /api/{table}/{id}/copy", s.withAdmin(s.handleAdminCopy))
	// 已下架题目彻底删除（物理 DELETE，仅 enabled=0）：与软下架 DELETE /api/{table}/{id} 区分，用 /purge 后缀
	adminMux.HandleFunc("DELETE /api/{table}/{id}/purge", s.withAdmin(s.handleAdminPurge))
	adminMux.HandleFunc("DELETE /api/scenes/{id}", s.withAdmin(s.handleAdminScenes))
	adminMux.HandleFunc("GET /api/scene-categories", s.withAdmin(s.handleAdminSceneCategories))
	adminMux.HandleFunc("POST /api/scene-categories", s.withAdmin(s.handleAdminSceneCategories))
	adminMux.HandleFunc("PUT /api/scene-categories/{id}", s.withAdmin(s.handleAdminSceneCategories))
	adminMux.HandleFunc("DELETE /api/scene-categories/{id}", s.withAdmin(s.handleAdminSceneCategories))
	// 批3 PRD §3/§9：小类目通用 CRUD（三库，每库≤10，删前迁移）
	adminMux.HandleFunc("GET /api/categories", s.withAdmin(s.handleAdminCategories))
	adminMux.HandleFunc("POST /api/categories", s.withAdmin(s.handleAdminCategories))
	adminMux.HandleFunc("PUT /api/categories/{id}", s.withAdmin(s.handleAdminCategories))
	adminMux.HandleFunc("DELETE /api/categories/{id}", s.withAdmin(s.handleAdminCategories))
	// 批4 PRD §9：今日推荐专属题池管理
	adminMux.HandleFunc("GET /api/daily-pool", s.withAdmin(s.handleAdminDailyPool))
	adminMux.HandleFunc("POST /api/daily-pool", s.withAdmin(s.handleAdminDailyPool))
	adminMux.HandleFunc("POST /api/daily-pool/publish", s.withAdmin(s.handleDailyPoolPublish))
	adminMux.HandleFunc("PUT /api/daily-pool/publish", s.withAdmin(s.handleDailyPoolPublish))
	adminMux.HandleFunc("POST /api/daily-pool/batch-publish", s.withAdmin(s.handleDailyPoolBatchPublish))
	adminMux.HandleFunc("DELETE /api/daily-pool/{id}", s.withAdmin(s.handleAdminDailyPool))
	adminMux.HandleFunc("GET /api/templates", s.withAdmin(s.handleAdminTemplates))
	adminMux.HandleFunc("POST /api/templates", s.withAdmin(s.handleAdminTemplates))
	adminMux.HandleFunc("PUT /api/templates/{id}", s.withAdmin(s.handleAdminTemplates))
	adminMux.HandleFunc("DELETE /api/templates/{id}", s.withAdmin(s.handleAdminTemplates))
	adminMux.HandleFunc("POST /api/codes/generate", s.withAdmin(s.handleAdminCodeGenerate))
	adminMux.HandleFunc("GET /api/codes", s.withAdmin(s.handleAdminCodes))
	adminMux.HandleFunc("DELETE /api/codes/{code}", s.withAdmin(s.handleAdminCodeDelete))

	// 批次D：审核与门禁面板——三开关 + 免费试用次数（D1/D3/D4）
	adminMux.HandleFunc("GET /api/settings", s.withAdmin(s.handleAdminSettingsGet))
	adminMux.HandleFunc("PUT /api/settings", s.withAdmin(s.handleAdminSettingsPut))
	// 批B（2026-12-16）：协议/公告/界面文案三卡
	adminMux.HandleFunc("GET /api/app-content", s.withAdmin(s.handleAdminAppContentGet))
	adminMux.HandleFunc("PUT /api/ui-copy", s.withAdmin(s.handleAdminUiCopyPut))
	adminMux.HandleFunc("PUT /api/agreements", s.withAdmin(s.handleAdminAgreementsPut))
	adminMux.HandleFunc("PUT /api/announcement", s.withAdmin(s.handleAdminAnnouncementPut))
	adminMux.HandleFunc("GET /api/counts", s.withAdmin(s.handleAdminCounts))

	// 商家后台 P0 四件套（2026-12-02）：用户下钻 / 抽检台 / 额度看板 / 每日精选
	adminMux.HandleFunc("GET /api/users/{id}", s.withAdmin(s.handleAdminUserByID))
	// 订阅与次数管理（2026-12-10）：月卡/年卡/自定义天数/自定义次数/撤销会员
	adminMux.HandleFunc("PATCH /api/users/{id}", s.withAdmin(s.handleAdminUserUpdate))
	// 删除用户（2026-12-16）：物理删除用户及全部关联数据，需二次确认
	adminMux.HandleFunc("DELETE /api/users/{id}", s.withAdmin(s.handleAdminUserDelete))
	// 意见反馈后台（2026-12-18 需求三）：列表/详情/状态流转/图片查看（withAdmin）
	adminMux.HandleFunc("GET /api/feedback", s.withAdmin(s.handleAdminFeedbackList))
	adminMux.HandleFunc("PATCH /api/feedback/{id}", s.withAdmin(s.handleAdminFeedbackPatch))
	adminMux.HandleFunc("GET /api/feedback-image/{key}", s.withAdmin(s.handleFeedbackImageServe))
	adminMux.HandleFunc("GET /api/audit/rounds", s.withAdmin(s.handleAdminAuditRounds))
	adminMux.HandleFunc("PUT /api/rounds/{id}/flag", s.withAdmin(s.handleAdminRoundFlag))
	adminMux.HandleFunc("GET /api/quota-stats", s.withAdmin(s.handleAdminQuotaStats))
	adminMux.HandleFunc("GET /api/daily-picks", s.withAdmin(s.handleAdminDailyPicks))
	adminMux.HandleFunc("POST /api/daily-picks", s.withAdmin(s.handleAdminDailyPicks))
	adminMux.HandleFunc("PUT /api/daily-picks/{id}", s.withAdmin(s.handleAdminDailyPickByID))
	adminMux.HandleFunc("DELETE /api/daily-picks/{id}", s.withAdmin(s.handleAdminDailyPickByID))

	// JSON 404 for unknown API paths (more specific than the static handlers).
	mux.HandleFunc("/v1/", func(w http.ResponseWriter, r *http.Request) {
		httpx.Error(w, http.StatusNotFound, "not_found", "接口不存在")
	})
	// Admin API 未知路径一律 JSON 404（含无尾斜杠形态，避免落到 demo SPA 返 200 HTML）。
	adminMux.HandleFunc("/api/", func(w http.ResponseWriter, r *http.Request) {
		httpx.Error(w, http.StatusNotFound, "not_found", "接口不存在")
	})
	adminMux.HandleFunc("/api", func(w http.ResponseWriter, r *http.Request) {
		httpx.Error(w, http.StatusNotFound, "not_found", "接口不存在")
	})
	mux.Handle(prefix+"/api/", http.StripPrefix(prefix, adminMux))
	mux.Handle(prefix+"/api", http.StripPrefix(prefix, adminMux))

	// Embedded static apps.
	if demoFS != nil {
		mux.Handle("/", staticHeaders(spaHandler(demoFS, ""), "SAMEORIGIN"))
	}
	if adminFS != nil {
		mux.HandleFunc("GET "+prefix, func(w http.ResponseWriter, r *http.Request) {
			http.Redirect(w, r, prefix+"/", http.StatusFound)
		})
		mux.Handle(prefix+"/", staticHeaders(spaHandler(adminFS, prefix), "DENY"))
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
	// 审查 F-21：wx-login 按 IP 限流（打满微信 jscode2session 配额/刷用户表的入口）
	if !s.wxLoginLimiter.Allow(httpx.ClientIP(r)) {
		httpx.Error(w, http.StatusTooManyRequests, "rate_limited", "登录过于频繁，请稍后再试")
		return
	}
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
	// 审查 F-20：写接口限流补全
	if !s.meLimiter.Allow(strconv.FormatInt(u.ID, 10)) {
		httpx.Error(w, http.StatusTooManyRequests, "rate_limited", "操作过于频繁，请稍后再试")
		return
	}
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
	Username string `json:"username"` // 可选：缺省 admin（老请求体 {password} 兼容）
	Password string `json:"password"`
}

// handleAdminLoginMode 返回后台登录模式（免密开关），无需 token，供登录页决定是否展示密码框。
func (s *Server) handleAdminLoginMode(w http.ResponseWriter, r *http.Request) {
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"no_password": s.auth.NoPassword()})
}

func (s *Server) handleAdminLogin(w http.ResponseWriter, r *http.Request) {
	var req adminLoginReq
	if !decodeBody(w, r, &req) {
		return
	}
	token, err := s.auth.AdminLogin(req.Username, req.Password, httpx.ClientIP(r))
	if err != nil {
		s.writeAuthError(w, err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"token": token})
}

// handleAdminPassword 后台改密码（主人需求 3）：验旧密码 → bcrypt 新密码写 admin_users
// （v19 起正本；无行则建 admin 行，如 env 破窗登录后首次改密）→ 热更新 auth 行凭证 →
// 吊销全部后台会话（含当前请求的，前端需立即跳登录页）。
// 破窗：DELETE FROM admin_users 后重启 → main.go SeedAdminUsers 用 env 重新引导。
// 回滚警示：改密弃写 settings 后，回滚旧二进制会使改密前旧密码（settings 键值）重新生效，
// 若改密系泄露处置，回滚后立即再次改密。
func (s *Server) handleAdminPassword(w http.ResponseWriter, r *http.Request) {
	var req struct {
		OldPassword string `json:"old_password"`
		NewPassword string `json:"new_password"`
	}
	if !decodeBody(w, r, &req) {
		return
	}
	// 不 TrimSpace：与 AdminLogin 口径一致（密码含首尾空格时「能登录却改不了密」，
	// 审查修正 11）——旧密码必须按登录时输入的原样比对
	old := req.OldPassword
	next := req.NewPassword
	if old == "" || next == "" {
		httpx.Error(w, http.StatusBadRequest, "bad_request", "请填写旧密码和新密码")
		return
	}
	if old == next {
		httpx.Error(w, http.StatusBadRequest, "same_password", "新密码不能与旧密码相同")
		return
	}
	// 审查 F-23：bcrypt 只取前 72 字节，rune 口径外补字节上限，避免超长密码落库口径漂移
	if utf8.RuneCountInString(next) < 10 || utf8.RuneCountInString(next) > 64 || len(next) > 72 {
		httpx.Error(w, http.StatusBadRequest, "weak_password", "新密码长度需为 10–64 位（不超过 72 字节）")
		return
	}
	// 审查 F-23：旧密码校验走独立限流（5 次/15 分钟/IP），撞库不再无成本重试
	if !s.pwLimiter.Allow(httpx.ClientIP(r)) {
		httpx.Error(w, http.StatusTooManyRequests, "rate_limited", "尝试过于频繁，请 15 分钟后再试")
		return
	}
	if err := s.auth.CompareAdminPassword(old); err != nil {
		httpx.Error(w, http.StatusUnauthorized, "bad_password", "旧密码错误")
		return
	}
	hash, err := bcrypt.GenerateFromPassword([]byte(next), bcrypt.DefaultCost)
	if err != nil {
		httpx.Error(w, http.StatusInternalServerError, "internal_error", "服务暂时不可用")
		return
	}
	username, err := store.UpdateAdminPassword(s.db, hash)
	if err != nil {
		log.Printf("api: save admin password: %v", err)
		httpx.Error(w, http.StatusInternalServerError, "internal_error", "服务暂时不可用")
		return
	}
	s.auth.SetAdminCred(username, hash)
	s.auth.RevokeAdminTokens()
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "message": "密码已修改，请重新登录"})
}
