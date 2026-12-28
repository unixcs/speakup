# 后台登录改造：admin_users 账号表（单行 admin）· env 破窗

日期：2026-12-28 · 状态：待审查
决策记录（用户已拍板）：
1. 单账号先入库（`admin_users` 表先只放 admin 一行）
2. env `ADMIN_PASSWORD` 留作破窗（库空时引导+兜底）
3. 用户名锁定（不开放修改界面，真想换进库改一条 SQL）
4. 登录态不动（12h 内存 token、X-Admin-Token、免密模式全保留）

## 核心设计：一次「正本搬家」

```
旧：env ADMIN_PASSWORD ──引导──▶ settings.admin_password_hash ──▶ 登录校验
新：env ADMIN_PASSWORD ──引导(seed)──▶ admin_users 表(admin 行) ──▶ 登录校验（有行只认表）
                                        ↑ 正本                       ↓ 库空时 env 兜底 = 破窗
```

## 改动清单

### 1. 库表（docs/SCHEMA.sql + internal/store/migrate.go）
新增 migration（当前 74 条 +1）：

```sql
CREATE TABLE admin_users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
```

### 2. 正本搬家（一次性，进 migration v19）+ 启动种子（只认 env）

**审查 C1 修正：settings→admin_users 的哈希搬家不能做成每次启动的幂等 seed**（否则破窗 DELETE 行+重启后，seed 又把旧 settings 哈希种回，env 永不接管）。拆两步：

- **migration v19 内一次性搬正本**（同事务 CREATE TABLE + carry-over INSERT，共 2 条）：
  ```sql
  CREATE TABLE admin_users (...);
  INSERT INTO admin_users (username, password_hash, created_at, updated_at)
    SELECT 'admin', value, datetime('now'), datetime('now') FROM settings
    WHERE key='admin_password_hash' AND value LIKE '$2%' AND length(value)=60;
  ```
  carry-over 带格式校验（LIKE '$2%' AND length=60），脏值不搬不锁死；migrate 事务内重读机制保证只跑一次、回滚安全。
- **启动种子钩子只认 env**：`store.SeedAdminUsers(db, envPassword)` 由 main.go 在 store.Open 后、ListenAndServe 前同步调用（勿 goroutine，防「监听已开、表未种」窗口）；表空 && env 非空 → bcrypt 后 INSERT OR IGNORE 种入 admin 行（禁先查后插，防并发冷启动撞 UNIQUE）；已有行 → 不动。
- settings.admin_password_hash 旧键保留不清除（回滚安全），但此后不再读写。

### 3. 认证层（internal/auth/auth.go）
- **审查 C2 修正：「表无行→env」判定沿用启动装载架构，禁止 live 查库**（DB 瞬时错误不得等价于「无行」滑进 env 破窗，fail-open）。对标 adminDBHash：启动时读 admin_users 行装入 atomic.Pointer，改密热更新，破窗 = DELETE 行 + 重启；装载时遇 DB 错误 fail-fast（启动失败），行哈希格式坏 fail-fast。
- `AdminLogin(username, password, ip)`：username TrimSpace 后为空按 "admin" 处理；行哈希存在时 username 不匹配也走一次 dummy-bcrypt 比对（防时序侧信道，为多账号留姿势）
- 密码校验顺序：行哈希（atomic）有值 → 只认表；无值 → env 破窗哈希（现逻辑保留为回退分支）
- `AdminEnabled()` 口径同步改为「行哈希 || env 哈希」
- 防爆破限流保持 **per-IP**（禁止 username 维度，防外部 IP 刷失败锁死真管理员）、仅失败计数；免密模式、12h 内存 token、RevokeAdminTokens 全部保持现状

### 4. API 层（internal/api/api.go）
- `POST /admin/api/login` 请求体 `{username?, password}`：username 缺省 "admin"（老请求体 `{password}` 兼容）
- 登录失败统一报错：`401 bad_credentials "账号或密码错误"`（防用户名枚举）
- **错误码变更范围封口**：`bad_credentials` 只用于 login；`PUT /api/password` 旧密码错保持 `bad_password` 不动（前端 api() 401 分流不特判这两个 code，已核不受影响；API.md 分别写清）
- `PUT /api/password`（改密码）：验旧密码逻辑不变；新密码改写 `admin_users`（无行则建行）+ 热更新行哈希（atomic），弃写 settings 键；破窗语义变为「DELETE admin_users 行 + 重启 → env 引导」；同步更新 main.go/api.go 两处写死旧破窗流程的注释
- `GET /api/login-mode` 不动

### 5. 前端（server/web/admin/admin.js）
- 登录页：密码框上方加「账号」输入框，预填 admin；localStorage 记住上次登录成功的用户名
- 提交 body 带 username；免密模式探测逻辑不变（隐藏两格）
- 三处文案一起改：登录页 sub 文案、密码框 placeholder（去 ADMIN_PASSWORD 字样）、side-foot 脚注
- 「账号与安全」页：只保留改密码表单，文案注明「用户名创建后锁定，如需更换需进库修改」

### 6. 文档（docs/API.md + docs/SCHEMA.sql）
- login 请求体、错误码口径（login=bad_credentials，改密=bad_password 不变）、破窗运维手册
- SCHEMA.sql 按现有「v1 原文 + 逐版本注释追加」模式补 admin_users 段
- 破窗/运维手册（含审查补充）：
  - 密码忘了：`DELETE FROM admin_users;` → 重启 → env 种子重新引导
  - 用户名真想换：`UPDATE admin_users SET username='...';`（改后老请求体 `{password}` 缺省 admin 会登不进，需表单显式填新名）
  - 行存在后改 env 密码不生效（env 只是破窗引导，不是正本）
  - **回滚警示**：改密弃写 settings 后，回滚旧二进制会使改密前旧密码（settings 键值）重新生效——若改密系泄露处置，回滚后立即再次改密

### 7. 测试
- 单测：auth 包现有两条 admin 用例（auth_test.go）按 AdminLogin 新签名改写，补表优先/env 回退/免密/限流/username 缺省用例；api 包补改密迁移、统一报错用例
- `go test ./...` 全绿 + `MOCK_AI=1 bash scripts/smoke.sh` 全绿
- 墨菲验收：fengwin `node tools/mp-murphy.js` 27 条（改的是 server 端 admin 链路，murphy 作全量回归）
- 已核不受影响面：smoke.sh / dev_smoke.sh / seed_from_longge.py 均只发 `{password}`，username 缺省兼容覆盖；ui_gate.py 只管 demo 站，admin.js 无闸可依（人工走查）

## 兼容性与风险

- 旧 token：内存态，重启自然失效，重登一次，零迁移成本
- 老请求体：只传 `{password}` 也能登（username 缺省 admin）
- 破窗操作变化：从「删 settings 键」变「DELETE FROM admin_users」——文档写明
- env 密码仍是破窗时的有效凭证，强度不能弱

## 明确不做

多账号管理页、角色权限、审计日志、改用户名界面、token 持久化、2FA。
