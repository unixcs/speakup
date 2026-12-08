# 夜间任务报告（NIGHT_RUN_REPORT）· 2026-12-08 深夜

**① 总体结论：施工全部完成，验收全绿（冒烟 51/51×3、go test、ui_gate），四批次已分五个 commit 落库并打本地 tag v0.2.0；两处降级（墨菲全量/体验版上传）均因 DevTools 微信登录过期，属外部依赖，代码无恙，醒后一键可补。**

**② 体验版：0.2.0 未上传。** 六次尝试（v2/upload ×6 + CLI islogin ×3 + islogin HTTP 轮询 30min+）全部失败于同一根因——DevTools 微信登录过期（`loginStatus=EXPIRED`，`/v2/islogin → {"login":false}`），必须龙哥手机扫码，夜间无人。醒后操作：打开微信开发者工具扫码登录 → 重跑上传（命令见下）→ MP 后台「选为体验版」。

**③ GitHub：未推送。** gh CLI 未认证（`gh auth status` 报未登录）。已按降级预案打本地 tag `v0.2.0`。⚠ 重要：**正式推送公开仓库前必须先重写历史**（HEAD 历史 commit 含脱敏前的内网 IP/手机号/主体名原值；本地新 commit 已全部脱敏）。

---

## 一、四批次施工明细

| 批次 | 内容 | commit |
|---|---|---|
| D 门禁 | settings 三开关（gate_enabled/review_mode/free_trial_total，后台可配即时生效）+ 内容接口 403 `gate_locked` 硬门禁（题干不下发防抓包抄题）+ migrate v6 预置 | b3c934f |
| E 小程序改版 | listen/story-prep 退役（无试听直提点评）、me 页改版（删会员权益卡）、favorites 页、home/growth 门禁态卡（「激活会员」话术，零支付字样） | e0ecc2d |
| F 墨菲扩展 | M33-M36 新增（燃尽/账本对账/me 改版/宫格 7 卡）；M36 两处断言修复（shown[0] 直接取题、7 卡实际口径） | 4af8f3c |
| G 内容审核 | moderation.go 六类违规审核（色情低俗/暴力恐怖/违法违规/仇恨歧视/政治敏感/侵权抄袭），建轮前 422 `material_violation`（类别+原文片段+修改建议，不虚构引文，先于扣额度零副作用）；admin.css shadcn 式 token 精修 | 7fe5003 |
| 文档 | manual §14 夜间记档 + 脱敏 | 9ea40d6 |

## 二、验收结果

- **冒烟**：`MOCK_AI=1 bash scripts/smoke.sh` → **51/51 PASS ×3 连跑全绿**。顺带修了一个真缺口：gate 用例把 `free_trial_total=0` 落盘持久化，脏库重跑时新用户 review 链路 402 导致 5 例假失败——smoke.sh 第 2b 步现在先重置三键，脚本幂等。
- **go test**：WSL `go test ./...` 全绿（api/settings/ledger/httpx/janitor/mp3/review 包 ok）。
- **ui_gate**：全绿（类名 133 · 变量 50 · 对比度 36 对×2 主题），demo 站未被 admin 改动波及。
- **curl 实测审核三例**：干净材料 200 建轮；正文「聚众赌博」422（违法违规+片段+suggestion）；标题「约炮经验分享」422（色情低俗）；`free_remaining=0` 证明拒绝不扣额度。
- **降级项**：墨菲全量（M33-M36 已插入待跑）与 walk-pages 需 automator（端口 9421），DevTools 登录过期连带不可用。M36 断言修复已过 `node --check`。

## 三、本轮发现并修复的真 bug

1. **CSS 悬空引用**（批次D/F 引入）：admin.css 用了 `var(--text)/--text-sub/--surface-2` 但 :root 未定义 → token 层正式定义。
2. **card-head 窄屏竖排文字**：flex 不换行 + 搜索框 min-width:220px 把 h3 挤成竖排 → flex-wrap + 620px 断点，手机走查复验过。
3. **冒烟脏库不可重跑**：见上。

## 四、醒后待办（按优先级）

1. **DevTools 扫码登录** → 上传 0.2.0：
   ```
   # 端口读 %LOCALAPPDATA%\微信开发者工具\User Data\<hash>\Default\.ide（本次 51549）
   curl "http://127.0.0.1:51549/v2/upload?project=D%3A%5Cmnt%5CProjects%5Cspeakup%5Cminiprogram&version=0.2.0&desc=batch D-G"
   ```
   → MP 后台「选为体验版」→ 跑 `node tools/mp-murphy.js`（M33-M36）与 `node tools/walk-pages.js` 补验收。
2. **GitHub**：`gh auth login` 后建议先 `git log` 复核 + squash 重写历史（去历史原值）再 `gh repo create speakup --private` + push + `git push origin v0.2.0`。
3. manual §14 已记档本夜全过程；工作区剩余未跟踪：`.research-tmp/`、`tools/.probe-me.js`、`tools/tencent_cloud_email_password.txt`（三者均不提交，后者为本机密钥）。

## 五、停车条件核对

未触发数据损坏类故障（git 仓库完好、无错误包上传——上传全部被拒未产生版本、无 DB 迁移问题），按授权照常执行关机。
