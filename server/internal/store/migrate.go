package store

import (
	"database/sql"
	"fmt"
)

// migrations holds ordered schema versions. migrations[i] upgrades
// user_version from i to i+1 and mirrors docs/SCHEMA.sql verbatim.
// Never edit an existing entry; append a new slice instead.
var migrations = [][]string{
	// v1
	{
		`CREATE TABLE users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  openid TEXT UNIQUE,
  device_id TEXT UNIQUE,
  is_demo INTEGER DEFAULT 0,
  nickname TEXT DEFAULT '',
  member_until TEXT DEFAULT '',
  free_used INTEGER DEFAULT 0,
  member_day TEXT DEFAULT '',
  member_used_today INTEGER DEFAULT 0,
  plan_start_date TEXT DEFAULT '',
  created_at TEXT NOT NULL
)`,
		`CREATE TABLE sessions (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  expires_at TEXT NOT NULL
)`,
		`CREATE INDEX ix_sessions_user ON sessions(user_id)`,
		`CREATE INDEX ix_sessions_exp ON sessions(expires_at)`,
		`CREATE TABLE topics (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  tags TEXT DEFAULT '',
  hint TEXT DEFAULT '',
  ref_answer TEXT DEFAULT '',
  enabled INTEGER DEFAULT 1,
  sort INTEGER DEFAULT 0,
  created_at TEXT NOT NULL
)`,
		`CREATE TABLE stories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  level TEXT DEFAULT '入门',
  read_seconds INTEGER DEFAULT 120,
  content TEXT NOT NULL,
  questions TEXT DEFAULT '[]',
  ref_answer TEXT DEFAULT '',
  enabled INTEGER DEFAULT 1,
  sort INTEGER DEFAULT 0,
  created_at TEXT NOT NULL
)`,
		`CREATE TABLE scenes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  opener TEXT DEFAULT '',
  tips TEXT DEFAULT '[]',
  enabled INTEGER DEFAULT 1,
  sort INTEGER DEFAULT 0,
  created_at TEXT NOT NULL
)`,
		`CREATE TABLE templates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  formula TEXT NOT NULL,
  steps TEXT NOT NULL,
  enabled INTEGER DEFAULT 1,
  created_at TEXT NOT NULL
)`,
		`CREATE TABLE rounds (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id),
  round_no INTEGER NOT NULL,
  module TEXT NOT NULL,
  ref_id INTEGER NOT NULL,
  topic_snapshot TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'recording'
    CHECK(status IN ('recording','recorded','reviewing','reviewed','failed','void')),
  duration_sec INTEGER DEFAULT 0,
  audio_files TEXT DEFAULT '',
  transcript TEXT DEFAULT '',
  invalid INTEGER DEFAULT 0,
  error_code TEXT DEFAULT '',
  attempt_count INTEGER DEFAULT 0,
  refunded_at TEXT DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(user_id, round_no)
)`,
		`CREATE UNIQUE INDEX idx_rounds_user_active ON rounds(user_id) WHERE status IN ('recording','recorded')`,
		`CREATE INDEX ix_rounds_user_created ON rounds(user_id, created_at)`,
		`CREATE INDEX ix_rounds_status_upd ON rounds(status, updated_at)`,
		`CREATE TABLE reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  round_id INTEGER NOT NULL UNIQUE REFERENCES rounds(id),
  total INTEGER NOT NULL CHECK(total BETWEEN 0 AND 100),
  badge TEXT NOT NULL,
  dims TEXT NOT NULL,
  degraded INTEGER DEFAULT 0,
  praise TEXT NOT NULL,
  improvement TEXT NOT NULL,
  quote TEXT DEFAULT '',
  next_tip TEXT DEFAULT '',
  ref_answer TEXT DEFAULT '',
  ref_note TEXT DEFAULT '',
  prompt_version TEXT DEFAULT '',
  latency_ms INTEGER DEFAULT 0,
  model TEXT DEFAULT '',
  created_at TEXT NOT NULL
)`,
		`CREATE TABLE quota_ledger (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id),
  round_id INTEGER,
  bucket TEXT NOT NULL CHECK(bucket IN ('free','member')),
  delta INTEGER NOT NULL CHECK(delta IN (-1,1)),
  reason TEXT NOT NULL,
  free_left INTEGER NOT NULL,
  member_left_today INTEGER NOT NULL,
  local_date TEXT NOT NULL,
  created_at TEXT NOT NULL
)`,
		`CREATE UNIQUE INDEX ux_ledger_round_reason ON quota_ledger(round_id, bucket, reason) WHERE round_id IS NOT NULL`,
		`CREATE INDEX ix_ledger_user_date ON quota_ledger(user_id, local_date)`,
		`CREATE TABLE checkins (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id),
  date TEXT NOT NULL,
  round_id INTEGER,
  created_at TEXT NOT NULL,
  UNIQUE(user_id, date)
)`,
		`CREATE INDEX ix_checkins_date ON checkins(date)`,
		`CREATE TABLE codes (
  code TEXT PRIMARY KEY,
  days INTEGER NOT NULL,
  batch_id TEXT DEFAULT '',
  expires_at TEXT DEFAULT '',
  status TEXT DEFAULT 'unused' CHECK(status IN ('unused','used','void')),
  used_by INTEGER,
  used_at TEXT DEFAULT '',
  created_at TEXT NOT NULL
)`,
		`CREATE INDEX ix_codes_status ON codes(status)`,
		`CREATE TABLE subscriptions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id),
  template_id TEXT NOT NULL,
  accepted INTEGER NOT NULL,
  created_at TEXT NOT NULL
)`,
		`CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
)`,
	},
	// v2: a round may be charged again after a refund, so (round_id, bucket,
	// reason) can no longer be unique. Charge/refund idempotency is enforced in
	// internal/ledger instead.
	{
		`DROP INDEX IF EXISTS ux_ledger_round_reason`,
		`CREATE INDEX ix_ledger_round_reason ON quota_ledger(round_id, bucket, reason)`,
	},
	// v3: 场景模拟六大类（首页宫格）——scenes 归类 + 大类表（痛点文案在库，后台可改）
	{
		`ALTER TABLE scenes ADD COLUMN category TEXT DEFAULT ''`,
		`CREATE TABLE scene_categories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  emoji TEXT DEFAULT '',
  description TEXT DEFAULT '',
  enabled INTEGER DEFAULT 1,
  sort INTEGER DEFAULT 0,
  created_at TEXT NOT NULL
)`,
	},
	// v4: 商家后台 P0 四件套——①每日精选排期表（今日推荐=第 9 独立模块，
	// 可指定话题/场景/故事，未配置日回落随机）②AI 点评抽检标注列
	//（'' 未标注 / ok 合格 / bad 离谱，仅运营巡检用，不影响 C 端）
	{
		`CREATE TABLE daily_picks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  pick_date TEXT NOT NULL UNIQUE,
  module TEXT NOT NULL CHECK(module IN ('topic','scene','story')),
  ref_id INTEGER NOT NULL,
  note TEXT DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
)`,
		`ALTER TABLE rounds ADD COLUMN admin_flag TEXT NOT NULL DEFAULT ''`,
	},
	// v5: 场景题库升级为交接件结构——示范回答列（review 参考依据 + C 端可选展示）
	{
		`ALTER TABLE scenes ADD COLUMN ref_answer TEXT DEFAULT ''`,
	},
	// v6: 门禁三开关预置（2026-12-08 夜间批次D）——gate_enabled 门禁 /
	// free_trial_total 免费试用次数（0=不赠送）/ review_mode 快速过审。
	// 运行时由 internal/settings 读写缓存，后台「审核与门禁」面板维护。
	{
		`INSERT OR IGNORE INTO settings (key, value) VALUES ('gate_enabled','false')`,
		`INSERT OR IGNORE INTO settings (key, value) VALUES ('free_trial_total','0')`,
		`INSERT OR IGNORE INTO settings (key, value) VALUES ('review_mode','false')`,
	},
	// v7: PRD v2 批2（2026-12-08）——① rounds.committed 打卡保存语义：只有「完成打卡」成功
	// 才算正式练习，成长统计/历史列表/已练状态均只认 committed=1，未打卡报告由 janitor 超时清理；
	// ② rounds.source 来源路由（今日推荐/题库/自选入口，打卡后返回来源用）；
	// ③ user_daily 每用户每日独立抽题（PRD v2 §2：北京时间每天 00:00 独立抽取，换一题保持到次日）；
	// ④ daily_pool 今日推荐专属题池（管理员维护，抽取/换题只在本池内，不跨九库）。
	{
		`ALTER TABLE rounds ADD COLUMN committed INTEGER NOT NULL DEFAULT 0`,
		`ALTER TABLE rounds ADD COLUMN source TEXT NOT NULL DEFAULT ''`,
		`CREATE TABLE user_daily (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id),
  pick_date TEXT NOT NULL,
  module TEXT NOT NULL CHECK(module IN ('topic','scene','story')),
  ref_id INTEGER NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(user_id, pick_date)
)`,
		`CREATE TABLE daily_pool (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  module TEXT NOT NULL CHECK(module IN ('topic','scene','story')),
  ref_id INTEGER NOT NULL,
  note TEXT DEFAULT '',
  created_at TEXT NOT NULL,
  UNIQUE(module, ref_id)
)`,
	},
	// v8: PRD v2 批3（2026-12-08）——小类目体系通用化：
	// ① categories 表统一承载三库小类目（module ∈ topic/story/scene，每库≤10 个，
	//    稳定 ID，PRD §9/§10）；scene_categories 退位为兼容别名（admin 面板继续用旧路由，
	//    读写全部落到 categories(module='scene')，数据一次性迁移且保持 id 不变）；
	// ② scenes/topics/stories 加 category_id（未归类不能上架，PRD §9）；
	// ③ scenes.category 文本列保留（C 端兼容渲染），由服务端在写 category_id 时同步刷新。
	{
		`CREATE TABLE categories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  module TEXT NOT NULL CHECK(module IN ('topic','scene','story')),
  name TEXT NOT NULL,
  emoji TEXT DEFAULT '',
  description TEXT DEFAULT '',
  sort INTEGER DEFAULT 0,
  enabled INTEGER DEFAULT 1,
  created_at TEXT NOT NULL,
  UNIQUE(module, name)
)`,
		`INSERT INTO categories (id, module, name, emoji, description, sort, enabled, created_at)
			SELECT id, 'scene', name, emoji, description, sort, enabled, created_at FROM scene_categories`,
		`ALTER TABLE scenes ADD COLUMN category_id INTEGER NOT NULL DEFAULT 0`,
		`UPDATE scenes SET category_id = COALESCE((SELECT c.id FROM categories c WHERE c.module='scene' AND c.name = scenes.category), 0)`,
		`ALTER TABLE topics ADD COLUMN category_id INTEGER NOT NULL DEFAULT 0`,
		`ALTER TABLE stories ADD COLUMN category_id INTEGER NOT NULL DEFAULT 0`,
	},
	// v9: PRD v2 批4（2026-12-08，配合网站 811 题库导入）——小类目两级化：
	// ① categories.parent_id（0=库级；场景库的六大类是库级，每个大类内部的小类目 parent_id 挂大类，
	//    每个大类 ≤10 个，与网站题库结构一一对应）；
	// ② scenes.sub_category_id（场景题挂小类目；未挂时按大类归档）。
	{
		`ALTER TABLE categories ADD COLUMN parent_id INTEGER NOT NULL DEFAULT 0`,
		`ALTER TABLE scenes ADD COLUMN sub_category_id INTEGER NOT NULL DEFAULT 0`,
	},
	// v10: PRD v2 批5（2026-12-09，§9 草稿流）——三库题目表加 draft_json：
	// 编辑已上架内容时改动先存草稿（正式字段不动，学员看旧版），面板预览确认后发布（draft_json 写回正式字段并清空），
	// 可丢弃；未上架记录不走草稿（直接保存）。
	{
		`ALTER TABLE topics ADD COLUMN draft_json TEXT NOT NULL DEFAULT ''`,
		`ALTER TABLE stories ADD COLUMN draft_json TEXT NOT NULL DEFAULT ''`,
		`ALTER TABLE scenes ADD COLUMN draft_json TEXT NOT NULL DEFAULT ''`,
	},
	// v11: 后台订阅与次数管理（2026-12-10）——quota_ledger 加 bonus 桶：
	// 管理员给用户赠送次数（bucket='bonus', reason='admin_grant', delta>0）落账，
	// 扣次顺序 member → free → bonus（赠送次数永久不过期）；
	// SQLite 无法 ALTER CHECK，按标准流程建新表拷数据换名并重建两个索引。
	{
		`CREATE TABLE quota_ledger_v11 (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id),
  round_id INTEGER,
  bucket TEXT NOT NULL CHECK(bucket IN ('free','member','bonus')),
  delta INTEGER NOT NULL CHECK(delta IN (-1,1) OR (reason='admin_grant' AND delta > 1)),
  reason TEXT NOT NULL,
  free_left INTEGER NOT NULL,
  member_left_today INTEGER NOT NULL,
  local_date TEXT NOT NULL,
  created_at TEXT NOT NULL
)`,
		`INSERT INTO quota_ledger_v11 (id, user_id, round_id, bucket, delta, reason, free_left, member_left_today, local_date, created_at)
			SELECT id, user_id, round_id, bucket, delta, reason, free_left, member_left_today, local_date, created_at FROM quota_ledger`,
		`DROP TABLE quota_ledger`,
		`ALTER TABLE quota_ledger_v11 RENAME TO quota_ledger`,
		// 索引与 v2 降级后的最终态对齐：round_id 可多次 charge（退款后重试），
		// 幂等由 ledger.Charge 的 charges>refunds 分支保证，不能建 UNIQUE。
		`CREATE INDEX ix_ledger_round_reason ON quota_ledger(round_id, bucket, reason)`,
		`CREATE INDEX ix_ledger_user_date ON quota_ledger(user_id, local_date)`,
	},
	// v12 (2026-12-10)：模块新题提醒基准表——记录用户最近一次进入各模块题库的时间。
	// New 判定基准 = coalesce(module_visits.visited_at, users.created_at)：注册后上架的新题才触发，
	// 避免老题库对新用户刷屏。键口径：'topic' / 'story' / 'scene:<大类名>'（与 /v1/home new_modules 同源）。
	{
		`CREATE TABLE module_visits (
			user_id INTEGER NOT NULL REFERENCES users(id),
			module TEXT NOT NULL,
			visited_at TEXT NOT NULL,
			UNIQUE(user_id, module)
		)`,
		`CREATE INDEX ix_module_visits_user ON module_visits(user_id)`,
	},
	// v13 (2026-12-11)：复述总结小类目体系——story 库初始化 5 个类目（团队协作/社区生活/信息判断/动手与学习/日常沟通）；
	// stories.category_id 挂类目（上架必须选，未归类不能上架）；删除题目后无启用题引用的类目自动停用。
	// 名称改名即时生效：题目按 category_id 关联，改 name 不影响题目归属。
	{
		`INSERT OR IGNORE INTO categories (module, name, emoji, description, sort, enabled, created_at) VALUES
			('story','团队协作','','复述素材：团队配合、分工与协作场景',1,1,strftime('%Y-%m-%dT%H:%M:%SZ','now')),
			('story','社区生活','','复述素材：邻里、社区与公共生活',2,1,strftime('%Y-%m-%dT%H:%M:%SZ','now')),
			('story','信息判断','','复述素材：信息真伪、逻辑与判断',3,1,strftime('%Y-%m-%dT%H:%M:%SZ','now')),
			('story','动手与学习','','复述素材：实践、技能与学习过程',4,1,strftime('%Y-%m-%dT%H:%M:%SZ','now')),
			('story','日常沟通','','复述素材：日常对话与沟通场景',5,1,strftime('%Y-%m-%dT%H:%M:%SZ','now'))`,
	},
	// v14 (2026-12-11)：随机话题复用今日推荐页内表单——topics 增 note 列存标签颜色 JSON
	// （与 daily_pool.note 同口径），编辑/预览时可回填彩色标签。
	{
		`ALTER TABLE topics ADD COLUMN note TEXT NOT NULL DEFAULT ''`,
	},
	// v15 (2026-12-11)：求职面试板块复刻「复述总结」页内表单，新增独立小类目库 scene_job。
	// categories.module 原 CHECK 只允许 topic/scene/story，SQLite 不能改 CHECK，
	// 因此重建表（保留 id / 唯一约束 / 原有数据），再插入五个默认小类目。
	// 五个场景板块共用 scenes 表，但小类目按板块独立，改名/删除只影响本板块。
	{
		`CREATE TABLE categories_v15 (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			module TEXT NOT NULL CHECK(module IN ('topic','scene','story','scene_job')),
			name TEXT NOT NULL,
			emoji TEXT DEFAULT '',
			description TEXT DEFAULT '',
			sort INTEGER DEFAULT 0,
			enabled INTEGER DEFAULT 1,
			created_at TEXT NOT NULL,
			parent_id INTEGER NOT NULL DEFAULT 0,
			UNIQUE(module, name)
		)`,
		`INSERT INTO categories_v15 (id, module, name, emoji, description, sort, enabled, created_at, parent_id)
			SELECT id, module, name, COALESCE(emoji,''), COALESCE(description,''), COALESCE(sort,0),
				COALESCE(enabled,1), created_at, COALESCE(parent_id,0) FROM categories`,
		`DROP TABLE categories`,
		`ALTER TABLE categories_v15 RENAME TO categories`,
		`INSERT INTO categories (module, name, emoji, description, sort, enabled, created_at) VALUES
			('scene_job','自我介绍','','面试素材：自我介绍与个人亮点',1,1,strftime('%Y-%m-%dT%H:%M:%SZ','now')),
			('scene_job','经历与项目','','面试素材：过往经历与项目复盘',2,1,strftime('%Y-%m-%dT%H:%M:%SZ','now')),
			('scene_job','专业能力','','面试素材：专业问题与能力展示',3,1,strftime('%Y-%m-%dT%H:%M:%SZ','now')),
			('scene_job','职业规划','','面试素材：职业规划与求职动机',4,1,strftime('%Y-%m-%dT%H:%M:%SZ','now')),
			('scene_job','薪资与反问','','面试素材：薪资沟通与反问环节',5,1,strftime('%Y-%m-%dT%H:%M:%SZ','now'))`,
	},
	// v16 (2026-12-16)：复述总结阅读页倒计时小图标——stories.emoji。
	// 上传时由 API 层随机分配（store.NormalizeStoryEmoji），存量题目在 Open() 里
	// 由 BackfillStoryEmoji 一次性随机补齐；书本 📖 不入池，保留为「无专属图标」兜底。
	// 池与 store.StoryEmojiPool / admin.js STORY_EMOJIS 同序同值。
	{
		`ALTER TABLE stories ADD COLUMN emoji TEXT NOT NULL DEFAULT ''`,
	},
	// v17 (2026-12-17)：六大场景板块小类目彻底独立。
	// 原 scene_job 库被六板块共用，改一处全体受影响。加 board 列标记类目归属板块，
	// 唯一键从 (module,name) 改为 (module,board,name) 允许同名类目分属不同板块。
	// 数据迁移：原类目归到引用它最多的板块（主板块），其余在用板块插同名副本，
	// 并把题目 category_id 改指向本板块副本。幂等可重跑。
	{
		`CREATE TABLE categories_v17 (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  module TEXT NOT NULL CHECK(module IN ('topic','scene','story','scene_job')),
  name TEXT NOT NULL,
  emoji TEXT DEFAULT '',
  description TEXT DEFAULT '',
  sort INTEGER DEFAULT 0,
  enabled INTEGER DEFAULT 1,
  created_at TEXT NOT NULL,
  parent_id INTEGER NOT NULL DEFAULT 0,
  board TEXT NOT NULL DEFAULT '',
  UNIQUE(module, board, name)
)`,
		`INSERT INTO categories_v17 (id, module, name, emoji, description, sort, enabled, created_at, parent_id)
   SELECT id, module, name, emoji, description, sort, enabled, created_at, parent_id FROM categories`,
		`DROP TABLE categories`,
		`ALTER TABLE categories_v17 RENAME TO categories`,
		// 原类目归主板块（引用最多者），无引用归求职面试
		`UPDATE categories SET board = COALESCE((
   SELECT s.category FROM scenes s
   WHERE s.category_id = categories.id AND s.enabled=1 AND s.category<>''
   GROUP BY s.category ORDER BY COUNT(*) DESC, s.category LIMIT 1
 ), '求职面试') WHERE module='scene_job'`,
		// 非主板块但在用该类目的板块：插同名副本
		`INSERT INTO categories (module, name, emoji, description, sort, enabled, created_at, parent_id, board)
   SELECT 'scene_job', c.name, c.emoji, c.description, c.sort, c.enabled, c.created_at, c.parent_id, pair.category
   FROM (
     SELECT s.category AS category, s.category_id AS cat_id
     FROM scenes s JOIN categories c0 ON c0.id=s.category_id
     WHERE c0.module='scene_job' AND s.enabled=1 AND s.category<>'' AND s.category<>c0.board
     GROUP BY s.category, s.category_id
   ) pair
   JOIN categories c ON c.id=pair.cat_id
   WHERE NOT EXISTS (
     SELECT 1 FROM categories x
     WHERE x.module='scene_job' AND x.name=c.name AND x.board=pair.category
   )
   GROUP BY pair.category, c.name`,
		// 题目 category_id 改指向本板块副本
		`UPDATE scenes
   SET category_id = (
     SELECT x.id FROM categories x
     WHERE x.module='scene_job' AND x.board=scenes.category
       AND x.name=(SELECT c.name FROM categories c WHERE c.id=scenes.category_id)
     LIMIT 1
   )
   WHERE enabled=1 AND category<>''
     AND category_id IN (SELECT id FROM categories WHERE module='scene_job')`,
	},
	// v18 (2026-12-18)：自建意见反馈系统（需求三，1:1 复刻微信官方反馈页）+
	// 用户身份体系（需求一：随机昵称补齐走 Go 侧 BackfillNicknames，users 自增
	// 起点抬到 10001 走 Go 侧 BumpUserSeqFloor —— 本迁移只建表）。
	// 反馈单自动快照提交者昵称（用户后改昵不追溯）；图片只存 key，
	// 文件落 dataDir/feedback/，仅 admin 鉴权路由可读（不公开 URL）。
	{
		`CREATE TABLE feedbacks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER REFERENCES users(id),
  nickname TEXT DEFAULT '',        -- 提交时昵称快照
  type TEXT NOT NULL,              -- bug | suggestion | report（功能异常/产品建议/违规举报）
  category TEXT DEFAULT '',        -- 子类（无法打开小程序/欺诈/…），type 对应子页选中项
  content TEXT NOT NULL,           -- 描述 10-200 字
  contact TEXT DEFAULT '',         -- 邮箱/手机号（选填，≤100）
  allow_contact INTEGER DEFAULT 1, -- 允许开发者 48h 内通过客服消息联系我
  images TEXT NOT NULL DEFAULT '[]', -- JSON 数组：图片 key（≤4）
  status TEXT NOT NULL DEFAULT 'open', -- open | processing | resolved
  created_at TEXT NOT NULL
)`,
		`CREATE INDEX ix_feedbacks_user ON feedbacks(user_id)`,
		`CREATE INDEX ix_feedbacks_status ON feedbacks(status)`,
		// 图片上传登记表：先传图后交单两步式，提交时校验 key 存在（防捏造引用）；
		// 文件本体落 dataDir/feedback/，仅 admin 鉴权路由可读
		`CREATE TABLE feedback_images (
  key TEXT PRIMARY KEY,           -- 32位 hex + 扩展名（上传时生成，不可猜测）
  user_id INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL
)`,
	},
	// v19 (2026-12-28)：后台登录改造——admin_users 账号表（单行 admin），密码正本从
	// settings.admin_password_hash 搬入表（username 唯一键，将来多账号只加行+管理页）。
	// 同事务一次性 carry-over（带格式校验：脏值不搬不锁死），此后 settings 旧键不再读写（保留行，回滚安全）。
	// 破窗语义：DELETE FROM admin_users 后重启 → main.go 的 SeedAdminUsers 用 env ADMIN_PASSWORD 重新引导。
	{
		`CREATE TABLE admin_users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE,   -- 登录名，创建后锁定（换名进库 UPDATE）；单账号期固定 admin
  password_hash TEXT NOT NULL,     -- bcrypt，60 字节 $2 开头
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
)`,
		`INSERT INTO admin_users (username, password_hash, created_at, updated_at)
  SELECT 'admin', value, strftime('%Y-%m-%dT%H:%M:%SZ','now'), strftime('%Y-%m-%dT%H:%M:%SZ','now')
  FROM settings
  WHERE key='admin_password_hash' AND value LIKE '$2%' AND length(value)=60`,
	},
}

// Migrate applies pending migrations transactionally, driven by PRAGMA user_version.
func Migrate(db *sql.DB) error {
	var version int
	if err := db.QueryRow(`PRAGMA user_version`).Scan(&version); err != nil {
		return fmt.Errorf("store: read user_version: %w", err)
	}
	if version > len(migrations) {
		return fmt.Errorf("store: database schema v%d is newer than binary v%d", version, len(migrations))
	}
	for v := version; v < len(migrations); v++ {
		if err := applyMigration(db, v+1, migrations[v]); err != nil {
			return err
		}
	}
	return nil
}

func applyMigration(db *sql.DB, version int, stmts []string) error {
	tx, err := db.Begin()
	if err != nil {
		return fmt.Errorf("store: begin migration v%d: %w", version, err)
	}
	defer tx.Rollback()
	// 【轮3迁移 P2】多进程并发冷启动竞态：外层版本判定（Migrate）在事务外读
	// user_version，两进程可同时读到旧版本各自重放。DSN _txlock=immediate 使
	// Begin 即拿写锁串行化——拿锁后在事务内重读：已被并发进程推进则 no-op
	// 返回，不再重放已应用版本（否则 duplicate column / UNIQUE 炸启动）。
	var cur int
	if err := tx.QueryRow(`PRAGMA user_version`).Scan(&cur); err != nil {
		return fmt.Errorf("store: read user_version (in v%d tx): %w", version, err)
	}
	if cur >= version {
		return nil // 并发进程已应用：defer 回滚，no-op
	}
	for i, stmt := range stmts {
		if _, err := tx.Exec(stmt); err != nil {
			return fmt.Errorf("store: migration v%d stmt %d: %w", version, i+1, err)
		}
	}
	if _, err := tx.Exec(fmt.Sprintf(`PRAGMA user_version = %d`, version)); err != nil {
		return fmt.Errorf("store: set user_version v%d: %w", version, err)
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("store: commit migration v%d: %w", version, err)
	}
	return nil
}
