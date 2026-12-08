# speakup H5 · UI 规范（brand guidelines，1 页）

> 本文件是 H5 演示站（`server/web/demo/`）的视觉裁决规则。所有样式决策先查这里；改规范先改这里再改代码。
> 实现载体：`style.css` 的语义 token（`[data-theme="light"|"dark"]` 双块）+ 组件类；静态闸 `scripts/ui_gate.py` 自动把关。

## 1. 产品性格

沉稳、专业、克制的教练感。UI 的唯一任务：让人愿意开口——低摩擦练习入口、安静的练场、可见的进度激励。装饰服从这三件事。

## 2. 色彩语义（唯一裁决表）

| Token（亮/暗自动翻转） | 值 | 只许用于 | 禁止 |
|---|---|---|---|
| `--primary` / `--primary-text` | 品牌绿 `#1F5C45` | 主 CTA、链接、当前态、进度、得分数字 | 大面积铺底、装饰渐变 |
| `--accent` / `--accent-text` | 琥珀 `#E8A33D` | streak/打卡/会员徽章等「成就」语境 | 与主色同屏混排当装饰 |
| `--danger` / `--danger-fill` | 砖红 `#A93E2B` | 录音中状态、破坏性操作 | 一般强调 |
| `--tint-1..6` | 降饱和六色 | 场景宫格卡片底 | 正文文字直接压在深 tint 上 |
| `--fg / --fg-2 / --muted-fg / --faint-fg` | 墨阶四级 | 文字层级 | 用透明度代替（用 token） |

主色页面占比 ≤10%；层次靠「细边框 + 低阴影 + 灰阶」，**不靠渐变和重投影**。对比度：正文一律 ≥4.5:1（`ui_gate.py` 登记 34 对），`--faint-fg` 仅限装饰性图标/箭头（3:1 档）。

## 3. 字阶（6 档骨架 + 4 档数字，禁止自造字号）

`11 / 12 / 13 / 14(正文) / 17 / 21` px；数字展示 `24 / 30 / 44 / 58` px（成长指标/得分环/录音计时/倒计时），一律 `font-variant-numeric: tabular-nums`。字重只用 400/500/600/700。

微调豁免：组件内装饰性字号可在 10–19px 内微调，但**正文类文字 ≥12px**；低于 12px 需在 §8 登记（已登记：`.tab` 标签 10.5px、`.checklist` 10.5px/11px）。

**输入框一律 16px**（防 iOS Safari 聚焦自动放大页面），不随字阶。

**textZoom 缩放件**：录音圆钮与得分环用 em 定尺寸（`.mic-btn` 6.4em / `.score-ring` 3.2em），微信用户放大字号时等比变大不溢出；`.metric b` 等固定格三列指标在 ≥200% textZoom 下仍可能轻微出血（已登记残留限制）。

## 4. 间距 / 圆角 / 阴影

- 间距：4px 网格；页面边距 16；组件间 14（`.main > * + *`）；卡内微调 6/10/14（`.mt6/.mt10/.mt14`）
- 圆角：控件 14（`--radius`）/ 卡片 18（`--radius-lg`）/ hero 大面 24（`--radius-xl`）/ 小件与胶囊 10 与 999；小件微调豁免 4–16px（`.avatar` 16 / `.mi-ico` 9 / `.checklist code` 4 已登记）
- 阴影三档：`--shadow-xs`（输入类）/ `--shadow-sm`（卡片）/ `--shadow-md`（hero、弹层）；alpha ≤0.12，禁彩色投影
- 安全区：顶部 `.topbar`、底部 `.tabbar`/`.toast` 均先写静态值再写 `env(safe-area-inset-*)` 覆盖（老内核不支持 env 时保留静态值）

## 5. 动效

唯一时长 150–240ms ease-out；按压反馈 `scale(.98)`；`prefers-reduced-motion` 全关（已实现）。

## 6. 组件状态

按钮五态（hover/active/disabled/focus-ring/ghost）、卡片 hover 提边框、录音态红实底（`--danger-fill`）、`[hidden]` 由 base 层强制隐藏。每个组件的状态是组件的一部分，不在页面里临时造。

## 7. 禁改契约（DOM 结构，改前必读）

1. `#micBtn` 无子节点（JS 用 `textContent` 覆盖文案）
2. `#dailyTopic` 单根、id 在根节点（换题用 `replaceWith`）
3. `.tab + data-tab` 是导航高亮选择器
4. `.btn.ghost` 必须存在（计划按钮 JS 动态加 ghost）
5. `#countdown` 内 `<small>s</small>` 结构
6. `.record-note` 依赖 `hidden` 属性切换（base 层 `[hidden]{display:none!important}` 保护）
7. 雷达 SVG 用 `rd-grid/rd-axis/rd-area/rd-label` 类着色（SVG 属性不支持 `var()`）

## 8. 已登记例外

- `.checklist`（演示站自用说明表）10.5–11px——低于字阶下限，登记豁免；`.tab` 标签 10.5px 同（大写图形化导航，非正文）
- `.hero` 品牌面：linear-gradient + 琥珀微光晕，唯一登记的渐变面；hero/banner/toast 使用固定色（不随主题翻转的品牌面/反色面），其上文字用实色达 4.5:1（闸已登记）
- `.input` 16px（防 iOS 聚焦缩放）、`.btn.small` 命中区 34px（次要小按钮）、`.topbar .back` 视党 40px
- 桌面手机壳 30px 圆角与 `--radius-xl` 无关（壳是画框，不是组件）
- 残留限制：微信 Android textZoom ≥200% 时 `.metric` 三列数字可能轻微出血（录音钮/得分环已用 em 缩放自适配）；iOS Safari <18 的 backdrop-filter 不支持时 tabbar 自动降级实底（可读无毛玻璃）

## 9. 验收闸（可执行）

```
node --check server/web/demo/app.js        # 语法
python3 scripts/ui_gate.py                 # 零外链/类名/变量/对比度 四闸
MOCK_AI=1 bash scripts/smoke.sh            # API 回归（PASS=31 FAIL=0）
```
