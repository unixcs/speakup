/**
 * pages/home · 首页 demo 复刻版（2026-12-07 需求方拍板：1:1 复刻 ChatGPT demo，替换 UIv2 正本呈现）
 * 数据来自 GET /v1/home（streak / daily_topic / modules / scenes / scene_categories）。
 * 额度信息在「我的」页（正本首页无额度位）。
 * 结构：顶行问候+打卡 → 今日推荐卡（题干+tag+双按钮 就它了/换一题）→ 选择练习 2 卡（左「复述总结」右「随机话题」）→ 场景模拟 6 卡。
 * 铁律：线性图标走 utils/icons.js（demo path 内联 SVG）；正本顺序与痛点文案不可动。
 * 正常态的呈现与 demo 一致；骨架 / 失败态只在首次加载未完成或接口失败时出现。
 */
const api = require('../../utils/api')
const copy = require('../../utils/copy')
const icons = require('../../utils/icons')
const nav = require('../../utils/nav')
const refUtil = require('../../utils/ref')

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
/** 推荐卡的标签：服务端给的是数组，脏数据可能是 JSON 串或逗号串（别让 wx:for 去遍历字符串） */
function tagsOf(daily) {
  const t = daily && daily.tags
  if (Array.isArray(t)) return t.map((x) => String(x))
  return refUtil.normalizeTags(t)
}

function greeting() {
  // demo 口径：三段时段问候（2026-12-07 拍板 1:1）
  const h = new Date().getHours()
  if (h < 12) return '早上好'
  if (h < 18) return '下午好'
  return '晚上好'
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

function topicCard(t) {
  return {
    module: 'topic',
    id: t.id,
    title: t.title,
    body: t.body,
    hint: t.hint || ''
  }
}

Page({
  data: {
    loading: true,
    failed: false,
    hasData: false, // 拿到过一次数据之后，刷新失败只出顶部轻提示，不整页打回失败态
    swapping: false,
    greeting: greeting(),
    streak: 0,
    dailyTopic: null,
    dailyTags: [],
    modules: [],
    sceneCats: [],
    // 批次D：门禁态（gate_enabled 且未激活且试用用尽 → 显示未激活卡）
    gate: null,
    icons: icons.ICONS
  },

  onShow() {
    this.load()
  },

  onPullDownRefresh() {
    this.load(true)
  },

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

  // 换一题（PRD v2 §2）：服务端从今日推荐专属题池换，排除当前题不紧邻重复；
  // 结果保持到再次换题或次日（重进首页不会变回原题）。
  swapDaily() {
    const that = this
    if (this.data.swapping) return
    this.setData({ swapping: true })
    api
      .swapDaily()
      .then((daily) => {
        // 服务端 user_daily 已改：作废 /v1/home 短缓存，回页/刷新不再命中旧题
        // （审查 A4：与 topic-detail.switchTopic 同接口却只在这边漏了 invalidate）
        api.invalidate('/v1/home')
        if (!daily || !daily.id) {
          wx.showToast({ title: '没有更多题目了', icon: 'none' })
          return
        }
        // 保留服务端 daily.module：专属池可能换出 scene/story，goDaily 据此分流落对页
        // （审查修正 8：原强转 topicCard 会让换出的场景点「就它了」落 404 失败页）
        that.setData({
          dailyTopic: {
            module: daily.module || 'topic',
            id: daily.id,
            title: daily.title,
            body: daily.body || daily.desc || '',
            hint: daily.hint || ''
          },
          dailyTags: tagsOf(daily) // 与首载同口径：脏数据（JSON 串/逗号串）不让 wx:for 逐字符渲染
        })
      })
      .catch(() => {
        wx.showToast({ title: '换一题失败，稍后再试', icon: 'none' })
      })
      .then(() => {
        that.setData({ swapping: false })
      })
  },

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
    const streak = Number(home.streak || 0)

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
      greeting: greeting(),
      streak: streak,
      gate: gv,
      dailyTopic: home.daily_topic || null,
      dailyTags: tagsOf(home.daily_topic),
      modules: enrichModules(home.modules, this._newSet),
      sceneCats: sceneCats
    })
  },

  /* ---------- 交互 ---------- */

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
