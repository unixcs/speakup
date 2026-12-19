package store

import (
	"database/sql"
	"fmt"
	"math/rand"
)

// 随机昵称池（2026-12-18 龙哥需求 01）：用户注册落库时昵称为空则分配
// 「积极形容词 + 的 + 动物」名（对标竞品：踏实的羚羊 / 聪明的白鹭 / 伶俐的海豚）。
// 昵称不承担唯一性（认人靠 users.id 唯一用户ID，反馈单自带提交者身份），
// 因此分配与改名都不查重 —— 微信同款策略，主人 2026-12-18 拍板。
// 词池保持全积极向好、两到四字；新增词条只影响新分配，存量昵称永不回改。

var nicknameAdjectives = []string{
	"踏实", "聪明", "伶俐", "勇敢", "沉稳", "温和", "专注", "认真",
	"开朗", "机敏", "从容", "坚定", "灵巧", "敏捷", "乐观", "谦和",
	"热忱", "自在", "笃定", "清爽", "明亮", "安稳", "轻快", "舒展",
}

var nicknameAnimals = []string{
	"羚羊", "白鹭", "海豚", "骏马", "雄鹰", "云雀", "锦鲤", "海燕",
	"麋鹿", "松鼠", "飞鱼", "夜莺", "翠鸟", "天鹅", "驯鹿", "灰鹤",
	"雪豹", "青鸟", "白狐", "棕熊", "海龟", "斑马", "刺猬", "水獭",
}

// RandomNickname 随机取一个「形容词+的+动物」昵称。
func RandomNickname() string {
	return nicknameAdjectives[rand.Intn(len(nicknameAdjectives))] +
		"的" + nicknameAnimals[rand.Intn(len(nicknameAnimals))]
}

// BackfillNicknames 给存量昵称为空的用户一次性随机补齐（幂等：只处理 nickname=” 的行）。
// 单事务防多进程并发各摇一版相互覆盖（同 BackfillStoryEmoji 口径，DSN _txlock=immediate）。
// 演示用户（is_demo=1）一并补齐，后台列表口径一致。
func BackfillNicknames(db *sql.DB) error {
	rows, err := db.Query(`SELECT id FROM users WHERE COALESCE(nickname,'')=''`)
	if err != nil {
		return fmt.Errorf("store: list empty-nickname users: %w", err)
	}
	ids := make([]int64, 0, 8)
	for rows.Next() {
		var id int64
		if err := rows.Scan(&id); err != nil {
			rows.Close()
			return fmt.Errorf("store: scan empty-nickname user: %w", err)
		}
		ids = append(ids, id)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return fmt.Errorf("store: iterate empty-nickname users: %w", err)
	}
	if len(ids) == 0 {
		return nil
	}
	tx, err := db.Begin()
	if err != nil {
		return fmt.Errorf("store: begin nickname backfill: %w", err)
	}
	defer tx.Rollback()
	for _, id := range ids {
		if _, err := tx.Exec(`UPDATE users SET nickname=? WHERE id=? AND COALESCE(nickname,'')=''`,
			RandomNickname(), id); err != nil {
			return fmt.Errorf("store: backfill nickname for user %d: %w", id, err)
		}
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("store: commit nickname backfill: %w", err)
	}
	return nil
}

// BumpUserSeqFloor 把 users 自增起点抬到不低于 floor（2026-12-18 需求 03：
// 新用户 ID 从 10001 起变 5 位数；存量用户保留原 ID，前后台同源零迁移）。
// 幂等：seq 已 ≥floor 不动；sqlite_sequence 无 users 行（全新库）则插入。
// 放在迁移后调用（migrate.go v18 不做——全新库上 sqlite_sequence 可能还没有
// users 行，INSERT INTO sqlite_sequence 在部分 SQLite 版本行为不一致，Go 侧
// upsert 一条语句最稳）。
func BumpUserSeqFloor(db *sql.DB, floor int64) error {
	// upsert：有 users 行则抬到 floor（取大者），无则插入 floor
	_, err := db.Exec(`INSERT INTO sqlite_sequence (name, seq)
		SELECT 'users', ? WHERE NOT EXISTS (SELECT 1 FROM sqlite_sequence WHERE name='users')`, floor)
	if err == nil {
		_, err = db.Exec(`UPDATE sqlite_sequence SET seq=? WHERE name='users' AND seq<?`, floor, floor)
	}
	if err != nil {
		return fmt.Errorf("store: bump users autoincrement floor: %w", err)
	}
	return nil
}
