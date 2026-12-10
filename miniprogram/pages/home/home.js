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
// 换题手势阈值（px，与 rpx 混用会算错；这里统一用 px）
const SWIPE_THRESHOLD = 48
const SWIPE_AXIS_LOCK = 10

/** 推荐卡的标签：服务端给的是数组，脏数据可能是 JSON 串或逗号串（别让 wx:for 去遍历字符串） */
function tagsOf(daily) {
  const t = daily && daily.tags
  if (Array.isArray(t)) return t.map((x) => String(x))
  return refUtil.normalizeTags(t)
}

/** 今日日期键：开屏「每天一次」的记号 */
function todayKey() {
  const d = new Date()
  const p = (n) => String(n).padStart(2, '0')
  return '' + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate())
}

// 龙哥需求 11（2026-12-10）：new_modules 键集合 → 「New」徽标判定。
// scene 的键是 'scene:<大类名>'（宫格大类逐个判）；模块卡里的 scene 入口不显示（精确到大类才有意义）。
function enrichModules(list, newSet) {
  const out = (list || []).map((m) => {
    const key = m.module || m.key || m.name || ''
    const meta = copy.MODULE_META[key] || {}
    return {
      key: key,
      title: m.title || meta.label || key,
      // demo 两行痛点文案优先（copy.js homeDesc = demo 逐字），后端单行 description 不再用
      desc: meta.homeDesc || m.desc || m.description || m.subtitle || '',
      iconSvg: icons.ICONS[meta.icon || 'book'] || '',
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
    dailyTopic: null,
    dailyTags: [],
    dailyExpanded: false,
    modules: [],
    sceneCats: [],
    // 开屏层（2026-12-11）：初始就为 true —— 首帧直接是开屏，不闪一下骨架再盖上来；
    // startSplash() 里若今天已看过会立即关掉
    splashShow: true,
    splashLeaving: false,
    splashSlogan: SPLASH_SLOGAN,
    splashSkipHint: false,
    // 手势：swipeX 为跟手位移（px），swipeDir 决定提示方向
    swipeX: 0,
    swiping: false,
    swipeDir: 0,
    // 批次D：门禁态（gate_enabled 且未激活且试用用尽 → 显示未激活卡）
    gate: null,
    icons: icons.ICONS
  },

  onLoad() {
    this.startSplash()
  },

  onShow() {
    theme.apply(this) // 主题同步：切换主题后回页即时生效
    this.load()
  },

  onHide() {
    this.clearSplashTimers()
  },

  onUnload() {
    this.clearSplashTimers()
  },

  onPullDownRefresh() {
    this.load(true)
  },

  /* ══════════ 开屏层（A）══════════ */
  // 每天首启播一次：storage 记号 jy_splash_seen_<YYYYMMDD>。
  // 不调 hideTabBar（原生导航与胶囊不受影响），不阻塞数据加载。
  startSplash() {
    const key = 'jy_splash_seen_' + todayKey()
    let seen = false
    try {
      seen = !!wx.getStorageSync(key)
    } catch (e) {
      seen = false
    }
    if (seen) {
      // 今天已经开过了：首帧直接撤掉（否则会闪一帧开屏）
      this.setData({ splashShow: false })
      return
    }
    try {
      wx.setStorageSync(key, 1)
    } catch (e) {
      // 存不进去也不影响使用，只是今天会重复播
    }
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
  load(fromPull, fresh) {
    const that = this
    const seq = (this._seq = (this._seq || 0) + 1)
    const force = !!(fromPull || fresh)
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
        if (seq !== that._seq) {
          if (fromPull) wx.stopPullDownRefresh() // 被后到的 onShow 加载取代：下拉动画也要收起
          return
        }
        if (fromPull) wx.stopPullDownRefresh()
        // 门禁锁死时 /v1/home 403 gate_locked：不算网络失败，按门禁态渲染未激活卡
        if (home && home.code === 'gate_locked') {
          that.applyGateOnly(gate)
          return
        }
        if (!home || home.error || home.code) {
          that.setData({ loading: false, failed: true })
          return
        }
        that.apply(home, gate)
      })
      .catch(() => {
        if (seq !== that._seq) {
          if (fromPull) wx.stopPullDownRefresh()
          return
        }
        if (fromPull) wx.stopPullDownRefresh()
        that.setData({ loading: false, failed: true })
      })
  },

  onRetry() {
    this.setData({ failed: false })
    if (!this.data.hasData) this.setData({ loading: true })
    this.load(false, true)
  },

  /* ══════════ 换题（B）══════════ */
  // 点卡 / 点按钮 / 左右滑都走这里。池里有题 = 零等待秒切；池空 = 直接问服务端。
  // 三条去重：_swallowTap（滑完吞掉 click）、_swapBusy（连点只出一题）、_refillPromise（补池在途时排队等它）
  swapDaily() {
    const that = this
    if (this._swallowTap) {
      // 刚刚滑过：吞掉这次点击，别把「换题」变成误触「就它了」
      this._swallowTap = false
      return
    }
    if (this._swapBusy) return
    const pooled = this._pool && this._pool.length ? this._pool.shift() : null
    if (pooled) {
      this.setDaily(pooled)
      this.refillPool()
      return
    }
    // 池空但补池在途：等它回来再取（而不是把用户的点击吞掉）
    this._swapBusy = true
    const pending = this._refillPromise
    const chain = pending
      ? pending.then(() => {
          const p2 = that._pool && that._pool.length ? that._pool.shift() : null
          if (p2) {
            that.setDaily(p2)
            that.refillPool()
            return null
          }
          return that.requestSwap()
        })
      : this.requestSwap()
    Promise.resolve(chain).then(() => {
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
        if (!daily || !daily.id) {
          wx.showToast({ title: '没有更多题目了', icon: 'none' })
          return
        }
        that.setDaily(daily)
      })
      .catch((err) => {
        const msg = (err && (err.message || (err.data && err.data.message))) || ''
        wx.showToast({
          title: msg.indexOf('频繁') >= 0 ? '换题太频繁，稍后再试' : '换一题失败，稍后再试',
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
      dailyExpanded: false
    })
  },

  // 预取：进页后悄悄拉一题进池，第一次左右滑零等待。
  // 限制：每页只预取一次（onShow 每次都拉会撞服务端 10 次/分钟限流），失败静默。
  refillPool() {
    if (this._refillPromise) return this._refillPromise
    this._refillPromise = api
      .swapDaily()
      .then((daily) => {
        if (daily && daily.id) {
          if (!this._pool) this._pool = []
          if (this._pool.length < 2) this._pool.push(daily)
        }
        return daily
      })
      .catch(() => null)
      .then((daily) => {
        this._refillPromise = null
        return daily
      })
    return this._refillPromise
  },

  // 题干展开/收起：默认两行，短屏大字下点开看全文
  toggleDailyExpand() {
    this.setData({ dailyExpanded: !this.data.dailyExpanded })
  },

  /* ══════════ 左右滑手势（B）══════════ */
  // 用 bind（不 catch）touchmove：纵向滚动仍由页面原生处理；我们只认横向。
  onCardTouchStart(e) {
    const t = e.touches && e.touches[0]
    if (!t) return
    this._touch = {
      x: t.clientX,
      y: t.clientY,
      t: Date.now(),
      axis: '',
      moved: false
    }
  },

  onCardTouchMove(e) {
    const t = e.touches && e.touches[0]
    const st = this._touch
    if (!t || !st) return
    const dx = t.clientX - st.x
    const dy = t.clientY - st.y
    if (!st.axis) {
      // 先锁主轴：横向意图明确才接管，纵向滑动一律放行给页面滚动
      if (Math.abs(dx) < SWIPE_AXIS_LOCK && Math.abs(dy) < SWIPE_AXIS_LOCK) return
      st.axis = Math.abs(dx) > Math.abs(dy) ? 'x' : 'y'
      if (st.axis === 'y') return
    }
    if (st.axis !== 'x') return
    st.moved = true
    // 阻尼跟手：位移越大阻力越大（别把卡片拖出屏幕）
    const damp = dx / (1 + Math.abs(dx) / 420)
    const now = Date.now()
    if (!st.last || now - st.last > 40) {
      st.last = now
      this.setData({ swipeX: Math.round(damp), swiping: true, swipeDir: damp > 0 ? 1 : -1 })
    } else {
      // 节流窗口内也更新方向，保证提示不迟钝
      if ((damp > 0 ? 1 : -1) !== this.data.swipeDir) {
        this.setData({ swipeDir: damp > 0 ? 1 : -1 })
      }
    }
  },

  onCardTouchEnd(e) {
    const st = this._touch
    this._touch = null
    if (!st || st.axis !== 'x' || !st.moved) {
      this.resetSwipe()
      return
    }
    const t = e.changedTouches && e.changedTouches[0]
    const dx = t ? t.clientX - st.x : this.data.swipeX
    if (Math.abs(dx) >= SWIPE_THRESHOLD) {
      this._swallowTap = true // 滑完这次的 click 要吞掉
      this.resetSwipe()
      this.swapDaily()
    } else {
      this.resetSwipe()
    }
  },

  onCardTouchCancel() {
    this.resetSwipe()
  },

  // 复位：松手未达阈值 → 回弹（CSS transition 负责补间）
  resetSwipe() {
    this.setData({ swipeX: 0, swiping: false, swipeDir: 0 })
  },

  noop() {},

  /* ══════════ 门禁 / 数据 ══════════ */
  // 门禁态派生字段：wxml 只看 locked/showTrial/memberUiHidden，不直接比数字
  // locked = 门禁开 && 未激活 && 试用用尽（此时内容接口 403，页面只剩未激活卡）
  // showTrial = 门禁开 && 未激活 && 还有试用余量（内容照常放行，只挂轻提示）
  // memberUiHidden = 2026-12-10 审核联动（任务A）：review_mode 开启，或后台手动关「会员入口显示」，
  //   小程序隐藏所有会员/付费相关 UI（门禁卡、激活按钮、试用余量、会员徽章）；老后端无该字段视为显示
  gateView(gate) {
    const g = gate || {}
    const enabled = !!g.gate_enabled
    const activated = !!g.activated
    const total = Number(g.free_trial_total || 0)
    const left = Math.max(0, Number(g.free_trial_left || 0))
    const memberUiHidden = !!g.review_mode || g.member_ui_visible === false
    return {
      enabled: enabled,
      activated: activated,
      locked: enabled && !activated && left <= 0,
      showTrial: enabled && !activated && left > 0,
      memberUiHidden: memberUiHidden,
      trialLeft: left,
      trialTotal: total
    }
  },

  applyGateOnly(gate) {
    // 内容接口被门禁拦下：只渲染门禁卡（骨架/旧内容都不再展示，防止抓包残留）。
    // gate 查询恰好也失败时按 locked 兜底：内容接口 403 已是既成事实，别渲染成空内容页。
    const gv = this.gateView(gate)
    if (!gate || !gv.locked) gv.locked = true
    this.setData({
      loading: false,
      failed: false,
      hasData: true,
      gate: gv,
      dailyTopic: null,
      dailyTags: [],
      modules: [],
      sceneCats: []
    })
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
        iconSvg: icons.ICONS[iconKey || meta.icon] || icons.ICONS[CAT_ICON_FALLBACK[0]] || '',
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

    this.setData({
      loading: false,
      failed: false,
      hasData: true,
      gate: gv,
      dailyTopic: home.daily_topic || null,
      dailyTags: tagsOf(home.daily_topic),
      modules: enrichModules(home.modules, this._newSet),
      sceneCats: sceneCats
    })

    // 首屏拿到题后预取一题进池：第一次左右滑零等待（每页只预取一次，防撞限流）
    if (!this._prefetched && home.daily_topic) {
      this._prefetched = true
      this.refillPool()
    }
  },

  /* ══════════ 交互 ══════════ */

  goActivate() {
    // me 是 tab 页：switchTab + 全局标记触发自动弹窗（需求 2）
    getApp().globalData.pendingRedeem = true
    wx.switchTab({ url: '/pages/me/me' })
  },

  goModule(e) {
    const key = e.currentTarget.dataset.key
    const meta = copy.MODULE_META[key]
    if (!meta) {
      wx.showToast({ title: '这个模块即将上线', icon: 'none' })
      return
    }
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

  goDaily() {
    const daily = this.data.dailyTopic
    if (!daily) {
      wx.showToast({ title: '今日推荐还没准备好', icon: 'none' })
      return
    }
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
