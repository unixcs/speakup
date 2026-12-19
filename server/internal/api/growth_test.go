package api

import (
	"net/http"
	"testing"

	"github.com/speakup/server/internal/store"
)

// P2-4: the encouragement rotation cursor must not grow without bound.
func TestEncouragementSeenResets(t *testing.T) {
	s := &Server{encSeen: make(map[int64]int)}
	for i := int64(0); i < 10000; i++ {
		s.encSeen[i] = 1
	}
	got := s.nextEncouragement(1)
	if got == "" {
		t.Fatal("empty encouragement")
	}
	if len(s.encSeen) > 10000 {
		t.Fatalf("encSeen size = %d, want <= 10000", len(s.encSeen))
	}
	// Rotation still works after the reset.
	first := s.nextEncouragement(2)
	second := s.nextEncouragement(2)
	if first == second {
		t.Fatalf("rotation stalled: %q == %q", first, second)
	}
}

// 需求 15/T3.3（2026-12-13）：GET /v1/growth/practiced?module= 返回 reviewed 轮次的
// ref_id 集合（不要求打卡）。与 checkins 的分界：练了没打卡的题在 practiced 里、不在
// checkins 里；recorded（还没点评完）两边都不算；自选材料（ref_id<=0）排除。
func TestPracticedEndpoint(t *testing.T) {
	env := newTestEnv(t)

	res, _ := env.db.Exec(`INSERT INTO topics (title, body, created_at) VALUES ('话题B', '正文B', ?)`, store.NowUTC())
	topicB, _ := res.LastInsertId()

	insertRound := func(seq int64, refID int64, status string) int64 {
		r, err := env.db.Exec(`INSERT INTO rounds (user_id, round_no, module, ref_id, topic_snapshot, status, created_at, updated_at)
			VALUES (?, ?, 'topic', ?, '{"title":"x"}', ?, ?, ?)`,
			env.userID, seq, refID, status, store.NowUTC(), store.NowUTC())
		if err != nil {
			t.Fatalf("insert round: %v", err)
		}
		id, _ := r.LastInsertId()
		return id
	}
	roundA := insertRound(1, env.topicID, "reviewed") // 练完且打卡
	insertRound(2, topicB, "reviewed")                // 练完没打卡：T3.3 起也算「已练」
	insertRound(3, 0, "reviewed")                     // 自选材料：不算
	insertRound(4, env.topicID, "recorded")           // 还没点评完：不算

	status, body := doJSON(t, http.MethodGet, env.srv.URL+"/v1/growth/practiced?module=topic", env.token, nil)
	if status != http.StatusOK {
		t.Fatalf("practiced status=%d body=%v", status, body)
	}
	ids := body["ref_ids"].([]any)
	if len(ids) != 2 {
		t.Fatalf("ref_ids = %v, want [topicID, topicB]（reviewed 未打卡也要算已练）", ids)
	}
	got := map[int64]bool{}
	for _, v := range ids {
		got[int64(v.(float64))] = true
	}
	if !got[env.topicID] || !got[topicB] {
		t.Fatalf("ref_ids = %v, want both %d and %d", ids, env.topicID, topicB)
	}

	// recorded 轮次不进 practiced，但进 checkins 口径的对照（同批数据下 checkins 只有打卡过的 A）
	status, body = doJSON(t, http.MethodGet, env.srv.URL+"/v1/growth/practiced", env.token, nil)
	if status != http.StatusOK {
		t.Fatalf("practiced all status=%d", status)
	}
	ids = body["ref_ids"].([]any)
	if len(ids) != 2 {
		t.Fatalf("ref_ids(all) = %v, want 2", ids)
	}

	// 分界核验：checkins 只认打卡（roundA），practiced 认 reviewed（roundA+roundB）
	if _, err := env.db.Exec(`INSERT INTO checkins (user_id, date, round_id, created_at) VALUES (?, ?, ?, ?)`,
		env.userID, store.Today(), roundA, store.NowUTC()); err != nil {
		t.Fatalf("insert checkin: %v", err)
	}
	status, body = doJSON(t, http.MethodGet, env.srv.URL+"/v1/growth/checkins?module=topic", env.token, nil)
	if status != http.StatusOK {
		t.Fatalf("checkins status=%d", status)
	}
	ids = body["ref_ids"].([]any)
	if len(ids) != 1 || int64(ids[0].(float64)) != env.topicID {
		t.Fatalf("checkins ref_ids = %v, want [%d] only（B 练了没打卡不在 checkins）", ids, env.topicID)
	}
}

// 「已练」= 完成打卡（2026-12-07 龙哥拍板）：GET /v1/growth/checkins?module=
// 返回 checkins ⨝ rounds 的 ref_id 集合；reviewed 未打卡不算、自选材料（ref_id<=0）排除。
func TestCheckinsEndpoint(t *testing.T) {
	env := newTestEnv(t)

	// 造两道话题；round A 打卡、round B 仅 reviewed 未打卡、round C 打卡但 ref_id=0（自选材料）
	res, _ := env.db.Exec(`INSERT INTO topics (title, body, created_at) VALUES ('话题B', '正文B', ?)`, store.NowUTC())
	topicB, _ := res.LastInsertId()

	insertRound := func(seq int64, refID int64, status string) int64 {
		r, err := env.db.Exec(`INSERT INTO rounds (user_id, round_no, module, ref_id, topic_snapshot, status, created_at, updated_at)
			VALUES (?, ?, 'topic', ?, '{"title":"x"}', ?, ?, ?)`,
			env.userID, seq, refID, status, store.NowUTC(), store.NowUTC())
		if err != nil {
			t.Fatalf("insert round: %v", err)
		}
		id, _ := r.LastInsertId()
		return id
	}
	roundA := insertRound(1, env.topicID, "reviewed")
	insertRound(2, topicB, "reviewed") // roundB：仅 reviewed 未打卡，不该出现在结果里
	roundC := insertRound(3, 0, "reviewed")

	// checkins UNIQUE(user_id,date)：一天一打卡，两次打卡错开日期
	dates := []string{store.Today(), "2026-12-01"}
	for i, rid := range []int64{roundA, roundC} {
		if _, err := env.db.Exec(`INSERT INTO checkins (user_id, date, round_id, created_at) VALUES (?, ?, ?, ?)`,
			env.userID, dates[i], rid, store.NowUTC()); err != nil {
			t.Fatalf("insert checkin: %v", err)
		}
	}

	// module 过滤（module=topic）→ 只有 roundA 的 ref_id
	status, body := doJSON(t, http.MethodGet, env.srv.URL+"/v1/growth/checkins?module=topic", env.token, nil)
	if status != http.StatusOK {
		t.Fatalf("checkins status=%d body=%v", status, body)
	}
	ids := body["ref_ids"].([]any)
	if len(ids) != 1 || int64(ids[0].(float64)) != env.topicID {
		t.Fatalf("ref_ids = %v, want [%d]（reviewed 未打卡的 B 与自选材料的 0 都不该出现）", ids, env.topicID)
	}

	// 不带 module → 同样只有 topicID（0 不出现）
	status, body = doJSON(t, http.MethodGet, env.srv.URL+"/v1/growth/checkins", env.token, nil)
	if status != http.StatusOK {
		t.Fatalf("checkins all status=%d", status)
	}
	ids = body["ref_ids"].([]any)
	if len(ids) != 1 {
		t.Fatalf("ref_ids(all) = %v, want [topicID] only", ids)
	}
}
