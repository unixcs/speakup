# speakup H5 演示站 · UI 打磨方案（shadcn 设计语言 + 品牌规范）

> 2026-12-02 · 目标：把演示站从「手工感」升级到「组件纪律 + 品牌规范」级别。
> 硬约束：**零外部依赖**（无 CDN/字体/图标库，内网铁律）、不换框架（vanilla JS + 单 CSS）、不动功能逻辑（app.js 的 fetch/路由/状态机）。

## 一、第一性原理

1. **产品本质**：口语表达训练工具。UI 的唯一任务是「让人愿意开口」——低摩擦的练习入口、安静的练场氛围、可见的进度激励。一切装饰服务于这三件事，其余删掉。
2. **用户场景**：手机浏览器（微信内置为主）→ 移动优先、单手操作、触控目标 ≥44px、`safe-area-inset`、`100dvh`（禁 100vh）。
3. **「low」的根因诊断**（现状 972 行 CSS / 10 视图）：
   - 色彩失控：绿+奶油+橙三套色系并行，渐变背景到处铺 → 视觉噪音，无主次
   - 组件失序：每个视图自造卡片/按钮样式，圆角 14/16/20 混用、字号 11.5/12/13 混用、阴影五 Homemade 种
   - 层级失准：字重/颜色没有规范，同级信息在不同页长得不一样
   - 状态缺失：无统一 hover/active/disabled/loading/空态；暗色模式缺失
4. **shadcn/ui 能迁移的是什么**（不是 React/Tailwind，是设计纪律）：
   - **语义 token**：`background/foreground/card/muted/muted-foreground/border/primary/secondary/accent/ring/destructive`——组件只引用语义色，不出现裸色值
   - **安静表面**：层次靠「细边框 + 低幅度阴影 + 灰阶层级」表达，不靠渐变和重投影
   - **组件解剖一致**：同一按钮在任何页面任何状态长一样；状态是组件的一部分（hover/active/disabled/loading 全套）
   - **可达性**：focus-visible ring、对比度 ≥4.5:1、键盘可用
5. **brand-guidelines 能迁移的是什么**：一份「什么时候用什么」的裁决规则——色彩语义、层级规则、间距网格、动效时长、文案语气；所有视觉决策有据可查，不靠临场发挥。

## 二、品牌定位（视觉决策的根）

- **品牌性格**：沉稳、专业、克制的教练感（不廉价热血）。
- **色彩语义（唯一裁决表）**：
  - 主品牌色 = **松林绿 `#166534`**（延续现有品牌记忆）→ 只用于：主 CTA、链接、当前态、进度。页面主色占比 ≤10%
  - 激励色 = **琥珀 `#D97706`** → 只用于：连续打卡/ streak / 会员徽章等「成就」语境，严禁与主色混排
  - 其余全部中性色：暖灰纸面 + 纯白卡片 + 墨色文字，危险态单一红
  - 背景：页面底 `#F6F5F2`（暖灰纸）、卡片 `#FFFFFF`、muted `#F1EFEA`；深色主题对称翻转为炭底 + 提亮墨字
- **字阶（固定 6 档，禁止自造）**：12 / 13 / 14(正文) / 17(标题) / 22(页题) / 28(数字/hero)。字重只用 400/500/600/700 四档。
- **间距网格**：4px 基数，组件内 8/12/16，组件间 16/24，页面边距 16。
- **圆角阶**：卡片 16 / 控件 12 / 小件 10 / 胶囊 full——每类组件固定，禁止混用。
- **阴影**：3 档（xs: 输入类 / sm: 卡片 / lg: 弹层），全部低幅度（alpha ≤0.08），禁彩色投影和 glow。
- **动效**：150ms ease-out 唯一时长；按下态 scale(0.98)；`prefers-reduced-motion` 时全部关闭。

## 三、施工分层

| 层 | 内容 | 落点 |
|---|---|---|
| L1 Token | shadcn 语义变量 ×2 主题（`data-theme="dark"` + `prefers-color-scheme` 兜底）、字阶/间距/圆角/阴影变量 | style.css 重写首段 |
| L2 组件 | btn(primary/secondary/outline/ghost+sm/lg+disabled/loading/pressed)、card(+head/title/desc/foot)、badge、chip、input、list-item、sheet、toast、skeleton、switch、progress、tabbar(毛玻璃)、topbar、kv、disclosure | style.css 组件段 |
| L3 别名 | 旧类名（`tiny/tag/row/eyebrow/ghost/mi-ico/...` ~40 个）全部映射到新体系 → app.js 未改点自动兼容 | style.css 别名段 |
| L4 逐页 | home(hero 层级/宫格卡统一/额度胶囊)、scenes(chips+列表)、topic/story 练习页(录音态脉冲环+等宽计时数字)、report(雷达卡+五维条)、growth(趋势/日历/记录)、me(新增主题切换开关)、登录 sheet | app.js 定点改 render 字符串，**不动 fetch/路由/状态** |
| L5 规范 | 《UI 规范》1 页：色彩语义表、层级规则、间距规则、动效、文案语气（口令式短句） | docs/UI-GUIDELINES.md |

## 四、风险控制

1. app.js 是功能正本（1793 行）：只改 render HTML 字符串与主题 toggle；`node --check` + 冒烟 31 项全绿为准入闸。
2. CSS 全量重写但保留旧类名别名段，未改到的渲染点不裸奔。
3. 暗色对比度逐 token 校验（正文 4.5:1+，次要文字 3:1+）。
4. 桌面端保留手机壳容器（390px），背景降噪（去彩色渐变 → 中性纸面 + 极淡纹理）。
5. 图标：inline SVG（tabbar 3 枚）+ emoji（业务图标），不引库。

## 五、验收标准

- [ ] `node --check app.js` 通过；`go build` 嵌入成功；冒烟 31/31（MOCK_AI=1）
- [ ] 亮/暗两主题逐页人工过检（对比度、层级、组件一致性）
- [ ] 子代理对抗性审查：找回归、找规范违例、找溢出/空态/边界
- [ ] 墨菲清单（长文本/空数据/iOS dvh/键盘遮挡/双击缩放/返回栈/localStorage 脏数据/API 失败 UI/桌面宽屏）逐项有结论
- [ ] 部署 /opt/speakup + 公网 https://speakup.oiob.cn 实测 200 + 关键接口

## 六、评审修订（2026-12-02 子代理对抗评审后采纳，执行版）

1. **旧变量别名表**：`--green/--green-2/--green-deep/--green-soft/--orange/--orange-deep/--orange-soft/--card/--line/--ink/--ink-2/--muted/--cream/--paper/--danger/--radius/--radius-sm/--shadow/--blue-soft/--font` 全部保留映射到新 token（app.js 内联 var() 与旧 CSS 引用不静默断）。
2. **暗色 token 给出具体值**：CSS 显式写 `[data-theme="light"]` 与 `[data-theme="dark"]` 两块（JS 早期脚本按 localStorage > prefers-color-scheme 设 data-theme，无 FOUC）。
3. **对比度口径钉死**：正文/组件文字一律 4.5:1；3:1 仅限 ≥3px 粗线、图标、边框。琥珀承担文字时用加深档 `--accent-text`（对白底 ≥4.5:1），原琥珀仅用于底色/图形。`scripts/ui_gate.py` 用标准库算 WCAG 比值，亮暗两套全跑。
4. **renderRadar SVG 颜色、日历图例内联色列入 L4**：SVG 属性不支持 var()，改用 `style="fill:var(--x)"`；内联 hex 全部换语义 var。
5. **base 层加 `[hidden]{display:none!important}`**（保护 #modeNote 的 hidden 切换）。
6. **6 条 DOM 契约 = 禁改清单**：`#micBtn` 无子节点（textContent 覆盖）、`#dailyTopic` 单根 + id 在根、`.tab + data-tab` 选择器、`.btn.ghost` 存在且可被 textContent 重写、`#countdown` 内 `<small>s</small>` 结构、`.record-note` 的 hidden 属性切换。
7. **死类不迁移**：按引用清点建新 CSS，card.tight/flat、scene-scroll/scene-chip、formula、step*、poster*、plan-card/plan-ring、empty 等 0 引用类全部不进新体系。
8. **品牌色维持 `#1F5C45`**（与小程序端及 ARCHITECTURE.md 一致，不引入 #166534）；theme-color meta 双 media（light/dark）。
9. **验收口径**：`PASS=31 FAIL=0` 以冒烟脚本实测输出为准；新增静态闸（零外链 / 类名引用完整性 / var 完整性 / 对比度）四项；`index.html` 静态资源加 `?v=` 缓存戳。
10. 结构错配修正：tabbar 4→3 列、hero-stats 3→2 列、segmented 改 flex 自适应、`.toast` 移入 `.phone` 改 absolute、补 `-webkit-text-size-adjust:100%` + `overscroll-behavior:contain` + `:focus-visible` 三件套。
