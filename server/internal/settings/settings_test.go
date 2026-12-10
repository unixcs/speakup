package settings

import (
	"path/filepath"
	"testing"

	"database/sql"

	"github.com/speakup/server/internal/store"
)

func openDB(t *testing.T) *sql.DB {
	t.Helper()
	dir := t.TempDir()
	db, err := store.Open(filepath.Join(dir, "data"))
	if err != nil {
		t.Fatalf("store.Open: %v", err)
	}
	t.Cleanup(func() { db.Close() })
	return db
}

func TestDefaults(t *testing.T) {
	db := openDB(t)
	if err := Load(db); err != nil {
		t.Fatalf("Load: %v", err)
	}
	if GateEnabled() {
		t.Fatal("gate_enabled 默认应为 false")
	}
	if FreeTrialTotal() != 1 {
		t.Fatalf("free_trial_total 默认应为 1，实际 %d", FreeTrialTotal())
	}
	if ReviewMode() {
		t.Fatal("review_mode 默认应为 false")
	}
	if !MemberUIVisible() {
		t.Fatal("member_ui_visible 默认应为 true（任务A：不隐藏会员入口）")
	}
}

func TestSetAndRead(t *testing.T) {
	db := openDB(t)
	if err := Load(db); err != nil {
		t.Fatalf("Load: %v", err)
	}
	if err := Set(db, KeyGateEnabled, "true"); err != nil {
		t.Fatalf("Set gate: %v", err)
	}
	if !GateEnabled() {
		t.Fatal("Set(true) 后 GateEnabled 应为 true")
	}
	if err := Set(db, KeyFreeTrialTotal, "3"); err != nil {
		t.Fatalf("Set trial: %v", err)
	}
	if FreeTrialTotal() != 3 {
		t.Fatalf("free_trial_total 应为 3，实际 %d", FreeTrialTotal())
	}
	if err := Set(db, KeyFreeTrialTotal, "0"); err != nil {
		t.Fatalf("Set trial 0: %v", err)
	}
	if FreeTrialTotal() != 0 {
		t.Fatal("free_trial_total=0 应合法（不赠送试用）")
	}
	// 越界钳制
	if err := Set(db, KeyFreeTrialTotal, "500"); err != nil {
		t.Fatalf("Set trial 500: %v", err)
	}
	if FreeTrialTotal() != FreeTrialMax {
		t.Fatalf("超上限应钳到 %d，实际 %d", FreeTrialMax, FreeTrialTotal())
	}
	if err := Set(db, KeyFreeTrialTotal, "-2"); err != nil {
		t.Fatalf("Set trial -2: %v", err)
	}
	if FreeTrialTotal() != 0 {
		t.Fatalf("负数应钳到 0，实际 %d", FreeTrialTotal())
	}
	if err := Set(db, KeyReviewMode, "true"); err != nil {
		t.Fatalf("Set review: %v", err)
	}
	if !ReviewMode() {
		t.Fatal("review_mode 应为 true")
	}
	// 任务A 审核联动：member_ui_visible 关→开，写库即刷缓存
	if err := Set(db, KeyMemberUIVisible, "false"); err != nil {
		t.Fatalf("Set member_ui_visible: %v", err)
	}
	if MemberUIVisible() {
		t.Fatal("member_ui_visible 应为 false")
	}
	if err := Set(db, KeyMemberUIVisible, "true"); err != nil {
		t.Fatalf("Set member_ui_visible: %v", err)
	}
	if !MemberUIVisible() {
		t.Fatal("member_ui_visible 应恢复 true")
	}
	// audit_ui（2026-12-11 UI 美化 v4）：默认 false（干净版 UI），写库即刷缓存
	if err := Set(db, KeyAuditUI, "true"); err != nil {
		t.Fatalf("Set audit_ui: %v", err)
	}
	if !AuditUI() {
		t.Fatal("audit_ui 应为 true")
	}
	if err := Set(db, KeyAuditUI, "false"); err != nil {
		t.Fatalf("Set audit_ui false: %v", err)
	}
	if AuditUI() {
		t.Fatal("audit_ui 应恢复 false")
	}
}

func TestReloadFromDisk(t *testing.T) {
	db := openDB(t)
	if err := Load(db); err != nil {
		t.Fatalf("Load: %v", err)
	}
	// 绕过 Set 直接改库（模拟另一进程/手工改值），Invalidate+Load 后应读到新值
	if _, err := db.Exec(`UPDATE settings SET value='true' WHERE key=?`, KeyGateEnabled); err != nil {
		t.Fatalf("raw update: %v", err)
	}
	if err := Load(db); err != nil {
		t.Fatalf("reload: %v", err)
	}
	if !GateEnabled() {
		t.Fatal("重新 Load 后应读到 true")
	}
}
