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
