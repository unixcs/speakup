package store

import (
	"database/sql"
	"fmt"
	"log"
	"strings"
	"time"

	"golang.org/x/crypto/bcrypt"
)

// admin_users（migration v19）是后台管理员凭证的正本：单行 admin，username 锁定。
// settings.admin_password_hash 是 v19 前的旧正本，v19 carry-over 后不再读写（保留行，回滚安全）。

// validBcryptHash 校验 bcrypt 哈希格式（$2 开头 60 字节），脏值拒绝装载/搬入。
func validBcryptHash(hash string) bool {
	return strings.HasPrefix(hash, "$2") && len(hash) == 60
}

// SeedAdminUsers 幂等种子：admin_users 表空且 envPassword 非空时，bcrypt 后种入 admin 行。
// 由 main.go 在 store.Open（含 v19 carry-over）后、监听前同步调用（勿 goroutine，
// 防「监听已开、表未种」窗口里把无行误当正常态）。INSERT OR IGNORE 防多进程并发冷启动
// 双双判空后撞 UNIQUE(username)；已有行不动（env 只是破窗引导，不是正本）。
func SeedAdminUsers(db *sql.DB, envPassword string) error {
	if strings.TrimSpace(envPassword) == "" {
		return nil
	}
	var n int
	if err := db.QueryRow(`SELECT COUNT(*) FROM admin_users`).Scan(&n); err != nil {
		return fmt.Errorf("store: seed admin count: %w", err)
	}
	if n > 0 {
		return nil
	}
	hash, err := bcrypt.GenerateFromPassword([]byte(envPassword), bcrypt.DefaultCost)
	if err != nil {
		return fmt.Errorf("store: seed admin bcrypt: %w", err)
	}
	now := time.Now().UTC().Format("2006-01-02T15:04:05Z")
	if _, err := db.Exec(`INSERT OR IGNORE INTO admin_users (username, password_hash, created_at, updated_at)
		VALUES ('admin', ?, ?, ?)`, string(hash), now, now); err != nil {
		return fmt.Errorf("store: seed admin insert: %w", err)
	}
	log.Printf("store: admin_users seeded from env (破窗引导)")
	return nil
}

// LoadAdminUser 读唯一管理员行（username, hash）。无行返回空串（auth 回退 env 破窗哈希）。
// 哈希格式坏返回 error（main fail-fast 拒启），绝不静默锁死。
func LoadAdminUser(db *sql.DB) (string, string, error) {
	var username, hash string
	err := db.QueryRow(`SELECT username, password_hash FROM admin_users ORDER BY id LIMIT 1`).Scan(&username, &hash)
	if err == sql.ErrNoRows {
		return "", "", nil
	}
	if err != nil {
		return "", "", fmt.Errorf("store: load admin user: %w", err)
	}
	if !validBcryptHash(hash) {
		return "", "", fmt.Errorf("store: admin_users hash malformed (len=%d), refusing to start", len(hash))
	}
	return username, hash, nil
}

// UpdateAdminPassword 改密码落点（UPSERT）：更新唯一行哈希（不改 username），
// 表空（env 破窗登录后首次改密）则建 admin 行；返回行 username 供热更新 auth 缓存。
func UpdateAdminPassword(db *sql.DB, hash []byte) (string, error) {
	if !validBcryptHash(string(hash)) {
		return "", fmt.Errorf("store: update admin password: malformed hash")
	}
	now := time.Now().UTC().Format("2006-01-02T15:04:05Z")
	res, err := db.Exec(`UPDATE admin_users SET password_hash=?, updated_at=?`, string(hash), now)
	if err != nil {
		return "", fmt.Errorf("store: update admin password: %w", err)
	}
	if n, _ := res.RowsAffected(); n > 0 {
		var username string
		if err := db.QueryRow(`SELECT username FROM admin_users ORDER BY id LIMIT 1`).Scan(&username); err != nil {
			return "", fmt.Errorf("store: update admin password: read username: %w", err)
		}
		return username, nil
	}
	_, err = db.Exec(`INSERT INTO admin_users (username, password_hash, created_at, updated_at)
		VALUES ('admin', ?, ?, ?)`, string(hash), now, now)
	if err != nil {
		return "", fmt.Errorf("store: update admin password insert: %w", err)
	}
	return "admin", nil
}
