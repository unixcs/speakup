package api

// 批次D（2026-12-08 夜间拍板 D1/D2/D3）：激活门禁。
//   - gate_enabled：服务端硬门禁总开关。开启后未激活且试用余量为 0 的用户
//     访问题目内容接口一律 403 gate_locked，题干不下发（防抓包抄题）。
//   - review_mode：快速过审一键开关。开启时门禁对全员放行（替代审核员白名单，
//     让审核同学能看到完整体验，避免「未激活无法使用」被拒）。运营流程：
//     提审前开、过审后关（docs/manual §14 记档）。
//   - free_trial_total：一次性免费试用次数（0=不赠送），后台可配。
// 激活判定：member_until >= 今天（兑换有效授权码即得）。账本 quota_ledger
// 仍是配额唯一真相，试用余量实时从账本求和，不读 users.free_used 缓存列。

import (
	"net/http"
	"strconv"

	"github.com/speakup/server/internal/httpx"
	"github.com/speakup/server/internal/settings"
	"github.com/speakup/server/internal/store"
)

// gateView is the payload of GET /v1/gate (客户端启动时拉取，按态渲染).
type gateView struct {
	GateEnabled    bool   `json:"gate_enabled"`
	ReviewMode     bool   `json:"review_mode"`
	Activated      bool   `json:"activated"`
	FreeTrialTotal int    `json:"free_trial_total"`
	FreeTrialLeft  int    `json:"free_trial_left"`
	MemberUntil    string `json:"member_until"`
	// 任务A 审核联动：review_mode 或后台关「会员入口显示」时为 true，
	// 小程序据此隐藏所有会员/付费相关 UI。服务端放行逻辑不变（gateLocked 不读它）。
	MemberUIVisible bool `json:"member_ui_visible"`
	// AuditUI（2026-12-11 UI 美化 v4）：小程序「我的」页诊断类模块显示开关。
	// 默认 false=干净版 UI；提审前后台打开，过审后关。合规项不受影响。
	AuditUI bool `json:"audit_ui"`
}

func isActivated(memberUntil, today string) bool {
	return memberUntil != "" && memberUntil >= today
}

// freeTrialUsed sums the user's free-bucket deltas straight from the ledger
// (the users.free_used column is only a rebuildable cache). Errors resolve to
// 0 so a transient read hiccup degrades to "locked" instead of leaking content.
func (s *Server) freeTrialUsed(userID int64) int {
	var used int
	if err := s.db.QueryRow(`SELECT COALESCE(SUM(delta),0) FROM quota_ledger
		WHERE user_id=? AND bucket='free'`, userID).Scan(&used); err != nil {
		return 0
	}
	if used < 0 {
		used = 0
	}
	return used
}

// gateLocked reports whether this user's content access must be blocked.
func (s *Server) gateLocked(u *store.User) bool {
	if !settings.GateEnabled() {
		return false
	}
	if settings.ReviewMode() {
		return false // 快速过审：审核期间全员放行
	}
	today := store.Today()
	if isActivated(u.MemberUntil, today) {
		return false
	}
	freeTotal := settings.FreeTrialTotal()
	return s.freeTrialUsed(u.ID) >= freeTotal
}

func clampTrialLeft(used, total int) int {
	left := total - used
	if left < 0 {
		return 0
	}
	return left
}

// withGate wraps a user handler with the activation gate (content routes only;
// /v1/gate, /v1/quota and the member redeem flow stay open).
func (s *Server) withGate(h userHandler) userHandler {
	return func(w http.ResponseWriter, r *http.Request, u *store.User) {
		if s.gateLocked(u) {
			httpx.Error(w, http.StatusForbidden, "gate_locked", "请先激活会员，解锁全部练习内容")
			return
		}
		h(w, r, u)
	}
}

// handleGate serves GET /v1/gate: the client reads this on startup and renders
// the unactivated card / trial hint accordingly (no re-release needed — the
// switches live in the settings table and are admin-managed).
func (s *Server) handleGate(w http.ResponseWriter, r *http.Request, u *store.User) {
	freeTotal := settings.FreeTrialTotal()
	used := s.freeTrialUsed(u.ID)
	today := store.Today()
	httpx.WriteJSON(w, http.StatusOK, gateView{
		GateEnabled:     settings.GateEnabled(),
		ReviewMode:      settings.ReviewMode(),
		Activated:       isActivated(u.MemberUntil, today),
		FreeTrialTotal:  freeTotal,
		FreeTrialLeft:   clampTrialLeft(used, freeTotal),
		MemberUntil:     u.MemberUntil,
		MemberUIVisible: settings.MemberUIVisible(),
		AuditUI:         settings.AuditUI(),
	})
}

// ---- 后台「审核与门禁」面板 API（批次D-3）----

// adminSettingsView is the payload of GET /admin/api/settings.
type adminSettingsView struct {
	GateEnabled     bool `json:"gate_enabled"`
	ReviewMode      bool `json:"review_mode"`
	FreeTrialTotal  int  `json:"free_trial_total"`
	MemberUIVisible bool `json:"member_ui_visible"`
	// AuditUI：「我的」页诊断类模块显示开关（2026-12-11）
	AuditUI bool `json:"audit_ui"`
	// 练习报告展示开关（后台「练习报告设置」面板）
	ReportShowPraise      bool `json:"report_show_praise"`
	ReportShowImprovement bool `json:"report_show_improvement"`
	ReportShowQuote       bool `json:"report_show_quote"`
	ReportShowNextTip     bool `json:"report_show_next_tip"`
	ReportShowRefAnswer   bool `json:"report_show_ref_answer"`
}

func (s *Server) handleAdminSettingsGet(w http.ResponseWriter, r *http.Request) {
	httpx.WriteJSON(w, http.StatusOK, adminSettingsView{
		GateEnabled:           settings.GateEnabled(),
		ReviewMode:            settings.ReviewMode(),
		FreeTrialTotal:        settings.FreeTrialTotal(),
		MemberUIVisible:       settings.MemberUIVisible(),
		AuditUI:               settings.AuditUI(),
		ReportShowPraise:      settings.ReportShowPraise(),
		ReportShowImprovement: settings.ReportShowImprovement(),
		ReportShowQuote:       settings.ReportShowQuote(),
		ReportShowNextTip:     settings.ReportShowNextTip(),
		ReportShowRefAnswer:   settings.ReportShowRefAnswer(),
	})
}

// adminSettingsReq is the body of PUT /admin/api/settings. All fields optional:
// omitted (nil) fields keep their current value, so the panel can save one
// switch at a time and the homepage fast-approval button can toggle just
// review_mode.
type adminSettingsReq struct {
	GateEnabled           *bool `json:"gate_enabled"`
	ReviewMode            *bool `json:"review_mode"`
	FreeTrialTotal        *int  `json:"free_trial_total"`
	MemberUIVisible       *bool `json:"member_ui_visible"`
	AuditUI               *bool `json:"audit_ui"`
	ReportShowPraise      *bool `json:"report_show_praise"`
	ReportShowImprovement *bool `json:"report_show_improvement"`
	ReportShowQuote       *bool `json:"report_show_quote"`
	ReportShowNextTip     *bool `json:"report_show_next_tip"`
	ReportShowRefAnswer   *bool `json:"report_show_ref_answer"`
}

func (s *Server) handleAdminSettingsPut(w http.ResponseWriter, r *http.Request) {
	var req adminSettingsReq
	if !decodeBody(w, r, &req) {
		return
	}
	if req.GateEnabled != nil {
		if err := settings.Set(s.db, settings.KeyGateEnabled, boolStr(*req.GateEnabled)); err != nil {
			s.writeErr(w, err)
			return
		}
	}
	if req.ReviewMode != nil {
		if err := settings.Set(s.db, settings.KeyReviewMode, boolStr(*req.ReviewMode)); err != nil {
			s.writeErr(w, err)
			return
		}
	}
	if req.FreeTrialTotal != nil {
		n := *req.FreeTrialTotal
		if n < 0 || n > settings.FreeTrialMax {
			httpx.Error(w, http.StatusBadRequest, "invalid_trial_total",
				"免费试用次数需在 0–"+strconv.Itoa(settings.FreeTrialMax)+" 之间（0=不赠送）")
			return
		}
		if err := settings.Set(s.db, settings.KeyFreeTrialTotal, strconv.Itoa(n)); err != nil {
			s.writeErr(w, err)
			return
		}
	}
	if req.MemberUIVisible != nil {
		if err := settings.Set(s.db, settings.KeyMemberUIVisible, boolStr(*req.MemberUIVisible)); err != nil {
			s.writeErr(w, err)
			return
		}
	}
	if req.AuditUI != nil {
		if err := settings.Set(s.db, settings.KeyAuditUI, boolStr(*req.AuditUI)); err != nil {
			s.writeErr(w, err)
			return
		}
	}
	for _, pair := range []struct {
		dst *bool
		key string
	}{
		{req.ReportShowPraise, settings.KeyReportShowPraise},
		{req.ReportShowImprovement, settings.KeyReportShowImprovement},
		{req.ReportShowQuote, settings.KeyReportShowQuote},
		{req.ReportShowNextTip, settings.KeyReportShowNextTip},
		{req.ReportShowRefAnswer, settings.KeyReportShowRefAnswer},
	} {
		if pair.dst != nil {
			if err := settings.Set(s.db, pair.key, boolStr(*pair.dst)); err != nil {
				s.writeErr(w, err)
				return
			}
		}
	}
	httpx.WriteJSON(w, http.StatusOK, adminSettingsView{
		GateEnabled:           settings.GateEnabled(),
		ReviewMode:            settings.ReviewMode(),
		FreeTrialTotal:        settings.FreeTrialTotal(),
		MemberUIVisible:       settings.MemberUIVisible(),
		AuditUI:               settings.AuditUI(),
		ReportShowPraise:      settings.ReportShowPraise(),
		ReportShowImprovement: settings.ReportShowImprovement(),
		ReportShowQuote:       settings.ReportShowQuote(),
		ReportShowNextTip:     settings.ReportShowNextTip(),
		ReportShowRefAnswer:   settings.ReportShowRefAnswer(),
	})
}

func boolStr(b bool) string {
	if b {
		return "true"
	}
	return "false"
}
