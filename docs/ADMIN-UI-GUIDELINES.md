# 商家后台 UI 规范（admin 三件套）· 2026-12-28

适用范围：`server/web/admin/`（index.html + admin.css + admin.js）。改样式先读本文，提交前过 `python3 scripts/ui_gate.py admin` 四道闸。

## 技术底线

- **零构建、零依赖、零外链**：vanilla JS + 手写 CSS 单文件；不引 React/Tailwind/CDN，字体走系统栈
- 设计语言：shadcn 式语义 token 层（`:root` 单块）——中性面 + 发丝边框 + 轻阴影 + 焦点环；品牌绿/琥珀只落在语义色
- 电脑端样式**冻结**：2026-12-28 起所有新增样式必须包在 `@media (max-width: 620px)` 内，桌面渲染零变化

## Token 速查（admin.css `:root`）

| 用途 | token | 现值 |
|---|---|---|
| 页面底 | `--background` | `#ECF1ED` 冷调浅灰绿 |
| 卡片面 | `--card` / `--card-foreground` | `#FFFFFF` / `#1C231F` |
| 主文字 | `--foreground` | `#1C231F` |
| 次文字 | `--ink-2` | `#3C4A43` |
| 辅助文字 | `--muted-foreground`（别名 `--muted-fg`） | `#5D6B64`（WCAG 4.9:1 on 页面底） |
| 边框 / 输入描边 | `--border` / `--input` | `#D7E0DB` / `#CBD5CF` |
| 品牌主色 | `--primary` / `--primary-hover` / `--primary-foreground` | `#1F5C45` / `#266B50` / `#FFF` |
| 危险 | `--danger` / `--danger-soft` | `#AE4B36` / `#FBEFEC` |
| 琥珀 | `--orange-deep` / `--orange-soft` | `#93611A` / `#FBEBD3` |
| 焦点环 | `--ring` | `rgba(31,92,69,.35)` |
| 圆角 | `--radius`（档位 sm/md/lg/xl = ±4） | `10px` |
| 阴影 | `--shadow-xs / -sm / -lg` | 三档 |

新组件**只用 token**，禁止硬编码色值（装饰性渐变除外，需在本文登记）；别名（`--text/--text-sub/--line/--surface-2`）仅作兼容，新代码用正名。

## 断点行为（手机端）

- 断点：`1080 / 900 / 620px`，手机端关键断点 `620px`
- 导航：`<620px` 侧栏收起，汉堡按钮（`.nav-toggle`）展开全屏抽屉
- 弹层：`<620px` 全屏化（`100dvh`，底部按钮区避让 safe-area）

### 表格双形态（核心规则）

| 容器 | 形态 | 适用 |
|---|---|---|
| `.table-wrap.card-mode` | **卡片化**：`<620px` 时 thead 隐藏、tr 变卡片、td 顶部 `::before` 显示 `data-label` | 主列表（题库/场景/话题/用户/记录等，`viewResource` 生成处已加） |
| `.table-wrap`（无 card-mode） | **横滚保底**：`table.data` 保持 `min-width:640px`，容器 `overflow-x:auto` | 弹窗内表格（账本对账、兑换记录、批量预览 `batch-tbl`） |

卡片化三要素（新增主列表页必须齐全）：
1. 容器：`<div class="table-wrap card-mode"><table class="data">…`
2. 每个生成 `td` 携带 `data-label="列头"`（列定义加 `shortLabel: '短名'` 控制卡片列头长度，如「引导讲述关键点数量→要点数」）
3. 无语义列（勾选框）用 `data-nolabel`

### 横向溢出零容忍

任何页面在 360px 视口下 `document.documentElement.scrollWidth` 不得超过视口宽（`scripts/admin_ui_shots.py` 自动断言）。新加宽元素（固定宽度列/长 URL/内联 grid）必须自带横滚容器或换行策略。

## 触控与可读性

- 触控目标：`.btn` 手机端最小高度 36px；操作按钮间距 ≥6px
- 中文正文禁止一字一行竖排（`table-layout:auto` 下 CJK 无最小词宽保护，靠卡片化/横滚规避）
- 对比度：正文色对 ≥4.5:1（WCAG AA）；装饰性色对 ≥3.0:1 并在 ui_gate 登记

## 缓存戳

`index.html` 里 `admin.css?v=` / `admin.js?v=` 必须等于 `sha1(admin.css + admin.js)` 前 8 位——改了 css/js 忘 bump 会直接 fail ui_gate（闸自动算好目标值）。

## 验收 checklist（改样式必做）

1. `python3 scripts/ui_gate.py admin` 全绿（+ `demo` 不回归）
2. `python3 scripts/admin_ui_shots.py /tmp/xxx` 全页面无溢出、手机卡片化正常、桌面截图与改动前一致
3. `MOCK_AI=1 bash scripts/dev_smoke.sh` 全绿
4. 涉及接口/构建：`go test ./...`
