package api

// 批次D 门禁单测：GET /v1/gate 三态（关/开-未激活/开-已激活）+ review_mode
// 全员放行 + 门禁中间件 403 gate_locked + 后台 PUT /admin/api/settings 生效。

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"testing"

	"github.com/speakup/server/internal/settings"
	"github.com/speakup/server/internal/store"
)

func setSwitch(t *testing.T, env *testEnv, key, value string) {
	t.Helper()
	if err := settings.Set(env.db, key, value); err != nil {
		t.Fatalf("settings.Set %s=%s: %v", key, value, err)
	}
	// settings 是进程级全局快照，会跨用例泄漏（TestReviewReplayConflictsAndChargesOnce
	// 因此吃到 free_trial_total=3）：用例结束复位默认值，别污染同包的其它测试。
	t.Cleanup(settings.Invalidate)
}

// doAdminJSON logs in as admin and calls an /admin/api endpoint (admin auth
// rides the X-Admin-Token header, not Authorization).
func doAdminJSON(t *testing.T, env *testEnv, method, path string, payload map[string]any) (int, map[string]any) {
	t.Helper()
	_, login := doJSON(t, http.MethodPost, env.srv.URL+"/admin/api/login", "",
		map[string]any{"password": "admin-pass"})
	token, _ := login["token"].(string)
	req := adminReq(t, method, env.srv.URL+path, payload)
	req.Header.Set("X-Admin-Token", token)
	return doReqJSON(t, req)
}

func adminReq(t *testing.T, method, url string, payload map[string]any) *http.Request {
	t.Helper()
	return rawReq(t, method, url, payload)
}

func rawReq(t *testing.T, method, url string, payload map[string]any) *http.Request {
	t.Helper()
	req, err := http.NewRequest(method, url, jsonBody(t, payload))
	if err != nil {
		t.Fatalf("new request: %v", err)
	}
	if payload != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	return req
}

func jsonBody(t *testing.T, payload map[string]any) io.Reader {
	t.Helper()
	if payload == nil {
		return nil
	}
	b, err := json.Marshal(payload)
	if err != nil {
		t.Fatalf("marshal payload: %v", err)
	}
	return bytes.NewReader(b)
}

func doReqJSON(t *testing.T, req *http.Request) (int, map[string]any) {
	t.Helper()
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("do request: %v", err)
	}
	defer resp.Body.Close()
	var out map[string]any
	data, _ := io.ReadAll(resp.Body)
	if len(data) > 0 {
		if err := json.Unmarshal(data, &out); err != nil {
			t.Fatalf("decode response %q: %v", data, err)
		}
	}
	return resp.StatusCode, out
}

func TestGateDisabledByDefault(t *testing.T) {
	env := newTestEnv(t) // 新库：三键默认关/1/关
	status, body := doJSON(t, http.MethodGet, env.srv.URL+"/v1/gate", env.token, nil)
	if status != http.StatusOK {
		t.Fatalf("GET /v1/gate status = %d body = %v", status, body)
	}
	if body["gate_enabled"].(bool) {
		t.Fatal("gate_enabled 默认应为 false")
	}
	if body["free_trial_total"].(float64) != 1 {
		t.Fatalf("free_trial_total 默认应为 1，实际 %v", body["free_trial_total"])
	}
	if body["activated"].(bool) {
		t.Fatal("新用户不应视为已激活")
	}
	// 门禁关：内容接口照常
	status, _ = doJSON(t, http.MethodGet, env.srv.URL+"/v1/topics", env.token, nil)
	if status != http.StatusOK {
		t.Fatalf("gate off /v1/topics status = %d, want 200", status)
	}
}

func TestGateLockedBlocksContentButNotQuota(t *testing.T) {
	env := newTestEnv(t)
	setSwitch(t, env, settings.KeyGateEnabled, "true")

	// /v1/gate 本身不受限，且能看到试用余量
	status, body := doJSON(t, http.MethodGet, env.srv.URL+"/v1/gate", env.token, nil)
	if status != http.StatusOK || !body["gate_enabled"].(bool) {
		t.Fatalf("GET /v1/gate = %d %v", status, body)
	}
	if body["free_trial_left"].(float64) != 1 {
		t.Fatalf("free_trial_left = %v, want 1", body["free_trial_left"])
	}

	// 有试用余量：题目可读
	status, _ = doJSON(t, http.MethodGet, env.srv.URL+"/v1/topics", env.token, nil)
	if status != http.StatusOK {
		t.Fatalf("trial available /v1/topics status = %d, want 200", status)
	}

	// 试用余量为 0：内容接口 403 gate_locked
	setSwitch(t, env, settings.KeyFreeTrialTotal, "0")
	status, body = doJSON(t, http.MethodGet, env.srv.URL+"/v1/topics", env.token, nil)
	errObj, _ := body["error"].(map[string]any)
	code, _ := errObj["code"].(string)
	if status != http.StatusForbidden || code != "gate_locked" {
		t.Fatalf("locked /v1/topics = %d %v, want 403 gate_locked", status, body)
	}
	// 题干不下发（防抓包抄题）：错误体不应携带 topics 载荷
	if items, ok := errObj["topics"].([]any); ok && len(items) > 0 {
		t.Fatalf("locked response must not carry topic payloads, got %d", len(items))
	}
	for _, path := range []string{"/v1/home", "/v1/topics/random", "/v1/stories", "/v1/scenes", "/v1/scene-categories"} {
		status, _ = doJSON(t, http.MethodGet, env.srv.URL+path, env.token, nil)
		if status != http.StatusForbidden {
			t.Fatalf("locked %s status = %d, want 403", path, status)
		}
	}
	// /v1/quota 与 member 兑换入口不受限
	status, _ = doJSON(t, http.MethodGet, env.srv.URL+"/v1/quota", env.token, nil)
	if status != http.StatusOK {
		t.Fatalf("locked /v1/quota status = %d, want 200 (gate 不拦额度查询)", status)
	}
	status, _ = doJSON(t, http.MethodGet, env.srv.URL+"/v1/gate", env.token, nil)
	if status != http.StatusOK {
		t.Fatalf("locked /v1/gate status = %d, want 200", status)
	}
}

func TestGateActivatedUserPasses(t *testing.T) {
	env := newTestEnv(t)
	setSwitch(t, env, settings.KeyGateEnabled, "true")
	setSwitch(t, env, settings.KeyFreeTrialTotal, "0")
	if _, err := env.db.Exec(`UPDATE users SET member_until=? WHERE id=?`, store.Today(), env.userID); err != nil {
		t.Fatal(err)
	}
	status, body := doJSON(t, http.MethodGet, env.srv.URL+"/v1/gate", env.token, nil)
	if status != http.StatusOK || !body["activated"].(bool) {
		t.Fatalf("gate = %d %v, want activated", status, body)
	}
	status, _ = doJSON(t, http.MethodGet, env.srv.URL+"/v1/topics", env.token, nil)
	if status != http.StatusOK {
		t.Fatalf("activated /v1/topics status = %d, want 200", status)
	}
}

func TestReviewModeOverridesLock(t *testing.T) {
	env := newTestEnv(t)
	setSwitch(t, env, settings.KeyGateEnabled, "true")
	setSwitch(t, env, settings.KeyFreeTrialTotal, "0")
	// 快速过审（D3）：review_mode 开 = 门禁对全员放行，审核同学可见完整体验
	setSwitch(t, env, settings.KeyReviewMode, "true")
	status, _ := doJSON(t, http.MethodGet, env.srv.URL+"/v1/topics", env.token, nil)
	if status != http.StatusOK {
		t.Fatalf("review_mode /v1/topics status = %d, want 200", status)
	}
}

func TestAdminSettingsRoundTrip(t *testing.T) {
	env := newTestEnv(t)
	// PUT handler 直写 settings 全局快照，同包其它用例会吃到残留值：结束复位
	t.Cleanup(settings.Invalidate)
	// 错 token 拒绝
	status, _ := doJSON(t, http.MethodPut, env.srv.URL+"/admin/api/settings", "wrong", map[string]any{"review_mode": true})
	if status != http.StatusUnauthorized {
		t.Fatalf("wrong admin token status = %d, want 401", status)
	}
	// 正确写入三键
	status, body := doAdminJSON(t, env, http.MethodPut, "/admin/api/settings", map[string]any{
		"gate_enabled": true, "review_mode": true, "free_trial_total": 3,
	})
	if status != http.StatusOK {
		t.Fatalf("PUT settings = %d %v", status, body)
	}
	if !body["gate_enabled"].(bool) || !body["review_mode"].(bool) || body["free_trial_total"].(float64) != 3 {
		t.Fatalf("PUT settings echo = %v", body)
	}
	// C 端立刻感知（Set 即刷缓存，无需发版）
	_, body = doJSON(t, http.MethodGet, env.srv.URL+"/v1/gate", env.token, nil)
	if !body["gate_enabled"].(bool) || body["free_trial_total"].(float64) != 3 {
		t.Fatalf("client /v1/gate = %v, want gate on & trial 3", body)
	}
	// 越界值拒绝
	status, _ = doAdminJSON(t, env, http.MethodPut, "/admin/api/settings", map[string]any{"free_trial_total": 500})
	if status != http.StatusBadRequest {
		t.Fatalf("trial 500 status = %d, want 400", status)
	}
	status, _ = doAdminJSON(t, env, http.MethodPut, "/admin/api/settings", map[string]any{"free_trial_total": -1})
	if status != http.StatusBadRequest {
		t.Fatalf("trial -1 status = %d, want 400", status)
	}
	// 部分更新：只改 review_mode，其余保持
	status, body = doAdminJSON(t, env, http.MethodPut, "/admin/api/settings", map[string]any{"review_mode": false})
	if status != http.StatusOK || body["review_mode"].(bool) {
		t.Fatalf("partial update = %d %v", status, body)
	}
	if !body["gate_enabled"].(bool) || body["free_trial_total"].(float64) != 3 {
		t.Fatalf("partial update clobbered other keys: %v", body)
	}
}

// TestAuditUISwitchRoundTrip（2026-12-11 UI 美化 v4）：
// audit_ui 控制小程序「我的」页诊断模块（关于九言/账号 ID/清理缓存）。
// 契约：默认 false；后台一改 C 端 /v1/gate 立刻感知；与 review_mode 互不影响。
func TestAuditUISwitchRoundTrip(t *testing.T) {
	env := newTestEnv(t)
	t.Cleanup(settings.Invalidate)

	// 默认关闭（干净版 UI）
	_, body := doJSON(t, http.MethodGet, env.srv.URL+"/v1/gate", env.token, nil)
	if body["audit_ui"].(bool) {
		t.Fatalf("audit_ui 默认应为 false，实际 %v", body)
	}

	// 后台打开 → C 端立刻感知
	status, body := doAdminJSON(t, env, http.MethodPut, "/admin/api/settings", map[string]any{"audit_ui": true})
	if status != http.StatusOK || !body["audit_ui"].(bool) {
		t.Fatalf("PUT audit_ui = %d %v", status, body)
	}
	_, body = doJSON(t, http.MethodGet, env.srv.URL+"/v1/gate", env.token, nil)
	if !body["audit_ui"].(bool) {
		t.Fatalf("C 端 /v1/gate 未感知 audit_ui=true: %v", body)
	}

	// 关回去 → 立刻生效
	status, body = doAdminJSON(t, env, http.MethodPut, "/admin/api/settings", map[string]any{"audit_ui": false})
	if status != http.StatusOK || body["audit_ui"].(bool) {
		t.Fatalf("PUT audit_ui=false = %d %v", status, body)
	}
	_, body = doJSON(t, http.MethodGet, env.srv.URL+"/v1/gate", env.token, nil)
	if body["audit_ui"].(bool) {
		t.Fatalf("C 端 /v1/gate 未感知 audit_ui=false: %v", body)
	}
}
