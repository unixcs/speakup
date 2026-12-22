/**
 * pages/home · 首页（2026-12-11 UI 美化 v4）
 *
 * 结构：开屏层（每天首启 1.2s，可跳过）→ 今日推荐大卡（点卡/左右滑换题 + 预取池）
 *      → 练习入口（复述/话题）→ 场景入口（六类）。分组靠卡内图标色相 + 间距，
 *      不再用文字区块标题（2026-12-11 主人拍板：画圈文字全部精简）。
 * 数据来自 GET /v1/home（daily_topic / modules / scenes / scene_categories）。
 * 铁律：线性图标走 utils/icons.js；场景顺序与两行痛点文案（在库）不可动。
 *
 * 与二号服务器三阶段改动零冲突：本页只改 pages/home/*，样式自包含在 .jy-home 作用域，
 * 不动 app.wxss、不动 utils/api.js 的接口契约（换题仍走既有 POST /v1/content/daily/swap）。
 */
const api = require('../../utils/api')
const copy = require('../../utils/copy')
const icons = require('../../utils/icons')
const nav = require('../../utils/nav')
const refUtil = require('../../utils/ref')
const theme = require('../../utils/theme')

/** 主题化图标缓存：描边色写在 SVG 里，切主题要换一张表。
 * 2026-12-14 深色适配后宫格图标也走同一条路（原 tileIcons 固定竹青表是配「白卡」的，
 * 卡面已 token 换肤，描边同口径换挡——墨夜浅荷绿描边配深色 ico 底，对比过线）。 */
let _iconCache = { key: '', map: null }
function themedIcons() {
  const key = theme.current()
  if (!_iconCache.map || _iconCache.key !== key) {
    _iconCache = { key: key, map: icons.forTheme(theme.canvasColors(key)) }
  }
  return _iconCache.map
}
const tileIcons = themedIcons

  // 六大类线性图标映射（正本 8 图标逐字对应；文案以 scene_categories 库内两行无标点为准）
const CAT_META = {
  求职面试: { icon: 'briefcase' },
  职场沟通: { icon: 'people-chat' },
  公开表达: { icon: 'mic' },
  日常聊天: { icon: 'chat-double' },
  商务对接: { icon: 'handshake' },
  冲突处理: { icon: 'shield' }
}
// 首页两张主练习卡的正本顺序（批1：左「复述总结」、右「随机话题」）；服务端仍按 topic→story 下发，这里按 key 重排
const MODULE_ORDER = ['story', 'topic', 'scene']
// 正本场景顺序（求职面试 C 位起）；库里 sort 未按正本配置时兜底用
// 批1 复核：1求职面试 2职场沟通 3公开表达 4日常聊天 5商务对接 6冲突处理（与本行一致，无需再改）
const CAT_ORDER = ['求职面试', '职场沟通', '公开表达', '日常聊天', '商务对接', '冲突处理']
const CAT_ICON_FALLBACK = ['briefcase', 'people-chat', 'mic', 'chat-double', 'handshake', 'shield']
// 开屏标语（2026-12-11 盲评定位句）
const SPLASH_SLOGAN = '把下一句，说清楚。'
// 开屏时长（毫秒）——评审定档：1.2s，点任意处可跳过
const SPLASH_MS = 1200

/** 推荐卡的标签：服务端给的是数组，脏数据可能是 JSON 串或逗号串（别让 wx:for 去遍历字符串）
 *  同时按索引合并后台自定义颜色（tag_colors）；只接受不透明 #RRGGBB，覆盖浅绿卡片背景。 */
function tagsOf(daily) {
  const t = daily && daily.tags
  // 审查轮1 P2-6：数组分支同样过 normalizeTags（去重+截4），防 wx:key="name" 重复告警
  const names = refUtil.normalizeTags(t)
  let rawColors = daily && daily.tag_colors
  if (typeof rawColors === 'string') {
    try { rawColors = JSON.parse(rawColors) } catch (e) { rawColors = [] }
  }
  if (!Array.isArray(rawColors)) rawColors = []
  return names.map((name, i) => {
    const c = rawColors[i]
    const color = c && typeof c === 'object' ? c.color : c
    // 抖动修复④同批（2026-12-17）：自定义底色是绝对色，字色按底色亮度配（tagFg），
    // 不再跟主题变量——墨夜浅字 × 后台浅底曾致标签文字不可读。style 一体下发。
    const bg = /^#[0-9a-fA-F]{6}$/.test(color || '') ? color : ''
    return { name: name, color: bg, style: bg ? 'background:' + bg + ';color:' + refUtil.tagFg(bg) : '' }
  })
}

// 龙哥需求 11（2026-12-10）：new_modules 键集合 → 「New」徽标判定。
// scene 的键是 'scene:<大类名>'（宫格大类逐个判）；模块卡里的 scene 入口不显示（精确到大类才有意义）。
function enrichModules(list, newSet) {
  const out = (list || []).map((m) => {
    const key = m.module || m.key || m.name || ''
    const meta = copy.MODULE_META[key] || {}
    return {
      key: key,
      // 批B：后台覆盖过模块名（meta.overridden）时显示名以覆盖值为准，服务端 title 让位
      title: (meta.overridden && meta.label) ? meta.label : (m.title || meta.label || key),
      // demo 两行痛点文案优先（copy.js homeDesc = demo 逐字），后端单行 description 不再用
      desc: meta.homeDesc || m.desc || m.description || m.subtitle || '',
      iconKey: meta.icon || 'book',
      iconSvg: (tileIcons()[meta.icon || 'book'] || ''),
      // 分组语义：复述=蓝、话题=绿、其它=琥珀（替代被删掉的区块标题）
      tone: key === 'story' ? 'blue' : key === 'topic' ? 'green' : 'sand',
      isNew: Boolean(newSet && newSet.has(key))
    }
  })
  // 按 MODULE_ORDER 重排（未列出的模块排在后面，且保持服务端原序）
  const rank = (key) => {
    const i = MODULE_ORDER.indexOf(key)
    return i < 0 ? MODULE_ORDER.length : i
  }
  return out
    .map((m, i) => ({ m: m, i: i }))
    .sort((a, b) => rank(a.m.key) - rank(b.m.key) || a.i - b.i)
    .map((x) => x.m)
}

Page({
  data: {
    themeCls: '', // 主题类（竹青/墨夜/日光白）· 首帧快照，避免闪白闪黑
    loading: true,
    failed: false,
    hasData: false, // 拿到过一次数据之后，刷新失败只出顶部轻提示，不整页打回失败态
    swapping: false,
    compact: false, // 需求01/02：紧凑档（量屏分档，onReady/apply 回调里由 measureLayout 写）
    tileH: 0,       // 需求02.4：四排等高（px，量屏公式算出；0=未量屏用 CSS min-height 兜底）
    dailyTopic: null,
    dailyTags: [],
    // 滑动牌堆的三层内容（2026-12-13 沉浸式滑动）：
    //   槽位式实现（对标「稳稳表达」）：3 个固定槽 deckCards，deckOrder 记录层→槽的映射。
    //   滑动完成时只轮转 deckOrder（内容不变）→ 动画连贯不闪；
    //   再把队列里的下一题填进新的第二层位 → 随时有内容垫底。
    //   队列空时后两层渲染骨架卡（老形态），接口不可用时页面仍可用。
    deckCards: [null, null, null],
    deckOrder: [0, 1, 2],
    deckTags: [[], [], []],
    modules: [],
    sceneCats: [],
    // 开屏层（2026-12-11）：初始就为 true —— 首帧直接是开屏，不闪一下骨架再盖上来；
    // startSplash() 里若今天已看过会立即关掉
    splashShow: true,
    splashLeaving: false,
    splashSlogan: SPLASH_SLOGAN,
    splashSkipHint: false,
    // 手势：WXS 视图层拖拽（home.wxs）直接改样式，JS 只接提交/取消回调；deckBusy 通知 WXS 重排期间禁触
    // deckBusy 是给 WXS 看的状态协议（字符串）（2026-12-15 拍板 A 砍两段式，'reset' 阶段已废）：
    //   'idle' 有预取下一题 / 'noqueue' 无预取（走服务端老路径）/ 'lock<N>' 归位并解锁。
    //   解锁标记每航班递增（lock1/lock2…）：快滑二次时补位若还没把 'idle' 写回，
    //   值不变的 'lock' 不会触发 change:prop（旧两段式靠 reset/lock 交替才没踩这坑）
    deckBusy: 'noqueue',
    swiping: false,
    swipeDir: 0,
    // 需求04（2026-12-15 左滑回看）：canReview=还有划走的题可回看（deck 节点 dataset
    // 透传给 WXS 手势引擎）；reviewing=回看态（L1 显示的是划走的旧题，右滑返回、不落库）
    canReview: false,
    reviewing: false,
    // 批1 v2：门禁态（动作门守卫只看 enabled/activated/memberUiHidden）
    gate: null,
    // 兑换码弹卡（动作门拦截态）：对标稳稳表达底部卡，激活后从原动作继续
    gateSheetOpen: false,
    gateSheetCode: '',
    gateSheetErr: '',
    gateSheetBusy: false,
    // 键盘高度（px）：键盘弹起时弹卡 transform 平滑跟随，收起复位 0
    kbHeight: 0,
    // 批B（2026-12-16）：界面文案 override（后台「界面文案」卡下发，拉 /v1/app-config
    // 灌入 copy.js 导出对象后 applyCopyToData 刷新；离线/失败回落内置默认）
    gateCopy: {
      title: copy.GATE_COPY.title,
      perks: copy.GATE_COPY.perks.slice(),
      codeLabel: copy.GATE_COPY.codeLabel,
      cta: copy.GATE_COPY.cta
    },
    homeCopy: { heroChip: copy.HOME_COPY.heroChip, reviewChip: copy.HOME_COPY.reviewChip },
    // 启动公告（后台「公告通知」卡）：version > 本地已见版本才弹，点「我知道了」记版本
    annShow: false,
    annTitle: '',
    annBody: '',
    annVersion: 0,
    icons: icons.ICONS // 首次渲染用默认（竹青）表，onShow 里按主题重建
  },

  /** 主题变了要重建图标（描边色写在 SVG 里，CSS 管不到）
   *  【轮2性能 P1-2】同主题重复 onShow 直接跳过：modules/sceneCats 由 enrichModules/
   *  apply 重建时已按当前主题带 iconSvg，无需整表重发（约 15KB 跨线程传输） */
  refreshThemeIcons() {
    const key = theme.current()
    if (this._iconsTheme === key) return
    this._iconsTheme = key
    const map = themedIcons()
    // 列表里的模块/场景图标也是同一张表，一并换掉
    // 【轮3回归 P2】icons 与列表 patch 合并单包（原两包，渲染两次）
    this.setData({
      icons: map,
      modules: (this.data.modules || []).map((m) => ({
        ...m,
        iconSvg: tileIcons()[m.iconKey || (copy.MODULE_META[m.key] || {}).icon || 'book'] || m.iconSvg
      })),
      sceneCats: (this.data.sceneCats || []).map((c) => ({
        ...c,
        iconSvg: tileIcons()[c.iconKey || (CAT_META[c.name] || {}).icon || 'book'] || c.iconSvg
      }))
    })
  },

  onLoad() {
    this._unloaded = false
    this.startSplash()
    this.initAppContent()
  },

  /* 需求 01/02（2026-12-14 · 龙哥9项批B）：首页量屏 —— 见 measureLayout 注释 */
  onReady() {
    // 抖动根修（2026-12-19）：tileH 从「路径依赖」改「纯函数」——每个布局纪元
    // （冷启动/换题重建/真实 resize）重置修正量从纯公式收敛，热返程不再测量。
    // epochId 用于中途废弃旧的修正链。
    this._epochId = (this._epochId || 0) + 1
    this._epochMeasured = false
    this._deckEpoch = true
    this.measureLayout()
  },

  /** 尺寸变化（旋转/分屏）重算（需求 02.2「屏幕尺寸或可用区域变化时重新计算」）。
   * 抖动根修⑥：resize 开新纪元重收敛；防转场/键盘瞬态——防抖 500ms 后再测。
   * 纪元重开后纯公式收敛 + ≤3 轮渲染反馈修正，同参结果恒定，误触发不再改高度。 */
  onResize() {
    clearTimeout(this._resizeT)
    this._resizeT = setTimeout(() => {
      if (this._unloaded) return
      clearTimeout(this._measureRetry)
      clearTimeout(this._measureT2)
      this._epochId = (this._epochId || 0) + 1
      this._epochMeasured = false
      this._deckEpoch = true
      this._layoutLocked = false
      this._measureTries = 0
      this.measureLayout(true)
    }, 500)
  },

  /**
   * 量屏分档 + 四排等高（需求 01/02）：
   * · 内容区 = 导航可见下沿（胶囊 bottom+6px）→ 窗口底（底栏上沿；custom tabBar 占位与原生一致）
   * · 大屏自动舒展（常规间距 12px 行距 + tile 等高拉伸均分余量），放不下自动进紧凑档（收紧间距）
   * · 四排等高 =（内容区 − 顶部间距 − 叠卡占用 − 提示条 − 三处行距 − 末排下间距）÷ 4
   * · 叠卡/提示条首帧用预算值，数据渲染后（apply 的 setData 回调）实测重算一次
   * · 滑动/换题不重排：只在 onReady、apply 回调、onResize 三处触发；题干两行+标签单行
   *   已锁定（需求 02.3）→ deck 高度恒定 → tileH 稳定
   * · 2026-12-16 抖动根修三层：①同参热返程短路不重测 ②闭环修正累积+死区（废除
   *   每测清零，根治「拉长↔正常」两态横跳）③安卓胶囊矩形瞬态护栏（异常值不采信）
   */
  measureLayout(force) {
    let win = null
    try {
      win = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync()
    } catch (e0) {}
    if (!win || !win.windowHeight || !win.windowWidth) {
      this.scheduleMeasureRetry() // 审查轮1 P2-4：早退也保持重试链，不再静默断掉
      return
    }
    const wh = win.windowHeight
    const sw = win.windowWidth
    // 需求 03：custom tabBar 后系统不再扣 tabBar 高度（windowHeight 变全屏口径，v0.2.33
    // 截图实测踩坑：844 屏 wh=844 而非旧 731）——组件浮在内容上，量屏必须减去
    // tab 占位（组件高 50px + 底部安全区），否则末排会被 tab bar 遮住
    let tabTotal = 50
    try {
      const sa = win.safeArea
      if (sa && win.screenHeight && win.screenHeight > sa.bottom) {
        tabTotal += win.screenHeight - sa.bottom
      }
    } catch (e1) {}
    // 抖动修复③：安卓返回首页过渡期胶囊矩形可能瞬态（0/异常小值），采信会把 avail
    // 虚大 → tileH 拉长。只在合理区间（40px~屏高1/4）采信，否则沿用上次缓存
    let navBottom = this._navBottom || 64
    try {
      const menu = wx.getMenuButtonBoundingClientRect()
      if (menu && menu.bottom > 40 && menu.bottom < wh * 0.25) {
        navBottom = menu.bottom + 6
        this._navBottom = navBottom
      }
    } catch (e2) {}
    const px = (r) => (r * sw) / 750
    // 叠卡占用（deck 实高 + margin-bottom 厚度 13px）。
    // 实测前用预算 203px（hero ~190 + 叠卡厚度 13）——deck 未渲染时 deckOcc=0 会把
    // tileH 虚大一倍，八卡直接溢出一屏（v0.2.33 截图实测踩坑）；
    // 一旦实测写入 _deckOcc 就以实测为准（deck 结构锁定后高度恒定，预算与实测差 <10px）。
    let deckOcc = this._deckOcc || 203
    let hintH = this._hintH || 0
    // 抖动修复①：同参热返程短路。窗口高/导航沿都没变且已量过一次时，重测只会被
    // 安卓返回过渡期的瞬态矩形污染（还会翻 tileH 状态）——直接跳过。
    // 牌堆重建（跨天换题）会清 _layoutLocked 强制重测；onResize 传 force 绕过。
    if (!force && this._layoutLocked && this._lastLayoutWH === wh && this._lastLayoutNav === navBottom) {
      return
    }
    // 审查轮1 P2-1：测量代际号——重试/apply T2 并发时旧 exec 回调一律作废，
    // 闭环修正（_gridOver 累积）不再被两轮交叠的测量各计一次。
    // seq 放在短路之后：短路 = 参数没变 = 旧测量结果仍可信，不产生新代。
    const seq = (this._measureSeq = (this._measureSeq || 0) + 1)
    try {
      const q = wx.createSelectorQuery().in(this)
      q.select('.jy-deck').boundingClientRect()
      q.select('.jy-grid-cat').boundingClientRect()
      q.exec((rects) => {
        if (seq !== this._measureSeq) return // 过期代：丢弃
        if (rects && rects[0] && rects[0].height) {
          const h = rects[0].height
          const base = this._deckOcc || 203
          // 抖动根修⑦：deckOcc 采信护栏——纪元首测/无缓存无条件采信；
          // 其余只在缓存 ±40% 带内采信（骨架态/转场瞬态矩形不进缓存）
          if (this._deckEpoch || !this._deckOcc || (h > base * 0.6 && h < base * 1.4)) {
            this._deckOcc = h + px(26)
            this._deckEpoch = false
          }
          deckOcc = this._deckOcc
        }
        const gridOk = rects && rects[1] && rects[1].bottom && rects[1].height > 0
        if (gridOk) {
          this._lastLayoutWH = wh
          this._lastLayoutNav = navBottom
          this._layoutLocked = true
          this._measureTries = 0
          clearTimeout(this._measureRetry)
          if (!this._epochMeasured) {
            // 纪元首测：修正量归零，纯公式起步，渲染完成后进修正链
            this._epochMeasured = true
            this._gridOver = 0
            const ep0 = this._epochId || 0
            this.applyLayout(wh, navBottom, deckOcc, hintH, tabTotal, () => {
              // 审查 P2：入口纪元守卫——回调前若已换纪元，旧参数链不认领新纪元
              if ((this._epochId || 0) === ep0) this.correctTileH(wh, navBottom, tabTotal, 0)
            })
          } else {
            this.applyLayout(wh, navBottom, deckOcc, hintH, tabTotal)
          }
        } else {
          // 抖动修复④（2026-12-17）：骨架期/数据渲染未完成时宫格量不到（含 height=0
          // 空宫格），校准静默失败且之后再无触发点（onReady 一次性、锁没上、apply
          // 不再来）——返回首页时 apply 的 400ms 才第一次真量到，tileH 从预算版跳到
          // 实测版（龙哥反馈「点卡片返回后高度乱跳」根因）。量不到就 300ms 步进重试，
          // 渲染完成那一刻收敛上锁，之后热返程短路①生效，不再重测。
          this.scheduleMeasureRetry()
        }
      })
    } catch (e3) {
      this.applyLayout(wh, navBottom, deckOcc, hintH, tabTotal)
      this.scheduleMeasureRetry() // 审查轮1 P2-4：同步异常链路也补重试
    }
  },

  /** 抖动修复④配套：宫格量不到时的 300ms 步进重试（上限 5 次；量到/页面卸载即止） */
  scheduleMeasureRetry() {
    if (this._unloaded) return
    if ((this._measureTries || 0) >= 5) return
    this._measureTries = (this._measureTries || 0) + 1
    clearTimeout(this._measureRetry)
    this._measureRetry = setTimeout(() => {
      if (!this._unloaded) this.measureLayout()
    }, 300)
  },

  /** 抖动根修⑧：渲染反馈修正链——setData 回调（渲染完成）后再量下一轮，
   * 最多 3 轮；废掉「定时器代际撞旧布局重复补刀」（过矮根因）。
   * 输入没变时每轮 adj 相同终点相同 → 同参恒定输出；epoch 过期/窗口高漂移即弃链。 */
  correctTileH(wh0, navBottom, tabTotal, round) {
    if (this._unloaded || round >= 3) return
    const ep = this._epochId || 0
    try {
      const q = wx.createSelectorQuery().in(this)
      q.select('.jy-grid-cat').boundingClientRect()
      q.exec((rects) => {
        if (this._unloaded || ep !== this._epochId) return
        const r = rects && rects[0]
        if (!r || !r.bottom || !(r.height > 0)) return
        let win = null
        try {
          win = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync()
        } catch (e0) {}
        if (!win || !win.windowHeight) return
        // 窗口高漂移 >1px：本轮测量基准不可信，弃链（onResize 会开新纪元重收敛）
        if (Math.abs(win.windowHeight - wh0) > 1) return
        const sw = win.windowWidth || 375
        const px = (v) => (v * sw) / 750
        const over = r.bottom - (wh0 - tabTotal - px(40))
        const prev = this._gridOver || 0
        let adj = 0
        if (over > 1) adj = Math.ceil(over / 4)
        else if (over < -6 && prev > 0) adj = Math.floor(over / 4) // 负值：回收过压
        if (!adj) return // 死区：已收敛
        this._gridOver = Math.max(0, Math.min(40, prev + adj))
        this.applyLayout(wh0, navBottom, this._deckOcc || 203, 0, tabTotal, () => {
          if (this._epochId === ep) this.correctTileH(wh0, navBottom, tabTotal, round + 1)
        })
      })
    } catch (e) {}
  },

  /** 量屏结果 → 档位 + tile 等高（需求 02.4 公式；02.5 收紧顺序已固化在两档参数里） */
  applyLayout(wh, navBottom, deckOcc, hintH, tabTotal, onDone) {
    // 内容底 = tab bar 上沿；页面 padding-bottom 已含末排下间距 20px + tab 占位
    const avail = wh - navBottom - (tabTotal || 50)
    if (avail <= 0) {
      if (onDone) onDone() // 审查 P2：极小屏兑底，别让修正链静默断头
      return
    }
    // 常规档固定间距（px）：顶部 14 + 三处行距 36（deck→grid 12 / grid 行 gap 12 / mod→cat 12）+ 末排下 20
    let rowH = (avail - 14 - 36 - 20 - deckOcc - hintH) / 4
    let compactMode = rowH < 72 // 常规间距放不下 tile 内容自然高（~72px）→ 紧凑档
    if (compactMode) {
      // 紧凑档：顶部 8 + 三处行距 15（5px×3）+ 末排下 20；compact hero 省 ~15px（padding 8 + 按钮 7）
      rowH = (avail - 8 - 15 - 20 - (deckOcc - 15) - hintH) / 4
    }
    const tileH = Math.min(Math.max(0, Math.round(rowH)), 160) - (this._gridOver || 0)
    const patch = {}
    if (compactMode !== this.data.compact) patch.compact = compactMode
    if (tileH > 0 && tileH !== this.data.tileH) patch.tileH = tileH
    if (Object.keys(patch).length) {
      if (onDone) {
        // 审查 P1：setData 回调部分环境不触发（v0.2.33 踩坑实录，同 657 行）——
        // 修正链推进不能单押回调，350ms 看门狗兑底，幂等 fire
        let fired = false
        const fire = () => {
          if (fired) return
          fired = true
          clearTimeout(watchdog)
          onDone()
        }
        const watchdog = setTimeout(fire, 350)
        this.setData(patch, fire)
      } else {
        this.setData(patch)
      }
    } else if (onDone) onDone()
  },

  onShow() {
    theme.apply(this) // 主题同步：切换主题后回页即时生效
    // 抖动根修⑩：窗口参数漂移检测——旋转/分屏发生在别的页面时 home 收不到
    // onResize，热返程不测量的纪律会让旧 tileH 留在新窗口上；漂移 >1px 即开
    // 新纪元重收敛（纯公式 + ≤3 轮修正，同参恒定，不引抽签）
    try {
      const win = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync()
      let drifted = false
      if (win && win.windowHeight && this._lastLayoutWH &&
          Math.abs(win.windowHeight - this._lastLayoutWH) > 1) drifted = true
      if (!drifted && this._lastLayoutNav) {
        try {
          const menu = wx.getMenuButtonBoundingClientRect()
          // 胶囊沿变了也会让旧 tileH 失配；误判无害（同参重算结果相同不可见）
          if (menu && menu.bottom > 40 && Math.abs(menu.bottom + 6 - this._lastLayoutNav) > 1) drifted = true
        } catch (e2) {}
      }
      if (drifted) {
        this._epochId = (this._epochId || 0) + 1
        this._epochMeasured = false
        this._deckEpoch = true
        this._layoutLocked = false
        this._measureTries = 0
        this.measureLayout(true) // 审查 P2：load 失败也有兑底，不押注 load 成功
      }
    } catch (e) {}
    // 需求 03：custom tabBar 路由/主题同步（组件自渲染，原生 setTabBarItem 已停用）
    if (typeof this.getTabBar === 'function' && this.getTabBar()) {
      this.getTabBar().sync(theme.current())
    }
    this.refreshThemeIcons() // 图标描边色在 SVG 里，跟着主题换
    this.load()
  },

  onHide() {
    this.clearSplashTimers()
    // 审查 F-34：开屏未播完就切后台，定时器已清——回前台别让开屏卡住不消失
    if (this.data.splashShow) {
      this.setData({ splashShow: false, splashLeaving: false, splashSkipHint: false })
    }
  },

  onUnload() {
    this._unloaded = true
    this.clearSplashTimers()
    clearTimeout(this._measureT2)
    clearTimeout(this._measureRetry)
    clearTimeout(this._resizeT)
    clearTimeout(this._deckFlyT)
    clearTimeout(this._deckWatchT)
    if (this._onCopyChange) copy.offChange(this._onCopyChange)
  },

  /* ══════════ 批B：界面文案 override + 启动公告 ══════════ */

  // 冷启动拉一次 /v1/app-config（60s 缓存 + inflight 去重）：ui_copy 灌 copy.js
  // （applyUICopy 内 notify → applyCopyToData 刷新已渲染页面），announcement 走版本号去重弹窗。
  // 失败静默：文案回落内置默认，公告下次启动再查，不阻塞首页主流程。
  initAppContent() {
    this._onCopyChange = () => this.applyCopyToData()
    copy.onChange(this._onCopyChange)
    this.applyCopyToData()
    api.getAppConfig().then((cfg) => {
      if (this._unloaded || !cfg || typeof cfg !== 'object') return
      if (cfg.ui_copy) copy.applyUICopy(cfg.ui_copy)
      this.maybeShowAnnouncement(cfg.announcement)
    }).catch(() => {})
  },

  applyCopyToData() {
    const patch = {
      gateCopy: {
        title: copy.GATE_COPY.title,
        perks: copy.GATE_COPY.perks.slice(),
        codeLabel: copy.GATE_COPY.codeLabel,
        cta: copy.GATE_COPY.cta
      },
      homeCopy: { heroChip: copy.HOME_COPY.heroChip, reviewChip: copy.HOME_COPY.reviewChip }
    }
    // 模块卡已有服务端数据时按新文案重排一遍（enrichModules 幂等；_homeModules
    // 是 load() 存的原始列表，缺省时用当前 data 也能算出同样结果）
    if ((this.data.modules || []).length) {
      patch.modules = enrichModules(this._homeModules || this.data.modules, this._newSet)
    }
    this.setData(patch)
  },

  maybeShowAnnouncement(ann) {
    if (!ann || typeof ann !== 'object' || !ann.enabled || !ann.title) return
    const seen = Number(wx.getStorageSync('ann_seen_v') || 0)
    const version = Number(ann.version || 0)
    if (version <= seen) return
    this.setData({ annShow: true, annTitle: ann.title, annBody: ann.body || '', annVersion: version })
  },

  onAnnClose() {
    // 点「我知道了」记下版本号：同一版本不再弹（后台重新「启动通知」= 新版本 = 全员重弹）
    if (this.data.annVersion > 0) wx.setStorageSync('ann_seen_v', this.data.annVersion)
    this.setData({ annShow: false })
  },

  /* ══════════ 开屏层（A）══════════ */
  // 每次冷启动都播（2026-12-11 主人反馈：每天一次会让开屏几乎永远看不见——小程序热启动
  // 不走 onLoad，只有杀进程/杀微信重开才到这里，同一次冷启动内 onShow 不重播）。
  // 不调 hideTabBar（原生导航与胶囊不受影响），不阻塞数据加载。
  startSplash() {
    this.setData({ splashShow: true, splashLeaving: false, splashSkipHint: false })
    this._splashT1 = setTimeout(() => {
      this.setData({ splashSkipHint: true })
    }, 700)
    this._splashT2 = setTimeout(() => {
      this.leaveSplash()
    }, SPLASH_MS)
  },

  // 点任意处跳过
  skipSplash() {
    if (!this.data.splashShow || this.data.splashLeaving) return
    this.leaveSplash()
  },

  // 谢幕：先播上掀动画，结束后移除节点
  leaveSplash() {
    if (!this.data.splashShow) return
    this.setData({ splashLeaving: true })
    this._splashT3 = setTimeout(() => {
      this.setData({ splashShow: false, splashLeaving: false })
    }, 420)
  },

  clearSplashTimers() {
    ;[this._splashT1, this._splashT2, this._splashT3].forEach((t) => {
      if (t) clearTimeout(t)
    })
    this._splashT1 = this._splashT2 = this._splashT3 = null
  },

  /* ══════════ 加载 ══════════ */
  // 需求 02.1（2026-12-14）：首页下拉刷新已关（home.json enablePullDownRefresh:false），
  // 原 fromPull 参数链与 stopPullDownRefresh 收尾一并清理（死代码）
  load(fresh) {
    const that = this
    const seq = (this._seq = (this._seq || 0) + 1)
    const force = !!fresh
    // 首次进入显示骨架；之后每次回到首页静默刷新，保留已有内容不闪白
    if (!this.data.hasData && !force) this.setData({ loading: true, failed: false })
    api
      // 先确保有登录态再发请求：冷启动无 token 时省掉一轮「401 → 重登 → 重放」
      .ensureLogin()
      .catch(() => {})
      .then(() =>
        Promise.all([
          api.gate({ fresh: force }).catch(() => null),
          // 403 gate_locked 也是 reject：接住错误对象交给下面按门禁态渲染，别让它把 Promise.all 打翻进失败态
          api.home({ fresh: force }).catch((err) => err)
        ])
      )
      .then(([gate, home]) => {
        if (that._unloaded || seq !== that._seq) return
        // 批1 v2：/v1/home 已摘门禁（橱窗），gate_locked 特判随之移除
        if (!home || home.error || home.code) {
          that.setData({ loading: false, failed: true })
          return
        }
        that.apply(home, gate)
      })
      .catch(() => {
        if (that._unloaded || seq !== that._seq) return
        that.setData({ loading: false, failed: true })
      })
  },

  onRetry() {
    this.setData({ failed: false })
    if (!this.data.hasData) this.setData({ loading: true })
    this.load(true)
  },

  /* ══════════ 换题（B）══════════ */
  // 点卡 / 点按钮 / 左右滑都走这里。
  // 去重两条：_swallowTap（滑完吞掉 click）、_swapBusy（连点只出一题）。
  //
  // 【2026-12-11 修正·去预取】原先进页先悄悄调一次 /v1/content/daily/swap 预取进池，
  // 但该接口是「写」接口：预取会提前把服务端 user_daily 指到下一题，于是
  //   ①首页卡面（GET /v1/home 的旧题）与服务端当前题不一致；
  //   ②从卡面进详情页再点「换一题」，服务端可能又换回用户眼前这道题（墨菲 M37 实测 5→5，
  //     「换了等于没换」）；
  //   ③每次进首页都烧一次换题额度（服务端限流 10 次/分钟）。
  // 候选接口另审另批之前，客户端不做预取：一次点击一次服务端换题，卡面给乐观反馈。

  // 真正的换题动作（点卡/点按钮/滑动手势三路共用；连点只出一题）
  doSwap() {
    const that = this
    if (this._swapBusy) return
    this._swapBusy = true
    this.requestSwap().then(() => {
      that._swapBusy = false
    })
  },

  // 真去服务端换一题（池空且没有在途补池时走这里）
  requestSwap() {
    const that = this
    this.setData({ swapping: true })
    return api
      .swapDaily()
      .then((daily) => {
        // 服务端 user_daily 已改：作废 /v1/home 短缓存，回页/刷新不再命中旧题
        // （审查 A4：与 topic-detail.switchTopic 同接口却只在这边漏了 invalidate）
        api.invalidate('/v1/home')
        // 拍板 D3（2026-12-15）：池空静默——不再弹「没有更多题目了」，卡片已回弹原位
        if (!daily || !daily.id) return
        // 需求04：老路径（无预取）换题同样把被换下的题压入回看栈，与飞出路径同口径
        const prev = that.data.dailyTopic
        if (prev && prev.id && prev.id !== daily.id) that.pushHist(prev, that.data.dailyTags)
        that.setDaily(daily)
        // 换题后队列失效（当前题变了），重新预取下一批（沉浸式滑动的补给）
        that.loadDeckQueue(daily)
      })
      .catch((err) => {
        const msg = (err && (err.message || (err.data && err.data.message))) || ''
        wx.showToast({
          // v5 拍板 D1-B：429 话术改软引导（限流已放宽到 30 次/分，能弹到这里只剩极限连滑）
          title: msg.indexOf('频繁') >= 0 ? '滑太快啦，先把这道练了～' : '换一题失败，稍后再试',
          icon: 'none'
        })
      })
      .then(() => {
        that.setData({ swapping: false })
      })
  },

  // 统一落题：保留服务端 daily.module（专属池可能换出 scene/story，goDaily 据此分流落对页）
  setDaily(daily) {
    this.setData({
      dailyTopic: {
        module: daily.module || 'topic',
        id: daily.id,
        title: daily.title,
        body: daily.body || daily.desc || '',
        hint: daily.hint || ''
      },
      dailyTags: tagsOf(daily), // 与首载同口径：脏数据（JSON 串/逗号串）不让 wx:for 逐字符渲染
    })
  },

  /* ══════════ 左右滑手势（B · 2026-12-12 堆叠重做）══════════
   * 拖拽跟手/飞出/回弹全部在 WXS 视图层完成（home.wxs，不经过 setData，60fps 丝滑）。
   * JS 只接收尾回调：拖动方向提示、松手提交（换题/进回看/还原）、未达标回弹。
   * 提交走 doSwap（吞点击分支只挂在 goDaily 入口，手势调用链不过它）。
   */
  onDeckDrag(e) {
    const dir = (e && e.dir) || 1
    if (!this.data.swiping) {
      this.setData({ swiping: true, swipeDir: dir })
    } else if (dir !== this.data.swipeDir) {
      this.setData({ swipeDir: dir })
    }
  },

  // WXS 手势开始回调：清吞点击标记（见 home.wxs start）
  onDeckTouch() {
    this._swallowTap = false
  },

  /* ══════════ 交接链（2026-12-15 拍板 A：接力砍单跳 + 看门狗）══════════
   * 旧病：飞出 → 340ms 定时 → 'reset' → WXS 回调 onDeckReset → 轮转 setData 回调里发 'lock'
   *   ——五跳接力，setData 回调在部分环境不触发（v0.2.33 踩坑实录），丢一棒 st.busy 永久 true。
   * 新链：飞出（WXS）→ callMethod（可靠）→ 340ms 后【一次原子 setData：内容轮转 + 解锁标记同包】
   *   → WXS 归位解锁。飞出动画 340ms 内零 setData（渲染重排会把卡冻在半空）。
   * 看门狗：①800ms JS 兜底补发 finishDeckFlight（幂等，_deckFlight 已清则空跑）；
   *   ②WXS start() 时间戳自救（>1.6s 未解锁先 rest 再放行）；③'reset' 阶段整个删除，少两跳。 */

  onDeckCommit(e) {
    const dir = (e && e.dir) || 1
    // 手势达标：吞掉后续可能的 click（防误触就它了）
    this._swallowTap = true
    if (this.data.reviewing && dir > 0) {
      // 需求04：回看态右滑 = 返回新题（还原当前题，不落库、不算新练习）
      this._flightRestore = true
      this._flightReview = false
      this.startDeckFlight()
      return
    }
    this._flightRestore = false
    this._flightReview = false
    // 需求04：右滑出新题——先把飞走的卡压入回看栈（此刻 dailyTopic 还是飞走的那张，
    // 快照必须先于任何内容变更）；落库仍走 commitDeck，口径不变
    this.pushHist(this.data.dailyTopic, this.data.dailyTags)
    const order = this.data.deckOrder || [0, 1, 2]
    const cards = this.data.deckCards || []
    const next = cards[order[1]]
    this._pendingNext = next && next.id ? next : null
    if (this._pendingNext) {
      // 【2026-12-13 沉浸式滑动】后台 commit 落库 + 拉新队列补位（fire-and-forget）
      this.commitDeck(this._pendingNext)
    } else {
      // 队列空（接口不可用或池空）：回落老路径等服务端换题，
      // 内容由 setDaily 上屏，飞行结束 finishDeckFlight 里 alignTopPatch 对齐槽位
      this.doSwap()
    }
    this.startDeckFlight()
  },

  // 没有预取内容时的滑动（2026-12-13）：卡片不飞出，走服务端老路径换题
  onDeckCommitNoNext(e) {
    const dir = (e && e.dir) || 1
    this._swallowTap = true
    this.setData({ swiping: false, swipeDir: 0 })
    // 拍板 D3（2026-12-15）：左滑尽头（无回看历史/回看态左滑）静默回弹，弹窗全删——
    // WXS 已把卡弹回原位；右滑无预取走服务端老路径换题
    if (dir < 0) return
    this.doSwap()
  },

  // 左滑进回看（拍板 D2 单层）：飞出动画已由 WXS 发起，等结束后 L1 槽换上最近划走的题
  onDeckReview() {
    this._swallowTap = true
    this._flightRestore = false
    this._flightReview = true
    this.startDeckFlight()
  },

  // 飞出 340ms（动画时长）后原子交接：内容换好 + 解锁标记（lock<N>）同一包 setData 送达。
  // 主定时器与 800ms 看门狗共用本函数，幂等：_deckFlight 清零后看门狗空跑。
  startDeckFlight() {
    this._deckFlight = true
    clearTimeout(this._deckFlyT)
    this._deckFlyT = setTimeout(() => {
      this.finishDeckFlight()
    }, 340)
    clearTimeout(this._deckWatchT)
    this._deckWatchT = setTimeout(() => {
      this.finishDeckFlight()
    }, 800)
  },

  finishDeckFlight() {
    if (!this._deckFlight) return // 主定时器已送达，看门狗空跑
    this._deckFlight = false
    clearTimeout(this._deckFlyT)
    this._deckFlyT = null
    // 解锁标记递增（lock1/lock2…）：与上一航班值必不同，change:prop 必触发——
    // 快滑二次而补位未回（deckBusy 仍是上个 lockN）时不会因同值丢消息再次卡死
    this._flightSeq = (this._flightSeq || 0) + 1
    const patch = { swiping: false, swipeDir: 0, deckBusy: 'lock' + this._flightSeq }
    if (this._flightReview) {
      this._flightReview = false
      Object.assign(patch, this.reviewEntryPatch())
    } else if (this._flightRestore) {
      this._flightRestore = false
      Object.assign(patch, this.restoreFromReviewPatch())
    } else {
      const next = this._pendingNext
      this._pendingNext = null
      if (next) {
        Object.assign(patch, this.promoteDeckPatch(next))
      } else {
        // 队列空走服务端老路径：内容由 setDaily 上屏（或在途），L1 槽对齐当前题再归位
        Object.assign(patch, this.alignTopPatch())
      }
    }
    this.setData(patch)
  },

  /* ══════════ 左滑回看（需求04 · 拍板 D2 单层 · 2026-12-15）══════════
   * _histStack：右滑换题时飞走的卡（最老→最新，cap 3）；回看=纯本地恢复，零接口不落库。
   * 回看复用牌堆槽位：L1 槽临时换成最近划走的一张（当前题快照进 _reviewFrom），右滑还原。
   * 单层口径：只回看最近划走的一张，不再深入更早的；还原即清快照，历史栈原封不动，
   * 回看完还能再回看。canReview = 栈非空（有划走的题可回看）。 */

  // 飞走的题压入回看栈（cap 3，最老挤掉）；换题（飞出/服务端老路径）两路共用
  pushHist(card, tags) {
    if (!card || !card.id) return
    const hist = this._histStack || []
    const top = hist.length ? hist[hist.length - 1] : null
    if (top && top.card && top.card.id === card.id) return // 连续同题不重复入栈
    if (hist.length >= 3) hist.shift()
    hist.push({
      card: {
        module: card.module || 'topic',
        id: card.id,
        title: card.title,
        body: card.body || '',
        hint: card.hint || ''
      },
      tags: (tags || []).slice()
    })
    this._histStack = hist
    if (!this.data.canReview) this.setData({ canReview: true })
  },

  // 进回看（拍板 D2 单层）：L1 槽换成最近划走的历史卡，当前题快照进 _reviewFrom。
  // 返回 patch 而不直接 setData：换卡必须与解锁标记同包送达（拍板 A 单跳原子交换）
  reviewEntryPatch() {
    const hist = this._histStack || []
    const entry = hist[hist.length - 1]
    const order = this.data.deckOrder || [0, 1, 2]
    const slot = order[0]
    const cards = (this.data.deckCards || []).slice()
    const tags = (this.data.deckTags || []).slice()
    if (!this._reviewFrom) {
      // 快照当前题（L1 槽内容），回看期间 L1 槽临时让给历史卡
      this._reviewFrom = { card: cards[slot] || null, tags: tags[slot] || [] }
    }
    if (!entry) {
      // 理论不可达（WXS 侧 canReview 已闸）：兜底直接退出回看，不留半态
      this._reviewFrom = null
      return { reviewing: false, canReview: hist.length > 0 }
    }
    cards[slot] = entry.card
    tags[slot] = entry.tags || []
    return {
      deckCards: cards,
      deckTags: tags,
      deckLayers: this.buildLayers(cards, tags, order),
      canReview: hist.length > 0,
      reviewing: true
    }
  },

  // 右滑还原：L1 槽换回回看前的当前题（历史栈原封不动，快照清零）
  restoreFromReviewPatch() {
    const saved = this._reviewFrom
    this._reviewFrom = null
    const hist = this._histStack || []
    const order = this.data.deckOrder || [0, 1, 2]
    const slot = order[0]
    const cards = (this.data.deckCards || []).slice()
    const tags = (this.data.deckTags || []).slice()
    if (saved) {
      cards[slot] = saved.card
      tags[slot] = saved.tags || []
    }
    return {
      deckCards: cards,
      deckTags: tags,
      deckLayers: this.buildLayers(cards, tags, order),
      canReview: hist.length > 0,
      reviewing: false
    }
  },

  // 队列空兜底：飞行结束后 L1 槽内容与服务端当前题对齐（换题往返慢于飞出动画时）
  alignTopPatch() {
    const cur = this.data.dailyTopic
    if (!cur || !cur.id || this.data.reviewing) return {}
    const order = this.data.deckOrder || [0, 1, 2]
    const slot = order[0]
    const cards = (this.data.deckCards || []).slice()
    const tags = (this.data.deckTags || []).slice()
    if (cards[slot] && cards[slot].id === cur.id) return {}
    cards[slot] = cur
    tags[slot] = this.data.dailyTags || []
    return {
      deckCards: cards,
      deckTags: tags,
      deckLayers: this.buildLayers(cards, tags, order)
    }
  },

  // 滑动完成（finishDeckFlight 调用）：槽位轮转（内容不变 → 动画连贯不闪）+ 队列下一题填进新的第二层。
  // 返回 patch 而不直接 setData：内容轮转必须与解锁标记同包送达（拍板 A 单跳原子交换）。
  // 对标「稳稳表达」的 flown()：
  //   轮转前 order = [A, B, C]（A 在顶，B/C 在下面）
  //   轮转后 order = [B, C, A] → B 升到顶（B 本来就是 queue[0] = 下一题，内容不用换）
  //   然后把队列里的新题填进新的第二层位（order[1] = C 槽）
  // 关键：轮转只改索引不改内容，所以飞出动画期间屏幕上不会突然换字。
  promoteDeckPatch(next) {
    const cards = (this.data.deckCards || []).slice()
    const order = (this.data.deckOrder || [0, 1, 2]).slice()
    const tags = (this.data.deckTags || []).slice()
    // 轮转：[l2槽, l3槽, l1槽]（原 l1 退到最底层作为深度）
    const newOrder = [order[1], order[2], order[0]]
    // 新内容：槽 order[1] 已经是 next（本来就是 queue[0]），不动；
    // 槽 order[0]（原 l1）内容沉底保留；槽 order[2]（原 l3）待补。
    const newCards = cards.slice()
    const newTags = tags.slice()
    // 补位：轮转后新 L2 已有内容（原 L3 上移），只需要给新 L3 补一道队列题。
    // 新 L3 = newOrder[2] = 原 L1 槽（原题沉底，这槽正好拿来放新题）。
    // 对标「稳稳表达」的 backCards()：队列题逐个上移，一次消费一道。
    if (this._queueRest && this._queueRest.length) {
      const more = this._queueRest.shift()
      newCards[newOrder[2]] = more
      newTags[newOrder[2]] = tagsOf(more)
    }
    return {
      dailyTopic: {
        module: next.module || 'topic',
        id: next.id,
        title: next.title,
        body: next.body || next.desc || '',
        hint: next.hint || ''
      },
      dailyTags: tagsOf(next),
      deckCards: newCards,
      deckTags: newTags,
      deckOrder: newOrder,
      // 一次性把三层描述算好（标签用刚算出的 newTags，不用 this.data 的旧值）
      deckLayers: this.buildLayers(newCards, newTags, newOrder)
    }
  },

  // 重算三层描述（deckOrder/deckCards 变化后调用）
  // 标签数组要显式传：setData 是异步的，this.data.deckTags 此刻可能还是旧值
  refreshLayers() {
    this.setData({
      deckLayers: this.buildLayers(this.data.deckCards || [], this.data.deckTags || [], this.data.deckOrder || [0, 1, 2])
    })
  },

  // 后台确认换题（落库）+ 拉新队列补位（fire-and-forget，失败不回滚 UI）
  commitDeck(daily) {
    const that = this
    api
      .commitDaily(daily)
      .then(() => {
        api.invalidate('/v1/home')
        // 补位：拿新一批队列（排除当前题）
        return api.dailyQueue(3)
      })
      .then((queue) => {
        if (!Array.isArray(queue) || !queue.length) {
          that.setData({ deckBusy: 'noqueue' })
          return
        }
        const cur = that.data.dailyTopic
        const exclude = cur && cur.id ? cur.id : 0
        const clean = queue.filter((q) => q && q.id && (!exclude || q.id !== exclude))
        // 追加到待补位队列（不能覆盖：promoteDeckPatch 可能正在消费）
        // 【轮5性能 P2-1】每次滑动 shift 1 补 3 净增 2 个题目对象，长会话无界累积——
        // 截到 12 道预取上限（牌堆可视 3 层，12 道余量充足）
        that._queueRest = (that._queueRest || []).concat(clean).slice(0, 12)
        // 最底层还空着的话立刻补上（refill）。
        // 这里绝不能去动 L1/L2 槽 —— 那些位置归 promoteDeckPatch 轮转管，
        // 两边同时改会抢槽位，滑出来的题就可能不是队列里的下一道。
        const order = that.data.deckOrder || [0, 1, 2]
        const cards = (that.data.deckCards || []).slice()
        const tags = (that.data.deckTags || []).slice()
        const bottom = order[2]
        // 【轮2性能 P2-5】补位与解锁（deckBusy:'idle'）合并同包：change:prop
        // 与内容轮转一次送达，少一次跨线程 setData
        if (!cards[bottom] && that._queueRest.length) {
          const more = that._queueRest.shift()
          cards[bottom] = more
          tags[bottom] = tagsOf(more)
          that.setData({
            deckCards: cards,
            deckTags: tags,
            deckLayers: that.buildLayers(cards, tags, order),
            deckBusy: 'idle'
          })
        } else {
          // 队列补上了 → 后续滑动继续走「飞出 + 本地换题」
          that.setData({ deckBusy: 'idle' })
        }
      })
      .catch(() => {
        // 落库失败：不影响已显示的新题；下次滑动或刷新时服务端会纠正
      })
  },

  onDeckCancel() {
    this.setData({ swiping: false, swipeDir: 0 })
  },

  noop() {},

  /* ══════════ 门禁 / 数据 ══════════ */
  // 门禁态派生字段（批1 v2）：动作门守卫只看 enabled/activated/memberUiHidden；
  // 整页锁/试用轻提示已随「橱窗+动作弹卡」改造移除（/v1/home 已摘门禁，首页恒可渲染）
  // memberUiHidden = 2026-12-10 审核联动（任务A）：review_mode 开启，或后台手动关「会员入口显示」，
  //   小程序隐藏所有会员/付费相关 UI（弹码卡、激活入口、会员徽章）；老后端无该字段视为显示
  gateView(gate) {
    // 审查 F-03：gate 没拉到时保持 null（fail-open），不能造一个假对象把用户挡在弹卡；
    // 同时判定 gate_enabled 开关（后台关门前端也不应弹卡）。
    if (!gate || gate.error) return null
    const g = gate
    return {
      enabled: !!g.gate_enabled,
      activated: !!g.activated,
      memberUiHidden: !!g.review_mode || g.member_ui_visible === false
    }
  },

  apply(home, gate) {
    const gv = this.gateView(gate)

    // 场景宫格：大类（两行无标点文案在库）+ 线性图标
    // 性能（第 5 轮 S1）：服务端不再全量下发场景，只回每类计数 scene_counts
    const counts = {}
    const order = []
    const sceneCounts = home.scene_counts || {}
    for (const c in sceneCounts) {
      const name = c || '其他场景'
      counts[name] = Number(sceneCounts[c]) || 0
      order.push(name)
    }
    // 龙哥需求 11：服务端 new_modules（新题模块键列表）→ New 徽标 + 点击上报基准
    this._newSet = new Set(home.new_modules || [])
    const newSet = this._newSet

    const catsIn = home.scene_categories || []
    const seen = {}
    const sceneCats = []
    const pushCat = (name, description, iconKey) => {
      if (seen[name] || !counts[name]) return
      seen[name] = true
      const meta = CAT_META[name] || {}
      // 2026-12-10 对齐审计：场景卡两行痛点文案以 copy.SCENE_COPY 为准（demo bank line1/line2 逐字），
      // 后端 description（原「场景大类（网站 xx）」占位文案）不再露出
      const hook = (copy.SCENE_COPY[name] || {}).hooks || description || '对方先开口，你来接话'
      sceneCats.push({
        name: name,
        description: hook,
        iconKey: iconKey || meta.icon,
        iconSvg: (tileIcons()[iconKey || meta.icon] || tileIcons()[CAT_ICON_FALLBACK[0]] || ''),
        // v5 拍板 D3-B：页面内色阶递进——首页 8 卡共四行，modules 占行1（tier1），
        // 场景卡按行分 tier2/3/4（两卡一档），底色从浅到深像语落五练法卡墙一样有旋律
        tier: sceneCats.length < 2 ? 2 : sceneCats.length < 4 ? 3 : 4,
        isNew: newSet.has('scene:' + name)
      })
    }
    // 正本顺序优先（求职面试 C 位起），库里配置好的大类随后，其余按场景归组兜底
    const catsByName = {}
    for (let i = 0; i < catsIn.length; i++) catsByName[catsIn[i].name] = catsIn[i]
    for (let i = 0; i < CAT_ORDER.length; i++) {
      const c = CAT_ORDER[i]
      if (catsByName[c]) pushCat(c, catsByName[c].description)
    }
    for (let i = 0; i < catsIn.length; i++) {
      pushCat(catsIn[i].name, catsIn[i].description)
    }
    // 兜底：库里还没有大类配置时，按场景自身 category 归组
    let fi = 0
    for (let i = 0; i < order.length && sceneCats.length < 8; i++) {
      if (!seen[order[i]]) {
        pushCat(order[i], '', CAT_ICON_FALLBACK[fi++ % CAT_ICON_FALLBACK.length])
      }
    }

    // 需求04（2026-12-15）：deck 重建门卫——同题回页（tab 切走再回/静默刷新）不重建
    // 牌堆，保留用户已滑到的位置与回看栈；仅冷启动或服务端换到别的题（跨天/后台换池/
    // 详情页换题）时重建。换题路径都会同步服务端 user_daily，正常回页 id 一致不触发。
    const cur = this.data.dailyTopic
    const incoming = home.daily_topic || null
    const rebuildDeck = !cur || !incoming || cur.id !== incoming.id
    this._homeModules = home.modules // 批B：文案 override 到位后按原始列表重算卡片
    const patch = {
      loading: false,
      failed: false,
      hasData: true,
      gate: gv,
      modules: enrichModules(home.modules, this._newSet),
      sceneCats: sceneCats
    }
    if (rebuildDeck) {
      // 回看态随重建一并清掉：L1 槽内容即将被覆盖，_reviewFrom 快照作废
      this._reviewFrom = null
      // 抖动修复①配套：牌堆重建（冷启动/跨天换题）后 deck 实高可能变化，
      // 解除热返程短路锁，让 400ms 重测放行；重试计数同帧重置（deck 重建后
      // 渲染同样可能撞上骨架期，重试预算要给足）。抖动根修：重建=新纪元，
      // 修正量归零重收敛，tileH 只由设备参数决定，不继承上一纪元的修正残留。
      // 已知代价：新纪元纯公式起步，rebuild 回首页会有一跳 ~4px（旧收敛值含
      // 修正残留）——这是换掉路径依赖的固有成本，只发生在内容真变时，勿当 bug 修回
      this._epochId = (this._epochId || 0) + 1
      this._epochMeasured = false
      this._deckEpoch = true
      this._layoutLocked = false
      this._measureTries = 0
      patch.dailyTopic = incoming
      patch.dailyTags = tagsOf(incoming)
      if (this.data.reviewing || this.data.canReview) {
        patch.reviewing = false
        patch.canReview = (this._histStack || []).length > 0
      }
    }
    this.setData(patch)

    // 需求 01/02：deck/提示条渲染完成后实测重算四排等高（首帧是预算 203px）。
    // 需求02（2026-12-15）：双定时器收敛为单次校准——60ms 那拍常撞上 deck 首帧布局
    // 中间态，量出的 deckOcc 抖一下、tileH 跟着跳两拍；只留 400ms 一次，此时渲染已稳定，
    // applyLayout 的 patch diff 同值不重复 setData，无跳动感。
    // 抖动根修⑨：热返程（锁有效且非重建）彻底不排测量——返回首页对布局零打扰，
    // 「每返回一次抽一次签」的入口被拆除。只在换题重建/锁未上（骨架期首测未完成）时排。
    clearTimeout(this._measureT2)
    if (rebuildDeck || !this._layoutLocked) {
      this._measureT2 = setTimeout(() => {
        if (!this._unloaded) this.measureLayout()
      }, 400)
    }

    // 预取滑动队列（2026-12-13）：仅重建牌堆时拉；同题回页复用现有队列（不清回看进度）
    if (rebuildDeck) this.loadDeckQueue(incoming)
  },

  /* ══════════ 滑动牌堆队列（2026-12-13 沉浸式滑动）══════════
   * 旧实现：滑动松手 → 调 swapDaily（写接口，服务端抽题+落库）→ 等往返才出新题，
   * 用户看到「卡片飞出后空屏等 0.5–1s」。
   * 新实现：进首页后台预取队列（只读，不落库）→ 滑动纯本地切换（0ms）→
   *          切完后台 commit 落库 + 拉新队列补位。
   * 服务端队列接口挂了也能用：队列空时下两层回落到骨架卡，滑动走老 swapDaily 路径。 */
  loadDeckQueue(current) {
    const that = this
    const cur = current || this.data.dailyTopic
    const exclude = cur && cur.id ? cur.id : 0
    api
      .dailyQueue(3)
      .then((queue) => {
        // 队列首题若与当前题重复（服务端 exclude 未生效的兜底），丢掉它
        const clean = Array.isArray(queue) ? queue.filter((q) => q && q.id && (!exclude || q.id !== exclude)) : []
        // 槽位：0 = 当前题，1 = 下一题，2 = 下下题
        that.setDeck([cur, clean[0] || null, clean[1] || null], that.data.dailyTags)
        // 队列剩余的第三题存起来，下次滑完补位用（不丢）
        that._queueRest = clean.slice(2)
        // 有预取内容 → 滑动走「飞出 + 本地换题」；没有 → 滑动走服务端老路径
        that.setData({ deckBusy: clean[0] ? 'idle' : 'noqueue' })
      })
      .catch(() => {
        that.setDeck([cur, null, null], that.data.dailyTags)
        that.setData({ deckBusy: 'noqueue' })
      })
  },

  // 把三层内容写入 deck（下两层为 null 时渲染骨架卡）
  // tags0：当前题的标签（在 dailyTags 里，dailyTopic 本身不带 tags）
  setDeck(list, tags0) {
    const arr = [list[0] || null, list[1] || null, list[2] || null]
    const tagArr = arr.map((d, i) => (i === 0 ? tags0 || tagsOf(d) : tagsOf(d)))
    // 对抗审查 M1（2026-12-15）：setDeck 语义是「cur 写死索引 0」，但 deckOrder 可能已被
    // promoteDeckPatch 轮转成 [1,2,0] 等——沿用旧 order 会让 L1 显示队列题而非当前题。
    // 整表重写即槽位归零，与索引 0 = 当前题的写法重新对齐。
    // buildLayers 必须拿到刚算好的标签与归零后的 order（setData 是异步的，直接传实参）
    // 【轮2性能 P2-2】内容与层映射合并单包送达，少一次跨线程 setData
    this.setData({
      deckCards: arr,
      deckTags: tagArr,
      deckOrder: [0, 1, 2],
      deckLayers: this.buildLayers(arr, tagArr, [0, 1, 2])
    })
  },

  // 由「层→槽」映射生成 WXML 可遍历的三层描述
  //   layer: l1（顶层实卡）/ l2 / l3（底层）
  //   content: 该层的真实题目（null → 渲染骨架卡）
  buildLayers(cards, tagArr, order) {
    const layers = []
    const names = ['l1', 'l2', 'l3']
    const tags = tagArr || this.data.deckTags || []
    for (let i = 0; i < 3; i++) {
      const slot = order[i]
      const c = cards[slot] || null
      layers.push({
        layer: names[i],
        slot: slot,
        // 保留完整字段（body/hint 后面要用，不能只存标题）
        content: c
          ? {
              title: c.title,
              module: c.module || 'topic',
              id: c.id,
              body: c.body || c.desc || '',
              hint: c.hint || ''
            }
          : null,
        tags: tags[slot] || [],
        cls: '' // jy-hero-busy 已删（对抗审查 P1：opacity 0.72 违反 #18）
      })
    }
    return layers
  },

  /* ══════════ 交互 ══════════ */

  /* ══════════ 动作门（批1 v2：橱窗可看，开练要码）══════════ */

  // 未激活先弹兑换码卡，激活后从原动作继续。
  // fail-open（审查 P1-4）：gate 没拉到（弱网 catch→null）直接放行——服务端建轮次
  // 仍被 practice S1 内部 gate 硬拦，不漏权益；审核态（review_mode / 隐藏会员入口）
  // memberUiHidden=true，守卫本来就放行，审核员完整可玩不弹卡。
  requireActivated(run) {
    const gate = this.data.gate
    if (!gate || !gate.enabled || gate.memberUiHidden || gate.activated) {
      run()
      return
    }
    this._pendingNav = run
    this.setData({ gateSheetOpen: true, gateSheetCode: '', gateSheetErr: '', kbHeight: 0 })
  },

  closeGateSheet() {
    this._pendingNav = null
    this.setData({ gateSheetOpen: false, gateSheetBusy: false, gateSheetErr: '', kbHeight: 0 })
  },

  // 键盘高度跟随（v0.2.41）：adjust-position 已关，弹卡自己平移到键盘上方；
  // 收起时 height=0 复位
  onKbHeight(e) {
    this.setData({ kbHeight: (e && e.detail && e.detail.height) || 0 })
  },

  onGateCodeInput(e) {
    this.setData({ gateSheetCode: e.detail.value })
  },

  gateRedeem() {
    const code = String(this.data.gateSheetCode || '').trim()
    if (!code) {
      this.setData({ gateSheetErr: '请输入兑换码' })
      return
    }
    if (this.data.gateSheetBusy) return
    const that = this
    this.setData({ gateSheetBusy: true, gateSheetErr: '' })
    api
      .ensureLogin()
      .catch(() => {})
      .then(() => api.redeem(code))
      .then((res) => {
        const permanent = !!(res && res.permanent) || String((res && res.member_until) || '') >= '9999'
        wx.showToast({
          title: permanent ? '已开通永久会员' : '激活成功',
          icon: 'success'
        })
        // 审查 P1-5：/v1/gate 有 TTL 缓存，重拉可能仍回未激活 → 本地先置激活，
        // 直接分发 _pendingNav 不再过守卫（否则二次弹卡死循环）
        const gate = that.data.gate
        if (gate) that.setData({ gate: Object.assign({}, gate, { activated: true }) })
        api.invalidate('/v1/gate')
        api.invalidate('/v1/home')
        that.setData({ gateSheetOpen: false, gateSheetBusy: false, gateSheetCode: '', kbHeight: 0 })
        const run = that._pendingNav
        that._pendingNav = null
        if (run) run()
      })
      .catch((err) => {
        that.setData({
          gateSheetBusy: false,
          gateSheetErr: (err && err.message) || '激活失败，请检查兑换码'
        })
      })
  },

  goModule(e) {
    const key = e.currentTarget.dataset.key
    const meta = copy.MODULE_META[key]
    if (!meta) {
      wx.showToast({ title: '这个模块即将上线', icon: 'none' })
      return
    }
    this.requireActivated(() => this._goModule(key, meta))
  },

  _goModule(key, meta) {
    // 龙哥需求 11：进入题库 = 已经看过新题，上报基准并摘掉 New 徽标（上报失败不阻断跳转）
    if (key === 'topic' || key === 'story') {
      // 上报成功后作废 /v1/home 短缓存（TTL_USER=15s）：不然返回首页 apply 用旧
      // new_modules 重建 _newSet，刚摘掉的 New 徽标立刻长回来（审查修正 5）
      api.moduleVisit(key).then(() => api.invalidate('/v1/home')).catch(() => {})
      if (this._newSet && this._newSet.has(key)) {
        this._newSet.delete(key)
        this.setData({
          modules: enrichModules(this.data.modules, this._newSet)
        })
      }
    }
    nav.push(meta.route)
  },

  // 吞掉滑动换题后系统仍可能派发的 click：飞出卡原位正是通栏「就它了」
  // （旧按钮卡同位，按钮删后同位就是它）。置标在 onDeckCommit/onDeckCommitNoNext，
  // 消费在 goDaily，解除在 onDeckTouch（新手势开始）——三处闭环。
  // 【2026-12-11 真机实锤】置标必须在手势回调里，且手势自身调用链不得过吞分支，
  // 否则滑动永远不触发换题（旧 swapDaily 版本就是被吞死的，墨菲 36/36 绿
  // 是因为没人测过手势）。
  goDaily() {
    if (this._swallowTap) {
      this._swallowTap = false
      return
    }
    // 需求04：回看态不进练习——这张是划看过的旧题，右滑返回新题再练
    // （拍板 D3：不再弹提示，静默返回）
    if (this.data.reviewing) return
    const daily = this.data.dailyTopic
    if (!daily) {
      wx.showToast({ title: '今日推荐还没准备好', icon: 'none' })
      return
    }
    // 动作门守卫必须挂在吞分支与 reviewing 之后（审查 P0-1）：滑动换题后系统派发的
    // click 走吞分支，若守卫在最前会截走它 → 锁态用户滑一次弹一次卡
    this.requireActivated(() => this._goDaily(daily))
  },

  _goDaily(daily) {
    const module = daily.module || daily.key || 'topic'
    if (module === 'story') {
      nav.push('/pages/story-detail/story-detail?id=' + daily.id + '&src=daily')
    } else if (module === 'scene') {
      // 推荐的是具体某个场景：直达它的准备页，而不是只跳到分类题库
      nav.push('/pages/prep/prep?module=scene&ref_id=' + daily.id + '&src=daily')
    } else {
      nav.push('/pages/topic-detail/topic-detail?id=' + daily.id + '&src=daily')
    }
  },

  goSceneCat(e) {
    const cat = e.currentTarget.dataset.cat || ''
    this.requireActivated(() => this._goSceneCat(cat))
  },

  _goSceneCat(cat) {
    // 龙哥需求 11：场景大类同口径上报（键 = scene:<大类名>），摘掉该大类的 New 徽标
    const key = 'scene:' + cat
    if (this._newSet && this._newSet.has(key)) {
      api.moduleVisit(key).then(() => api.invalidate('/v1/home')).catch(() => {})
      this._newSet.delete(key)
      this.setData({
        sceneCats: (this.data.sceneCats || []).map((c) => {
          if (c.name !== cat) return c
          return Object.assign({}, c, { isNew: false })
        })
      })
    }
    nav.push('/pages/scenes/scenes?cat=' + encodeURIComponent(cat))
  },

  onShareAppMessage() {
    return {
      title: '每天开口一分钟，越说越清楚｜九言表达训练',
      path: '/pages/home/home'
    }
  }
})
