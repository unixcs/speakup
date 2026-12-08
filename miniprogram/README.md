# 九言表达训练 · 微信小程序（原生）

只做三件事：开口练 → AI 点评 → 反复改进。本目录是**可直接用微信开发者工具打开**的原生小程序源码（`miniprogramRoot` 就是本目录）。

需求与接口口径以仓库文档为准：`../docs/PRD.md`、`../docs/API.md`、`../docs/SCHEMA.sql`、`../docs/ARCHITECTURE.md`（「小程序端约定」一节是这里的施工规范）。提审合规看仓库根目录的《小程序注册备案与上线操作手册》。

## 1. 跑起来

1. 起后端：仓库根目录 `MOCK_AI=1 go run ./server`（本地默认 `127.0.0.1:8060`）。
2. 接口地址在 `utils/api.js` 顶部：只有「开发版 + 开发者工具」才连联调后端，其它一切形态（预览 / 体验版 / 审核 / 正式版）一律走线上域名 `https://speakup-api.oiob.cn`。**不能只按 `envVersion === 'develop'` 分支到本地**——审核员跑的就是开发版。
3. 微信开发者工具 → 导入项目 → 选择本目录。

- `project.config.json` 的 `appid` 是九言主体 `wx7779ce23997ca7dc`，`libVersion` 固定 `3.0.0`。
- 开发者工具里 `urlCheck` 已关闭，模拟器可直接连联调后端；真机必须 HTTPS + 后台「服务器域名」配置。
- 后端没配 `WX_APPID` 时 `wx-login` 返回 503，客户端才降级 `dev-login`（需要服务端 `ALLOW_DEV_LOGIN=1`）；其它登录失败不降级。
- **模拟器里点麦克风没反应，先查《用户隐私保护指引》有没有声明麦克风**：没声明时 `wx.authorize` 直接回 errno 112，开发者工具和真机都录不了。自动化验收因此用假录音器（见 `../tools/mp-murphy.js`）。

## 2. 目录

```
app.js / app.json / app.wxss / sitemap.json / project.config.json
assets/tabbar/        三个 tab 的图标（普通态 / 选中态）
utils/
  api.js        request 封装（token、401 重登一次、GET 在途合并 + 短缓存、multipart 上传、错误文案本地映射）
  recorder.js   唯一的录音实现（原生 RecorderManager，60s × 3 段；识别在服务端 ASR）
  session.js    页面间上下文（练习 / 轮次 / 草稿 / 报告 / 打卡 / 进行中点评指针）
  ref.js        素材归一化 + 按模块取题（带缓存）
  audio.js      试听连播（多段 mp3）
  nav.js        跳转兜底（push 去重 + 栈满降级、redirect、back）
  copy.js       模块元信息与文案
  format.js     时间 / 月份 / 评分格式化
  icons.js      首页线性图标（内联 SVG data URL）
  config.js     需要人工填写的常量（订阅模板 id、提醒开关、模型名称与备案号、会员时长）
pages/
  home/ growth/ me/                       三个 tab
  topic-detail/ prep/                      随机话题（抽题 → 60 秒准备，今日推荐仍 30 秒）
  stories/ story-detail/                  故事复述（阅读 60s 倒计时 → 直进录音）
  scenes/                                  场景题库（按大类）
  record/ report-load/ report/             录音（10s 门槛 / 3min 自动停等手动提交，无试听页）→ 点评加载 → 报告
                                           （打卡内联在报告页；独立打卡完成页 checkin/ 与 favorites/ 已按 PRD v2 删除）
  member/                                  会员权益 + 输入激活码（me 页入口已删，仅录音页额度用尽弹窗可达）
```

2026-12-08 PRD v2 批1：首页左复述右随机（旧口径作废）、题库页筛选/搜索/左对齐、录音 10s 门槛+退出弹窗、
报告页两按钮+退出弹窗、成长删趋势、me 删激活/收藏/历史/联系/次数规则入口。

2026-12-08 PRD v2 批2：打卡才正式保存（rounds.committed：成长统计/历史/已练只认打卡轮次，
未打卡报告 janitor 48h 清理）；今日推荐 per-user（user_daily 当日保持、下架重抽、换一题走 daily_pool
专属题池不紧邻重复）；rounds.source 来源路由；stories 页已练接入打卡接口。

2026-12-08 PRD v2 批3：小类目体系（categories 通用表，三库每库≤10 个稳定 ID；scenes/topics/stories
挂 category_id，未归类不能上架，删含题类目先迁移，空类目前台隐藏；scene_categories 退位为兼容别名；
C 端 /v1/categories + stories 页小类目胶囊；admin 面板新增「小类目」页 + 话题/故事表单小类目 ID 字段）。

2026-12-08 PRD v2 批4：题库换血（网站题库 811 题全量导入：自由论述 100 → 话题库「自由论述」类目、
今日推荐 11 → 话题库「今日推荐」类目 + daily_pool 专属题池、复述 100 → 故事库 5 类目、场景 600 →
场景库 6 大类 + 各自小类目；tools/import_bank.py --wipe 幂等重导，旧题 --deactivate-legacy 下架不删）。
迁移 v9：categories.parent_id 两级化（库级/二级，三级拒绝）+ scenes.sub_category_id；大类下已划分
小类目则场景必挂（subcategory_required），跨库/三级 parent 拒绝（bad_parent/bad_subcategory），
删挂题子类目先迁移（category_in_use 扩到 sub_category_id）。「今日推荐」题库从随机抽题/话题列表
排除（九库互不串题）；题池空回落随机话题。修死锁：pickFromDailyPool 游标未关就嵌套查库（单连接
池自锁，批2 埋雷，真实题池才暴露），先读候选再逐个 pickView/upsert。C 端 scenes 页大类+小类目
两级盟片；admin 面板新增「推荐题池」页 + 类目层级列 + 场景表单小类目 ID 字段。smoke 82 例全绿。

2026-12-09 PRD v2 批5：admin 增强（§9 剩余项 MVP）。迁移 v10：三库 topics/stories/scenes 加
draft_json 草稿列。草稿流：编辑已上架内容先落草稿（学员端仍看旧版），面板草稿弹窗预览 →
发布（publish_draft 写回正式列并清空）或丢弃（discard_draft）；运营开关 enabled/sort 直接生效
不走草稿；未上架记录直接保存。标签限 5（topics.tags 超限 400 too_many_tags，草稿同样校验）。
题目复制：POST /admin/api/{topics|stories|scenes}/{id}/copy，副本下架态 + 标题「（副本）」后缀。
面板：行内「复制/草稿」按钮 + 草稿弹窗（预览/发布/丢弃）+ 编辑已上架题存草稿提示 + 上架前
确认弹窗 + 标签 ≤5 hint。修排期断裂：daily_picks（每日精选）在批2 重构后从未被 C 端消费，
接入 dailyContent 优先级链（用户已定题 > 当日排期 > 题池 > 年日轮换随机）。修 smoke 31 处
假绿（ck 四参数把断言表达式当第 4 参数忽略，永远 PASS），清后真 fail 逐个修：copy 漏 created_at
（三表 NOT NULL 无默认，500）、排期未接链、用例口径（软下架行还在 copy 应 201、排期覆盖用
确定性断言替代年日轮换撞题的 != 断言、pick 排期新用户独立 token 避免污染 user-search）。
dev_smoke 加端口预检 fail-fast（残留进程占 8177 时静默打脏库假绿）。smoke 98 例全绿。

## 3. 录音与提交链路（红线，别改）

1. 只用原生 `wx.getRecorderManager()`（全局单例），全系统绝不再造第二个录音实现。插件（微信同声传译）没有接入，也不需要。
2. **回调用注册方法** `manager.onStop(cb)` / `manager.onError(cb)`。旧代码沿自插件时代的属性赋值 `manager.onStop = fn` 会把注册方法覆盖成普通函数，原生侧永远不会回调——`recorder.js` 的 `bindHandler()` 对两种实现都兼容，别改回赋值。
3. 单段 `start({ duration: 60000, format: 'mp3', ... })`，到点自动 `onStop` → 立刻 `saveFile` 持久化 → 自动开下一段；最多 3 段 / 3 分钟。`finish()` 等落盘（最多 2 秒）再交结果。
4. 客户端**不产出实时文本**，提交时 transcript 为空、服务端转写。
5. `onStop` 用 `segStopped` 布尔位防 iOS 双触发；`onError` 保住已录的段并允许续段，连续两次报错才收尾；权限 / 隐私类报错直接收尾。
6. `cancel()` / `stop()` 等不到原生 `onStop` 时 1.5 秒兜底放行，迟到的 `onStop` 不会算进用户紧接着重开的新录音。
7. 页面切走（`onHide`）立刻停录，不在后台占麦克风；回来后点「去试听」继续。
8. **最短 30 秒**：`config.MIN_DURATION_SEC` 必须与服务端 `minDurationSec` 一致。中途停下不能续录，只能重录。
9. **轮次纪律**：录音必须挂在「本题」的轮次上。录音页拿到轮次先校验 `module / ref_id`，不是本题的一律作废后重建；没有轮次不开录。试听页校验内存里的轮次与 URL 一致，对不上就在提交时现场补建。
10. **提交是唯一扣次数的操作**：`finish`（multipart 多段 `audio` + `transcript` + `client_duration_sec`）→ `review`（扣 1 次）→ 轮询 `GET /v1/practice/rounds/:id`（2 秒间隔，90 秒超时）→ 报告页。失败时先探测轮次真实状态再决定：`reviewing / reviewed` 去轮询、`failed / recorded` 直接重评、`void / 404` 换新轮次重放一次。
11. **离开语义**：录音页 / 试听页在有东西可丢时开启 `wx.enableAlertBeforeUnload`。用户离开后不再重放、不再重评、不再跳页；只有 review 已经发出去并确认扣了次数时，留一个「进行中的点评」指针（`su_pending_round`），下次练新题撞上「上一轮还在点评中」时有路可回。

隐私授权：`app.js` 把 `wx.onNeedPrivacyAuthorization` 转给当前页面的 `handlePrivacyNeed(resolve)`。录音页的弹层里「同意并继续」必须是 `open-type="agreePrivacyAuthorization"` 的 button，在 `bindagreeprivacyauthorization` 回调里 `resolve({ event: 'agree' })`；「不同意」`resolve({ event: 'disagree' })`。

## 4. 需要人工在微信后台 / 配置里办理的事

| # | 事项 | 位置 | 状态与影响 |
|---|---|---|---|
| 1 | 《用户隐私保护指引》声明**麦克风**用途并审核通过 | 设置 → 服务内容声明 → 用户隐私保护指引 | **未完成（2026-12-07 实测仍是 errno 112）**。不声明则真机与模拟器都录不了音，是上线阻断项 |
| 2 | request 合法域名 `https://speakup-api.oiob.cn` | 开发管理 → 开发设置 → 服务器域名 | 2026-12-07 已配 |
| 3 | AppID：`project.config.json` 已填九言主体 `wx7779ce23997ca7dc` | 项目设置 | 2026-12-06 已完成 |
| 4 | 所用模型名称 + 算法备案号：填到 `utils/config.js` 的 `MODEL_NAME` / `MODEL_FILING_NO` | 「我的 → 关于九言」会展示 | **待填**。提审要求公示，查不到不要编 |
| 5 | 「练习提醒」：申请一次性订阅消息模板，id 填到 `SUBSCRIBE_TMPL_ID`；并且服务端能实发之后，把 `REMIND_READY` 改成 `true` | 功能 → 订阅消息 | 当前入口整体隐藏（`REMIND_READY: false`）：服务端只存授权结果不实发，露出来就是「可见但不可用」的功能 |
| 6 | 真机首装走一遍录音全流程（隐私弹层 → 麦克风授权 → 分段 → 提交） | — | 模拟器的麦克风被隐私声明拦着，只能用假录音器验证逻辑；**回调注册、隐私弹层的「同意」路径只有真机能验证** |
| 7 | 站内「隐私说明」补第三方服务商名称、数据保存期限与联系方式 | `pages/me/me.js` 的 `showPrivacy` | 当前只写了「会交由第三方语音识别与 AI 服务处理」，具体名称 / 期限 / 联系方式需要按实际情况补 |

## 5. 与文档的偏离点

1. **PRD 2.3「结构表达」模块**小程序端未实现（服务端 `module=structure` 仍可建轮次）。
2. **海报页、独立的参考答案页**已退役：打卡是整页 sheet，参考答案内联折叠在报告页里。
3. **会员**：没有价格、下单和微信支付，只有「输入激活码」。`utils/config.js` 的 `PLANS` 只展示时长与权益。
4. **订阅消息**只做「申请授权 + `POST /v1/subscriptions` 上报」，不实发。
5. **重录**：中途停下不能续录；「重录一次」会清掉本地录音并回到录音页（同一轮次重新 finish 覆盖）。
6. **作废逻辑**：录音页半路返回会 `POST /abandon` 作废该轮；试听页不提交就离开同样作废并清本地录音；已交给试听页 / 已提交的轮次不作废。
7. **tabBar**：三个 tab，图标在 `assets/tabbar/`。
8. **评分维度**取 `report.dims`（兼容 JSON 字符串），五维固定轴序 `logic / content / language / reaction / fluency`，旧三维自动降级为评分条。
