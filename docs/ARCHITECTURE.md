# 架构与实施说明（ARCHITECTURE v1）

## 总览

```
miniprogram/  原生小程序（原生 RecorderManager 分段录音；转写与点评都在服务端；试听用本地文件，提交时上传音频）
server/web/demo/  H5 演示站（vanilla JS，零构建；读 /v1 内容接口 + 本地 mock 兜底；go:embed 托管）
web-admin/    商家后台（vanilla JS SPA；由 Go 进程 embed 托管）
server/       Go 单二进制：API + 静态托管 + LLM 调用 + SQLite(modernc.org/sqlite, 纯 Go 无 CGO)
```

## 后端分层（server/）

```
cmd/speakup/main.go        装配：config→db→router→静态→启动
internal/config            env 配置（AI_BASE_URL/AI_API_KEY/AI_MODEL/ADMIN_PASSWORD/DATA_DIR/PORT/ALLOW_DEV_LOGIN/WX_APPID/WX_SECRET/MOCK_AI）
internal/store             SQLite 打开（DSN 带 _pragma=busy_timeout(5000)&_txlock=immediate）/foreign_keys=ON/PRAGMA user_version 有序迁移（事务包裹）
internal/auth              学员 session（wx-login 严格模式：未配置 WX_APPID 则 503，绝不 mock code2session）、admin bcrypt + token
internal/api               handlers：content / practice(含 finish 多段 mp3 时长解析) / quota / growth / member / healthz；moderation.go 自选材料六类违规审核（批次G 2026-12-08：本地关键词+正则词表，建轮前拦截 422 material_violation，details 带类别/原文片段/修改建议，不虚构引文）
internal/review            LLM client(45s 总预算 context+client 双超时) + 防注入 prompt + JSON 容错 + normalize 钳制 + 异步 goroutine + 失败幂等归还
internal/ledger            配额账本（唯一真相）：事务内「UPDATE 状态先行 → 扣减 → ledger 写入（UNIQUE(round_id,bucket,reason) 幂等）」；会员日切读时惰性重置；Charge/Refund/Quota 的 freeTrialTotal 由调用方注入（internal/settings.FreeTrialTotal()，兜底 DefaultFreeTotal=1）——ledger 不 import settings
internal/settings          门禁三键进程内缓存（2026-12-08 批次D）：gate_enabled / review_mode / free_trial_total；Load 启动加载、Set 写库即刷、Invalidate 复位默认；getter 无参读快照；FreeTrialMax=99 钳制
internal/api/gate.go       GET /v1/gate（客户端启动拉取）+ withGate 中间件（内容接口 403 gate_locked 题干不下发，防抓包抄题；review_mode 开=全员放行；试用求和 fail-closed）+ GET/PUT /admin/api/settings（后台「审核与门禁」面板同源）
internal/janitor           60s 周期扫 reviewing 超 180s → failed + 幂等归还；启动清理复用同一函数；顺带清理 failed/void 超 24h 的音频文件
internal/httpx             writeJSON/errorf/MaxBytes/令牌桶限流（review 接口重点保护）
web/demo · web/admin       go:embed 静态资源（必须在 server/ 内部，embed 不允许 ..）；admin.css shadcn 式 token 精修（批次G 2026-12-08：手写 CSS 零依赖，:root token 层 + 兼容别名，修复 --text/--text-sub/--surface-2 悬空引用与 card-head 窄屏换行；手机 390×844 与桌面 1440×900 浏览器走查通过）
```

工程纪律（隔夜无人值守）：
- `go mod download` 先于构建；`DATA_DIR` 绝对路径；`.gitignore` 排除 `data/ *.db*`；无 AI key 时必须 `MOCK_AI=1` 跑冒烟，绝不静默降级。

## 小程序端约定（miniprogram/）

> 2026-12-07 整节重写：原文还停留在「同声传译插件 + 4 tab + 海报页」，与现状不符。

- **结构**：`app.json` 3 个 tab（首页 / 成长 / 我的）+ 14 个页面（2026-12-07 拍板试听页 listen 退役、story-prep 并入 story-detail 倒计时）；无插件（`lazyCodeLoading: requiredComponents`）。首页、场景题库、话题页是 ChatGPT demo 的 1:1 复刻（2026-12-07 拍板），这几页的文案与顺序不可动；故事题库页文案按 PDF v64 二次对齐（「提炼要点，理清脉络」）。
- **接入前置（人工，一次性）**：
  1. 小程序管理后台 → 《用户隐私保护指引》声明「麦克风」用途。不声明的后果：`wx.authorize({scope:'scope.record'})` 直接返回 errno 112 `api scope is not declared in the privacy agreement`，**真机录不了音**（开发者工具模拟器里同样会被拦，所以「模拟器里点麦克风没反应」多半是这个原因，不是代码问题）。见《微信后台隐私指引声明麦克风-开通教程-2026-12-05.md》。
  2. request 合法域名（HTTPS）：生产 `https://speakup-api.oiob.cn`。`utils/api.js` 的 `BASE_URL` 只有「开发版 + devtools 平台」才连联调后端，其它一切形态走线上域名——审核员跑的就是开发版，不能只按 `envVersion` 分支。
- **隐私授权弹层**：`app.js` 用 `wx.onNeedPrivacyAuthorization` 接住平台的隐私授权请求，转给当前页面的 `handlePrivacyNeed(resolve)`（目前只有录音页会触发隐私接口）。弹层里的「同意并继续」必须是 `open-type="agreePrivacyAuthorization"` 的 button，并在 `bindagreeprivacyauthorization` 回调里 `resolve({ event: 'agree' })`（官方流程）；「不同意」`resolve({ event: 'disagree' })`；另有「查看《用户隐私保护指引》」`wx.openPrivacyContract`。`buttonId` 传假值的旧写法已废弃。
- **录音（核心，勿改）**：只用原生 `wx.getRecorderManager()`（全局单例）。`utils/recorder.js` 是全系统唯一的录音实现。
  - **回调用注册方法**：`manager.onStop(cb)` / `manager.onError(cb)`（官方写法，回调进内部回调表）。旧代码沿自插件时代的属性赋值 `manager.onStop = fn` 会把注册方法覆盖成普通函数，原生侧永远不会调它——`bindHandler()` 对两种实现都兼容，别再改回赋值。
  - 分段：`start({ duration: 60000, format: 'mp3', sampleRate: 16000, numberOfChannels: 1, encodeBitRate: 48000 })`，单段到点自动 `onStop` → 立刻 `fs.saveFile` 持久化（temp 会被系统清；失败退回 temp 路径当次仍可上传）→ 自动 start 下一段，最多 3 段（3 分钟）。
  - `onStop` 用 `segStopped` 布尔位防 iOS 双触发写成两段；`onError` 走「保住已录的段 + 允许续段」，连续两次报错才收尾；权限 / 隐私类报错（`privacy|not declared|auth|deny|permission`）直接收尾不续录。
  - `cancel()` / `stop()` 等不到原生 `onStop` 时 1.5s 兜底放行；之后迟到的 `onStop` 会被当成旧录音的回调吞掉（`orphanUntil` 窗口），不会算进用户紧接着重开的新录音。
  - `finish()` 等 `saveFile` 落盘（最多 2s）再交结果，避免提交方拿到一个已被搬走的 temp 路径。
  - 最短可提交时长 30s：`config.MIN_DURATION_SEC` 必须与服务端 `minDurationSec`（`server/internal/api/practice.go`）一致。
  - 转写不在端上做：`finish` 允许空 `transcript`，review 时服务端 ASR 自动转写（`internal/asr`）。
  - **真音量条不可行记档（2026-12-08）**：`RecorderManager.onFrameRecorded` 只在 `format: mp3|pcm` 时出帧，mp3 给的是压缩帧（无响度信息），要真 RMS 只能换 pcm——但换 pcm 会让上传变成 WAV（16k×16bit≈256kbps），服务端 `mp3.Seconds` 解析失败退 `Estimate48kbps` 兜底会把时长低估约 5 倍（30 秒判成 6 秒 → `too_short` 拒收），牵动计费口径。结论：录音格式保持 mp3 不动，录音波形用「帧到达驱动」的诚实动画（有数据流才动，不是无限循环的假波形）；要真音量条须服务端 mp3 包先支持 WAV 时长解析，两端一起动。
  - **自动开录（2026-12-07 拍板）**：录音页就绪后约 1.5 秒自动 `start`；前置失败（权限/隐私拒绝）则停在手动态，用户点麦克风重试。prep 页进入时即预请求麦克风权限，让自动开录一次到位。
- **回听**：`InnerAudioContext` 连播本地分段文件（`utils/audio.js`，`obeyMuteSwitch: false`）。独立试听页已于 2026-12-07 拍板退役；回听并入**报告页**（本地分段直连，无网络播放）。
- **练习流程与轮次纪律**（record → report-load → report；试听页 listen 已退役，提交动作移入录音页）：
  - 录音页进页即 `POST /v1/practice/rounds` 建轮次；**拿到轮次必须校验 `module/ref_id` 属于本题**，不是本题的一律 abandon 后重建（服务端对「已有活跃轮次」是原样返回的）。没有轮次不开录（`withRound()`）——没有轮次的录音交不了。
  - 提交在录音页内完成：停止成功 → 校验时长/音频 → `finish → review` → `redirectTo report-load`。失败时先 `GET /v1/practice/rounds/:id` 探测真实状态再决定：`reviewing/reviewed` 去轮询、`failed/recorded` 直接重评、`void/404` 换新轮次重放一次。
  - **离开语义**：录音页开了 `wx.enableAlertBeforeUnload`（有东西可丢时）。用户离开后：录音页 `onUnload` abandon 本轮；之后的回调一律不再重放 / 重评 / 跳页（`_unloaded` 守卫），只有 review 已经发出去并确认扣了次数时，留一个 `su_pending_round` 指针。
  - 页面跳转统一走 `utils/nav.js`：`push`（同 url 400ms 去重 + 栈满 10 层自动改 `redirectTo`）、`redirect`（失败退 `reLaunch`）、`back`（栈深 1 时回首页 tab）。
- **网络层**（`utils/api.js`）：token 存 storage；401 自动重登一次后重放；GET 一律 silent（页面有自己的失败态）；同 GET 在途合并 + 短缓存（内容 10 分钟 / 用户数据 15 秒），写操作成功后按前缀失效——**失效会同时丢弃在途请求并让「失效前发出的请求」不回写缓存**（代次 `gen`）。错误文案**本地映射优先**，服务端原文只在没登记过的错误码上兜底。
- **样式**：token 在 `app.wxss`（UIv2 拍板：主色翡翠绿 `#397D64` / 深绿 `#2C6350` / 页面底 `#F2F6F3` / 主文字 `#172E25` / 副文字 `#52655B`）。琥珀语境的文字用 `--orange-deep: #7A4E0B`（= 演示站 `--accent-text`，浅底 6.3:1）。浅底上的正文一律 ≥ 4.5:1，别用透明度调淡文字。
- **合规文案**：小程序内只出现「激活码 / 解锁 / 权益」，不出现价格、套餐金额、下单、店铺、支付、VIP（上线手册 §7.3）。面向用户的文案不说「服务端 / 账本 / 轮次」这类开发口吻。

## 测试策略

- Go 单测：ledger（并发扣减/归还幂等/会员日切）、review 解析容错、round 状态机、auth。
- httptest 冒烟脚本 `scripts/smoke.sh`（`MOCK_AI=1`，42 项）：dev-login → 建 round → finish(无音频) 422 → finish(20s 短音频) 422 too_short → finish 时长虚报 422 duration_mismatch → finish(≥30s 多段) recorded → review → review 立即重放断言 **409 且 quota 只少 1** → report → quota 扣 1 → 0 额度新用户 review 断言 402 → ledger 重放 refund ×3 断言余额只 +1 → 孤儿 reviewing janitor 清理 → checkin 幂等。
- 小程序验收（需要开发者工具自动化端口 `cli.bat auto --project miniprogram --auto-port 9421`）：
  - `node tools/walk-pages.js`：14 个页面逐个打开，检查落点与 `console.error`。
  - `node tools/mp-murphy.js`：墨菲验收套件（27 条）。在逻辑层给 `wx.request` 打补丁做故障注入（fail / timeout / 任意状态码 / delay / 一次性规则 / 按 method 匹配），探针记账 toast / modal / 跳转失败 / 离开确认。M20 起用**假录音器**（注册式回调的 `wx.getRecorderManager` 桩）驱动录音状态机与提交链路——模拟器的麦克风被平台隐私声明拦着，录不了真音频；涉及 review 的请求全部走桩，不真扣额度、不调真实 LLM。
- 墨菲用例（对抗审查清单）：双击提交、LLM 返回围栏 JSON、LLM 超时、重启孤儿 reviewing、音频伪路径、admin 未授权访问、SQL 注入参数、超长转写（截断 8000 字）。

## 配置（env）

| 变量 | 默认 | 说明 |
|---|---|---|
| PORT | 8060 | 监听端口 |
| DATA_DIR | ./data | SQLite + 音频 |
| ADMIN_PASSWORD | 必填 | 后台密码 |
| AI_BASE_URL / AI_API_KEY / AI_MODEL | — | OpenAI 兼容网关 |
| ALLOW_DEV_LOGIN | 0 | H5 演示登录开关 |
| WX_APPID / WX_SECRET | — | 小程序 code2session |
| MOCK_AI | 0 | 1=固定返回假点评（冒烟/演示用）；生产保持 0 并注入真 key |
