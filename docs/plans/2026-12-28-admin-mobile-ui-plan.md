# 商家后台手机端 UI 修复方案（2026-12-28）

## 需求与边界

- **只动手机端**（≤620px 断点内），电脑端显示一律不变（验收时用 1280 宽前后截图比对确认零变化）
- 表格手机端**卡片化**（用户拍板）
- 视觉延续现有 shadcn 式 token 体系（批次G 2026-12-08 已建 `--background/--card/--primary/--ring` 等），手机端形态收敛，不引构建链
- 验收：Playwright 无头浏览器逐帧截图（360 宽）+ ui_gate 静态闸 + dev_smoke 回归

## 复现结论（根因）

| 症状 | 根因 |
|---|---|
| 表格标题/描述一字一行竖排 | `table-layout: auto` 下固定宽度列（勾选44+ID52+状态110+操作210=416px）先占坑，剩余宽度分给内容列时 CJK 文本无最小词宽保护，被压到单字宽（实测标题列 49px、场景描述列 68px，表格总宽 748px） |
| 侧边栏被压成彩条、汉堡按钮消失 | QQ 浏览器对横向溢出页面自动整页缩放，等效视口变宽越过了 620px 断点，连锁失效 |
| 看板底部统计竖排 | `stat-grid` 内联 `repeat(4,1fr)`，360px 下每列仅 ~80px，`s-label`「今日动账（净消耗）」竖排 |

## 改动清单

### 1. server/web/admin/admin.js

- 主列表 `table-wrap` 加 `card-mode` 类（viewResource 生成处，仅此一处）
- `sceneRowHTML` 正式行：`cfg.columns.map` 注入 `data-label`（取 `c.label`）；固定 4 列（勾选/ID/状态/操作）分别注入 `data-label`（勾选列 `data-nolabel`）
- 草稿行 `draftCells` 各分支 td 同步注入 `data-label`
- 其余 `table.data`（账本对账、兑换记录弹窗、批量预览）**不卡片化**，保持横滚 + min-width 保底

### 2. server/web/admin/admin.css（全部包在 @media (max-width:620px) 内）

- `.table-wrap.card-mode` 卡片化：table/thead/tbody/tr/td 块化；`tr` 变卡片（`background: var(--card)`、`border: 1px solid var(--border)`、圆角 `var(--radius)`、`shadow-xs`）；`td` flex 行 + `::before content: attr(data-label)` 列头（muted 小字、定宽 5.5em）；`[data-nolabel]` 无前置；状态/开关行两端对齐；`td.actions` 按钮行 wrap 到卡片底部
- quota `stat-grid`（内联 4 列）→ 手机 `repeat(2,1fr) !important`，`s-label/s-foot` 允许换行
- 非 card-mode 的 `table-wrap`：维持 `min-width:640px` 横滚（现状已对，确认即可）
- 触控目标：手机端 `.btn.sm` 最小高度 ≥36px、间距微调（shadcn 形态）
- 弹窗（modal）在 620 断点的既有全屏化保持，复核 360 宽下表单/弹窗内表格不溢出

### 3. server/web/admin/index.html

- 静态资源缓存参数 bump：`admin.css?v=20261212v` → `v=20261228a`，`admin.js` 同（否则线上手机端拿旧缓存）

### 4. scripts/ui_gate.py（适配 admin 目录）

- 文件名参数化（admin.css / admin.js / index.html）；token 块解析支持单 `:root` 块；四道闸照跑（零外链 / 类名完整性 / 变量完整性 / WCAG 对比度 ≥4.5:1）

### 5. docs/ADMIN-UI-GUIDELINES.md（新增，手机端规范正本）

- token 对照表（沿用现有 shadcn 式命名）、断点行为（620 卡片化规则、非 card-mode 横滚规则）、触控标准、对比度要求、新增页面 checklist

### 6. scripts/admin_ui_shots.py（新增，验收脚本）

- Playwright 360×780 逐页截图（看板/题库/场景/兑换码/用户/记录）+ 交互态（汉堡菜单展开、编辑弹窗、批量勾选条、确认弹窗）
- 断言：`document.documentElement.scrollWidth <= 视口宽`（横向溢出零容忍）
- 1280×800 桌面对照截图：与修复前逐页一致性目检（确认电脑端零变化）

## 验收标准

1. 360 宽：所有列表卡片化无竖排；无横向溢出；弹窗全屏可用；触控目标达标
2. 1280 宽：与修复前截图一致（零变化）
3. ui_gate 四道闸全绿；dev_smoke PASS 全绿；go test ./... 全绿
4. 生产部署（重编译 embed 二进制）另行等用户点头

## 明确不做

- 桌面端样式任何改动
- React/shadcn 构建链引入（保持 vanilla JS 零构建）
- 小程序端（墨菲测试不适用于 admin 网页端；本次验收以 Playwright + ui_gate + dev_smoke 替代）
