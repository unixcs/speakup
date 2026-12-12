# speakup · 口语表达训练（复刻项目）

- 需求正本：docs/PRD.md；接口口径：docs/API.md；库表：docs/SCHEMA.sql；施工规范：docs/ARCHITECTURE.md；H5 UI 规范：docs/UI-GUIDELINES.md（改样式先查它，验收闸 scripts/ui_gate.py）。改任何一处先对齐文档。
- server/ = Go 单二进制（API + embed 静态）；server/web/demo = H5 演示站；server/web/admin = 商家后台；miniprogram/ = 原生小程序。
- 冒烟：MOCK_AI=1 bash scripts/smoke.sh 必须全绿；单测 go test ./... 。
- 不要 mock 微信 code2session；未配 WX_APPID 时 wx-login 返回 503。
- 账本（quota_ledger）是配额唯一真相，users 缓存列可由 /admin/api/reconcile 比对。

## fengwin 验证等待纪律（2026-12-11 立 · 防 sleep 轮询烧会话）

背景：会话 424 用「sleep 90→150→240→300 + 查一次」跨回合轮询 murphy6.done，78 分钟里 44 分钟是纯 sleep。等 fengwin 侧任何异步任务（murphy 自动化 / DevTools 截图 / cli build/preview）时：

1. **一律单回合阻塞轮询**：一条命令内 while 循环 10–15s 查一次 done 文件，等到结果才返回；**禁止** `sleep N; 查一次` 式跨回合轮询；**禁止** sleep 逐次递增（那是在猜耗时，猜错全白等）。
2. **单命令顶层 sleep ≤ 30s**；只有循环体内允许反复 sleep。
3. **timeout ≥ 任务实测时长**：murphy 全量 ≈11 分钟 → timeout ≥900；单主题截图 ≈3 分钟 → ≥240。宁可给大，被超时 ^C 掐掉重来更亏。
4. **能同步就同步**：`ssh fengwin "D:\\run-murphy.bat"` 阻塞跑完顺手 tail 日志；仅怕 ssh 断线才用「计划任务异步 + 阻塞轮询」。
5. 阻塞轮询模板（查完顺手拿日志尾）：

   ```bash
   timeout 900 bash -c 'while true; do R=$(ssh -o BatchMode=yes fengwin "if exist D:\\murphy6.done (echo DONE) else (echo RUNNING)" 2>/dev/null | tail -1); [ "$R" = DONE ] && break; sleep 15; done; echo POLL_END'
   ```

---

## 开发动线 v3 分工（2026-12-12 定案 · 三方案全用各守其位）

| 档位 | 机器/平台 | 干什么 |
|---|---|---|
| 日常写码 | **tx**（3.6G/2核） | 写代码 + push master/tag；不跑浏览器、不装 runner |
| 云端流水线 | **GitHub Actions**（公开仓免费） | push→wxa-runner 无头 E2E 快筛；tag→miniprogram-ci 上传体验版；密钥只进 Secrets，日志不回显 |
| 本地即时档 | **dell**（15G，开机日） | `wxa-runner dev` + Playwright 秒级 E2E/截图；本地 ci 预览/上传；需真 DevTools 时走 feng-1 隧道 |
| 保底兜底 | **feng-1** + murphy 现状 | 真机走查、像素级验收、录音等真机依赖用例、flaky 处置；**不迭代优化** |

- **wxa-runner 避难包**：`.wxa-runner-vendor/`（wxa-runner@0.14.0 官方终版 tgz+sha256+README；官方 2026-11 被腾讯下线，npm 家族幸存）。用法见该目录 README。**不进公开仓**（gitignore 已排除）。
- **E2E 平移原则**：纯 UI/导航/data 断言 → wxa-runner+Playwright 版；录音/摄像头等真机依赖 → mock 或留 feng-1；基础库 3.7.0 内置（九言标准 webview 渲染够用）。
- **IP 白名单**：注定要关（dell 家宽动态 IP + Actions 动态 IP），主人一次性操作：MP 后台下载上传密钥 + 关白名单。
- 正本对齐页：929 `90-归档/对齐页-2026-12/AIOS-九言开发动线提速-2026-12-11.html` §V2。
- **SOP 正本（活文档，先读）**：929 `50-基建/工作流/小程序开发动线v3-无头E2E与云发版.md`（三方案命令/踩坑/新项目冷启动 checklist；任何机器新会话说「跑E2E/出体验版」触发 wxapp-dev Skill）。
