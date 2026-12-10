package api

import (
	"database/sql"
	"errors"
	"net/http"
	"strings"

	"github.com/speakup/server/internal/httpx"
	"github.com/speakup/server/internal/ledger"
	"github.com/speakup/server/internal/settings"
	"github.com/speakup/server/internal/store"
)

func (s *Server) handleQuota(w http.ResponseWriter, r *http.Request, u *store.User) {
	q, err := ledger.Quota(s.db, u.ID, store.Today(), settings.FreeTrialTotal())
	if err != nil {
		s.writeErr(w, err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, q)
}

type redeemReq struct {
	Code string `json:"code"`
}

func (s *Server) handleRedeem(w http.ResponseWriter, r *http.Request, u *store.User) {
	var req redeemReq
	if !decodeBody(w, r, &req) {
		return
	}
	code := strings.ToUpper(strings.TrimSpace(req.Code))
	if code == "" || len(code) > 32 {
		httpx.Error(w, http.StatusBadRequest, "invalid_code", "请输入有效的兑换码")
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

	var days int
	var expires, status string
	err = tx.QueryRow(`SELECT days, COALESCE(expires_at,''), status FROM codes WHERE code=?`, code).
		Scan(&days, &expires, &status)
	if errors.Is(err, sql.ErrNoRows) {
		httpx.Error(w, http.StatusNotFound, "code_invalid", "兑换码不存在")
		return
	}
	if err != nil {
		s.writeErr(w, err)
		return
	}
	if status != "unused" {
		httpx.Error(w, http.StatusConflict, "code_used", "兑换码已被使用")
		return
	}
	if expires != "" && expires < today {
		httpx.Error(w, http.StatusGone, "code_expired", "兑换码已过期")
		return
	}
	res, err := tx.Exec(`UPDATE codes SET status='used', used_by=?, used_at=?
		WHERE code=? AND status='unused' AND (COALESCE(expires_at,'')='' OR expires_at>=?)`,
		u.ID, now, code, today)
	if err != nil {
		s.writeErr(w, err)
		return
	}
	if n, _ := res.RowsAffected(); n != 1 {
		httpx.Error(w, http.StatusConflict, "code_used", "兑换码已被使用")
		return
	}
	var current string
	if err := tx.QueryRow(`SELECT COALESCE(member_until,'') FROM users WHERE id=?`, u.ID).Scan(&current); err != nil {
		s.writeErr(w, err)
		return
	}
	// 需求 3（2026-12-10）：永久兑换码 days=0。member_until 写哨兵值 9999-12-31：
	// isActivated/member 扣次/gate 判定全部复用现有比较逻辑，无 schema 改动；
	// 前端按 member_until>='9999' 显示「会员有效期永久」。撤销（后台 member_revoke）仍清空。
	var newUntil string
	permanent := days == 0
	if permanent {
		newUntil = "9999-12-31"
	} else {
		base := today
		if current > base {
			base = current
		}
		newUntil = store.AddDays(base, days-1)
	}
	if _, err := tx.Exec(`UPDATE users SET member_until=? WHERE id=?`, newUntil, u.ID); err != nil {
		s.writeErr(w, err)
		return
	}
	if err := tx.Commit(); err != nil {
		s.writeErr(w, err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"member_until": newUntil, "days": days, "permanent": permanent})
}

type subscriptionReq struct {
	TemplateID string `json:"template_id"`
	Accepted   bool   `json:"accepted"`
}

func (s *Server) handleSubscription(w http.ResponseWriter, r *http.Request, u *store.User) {
	var req subscriptionReq
	if !decodeBody(w, r, &req) {
		return
	}
	templateID := strings.TrimSpace(req.TemplateID)
	if templateID == "" || len(templateID) > 128 {
		httpx.Error(w, http.StatusBadRequest, "invalid_template", "template_id 无效")
		return
	}
	accepted := 0
	if req.Accepted {
		accepted = 1
	}
	if _, err := s.db.Exec(`INSERT INTO subscriptions (user_id, template_id, accepted, created_at) VALUES (?, ?, ?, ?)`,
		u.ID, templateID, accepted, store.NowUTC()); err != nil {
		s.writeErr(w, err)
		return
	}
	httpx.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
}
