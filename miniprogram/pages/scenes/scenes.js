/**
 * pages/scenes · 场景题库（批1 UI 改造，2026-12-08 PRD v2）
 * 数据：GET /v1/scenes → [{id,title,description,opener,tips[],category,category_id,sub_category}]
 *       （PR#2 后：category=板块名，category_id=scene_job 小类目 id，sub_category=小类目名）
 *       GET /v1/growth/checkins?module=scene → ref_ids（已练判定 = 完成打卡，2026-12-07 拍板；
 *       reviewd 未打卡不算，见 growth/history 并存口径）
 * 版式（批1）：去掉重复计数行（总题数 / 已练 n），筛选条改三档「全部/未练/已练」单行盟片，
 * 搜索框输入即过滤可清空，题卡左对齐、无序号方块，跨大类时附小类目盟片。
 * 入口：首页场景卡 ?cat=大类名（demo 对应单场景题库）；无参兜底全量。
 * 点行 → prep 页（PRD 2.4 详情页：第 X/总题数、对方开场绿卡、换一题、开始回应）。
 */
const api = require('../../utils/api')
const session = require('../../utils/session')
const refUtil = require('../../utils/ref')
const nav = require('../../utils/nav')
const copy = require('../../utils/copy')
const theme = require('../../utils/theme')

/**
 * 「已练」集合（完成打卡口径）。
 * TODO(批2): 已练状态将由「完成打卡成功」的 committed 轮次接口下发；
 * 批1 先由 /v1/growth/checkins?module=scene 的 ref_ids 支撑（load / onShow 刷新）。
 * 未拿到数据时（_doneLoaded=false）「未练 / 已练」退化为不过滤，避免把空集合当成「一题没练」。
 */
const practicedSet = new Set()

Page({
  data: {
    themeCls: '', // 主题类（竹青/墨夜/日光白）· 首帧快照，避免闪白闪黑
    loading: true,
    failed: false,
    catLabel: '场景模拟',
    randomSub: '抽一个场景，练习如何回应',
    total: 0,
    doneCount: 0,
    status: 'all', // all | undone | done
    query: '',
    showCat: false, // 未按大类进来（全量列表）时，题卡上附小类目盟片
    // 大类盟片（scene 库，按板块名过滤）+ 小类目盟片（scene_job 库，按 category_id 过滤）；服务端已滤空类目
    rootCats: [],
    rootId: 0, // 0=全部大类（仅用于胶囊高亮，过滤按 rootName）
    rootName: '', // 大类名，按 scenes.category 匹配；categoryId 是 scene_job 小类目，不能拿来过滤板块（龙哥 PR#2 v0.2.18 重接）
    subCats: [],
    subId: 0, // 0=全部小类目
    list: [],
    shown: [],
    // 2026-12-10 对齐审计：题库页深绿 hero 大卡（demo sceneHero 逐字：overline/title/sub + 题库数量/表达建议）
    hero: { overline: '场景模拟', title: '练习真实场景中的表达', sub: '挑一道题，练习清楚回应', count: 0, advice: '30–180 秒' }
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
      showCat: !cat,
      randomSub: catLabel === '公开表达' ? '抽一个发言场合，练习当众表达' : '抽一个场景，练习如何回应'
    })
    wx.setNavigationBarTitle({ title: cat ? catLabel + ' · 题库' : '场景模拟' })
    this.load()
  },

  onShow() {
    theme.apply(this) // 主题同步：切换主题后回页即时生效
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
    this._doneLoaded = true
    practicedSet.clear()
    for (let i = 0; i < refIds.length; i++) practicedSet.add(String(refIds[i]))
    this.all = (this.all || []).map((s) => Object.assign({}, s, { done: practicedSet.has(String(s.id)) }))
    this.setData({ doneCount: this.all.filter((x) => x.done).length })
    this.apply()
  },

  load() {
    const that = this
    // 新实例/重试：先清掉上一份已练集合，等 checkins 回来再填（未回来前 status 过滤不过滤）
    practicedSet.clear()
    this._doneLoaded = false
    this.setData({ loading: true, failed: false })
    api
      // 先确保有登录态再发请求：冷启动无 token 时省掉一轮「401 → 重登 → 重放」
      .ensureLogin()
      .catch(() => {})
      .then(() =>
        Promise.all([
          api.scenes().catch(() => null),
          api.growthCheckins('scene').catch(() => null),
          api.categories('scene').catch(() => null)
        ])
      )
      .then((res) => {
      const raw = res[0]
      if (!raw) {
        that.setData({ loading: false, failed: true })
        return
      }
      const cat = that.data.catLabel
      const rootCats = (res[2] && res[2].categories) || []
      // 入口大类：带参进来时按名称选中（找到 id 才拉子类目）；全量入口默认「全部」
      let rootId = 0
      let rootName = ''
      if (cat !== '场景模拟') {
        const hit = rootCats.find((c) => c.name === cat)
        rootName = cat
        if (hit) rootId = hit.id
      }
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
          no: i + 1, // demo 题行序号方块：题库内序号（过滤/搜索保持原序号）
          title: s.title || '',
          preview: preview,
          category: s.category || '',
          categoryId: s.category_id || 0, // scene_job 小类目 id，按它过滤小类目胶囊
          subCategoryId: s.sub_category_id || 0,
          subCategory: s.sub_category || '',
          done: false
        })
      }
      that.rawById = rawById
      that.all = list
      const heroMeta = copy.SCENE_COPY[cat] || {}
      const heroFallback = copy.SCENE_HERO_FALLBACK
      // 「全部」视角不重复拼大类名（场景模拟 · 场景模拟 → 场景模拟）
      const heroOverline = cat === '场景模拟' ? '场景模拟' : '场景模拟 · ' + cat
      that.setData({
        loading: false,
        failed: false,
        total: list.length,
        rootCats: rootCats,
        rootId: rootId,
        rootName: rootName,
        hero: {
          overline: heroOverline,
          title: heroMeta.heroTitle || heroFallback.title,
          sub: heroMeta.heroSub || heroFallback.sub,
          count: list.length,
          advice: '30–180 秒'
        }
      })
      that.loadJobCats()
      that.applyDone(records)
    }).catch(() => that.setData({ loading: false, failed: true }))
  },

  /** 六场景共用 scene_job 小类目库：与后台「小类目」下拉同源，按 scenes.category_id 过滤 */
  loadJobCats() {
    const that = this
    api
      .categories('scene_job')
      .then((res) => {
        that.setData({ subCats: (res && res.categories) || [], subId: 0 })
      })
      .catch(() => that.setData({ subCats: [], subId: 0 }))
  },

  /** 点大类盟片：全量入口切换大类；带参入口（catLabel 已定）忽略 */
  tapRootCat(e) {
    if (!this.data.showCat) return
    const id = Number(e.currentTarget.dataset.id) || 0
    if (id === this.data.rootId) return
    const hit = (this.data.rootCats || []).find((c) => c.id === id)
    const rootName = id ? (hit && hit.name) || '' : ''
    this.setData({ rootId: id, rootName: rootName, subCats: [], subId: 0 }, () => {
      this.loadJobCats()
      this.apply()
    })
  },

  /** 点子类目盟片：切换小类目过滤 */
  tapSubCat(e) {
    const id = Number(e.currentTarget.dataset.id) || 0
    if (id === this.data.subId) return
    this.setData({ subId: id }, () => this.apply())
  },

  /** 状态 × 关键词组合过滤（内存过滤：场景/题池本来就是全量下发） */
  apply() {
    const status = this.data.status
    const query = (this.data.query || '').trim().toLowerCase()
    const doneReady = Boolean(this._doneLoaded)
    const rootName = this.data.rootName
    const subId = this.data.subId
    let shown = this.all || []
    // 未练/已练依赖已练集合：集合还没下发（_doneLoaded=false）时不过滤，行为等同「全部」
    if (doneReady && status === 'done') shown = shown.filter((s) => practicedSet.has(String(s.id)))
    if (doneReady && status === 'undone') shown = shown.filter((s) => !practicedSet.has(String(s.id)))
    if (rootName) shown = shown.filter((s) => s.category === rootName)
    if (subId) shown = shown.filter((s) => String(s.categoryId) === String(subId))
    if (query) {
      shown = shown.filter(
        (s) =>
          (s.title || '').toLowerCase().indexOf(query) >= 0 ||
          (s.preview || '').toLowerCase().indexOf(query) >= 0 ||
          (s.category || '').toLowerCase().indexOf(query) >= 0
      )
    }
    this._shownTotal = shown.length
    // 性能（第 5 轮 S2）：600 行全量 setData 每键 100-150KB、首开 600 节点重建。
    // 截断前 100 条 + 底部提示，用户靠搜索不靠滑；输入再加 250ms debounce。
    const LIMIT = 100
    const rows = shown.slice(0, LIMIT).map((s) => ({
      id: s.id,
      no: s.no || 0,
      title: s.title,
      preview: s.preview,
      category: s.category,
      subCategory: s.subCategory,
      done: s.done
    }))
    this.setData({
      shown: rows,
      shownTotal: this._shownTotal,
      shownTruncated: shown.length > LIMIT
    })
  },

  tapStatus(e) {
    const status = e.currentTarget.dataset.status || 'all'
    if (status === this.data.status) return
    this.setData({ status: status }, () => this.apply())
  },

  // 搜索实时过滤（输入即过滤）；不保存搜索历史。
  // 250ms debounce（审查 S2）：大题库每键全量重建太重，停顿后一次算。
  onSearch(e) {
    this.setData({ query: e.detail.value || '' })
    if (this._searchTimer) clearTimeout(this._searchTimer)
    this._searchTimer = setTimeout(() => this.apply(), 250)
  },

  onUnload() {
    if (this._searchTimer) clearTimeout(this._searchTimer)
  },

  onSearchTap() {
    this.apply()
  },

  // 清空搜索框 → 回原列表（筛选状态保留）
  onReset() {
    this.setData({ query: '' }, () => this.apply())
  },

  // 无结果页的「清除筛选」：关键词与状态一起清
  onClearFilter() {
    this.setData({ query: '', status: 'all' }, () => this.apply())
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
