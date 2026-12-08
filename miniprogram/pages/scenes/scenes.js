/**
 * pages/scenes · 场景题库（demo scene-bank-page 1:1 复刻，2026-12-07）
 * 数据：GET /v1/scenes → [{id,title,description,opener,tips[],category}]
 *       GET /v1/growth/checkins?module=scene → ref_ids（已练判定 = 完成打卡，2026-12-07 拍板；
 *       reviewd 未打卡不算，见 growth/history 并存口径）
 * 入口：首页场景卡 ?cat=大类名（demo 对应单场景题库）；无参兜底全量。
 * 点行 → prep 页（PRD 2.4 详情页：第 X/总题数、对方开场绿卡、换一题、开始回应）。
 * 主题：demo 场景域换米色纸 --paper:#F3F2ED / --ink:#17382E / muted #61716A。
 */
const api = require('../../utils/api')
const session = require('../../utils/session')
const refUtil = require('../../utils/ref')
const nav = require('../../utils/nav')

Page({
  data: {
    loading: true,
    failed: false,
    catLabel: '场景模拟',
    randomSub: '抽一个场景，练习如何回应',
    total: 0,
    doneCount: 0,
    status: 'all', // all | done
    query: '',
    list: [],
    shown: []
  },

  onLoad(options) {
    let cat = ''
    try {
      cat = decodeURIComponent((options && options.cat) || '')
    } catch (e) {
      // 类目名里有未转义的 % 时 decodeURIComponent 会抛 URIError：原样使用即可
      cat = String((options && options.cat) || '')
    }
    const catLabel = cat || '场景模拟'
    this.setData({
      catLabel: catLabel,
      randomSub: catLabel === '公开表达' ? '抽一个发言场合，练习当众表达' : '抽一个场景，练习如何回应'
    })
    wx.setNavigationBarTitle({ title: cat ? catLabel + ' · 题库' : '场景模拟' })
    this.load()
  },

  onShow() {
    // 从准备 / 录音页练完回来：「已练」标记和计数要刷新（题库本身走缓存，只重拉记录）
    // 首载还没就绪时不重拉：applyDone 会落在未就绪的 this.all 上，标记丢到下次 onShow 才恢复
    if (this._shownOnce && this.all) this.refreshDone()
    this._shownOnce = true
  },

  refreshDone() {
    const that = this
    api
      .growthCheckins('scene', { fresh: true })
      .then((res) => that.applyDone((res && res.ref_ids) || []))
      .catch(() => {})
  },

  /** refIds = 打卡过的场景 id 集合（「已练」= 完成打卡）：据此标出练过的场景 */
  applyDone(refIds) {
    const doneSet = {}
    for (let i = 0; i < refIds.length; i++) doneSet[refIds[i]] = true
    this.all = (this.all || []).map((s) => Object.assign({}, s, { done: Boolean(doneSet[s.id]) }))
    this.setData({ doneCount: this.all.filter((x) => x.done).length })
    this.apply()
  },

  load() {
    const that = this
    this.setData({ loading: true, failed: false })
    api
      // 先确保有登录态再发请求：冷启动无 token 时省掉一轮「401 → 重登 → 重放」
      .ensureLogin()
      .catch(() => {})
      .then(() =>
        Promise.all([api.scenes().catch(() => null), api.growthCheckins('scene').catch(() => null)])
      )
      .then((res) => {
      const raw = res[0]
      if (!raw) {
        that.setData({ loading: false, failed: true })
        return
      }
      const cat = that.data.catLabel
      const pool = cat === '场景模拟' ? raw : raw.filter((s) => (s.category || '') === cat)
      // 后端 handleCheckins 返回 key 为 ref_ids（打卡口径，非 history 的 reviewed 记录）
      const records = (res[1] && res[1].ref_ids) || []
      const list = []
      const rawById = {}
      for (let i = 0; i < pool.length; i++) {
        const s = pool[i]
        const tips = Array.isArray(s.tips) ? s.tips : []
        const preview = s.opener && s.opener !== s.title ? s.opener : (tips[0] || '')
        rawById[s.id] = s
        list.push({
          id: s.id,
          title: s.title || '',
          preview: preview,
          done: false,
          index: i + 1
        })
      }
      that.rawById = rawById
      that.all = list
      that.setData({ loading: false, failed: false, total: list.length })
      that.applyDone(records)
    }).catch(() => that.setData({ loading: false, failed: true }))
  },

  apply() {
    const status = this.data.status
    const query = (this.data.query || '').trim().toLowerCase()
    let shown = (this.all || [])
    if (status === 'done') shown = shown.filter((s) => s.done)
    if (query) {
      shown = shown.filter((s) =>
        (s.title || '').toLowerCase().indexOf(query) >= 0 ||
        (s.preview || '').toLowerCase().indexOf(query) >= 0)
    }
    // 序号随当前筛选重排（demo item.index 语义）
    shown = shown.map((s, i) => ({ index: i + 1, id: s.id, title: s.title, preview: s.preview, done: s.done }))
    this.setData({ shown: shown })
  },

  tapStatus(e) {
    this.setData({ status: e.currentTarget.dataset.status || 'all' })
    this.apply()
  },

  // 搜索实时过滤（对齐 demo onChange）
  onSearch(e) {
    this.setData({ query: e.detail.value || '' }, () => this.apply())
  },

  onSearchTap() {
    this.apply()
  },

  onReset() {
    this.setData({ query: '' })
    this.apply()
  },

  goScene(id) {
    if (this._navigating) return
    const raw = (this.rawById || {})[id]
    if (!raw) {
      wx.showToast({ title: '没找到这个场景，请刷新后重试', icon: 'none' })
      return
    }
    this._navigating = true
    const snap = refUtil.normalize('scene', raw)
    session.setPractice(snap)
    session.cacheRef('scene:' + raw.id, snap)
    nav.push('/pages/prep/prep?module=scene&ref_id=' + raw.id, () => {
      this._navigating = false
    })
  },

  tapScene(e) {
    this.goScene(e.currentTarget.dataset.id)
  },

  tapRandom() {
    const shown = this.data.shown
    if (!shown.length) {
      wx.showToast({ title: '没有可抽的题目', icon: 'none' })
      return
    }
    const pick = shown[Math.floor(Math.random() * shown.length)]
    this.goScene(pick.id)
  },

  onRetry() {
    this.load()
  }
})
