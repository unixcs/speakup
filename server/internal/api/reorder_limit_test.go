package api

// reorder 上限实地测试：验证 3 个排序接口放宽到 maxReorderIDs(5000) 后，
// 大板块（求职面试 657 题）置顶不再被旧的 500 上限拒绝；同时验证新上限
// 仍生效（5001 拒绝）且跨板块归属校验未被削弱。

import (
	"fmt"
	"net/http"
	"testing"

	"github.com/speakup/server/internal/store"
)

// insertScenes 插入 n 道指定板块的题目，返回 id 列表（id 升序 = 当前顺序）。
func insertScenes(t *testing.T, env *testEnv, board string, n int) []int64 {
	t.Helper()
	ids := make([]int64, 0, n)
	for i := 0; i < n; i++ {
		res, err := env.db.Exec(
			`INSERT INTO scenes (title, description, category, enabled, sort, created_at)
			 VALUES (?, ?, ?, 1, ?, ?)`,
			fmt.Sprintf("题%d", i+1), "场景描述", board, i, store.NowUTC())
		if err != nil {
			t.Fatalf("insert scene %d: %v", i, err)
		}
		id, _ := res.LastInsertId()
		ids = append(ids, id)
	}
	return ids
}

// errCode 从 {"error":{"code":...}} 结构里取错误码。
func errCode(body map[string]any) string {
	e, _ := body["error"].(map[string]any)
	code, _ := e["code"].(string)
	return code
}

// 置顶语义：把最后一个 id 移到最前，整段提交（与后台 moveSceneItem 一致）。
func topMove(ids []int64) []any {
	out := make([]any, 0, len(ids))
	out = append(out, ids[len(ids)-1])
	for _, id := range ids[:len(ids)-1] {
		out = append(out, id)
	}
	return out
}

func TestSceneReorderLargeBoard(t *testing.T) {
	env := newTestEnv(t)
	ids := insertScenes(t, env, "求职面试", 657) // 复现用户场景：超过旧 500 上限
	status, body := doAdminJSON(t, env, http.MethodPost, "/admin/api/scenes/reorder",
		map[string]any{"category": "求职面试", "ids": topMove(ids)})
	if status != http.StatusOK {
		t.Fatalf("657 题置顶应成功，got status=%d body=%v", status, body)
	}
	if body["ok"] != true || int(body["updated"].(float64)) != 657 {
		t.Fatalf("返回体异常: %v", body)
	}
	// 校验 sort 已按提交顺序写回：原最后一题现在 sort=0
	var firstID int64
	if err := env.db.QueryRow(`SELECT id FROM scenes WHERE category='求职面试' ORDER BY sort, id LIMIT 1`).Scan(&firstID); err != nil {
		t.Fatalf("query first: %v", err)
	}
	if firstID != ids[len(ids)-1] {
		t.Fatalf("置顶未生效: want id=%d got id=%d", ids[len(ids)-1], firstID)
	}
}

func TestStoryReorderLargeBoard(t *testing.T) {
	env := newTestEnv(t)
	ids := make([]any, 0, 600)
	for i := 0; i < 600; i++ {
		res, err := env.db.Exec(
			`INSERT INTO stories (title, content, enabled, sort, created_at) VALUES (?, ?, 1, ?, ?)`,
			fmt.Sprintf("复述%d", i+1), "正文", i, store.NowUTC())
		if err != nil {
			t.Fatalf("insert story: %v", err)
		}
		id, _ := res.LastInsertId()
		ids = append(ids, id)
	}
	status, body := doAdminJSON(t, env, http.MethodPost, "/admin/api/stories/reorder",
		map[string]any{"ids": ids})
	if status != http.StatusOK {
		t.Fatalf("600 题重排应成功，got status=%d body=%v", status, body)
	}
}

func TestCategoryReorderBeyondOldLimit(t *testing.T) {
	env := newTestEnv(t)
	ids := make([]any, 0, 150) // 旧上限 100
	for i := 0; i < 150; i++ {
		res, err := env.db.Exec(
			`INSERT INTO categories (module, name, board, parent_id, enabled, sort, created_at)
			 VALUES ('scene_job', ?, '求职面试', 0, 1, ?, ?)`,
			fmt.Sprintf("类目%d", i+1), i, store.NowUTC())
		if err != nil {
			t.Fatalf("insert category: %v", err)
		}
		id, _ := res.LastInsertId()
		ids = append(ids, id)
	}
	status, body := doAdminJSON(t, env, http.MethodPost, "/admin/api/categories/reorder",
		map[string]any{"module": "scene_job", "parent": 0, "board": "求职面试", "ids": ids})
	if status != http.StatusOK {
		t.Fatalf("150 类目重排应成功，got status=%d body=%v", status, body)
	}
}

func TestReorderStillEnforcesNewLimit(t *testing.T) {
	env := newTestEnv(t)
	ids := insertScenes(t, env, "求职面试", maxReorderIDs+1)
	arr := make([]any, 0, len(ids))
	for _, id := range ids {
		arr = append(arr, id)
	}
	status, body := doAdminJSON(t, env, http.MethodPost, "/admin/api/scenes/reorder",
		map[string]any{"category": "求职面试", "ids": arr})
	if status != http.StatusBadRequest {
		t.Fatalf("超过新上限应 400，got status=%d body=%v", status, body)
	}
	if errCode(body) != "too_many" {
		t.Fatalf("应返回 too_many，got %v", body)
	}
}

func TestSceneReorderScopeCheckIntact(t *testing.T) {
	env := newTestEnv(t)
	ids := insertScenes(t, env, "求职面试", 10)
	other := insertScenes(t, env, "公开表达", 1)[0]
	arr := make([]any, 0, len(ids)+1)
	for _, id := range ids {
		arr = append(arr, id)
	}
	arr = append(arr, other) // 混入别的板块
	status, body := doAdminJSON(t, env, http.MethodPost, "/admin/api/scenes/reorder",
		map[string]any{"category": "求职面试", "ids": arr})
	if status != http.StatusBadRequest || errCode(body) != "bad_scope" {
		t.Fatalf("跨板块应 bad_scope，got status=%d body=%v", status, body)
	}
}
