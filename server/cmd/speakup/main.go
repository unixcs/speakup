// Command speakup runs the API, the embedded H5 demo and the admin SPA.
package main

import (
	"context"
	"errors"
	"log"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	rootsrv "github.com/speakup/server"
	"github.com/speakup/server/internal/api"
	"github.com/speakup/server/internal/asr"
	"github.com/speakup/server/internal/auth"
	"github.com/speakup/server/internal/config"
	"github.com/speakup/server/internal/janitor"
	"github.com/speakup/server/internal/review"
	"github.com/speakup/server/internal/settings"
	"github.com/speakup/server/internal/store"
)

func main() {
	cfg := config.Load()
	if cfg.AdminPassword == "" {
		log.Fatal("speakup: ADMIN_PASSWORD is required")
	}
	if !cfg.MockAI && (cfg.AIBaseURL == "" || cfg.AIAPIKey == "") {
		log.Fatal("speakup: AI_BASE_URL and AI_API_KEY are required when MOCK_AI=0")
	}
	// 审查 F-06：免密后台仅允许 MOCK_AI=1 的本地/演示环境，生产配置误开直接拒绝启动。
	if !cfg.MockAI && cfg.AdminNoPassword {
		log.Fatal("speakup: ADMIN_NO_PASSWORD=1 is only allowed when MOCK_AI=1")
	}

	db, err := store.Open(cfg.DataDir)
	if err != nil {
		log.Fatalf("speakup: open database: %v", err)
	}
	defer db.Close()
	// 后台账号（migration v19 正本 admin_users）：表空且 env 有密码时 bcrypt 种入 admin 行
	// （INSERT OR IGNORE 防并发冷启动）。同步执行，勿 goroutine——防「监听已开、表未种」窗口。
	// 破窗：DELETE FROM admin_users 后重启，此处重新用 env 引导。
	if err := store.SeedAdminUsers(db, cfg.AdminPassword); err != nil {
		log.Fatalf("speakup: seed admin user: %v", err)
	}
	// 批次D：门禁三开关（settings 表）启动加载；后台改值经 Set 即时刷缓存。
	if err := settings.Load(db); err != nil {
		log.Fatalf("speakup: load settings: %v", err)
	}

	authMgr, err := auth.New(db, cfg.WXAppID, cfg.WXSecret, cfg.AllowDevLogin, cfg.AdminPassword)
	if err != nil {
		log.Fatalf("speakup: init auth: %v", err)
	}
	authMgr.SetNoPassword(cfg.AdminNoPassword)
	// 后台改密码功能：admin_users 行凭证（v19 正本）优先于 env 引导密码；
	// 破窗手段：DELETE FROM admin_users 后重启即回 env（SeedAdminUsers 重新引导）。
	if err := authMgr.LoadAdminUser(db); err != nil {
		log.Fatalf("speakup: load admin user: %v", err)
	}
	llm := review.NewClient(cfg.AIBaseURL, cfg.AIAPIKey, cfg.AIModel, cfg.MockAI)
	var asrClient *asr.Client
	if cfg.ASRBaseURL != "" && cfg.ASRAPIKey != "" {
		asrClient = asr.New(cfg.ASRBaseURL, cfg.ASRAPIKey, cfg.ASRModel)
	}

	demoFS, err := rootsrv.DemoFS()
	if err != nil {
		log.Fatalf("speakup: embed demo: %v", err)
	}
	adminFS, err := rootsrv.AdminFS()
	if err != nil {
		log.Fatalf("speakup: embed admin: %v", err)
	}

	srv := api.New(db, cfg, authMgr, llm, store.AudioDir(cfg.DataDir), asrClient)
	handler := srv.Router(demoFS, adminFS)

	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancel()
	go janitor.Start(ctx, db, store.AudioDir(cfg.DataDir))

	httpSrv := &http.Server{
		Addr:              ":" + cfg.Port,
		Handler:           handler,
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       300 * time.Second,
		WriteTimeout:      120 * time.Second,
		IdleTimeout:       120 * time.Second,
	}
	go func() {
		if err := httpSrv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			log.Printf("speakup: listen: %v", err)
			cancel()
		}
	}()
	log.Printf("speakup: listening on :%s (mock_ai=%v, wx_configured=%v, dev_login=%v, admin_no_password=%v)",
		cfg.Port, cfg.MockAI, authMgr.WXConfigured(), authMgr.DevLoginEnabled(), authMgr.NoPassword())

	<-ctx.Done()
	shutdownCtx, shutdownCancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer shutdownCancel()
	if err := httpSrv.Shutdown(shutdownCtx); err != nil {
		log.Printf("speakup: shutdown: %v", err)
	}
}
