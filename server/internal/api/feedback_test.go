package api

// 意见反馈（2026-12-18 需求三）+ 用户身份体系（需求一）单测：
// ① 反馈提交三类型合法/非法、内容长度闸、图片 key 引用闸、限流；
// ② 反馈单自动携带提交者（user_id + 昵称快照）；后台列表/状态流转/图片读取权限；
// ③ 随机昵称词池 + 注册分配 + 存量 backfill + users 自增起点 10001。

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"testing"

	"github.com/speakup/server/internal/store"
)

// 上传一张反馈截图（1×1 PNG 魔数 + 最小 IHDR），返回服务端 key。
func uploadFeedbackPNG(t *testing.T, env *testEnv) string {
	t.Helper()
	// 最小合法 PNG：8B 签名 + IHDR（魔数校验只查前 8 字节，够用）
	png := []byte{
		0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A,
		0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44, 0x52,
	}
	boundary := "----testfb"
	body := []byte("--" + boundary + "\r\n" +
		"Content-Disposition: form-data; name=\"image\"; filename=\"shot.png\"\r\n" +
		"Content-Type: image/png\r\n\r\n")
	body = append(body, png...)
	body = append(body, []byte("\r\n--"+boundary+"--\r\n")...)
	req, err := http.NewRequest(http.MethodPost, env.srv.URL+"/v1/feedback/image", bytes.NewReader(body))
	if err != nil {
		t.Fatalf("new request: %v", err)
	}
	req.Header.Set("Content-Type", "multipart/form-data; boundary="+boundary)
	req.Header.Set("Authorization", "Bearer "+env.token)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("upload: %v", err)
	}
	defer resp.Body.Close()
	var out map[string]any
	data, _ := io.ReadAll(resp.Body)
	if err := json.Unmarshal(data, &out); err != nil {
		t.Fatalf("decode upload resp %q: %v", data, err)
	}
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("upload status=%d body=%v", resp.StatusCode, out)
	}
	key, _ := out["key"].(string)
	if key == "" {
		t.Fatalf("upload returned no key: %v", out)
	}
	return key
}

func submitFeedback(t *testing.T, env *testEnv, payload map[string]any) (int, map[string]any) {
	t.Helper()
	return doJSON(t, http.MethodPost, env.srv.URL+"/v1/feedback", env.token, payload)
}

func validFeedback() map[string]any {
	return map[string]any{
		"type": "bug", "category": "无法打开小程序",
		"content": "小程序点开就白屏，重启两次都没好", "contact": "", "allow_contact": true,
		"images": []string{},
	}
}

func TestFeedbackSubmitValidates(t *testing.T) {
	env := newTestEnv(t)

	// ① 非法类型
	st, body := submitFeedback(t, env, map[string]any{"type": "other", "content": "这个问题很长很长很长"})
	if st != http.StatusBadRequest || errorCode(body) != "bad_type" {
		t.Fatalf("bad type: status=%d body=%v", st, body)
	}
	// ② bug 缺子类
	p := validFeedback()
	p["category"] = ""
	st, body = submitFeedback(t, env, p)
	if st != http.StatusBadRequest || errorCode(body) != "bad_category" {
		t.Fatalf("missing category: status=%d body=%v", st, body)
	}
	// ③ 内容过短（官方口径 ≥10 字）
	p = validFeedback()
	p["content"] = "太短了"
	st, body = submitFeedback(t, env, p)
	if st != http.StatusBadRequest || errorCode(body) != "bad_content" {
		t.Fatalf("short content: status=%d body=%v", st, body)
	}
	// ④ 引用未上传的图片 key
	p = validFeedback()
	p["images"] = []string{"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.jpg"}
	st, body = submitFeedback(t, env, p)
	if st != http.StatusBadRequest || errorCode(body) != "image_not_found" {
		t.Fatalf("fake image key: status=%d body=%v", st, body)
	}
	// ⑤ 路径穿越形状的 key
	p["images"] = []string{"../../etc/passwd.jpg"}
	st, body = submitFeedback(t, env, p)
	if st != http.StatusBadRequest {
		t.Fatalf("traversal key: status=%d body=%v", st, body)
	}
}

func TestFeedbackSubmitSnapshotAndAdminFlow(t *testing.T) {
	env := newTestEnv(t)

	// 昵称先写上（模拟注册分配后改名），提交后单据应快照当前昵称
	if _, err := env.db.Exec(`UPDATE users SET nickname='踏实的羚羊' WHERE id=?`, env.userID); err != nil {
		t.Fatalf("set nickname: %v", err)
	}

	key := uploadFeedbackPNG(t, env)
	p := validFeedback()
	p["images"] = []string{key}
	st, body := submitFeedback(t, env, p)
	if st != http.StatusOK {
		t.Fatalf("submit: status=%d body=%v", st, body)
	}
	id := int64(body["id"].(float64))

	// 单据落库：身份快照 + 图片 key + 状态 open
	var userID int64
	var nickname, images, status string
	if err := env.db.QueryRow(`SELECT COALESCE(user_id,0), COALESCE(nickname,''), images, status FROM feedbacks WHERE id=?`, id).
		Scan(&userID, &nickname, &images, &status); err != nil {
		t.Fatalf("query feedback: %v", err)
	}
	if userID != env.userID {
		t.Fatalf("snapshot user_id = %d want %d", userID, env.userID)
	}
	if nickname != "踏实的羚羊" {
		t.Fatalf("snapshot nickname = %q", nickname)
	}
	if status != "open" {
		t.Fatalf("status = %q", status)
	}
	var keys []string
	if err := json.Unmarshal([]byte(images), &keys); err != nil || len(keys) != 1 || keys[0] != key {
		t.Fatalf("images json = %q err=%v", images, err)
	}

	// 图片文件确实落盘且仅 admin 路由可读：用户端/无鉴权直读图片路由应被拒
	_, login := doJSON(t, http.MethodPost, env.srv.URL+"/admin/api/login", "", map[string]any{"password": "admin-pass"})
	req2 := adminReq(t, http.MethodGet, env.srv.URL+"/admin/api/feedback-image/"+key, nil)
	req2.Header.Set("X-Admin-Token", login["token"].(string))
	resp, err := http.DefaultClient.Do(req2)
	if err != nil {
		t.Fatalf("admin image fetch: %v", err)
	}
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("admin image status=%d", resp.StatusCode)
	}
	resp.Body.Close()
	imgUserStatus, _ := doJSON(t, http.MethodGet, env.srv.URL+"/admin/api/feedback-image/"+key, env.token, nil)
	if imgUserStatus != http.StatusUnauthorized && imgUserStatus != http.StatusForbidden {
		t.Fatalf("user token should NOT read admin image route: %d", imgUserStatus)
	}
	// 无鉴权也进不来
	imgNoAuthStatus, _ := doJSON(t, http.MethodGet, env.srv.URL+"/admin/api/feedback-image/"+key, "", nil)
	if imgNoAuthStatus != http.StatusUnauthorized && imgNoAuthStatus != http.StatusForbidden {
		t.Fatalf("no-auth should NOT read admin image route: %d", imgNoAuthStatus)
	}

	// 后台列表：未处理优先出现，含提交者身份
	st, body = doAdminJSON(t, env, http.MethodGet, "/admin/api/feedback", nil)
	if st != http.StatusOK {
		t.Fatalf("admin list: status=%d body=%v", st, body)
	}
	list := body["feedbacks"].([]any)
	first := list[0].(map[string]any)
	if int64(first["id"].(float64)) != id {
		t.Fatalf("list first id=%v want %v", first["id"], id)
	}
	if first["nickname"] != "踏实的羚羊" {
		t.Fatalf("list nickname=%v", first["nickname"])
	}
	// 图片数组就地解析
	imgs := first["images"].([]any)
	if len(imgs) != 1 || imgs[0] != key {
		t.Fatalf("list images=%v", imgs)
	}

	// 搜索：按用户 ID 精确命中
	st, body = doAdminJSON(t, env, http.MethodGet, fmt.Sprintf("/admin/api/feedback?q=%d", env.userID), nil)
	if st != http.StatusOK || len(body["feedbacks"].([]any)) != 1 {
		t.Fatalf("search by uid: status=%d body=%v", st, body)
	}

	// 状态流转 open → processing → resolved
	st, body = doAdminJSON(t, env, http.MethodPatch, fmt.Sprintf("/admin/api/feedback/%d", id), map[string]any{"status": "processing"})
	if st != http.StatusOK || body["feedback"].(map[string]any)["status"] != "processing" {
		t.Fatalf("patch processing: status=%d body=%v", st, body)
	}
	st, body = doAdminJSON(t, env, http.MethodPatch, fmt.Sprintf("/admin/api/feedback/%d", id), map[string]any{"status": "resolved"})
	if st != http.StatusOK || body["feedback"].(map[string]any)["status"] != "resolved" {
		t.Fatalf("patch resolved: status=%d body=%v", st, body)
	}
	// 非法状态拒绝
	st, _ = doAdminJSON(t, env, http.MethodPatch, fmt.Sprintf("/admin/api/feedback/%d", id), map[string]any{"status": "nope"})
	if st != http.StatusBadRequest {
		t.Fatalf("patch bad status=%d", st)
	}
	// 不存在的单据 404
	st, _ = doAdminJSON(t, env, http.MethodPatch, "/admin/api/feedback/999999", map[string]any{"status": "open"})
	if st != http.StatusNotFound {
		t.Fatalf("patch missing status=%d", st)
	}
}

func TestFeedbackRateLimited(t *testing.T) {
	env := newTestEnv(t)
	var lastStatus int
	for i := 0; i < 6; i++ { // 限流 5 条/24h，第 6 条应 429
		st, _ := submitFeedback(t, env, validFeedback())
		lastStatus = st
	}
	if lastStatus != http.StatusTooManyRequests {
		t.Fatalf("expected 429 on 6th submit, got %d", lastStatus)
	}
}

// v0.2.62 bug2 回归：GET /v1/nickname/random 独立限流桶（30/min），
// 与 PUT /v1/me（meLimiter 10/min）分桶——旧实现共用一桶，改名弹层连点「换一个」
// 烧完 10 令牌后 429，且令牌按 10/min 缓慢回补，用户看起来像「点了没反应」假死。
func TestNicknameRandomSeparateBucket(t *testing.T) {
	env := newTestEnv(t)

	// ① 独立桶：连发 25 次全部 200（> 旧共桶 burst=10，若回退共桶必然中途 429）
	for i := 0; i < 25; i++ {
		st, body := doJSON(t, http.MethodGet, env.srv.URL+"/v1/nickname/random", env.token, nil)
		if st != http.StatusOK {
			t.Fatalf("random #%d: status=%d body=%v", i+1, st, body)
		}
		if n, _ := body["nickname"].(string); n == "" {
			t.Fatalf("random #%d: empty nickname", i+1)
		}
	}

	// ② 分桶证明：烧了 25 次重摇后，改名保存（PUT /v1/me）仍可用（旧实现同烧一桶会 429）
	st, body := doJSON(t, http.MethodPut, env.srv.URL+"/v1/me", env.token, map[string]any{"nickname": "分桶验证"})
	if st != http.StatusOK {
		t.Fatalf("PUT /v1/me after random burst: status=%d body=%v", st, body)
	}

	// ③ 独立桶上限本身仍生效：补到 30 次，第 31 次 429
	for i := 0; i < 5; i++ {
		st2, _ := doJSON(t, http.MethodGet, env.srv.URL+"/v1/nickname/random", env.token, nil)
		if st2 != http.StatusOK {
			t.Fatalf("random burst #%d: status=%d", 25+i+1, st2)
		}
	}
	st, body = doJSON(t, http.MethodGet, env.srv.URL+"/v1/nickname/random", env.token, nil)
	if st != http.StatusTooManyRequests || errorCode(body) != "rate_limited" {
		t.Fatalf("31st random should be 429, got status=%d body=%v", st, body)
	}
}

func TestRandomNicknamePoolAndBackfill(t *testing.T) {
	env := newTestEnv(t)

	// 词池形状：形容词+的+动物（2-4 字形容词）
	// 词池形状：形容词+的+动物 —— 恰含一个「的」，且两侧都非空
	for i := 0; i < 30; i++ {
		n := []rune(store.RandomNickname())
		idx := -1
		for j, ch := range n {
			if ch == '的' {
				if idx >= 0 {
					t.Fatalf("nickname multi-de: %q", string(n))
				}
				idx = j
			}
		}
		if idx <= 0 || idx == len(n)-1 {
			t.Fatalf("nickname shape: %q", string(n))
		}
	}
	// 注册即分配：直接插一个空昵称用户（模拟旧版注册），backfill 后有随机名
	res, err := env.db.Exec(`INSERT INTO users (openid, created_at) VALUES ('old-user-openid', ?)`, store.NowUTC())
	if err != nil {
		t.Fatalf("insert legacy user: %v", err)
	}
	oldID, _ := res.LastInsertId()
	if err := store.BackfillNicknames(env.db); err != nil {
		t.Fatalf("backfill: %v", err)
	}
	var name string
	if err := env.db.QueryRow(`SELECT nickname FROM users WHERE id=?`, oldID).Scan(&name); err != nil || name == "" {
		t.Fatalf("backfilled nickname=%q err=%v", name, err)
	}
	// 幂等：再跑一遍不换名
	if err := store.BackfillNicknames(env.db); err != nil {
		t.Fatalf("backfill 2: %v", err)
	}
	var name2 string
	if err := env.db.QueryRow(`SELECT nickname FROM users WHERE id=?`, oldID).Scan(&name2); err != nil || name2 != name {
		t.Fatalf("backfill not idempotent: %q -> %q", name, name2)
	}
}

func TestUserSeqFloor(t *testing.T) {
	env := newTestEnv(t) // store.Open 已跑 BumpUserSeqFloor(db, 10000)

	// 新用户自增从 10001 起
	res, err := env.db.Exec(`INSERT INTO users (openid, created_at) VALUES ('seq-floor-user', ?)`, store.NowUTC())
	if err != nil {
		t.Fatalf("insert: %v", err)
	}
	newID, _ := res.LastInsertId()
	if newID <= 10000 {
		t.Fatalf("new user id = %d, want > 10000", newID)
	}
	// 幂等：再 bump 不动 seq
	if err := store.BumpUserSeqFloor(env.db, 10000); err != nil {
		t.Fatalf("bump again: %v", err)
	}
	// 反馈图片落盘目录在 dataDir/feedback 下（与 audio 同级）
	env.feedbackDirCheck(t)
}

func (e *testEnv) feedbackDirCheck(t *testing.T) {
	t.Helper()
	// 上传后文件应出现在 audioDir 的上级 feedback/ 里
	key := uploadFeedbackPNG(t, e)
	full := filepath.Join(filepath.Dir(e.audioDir), "feedback", key)
	if _, err := os.Stat(full); err != nil {
		t.Fatalf("feedback file missing: %v", err)
	}
}

// 回归（对抗审查 P1-2，2026-12-19）：删除提交过反馈的用户不再撞外键 500，
// feedbacks/feedback_images 行清零，截图文件一并从磁盘清理，快照含反馈表。
func TestAdminUserDeleteWithFeedback(t *testing.T) {
	env := newTestEnv(t)
	uid := env.userID

	key := uploadFeedbackPNG(t, env)
	body := map[string]any{
		"type": "bug", "category": "无法打开小程序",
		"content": "测试删除用户时反馈外键清理路径是否通畅",
		"images":  []string{key},
	}
	status, resp := doJSON(t, http.MethodPost, env.srv.URL+"/v1/feedback", env.token, body)
	if status != http.StatusOK {
		t.Fatalf("submit feedback: %d %v", status, resp)
	}

	imgPath := filepath.Join(filepath.Dir(env.audioDir), "feedback", key)
	if _, err := os.Stat(imgPath); err != nil {
		t.Fatalf("image file should exist: %v", err)
	}

	status, resp = doAdminJSON(t, env, http.MethodDelete, fmt.Sprintf("/admin/api/users/%d", uid), nil)
	if status != http.StatusOK || resp["ok"] != true {
		t.Fatalf("delete status = %d body = %v", status, resp)
	}

	var n int
	if err := env.db.QueryRow(`SELECT COUNT(*) FROM feedbacks WHERE user_id=?`, uid).Scan(&n); err != nil || n != 0 {
		t.Fatalf("feedbacks after delete = %d err = %v", n, err)
	}
	if err := env.db.QueryRow(`SELECT COUNT(*) FROM feedback_images WHERE user_id=?`, uid).Scan(&n); err != nil || n != 0 {
		t.Fatalf("feedback_images after delete = %d err = %v", n, err)
	}
	if _, err := os.Stat(imgPath); !os.IsNotExist(err) {
		t.Fatalf("image file should be removed after delete")
	}
}

// 回归（对抗审查 P1-1，2026-12-19）：dev-login 注册即分配随机昵称（不覆盖已有昵称）。
func TestDevLoginAssignsNickname(t *testing.T) {
	env := newTestEnv(t)
	// env 的 token 用户由 newTestEnv 内部 dev-login 创建 —— 昵称应已非空
	var nickname string
	if err := env.db.QueryRow(`SELECT COALESCE(nickname,'') FROM users WHERE id=?`, env.userID).Scan(&nickname); err != nil {
		t.Fatalf("query nickname: %v", err)
	}
	if nickname == "" {
		t.Fatalf("dev-login user should have random nickname, got empty")
	}
	// 已设置昵称的用户再次登录不被覆盖
	if _, err := env.db.Exec(`UPDATE users SET nickname='自定义名' WHERE id=?`, env.userID); err != nil {
		t.Fatalf("set nickname: %v", err)
	}
	doJSON(t, http.MethodPost, env.srv.URL+"/v1/auth/dev-login", "", map[string]any{"device_id": fmt.Sprintf("dev-%d", env.userID)})
	if err := env.db.QueryRow(`SELECT COALESCE(nickname,'') FROM users WHERE id=?`, env.userID).Scan(&nickname); err != nil {
		t.Fatalf("re-query nickname: %v", err)
	}
	if nickname != "自定义名" {
		t.Fatalf("existing nickname should be kept, got %q", nickname)
	}
}

// 回归（对抗审查 P2，2026-12-19）：图片 key 归属校验 —— 不能引用他人上传的 key。
func TestFeedbackImageOwnership(t *testing.T) {
	env := newTestEnv(t)
	key := uploadFeedbackPNG(t, env) // env.token 用户的图

	// 另一个用户 dev-login
	_, resp2 := doJSON(t, http.MethodPost, env.srv.URL+"/v1/auth/dev-login", "", map[string]any{"device_id": "other-device-fb"})
	tok2 := resp2["token"].(string)

	body := map[string]any{
		"type": "bug", "category": "卡顿", "content": "尝试引用他人截图 key 提交反馈单据测试",
		"images": []string{key},
	}
	status, _ := doJSON(t, http.MethodPost, env.srv.URL+"/v1/feedback", tok2, body)
	if status != http.StatusBadRequest {
		t.Fatalf("cross-user image key should be rejected, got %d", status)
	}
}
