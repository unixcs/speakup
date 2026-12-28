-- 口语表达训练 · SQLite Schema v1.1（修订自对抗审查）
-- 约定：所有 timestamptz 列存 UTC，格式固定 "2006-01-02T15:04:05Z"（Go 侧统一生成，禁止本地偏移）。
-- 本地日（Asia/Shanghai，用于会员日切/打卡）一律用 local_date 列，不从 created_at 反推。
-- 迁移由 PRAGMA user_version 驱动（internal/store/migrate.go），本文件为 v1 原文。
--
-- 2026-12-07 龙哥拍板补充（复刻 PDF 对齐，无表结构变更）：
-- · 「已练」= 完成打卡：题库已练集合改由 checkins ⨝ rounds(module,ref_id) 查询（GET /v1/growth/checkins?module=）
-- · 自选材料（复述自己的材料）：module='story' + ref_id<=0，材料全文仅存 topic_snapshot（标题/段落/引导问题），
--   不入 stories 表、不入公共题库；topic_snapshot 里加 custom=1 标记以便后台区分。
-- · 试听页退役：录音停止后录音页直接 finish→review（状态机不变）。

PRAGMA journal_mode=WAL;
PRAGMA foreign_keys=ON;

CREATE TABLE users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  openid TEXT UNIQUE,              -- 小程序 openid（演示用户为 null）
  device_id TEXT UNIQUE,           -- H5 演示站设备标识
  is_demo INTEGER DEFAULT 0,       -- 演示用户不计入后台统计
  nickname TEXT DEFAULT '',
  member_until TEXT DEFAULT '',    -- 会员到期本地日 YYYY-MM-DD（含当天）；空=非会员。is_member 为计算字段
  free_used INTEGER DEFAULT 0,     -- [缓存] 免费额度已用（总额1）；真相在 quota_ledger
  member_day TEXT DEFAULT '',      -- [缓存] member_used_today 所属本地日
  member_used_today INTEGER DEFAULT 0, -- [缓存] 会员今日已用；日切为读时惰性重置
  plan_start_date TEXT DEFAULT '', -- 21天计划起始本地日（空=未开始）
  created_at TEXT NOT NULL
);

CREATE TABLE sessions (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  expires_at TEXT NOT NULL
);
CREATE INDEX ix_sessions_user ON sessions(user_id);
CREATE INDEX ix_sessions_exp ON sessions(expires_at);

CREATE TABLE topics (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  tags TEXT DEFAULT '',
  hint TEXT DEFAULT '',
  ref_answer TEXT DEFAULT '',
  enabled INTEGER DEFAULT 1,
  sort INTEGER DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE stories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  level TEXT DEFAULT '入门',
  read_seconds INTEGER DEFAULT 120,
  content TEXT NOT NULL,           -- JSON 数组：段落
  questions TEXT DEFAULT '[]',
  ref_answer TEXT DEFAULT '',
  enabled INTEGER DEFAULT 1,
  sort INTEGER DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE scenes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  opener TEXT DEFAULT '',
  category TEXT DEFAULT '',       -- 所属大类（scene_categories.name）
  tips TEXT DEFAULT '[]',          -- JSON 数组
  ref_answer TEXT DEFAULT '',      -- 示范回答（迁移补列；建轮次时写入 topic_snapshot，报告页「参考答案」用）
  enabled INTEGER DEFAULT 1,
  sort INTEGER DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE scene_categories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  emoji TEXT DEFAULT '',
  description TEXT DEFAULT '',     -- 宫格卡痛点文案（图二规则）
  enabled INTEGER DEFAULT 1,
  sort INTEGER DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE templates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  formula TEXT NOT NULL,
  steps TEXT NOT NULL,             -- JSON [{no,title,body,demo}]
  enabled INTEGER DEFAULT 1,
  created_at TEXT NOT NULL
);

-- 练习轮次。状态机：recording→recorded→reviewing→reviewed|failed；旁路 void。
-- recorded 允许重录覆盖（重新 finish）；failed 允许重试 review（attempt_count<3）。
CREATE TABLE rounds (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id),
  round_no INTEGER NOT NULL,       -- 用户内递增序号（报告页「第N轮」）
  module TEXT NOT NULL,            -- topic|story|structure|scene
  ref_id INTEGER NOT NULL,
  topic_snapshot TEXT NOT NULL,    -- JSON 快照 {module,title,body,tags,ref_answer,questions...}，报告页只读快照
  status TEXT NOT NULL DEFAULT 'recording'
                                   CHECK(status IN ('recording','recorded','reviewing','reviewed','failed','void')),
  duration_sec INTEGER DEFAULT 0,  -- 服务端实测（各段 mp3 解析之和），覆盖客户端自报值
  audio_files TEXT DEFAULT '',     -- JSON 数组：相对文件名（固定 .mp3，服务端命名）
  transcript TEXT DEFAULT '',      -- 各段 final 合并；入库前截断至 8000 字
  invalid INTEGER DEFAULT 0,       -- 1=时长/转写校验未过（保留痕迹，可重录覆盖）
  error_code TEXT DEFAULT '',
  attempt_count INTEGER DEFAULT 0, -- review 尝试次数（上限3）
  refunded_at TEXT DEFAULT '',     -- 已归还时间（空=未归还）
  admin_flag TEXT NOT NULL DEFAULT '', -- 后台抽检标注：''未标 / ok 合格 / bad 离谱（仅巡检用）
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(user_id, round_no)
);
-- 每人最多一个"进行中"轮次（reviewing 不可被新轮次挤掉；abandon 只允许 recording/recorded）
CREATE UNIQUE INDEX idx_rounds_user_active ON rounds(user_id) WHERE status IN ('recording','recorded');
CREATE INDEX ix_rounds_user_created ON rounds(user_id, created_at);
CREATE INDEX ix_rounds_status_upd ON rounds(status, updated_at);

CREATE TABLE reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  round_id INTEGER NOT NULL UNIQUE REFERENCES rounds(id),
  total INTEGER NOT NULL CHECK(total BETWEEN 0 AND 100),
  badge TEXT NOT NULL,
  dims TEXT NOT NULL,              -- JSON [{key,label,score}]（服务端归一化+钳制后）
  degraded INTEGER DEFAULT 0,      -- 1=LLM 输出不完整已降级补齐
  praise TEXT NOT NULL,
  improvement TEXT NOT NULL,
  quote TEXT DEFAULT '',
  next_tip TEXT DEFAULT '',
  ref_answer TEXT DEFAULT '',      -- review 完成时从 topic_snapshot 快照写入
  ref_note TEXT DEFAULT '',
  prompt_version TEXT DEFAULT '',
  latency_ms INTEGER DEFAULT 0,
  model TEXT DEFAULT '',
  created_at TEXT NOT NULL
);

-- 配额账本（唯一真相；users.free_used/member_used_today 为可重建缓存）
CREATE TABLE quota_ledger (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id),
  round_id INTEGER,
  bucket TEXT NOT NULL CHECK(bucket IN ('free','member')),
  delta INTEGER NOT NULL CHECK(delta IN (-1,1)),
  reason TEXT NOT NULL,            -- charge|refund
  free_left INTEGER NOT NULL,      -- 操作后快照
  member_left_today INTEGER NOT NULL,
  local_date TEXT NOT NULL,        -- Asia/Shanghai YYYY-MM-DD
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX ux_ledger_round_reason ON quota_ledger(round_id, bucket, reason) WHERE round_id IS NOT NULL;
CREATE INDEX ix_ledger_user_date ON quota_ledger(user_id, local_date);

CREATE TABLE checkins (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id),
  date TEXT NOT NULL,              -- 本地日 YYYY-MM-DD
  round_id INTEGER,
  created_at TEXT NOT NULL,
  UNIQUE(user_id, date)
);
CREATE INDEX ix_checkins_date ON checkins(date);

CREATE TABLE codes (
  code TEXT PRIMARY KEY,
  days INTEGER NOT NULL,
  batch_id TEXT DEFAULT '',
  expires_at TEXT DEFAULT '',      -- 本地日；空=不过期
  status TEXT DEFAULT 'unused' CHECK(status IN ('unused','used','void')),
  used_by INTEGER,
  used_at TEXT DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX ix_codes_status ON codes(status);

CREATE TABLE subscriptions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id),
  template_id TEXT NOT NULL,       -- 订阅消息模板 id
  accepted INTEGER NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- v2（server/internal/store/migrate.go）：取消 quota_ledger 的 (round_id,bucket,reason) 唯一索引，
-- 改为普通索引 —— 退款后重试必须能再次 charge，账本允许 charge/refund/charge 三条记录，
-- 幂等由 internal/ledger 在事务内保证。

-- v6（2026-12-08 夜间批次D，migrate.go）：门禁三键预置（写入 settings 表，INSERT OR IGNORE 不覆盖已有值）：
--   gate_enabled     门禁总开关（false=全员放行，默认）
--   review_mode      快速过审开关（true=门禁对全员放行；提审前开、过审后关，无需发版）
--   free_trial_total 免费试用点评次数（默认 1 兼容现状；0=不赠送；上限 99，internal/settings.FreeTrialMax）
-- 运行时：internal/settings 进程内 snapshot 缓存，Set 写库即刷，客户端经 GET /v1/gate 感知。
-- 账本 quota_ledger 仍是配额唯一真相；users.free_used 只是缓存列（/admin/api/reconcile 比对双方
-- SUM(delta)，均不依赖 free_trial_total——钳制只发生在 Charge/Refund/Quota 内，故 reconcile 无需改动）。

-- v4（商家后台 P0 四件套）：每日精选排期表 —— 今日推荐的第 9 独立模块，
-- 每天最多一条（pick_date UNIQUE），可指定话题/场景/故事；未配置日 C 端回落随机话题。
CREATE TABLE daily_picks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  pick_date TEXT NOT NULL UNIQUE,  -- 本地日 YYYY-MM-DD
  module TEXT NOT NULL CHECK(module IN ('topic','scene','story')),
  ref_id INTEGER NOT NULL,         -- 对应表主键（需 enabled=1，C 端读取时校验）
  note TEXT DEFAULT '',            -- 运营备注（不下发 C 端）
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- v18（2026-12-18 需求一/三，migrate.go）：自建意见反馈 + 用户身份体系。
-- 反馈单自动快照提交者（user_id + nickname 快照，用户后改昵不追溯）；三类 type：
--   bug=功能异常（8 子类）/ suggestion=产品建议（无子类）/ report=违规举报（11 子类）
-- 图片只存 key（32hex+扩展名），文件落 dataDir/feedback/，仅 /admin/api/feedback-image/{key}
-- （withAdmin）可读，不公开 URL；上传先登记 feedback_images（提交时校验 key 存在防捏造）。
-- 状态流转 open → processing → resolved（后台任意互转）。
-- 需求一配套（Go 侧幂等，非迁移）：users 自增起点抬到 10000（新用户 10001 起 5 位 ID，
-- 存量保留原 ID）；存量空昵称一次性随机补齐（形容词+的+动物，store/nickname.go）。
CREATE TABLE feedbacks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER REFERENCES users(id),
  nickname TEXT DEFAULT '',        -- 提交时昵称快照
  type TEXT NOT NULL,              -- bug | suggestion | report
  category TEXT DEFAULT '',        -- 子类（服务端白名单）
  content TEXT NOT NULL,           -- 描述 10-200 字
  contact TEXT DEFAULT '',         -- 邮箱/手机号（选填，≤100）
  allow_contact INTEGER DEFAULT 1, -- 允许 48h 内客服联系
  images TEXT NOT NULL DEFAULT '[]', -- JSON 数组：图片 key（≤4）
  status TEXT NOT NULL DEFAULT 'open', -- open | processing | resolved
  created_at TEXT NOT NULL
);
CREATE INDEX ix_feedbacks_user ON feedbacks(user_id);
CREATE INDEX ix_feedbacks_status ON feedbacks(status);
CREATE TABLE feedback_images (
  key TEXT PRIMARY KEY,
  user_id INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL
);

-- v19（2026-12-28，migrate.go）：后台登录改造——admin_users 账号表（单行 admin），
-- 密码正本从 settings.admin_password_hash 搬入表（同事务一次性 carry-over，带格式校验
-- value LIKE '$2%' AND length=60，脏值不搬不锁死）。此后 settings 旧键不再读写（保留行，回滚安全）。
-- 登录校验：行凭证优先（auth 启动装载 atomic，改密热更新）；无行回退 env ADMIN_PASSWORD（破窗）。
-- 账号固定 admin 且锁定（换名进库 UPDATE）；限流保持 per-IP（5 次/15 分钟）禁 username 维度。
-- 破窗：DELETE FROM admin_users 后重启 → main.go SeedAdminUsers 用 env 重新引导。
CREATE TABLE admin_users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE,   -- 登录名，创建后锁定；单账号期固定 admin
  password_hash TEXT NOT NULL,     -- bcrypt，60 字节 $2 开头
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
