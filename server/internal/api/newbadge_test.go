package api

// 首页 New 提示（龙哥需求 11，2026-12-10）单测：
// new_modules 判定基准 = coalesce(visit, user.created_at)；visit 后新题触发，再 visit 消失。

import (
	"net/http"
	"testing"
	"time"

	"github.com/speakup/server/internal/store"
)

func TestNewModulesBadgeFlow(t *testing.T) {
	env := newTestEnv(t)
	user, token := seedUser(t, env)

	// ① 注册即基准：库里有老题（created_at <= user.created_at）→ topic 不触发
	mustTopic(t, env, "老题", user.CreatedAt, 1)
	keys := homeNewModules(t, env, token)
	if hasKey(keys, "topic") {
		t.Fatalf("step1: 老题不应触发 new_modules, got %v", keys)
	}

	// ② visit 到「现在」→ 1 秒后上新题 → 触发
	if err := store.SetModuleVisit(env.db, user.ID, "topic", store.FormatUTC(time.Now())); err != nil {
		t.Fatalf("visit: %v", err)
	}
	mustTopic(t, env, "新题", store.FormatUTC(time.Now().Add(time.Second)), 1)
	keys = homeNewModules(t, env, token)
	if !hasKey(keys, "topic") {
		t.Fatalf("step2: visit 后的新题应触发, got %v", keys)
	}

	// ③ 再 visit（晚于新题）→ 消失
	if err := store.SetModuleVisit(env.db, user.ID, "topic", store.FormatUTC(time.Now().Add(2*time.Second))); err != nil {
		t.Fatalf("visit2: %v", err)
	}
	keys = homeNewModules(t, env, token)
	if hasKey(keys, "topic") {
		t.Fatalf("step3: 再 visit 后应消失, got %v", keys)
	}

	// ④ 下架题不触发：把 step2 的题一并下架，库里无 enabled=1 新题 → 不触发
	if err := store.SetModuleVisit(env.db, user.ID, "topic", ""); err != nil {
		t.Fatalf("visit reset: %v", err)
	}
	if _, err := env.db.Exec(`UPDATE topics SET enabled=0 WHERE title IN ('新题','又下架一题')`); err != nil {
		t.Fatalf("disable topics: %v", err)
	}
	mustTopic(t, env, "又下架一题", store.FormatUTC(time.Now().Add(3*time.Second)), 0)
	keys = homeNewModules(t, env, token)
	if hasKey(keys, "topic") {
		t.Fatalf("step4: 下架题不应触发, got %v", keys)
	}
}

// seedUser dev-login 建测试用户，返回用户与 token。
func seedUser(t *testing.T, env *testEnv) (*store.User, string) {
	t.Helper()
	status, body := doJSON(t, http.MethodPost, env.srv.URL+"/v1/auth/dev-login", "", map[string]any{"device_id": "newbadge-device"})
	if status != http.StatusOK {
		t.Fatalf("dev-login status = %d body = %v", status, body)
	}
	inner := body["user"].(map[string]any)
	id := int64(inner["id"].(float64))
	u, err := store.GetUserByID(env.db, id)
	if err != nil {
		t.Fatalf("get user: %v", err)
	}
	return u, body["token"].(string)
}

// mustTopic 直插 topics 表（绕过后台 CRUD，聚焦 New 判定本身）。
func mustTopic(t *testing.T, env *testEnv, title, createdAt string, enabled int) {
	t.Helper()
	_, err := env.db.Exec(`INSERT INTO topics (title, body, tags, enabled, sort, created_at) VALUES (?, ?, '', ?, 0, ?)`,
		title, "用于 New 判定测试的题干正文，凑足一些字数。", enabled, createdAt)
	if err != nil {
		t.Fatalf("insert topic %s: %v", title, err)
	}
}

func hasKey(keys []string, want string) bool {
	for _, k := range keys {
		if k == want {
			return true
		}
	}
	return false
}

func homeNewModules(t *testing.T, env *testEnv, token string) []string {
	t.Helper()
	code, body := doJSON(t, http.MethodGet, env.srv.URL+"/v1/home", token, nil)
	if code != http.StatusOK {
		t.Fatalf("home: %d %v", code, body)
	}
	raw, _ := body["new_modules"].([]any)
	keys := make([]string, 0, len(raw))
	for _, v := range raw {
		if s, ok := v.(string); ok {
			keys = append(keys, s)
		}
	}
	return keys
}
