/**
 * pages/stories · 故事题库（批1 UI 改造，2026-12-08 PRD v2）
 * GET /v1/stories → [{id,title,level,read_seconds,content,...}]
 * 版式：板块名 + hero + 自选材料入口 + 筛选条（全部/未练/已练）+ 搜索 + 左对齐题卡列表。
 * 难度（level）、emoji 方块等冗余装饰已按批1 要求移除；不再有「推荐故事」独立小标题。
 * 自选材料（PRD §2.2，2026-12-07 拍板）：页内「导入材料」表单 → 标题（选填 ≤80 字）+
 * 正文（30–800 非空白字符）→ 组 story 快照（refId=0）走 阅读页 → 录音 → 报告 同链路。
 * 正文仅本次练习内存使用（session），不入公共题库；完成打卡后由报告页清空。
 */
const api = require('../../utils/api')
const session = require('../../utils/session')
const refUtil = require('../../utils/ref')
const nav = require('../../utils/nav')
const theme = require('../../utils/theme')

/**
 * 「已练」集合：完成打卡成功的 story id（PRD §2.4：已练 = 完成打卡，不是 reviewed）。
 * 批2：由 GET /v1/growth/checkins?module=story 的 ref_ids 支撑（load 时拉 + onShow 刷新），
 * 集合空时未练/已练筛选退化为不过滤（等同全部），与场景库 scenes 同口径。
 */
const practicedSet = new Set()

/** 题卡摘要：取正文首段做一行简述（服务端下发的 story 没有 summary 字段） */
function briefOf(paragraphs) {
  for (let i = 0; i < paragraphs.length; i++) {
    const p = String(paragraphs[i] || '').replace(/<[^>]+>/g, '').trim()
    if (p) return p
  }
  return ''
}

// demo DEFAULT_RETELL_SETTINGS 1:1（min/max/reading/preparation/recording 与导入校验文案）
const RETELL = {
  min_chars: 30,
  max_chars: 800,
  title_max: 80,
  reading_seconds: 60,
  preparation_seconds: 30,
  recording_seconds: 60,
  hint: '先抓住核心观点，分点梳理，再用自己的话表达。'
}

/** 非空白字符数（与服务端 countNonSpace、demo count 同口径） */
function countNonSpace(s) {
  return String(s || '').replace(/\s/g, '').length
}

/** 把导入材料组成 story 快照（refId=0）：段落按换行拆，阅读页 paragraphs 直接渲染；
 *  article 全文原样保留——record 页建轮次要随请求带给服务端（存 topic_snapshot） */
function buildCustomSnapshot(title, article) {
  const paras = String(article || '')
    .split(/\r\n|\r|\n/)
    .map((p) => p.trim())
    .filter((p) => !!p)
  return {
    module: 'story',
    refId: 0,
    custom: true,
    title: title || '自选材料',
    body: RETELL.hint,
    article: String(article || ''),
    paragraphs: paras,
    questions: [],
    hint: '',
    refAnswer: '',
    level: '自选',
    readSeconds: RETELL.reading_seconds
  }
}

Page({
  data: {
    themeCls: '', // 主题类（竹青/墨夜/日光白）· 首帧快照，避免闪白闪黑
    loading: true,
    failed: false,
    keyword: '',
    status: 'all', // all | undone | done（未练/已练：完成打卡口径）
    catId: '',   // 当前小类目（'' = 全部；PRD v2 §3 批3）
    cats: [],    // 小类目列表（服务端已滤空类目）
    list: [],
    shown: [],
    total: 0,
    // 导入材料表单（页内视图切换，demo screen='import'）
    importing: false,
    importTitle: '',
    importArticle: '',
    importCount: 0,
    importError: '',
    importBusy: false
  },

  onLoad() {
    this._unloaded = false
    this.load()
  },

  /** 回页刷新已练集合（打卡后返回、别页练完回来都能看到最新状态，同 scenes） */
  onShow() {
    theme.apply(this) // 主题同步：切换主题后回页即时生效
    // load() 只写 this.data.list；实例属性 this.list 由 load 成功后赋值（审查 S1：
    // 原先零赋值恒 undefined，打卡返回永不刷新）
    if (this._shownOnce && this.list) this.refreshDone()
    this._shownOnce = true
  },

  refreshDone() {
    const that = this
    api
      .growthCheckins('story', { fresh: true })
      .then((res) => that.applyDone((res && res.ref_ids) || []))
      .catch(() => {})
  },

  /** refIds = 打卡过的故事 id 集合（「已练」= 完成打卡）：据此标出练过的故事 */
  applyDone(refIds) {
    this._doneLoaded = true
    practicedSet.clear()
    for (let i = 0; i < refIds.length; i++) practicedSet.add(String(refIds[i]))
    this.setData({ shown: this.filterRows(this.data.list || []) })
  },

  onUnload() {
    this._unloaded = true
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
          api.stories().catch(() => null),
          api.growthCheckins('story').catch(() => null),
          api.categories('story').catch(() => null)
        ])
      )
      .then((res) => {
        const list = (res && res[0]) || []
        const refIds = (res && res[1] && res[1].ref_ids) || []
        // 龙哥 2026-12-11（筛选修复）：类目 id 统一字符串化——服务端返回数字 id，
        // 而 tapCat 存的是字符串、wxml 选中态用严格相等比较，'3' === 3 恒 false，
        // 造成「列表筛出来了但按钮不亮」，看起来就像点击无响应。
        const cats = ((res && res[2] && res[2].categories) || []).map((c) =>
          Object.assign({}, c, { id: String(c.id) })
        )
        const rows = (list || []).map((s, idx) => {
          const paragraphs = refUtil.parseJsonArray(s.content)
          const plain = paragraphs.join('').replace(/<[^>]+>/g, '')
          return {
            no: idx + 1, // 需求 8：左侧序号（审查 B4-3，场景题库同口径）
            id: s.id,
            title: s.title || '',
            // 难度（level）为旧 UI 标签，批1 移除；字段留着不渲染，方便后续想加筛选时复用
            level: s.level || '入门',
            chars: plain.length,
            brief: briefOf(paragraphs),
            // 小类目：category_id 用于胶囊过滤（批3），category 文本仅兜底透出
            categoryId: Number(s.category_id || 0),
            category: s.category || s.topic || '',
            readSeconds: s.read_seconds || 0
          }
        })
        that._doneLoaded = true
        practicedSet.clear()
        for (let i = 0; i < refIds.length; i++) practicedSet.add(String(refIds[i]))
        // 之前选中的小类目可能已被管理员删除：不在新列表里就退回「全部」
        const keepCat = that.data.catId && cats.some((c) => String(c.id) === String(that.data.catId))
        that.setData({
          loading: false,
          failed: false,
          list: rows,
          total: rows.length,
          cats: cats,
          catId: keepCat ? that.data.catId : ''
        })
        that.list = rows // onShow 回页刷新守卫用（审查 S1：原恒 undefined）
        that.applyFilter()
      })
      .catch(() => that.setData({ loading: false, failed: true }))
  },

  /** 关键词 × 练习状态组合过滤（内存过滤：题库列表全量下发，无需再请求） */
  filterRows(rows) {
    const kw = String(this.data.keyword || '').trim().toLowerCase()
    const status = this.data.status
    const catId = String(this.data.catId || '')
    let shown = rows || []
    if (catId) shown = shown.filter((s) => String(s.categoryId) === catId)
    if (kw) {
      shown = shown.filter(
        (s) =>
          (s.title || '').toLowerCase().indexOf(kw) >= 0 ||
          (s.brief || '').toLowerCase().indexOf(kw) >= 0 ||
          (s.category || '').toLowerCase().indexOf(kw) >= 0
      )
    }
    // 已练数据回来后才按状态过滤；未回来前未练/已练退化为不过滤（等同全部）
    const ready = !!this._doneLoaded
    if (ready && status === 'done') shown = shown.filter((s) => practicedSet.has(String(s.id)))
    if (ready && status === 'undone') shown = shown.filter((s) => !practicedSet.has(String(s.id)))
    return shown
  },

  applyFilter() {
    // 需求 8（审查 S3）：列表卡带「已练」状态——practicedSet 同步到行数据
    const rows = (this.data.list || []).map((row) => {
      if (row.done === (this.practicedSet && this.practicedSet.has(String(row.id)))) return row
      return Object.assign({}, row, { done: !!(this.practicedSet && this.practicedSet.has(String(row.id))) })
    })
    this.setData({ shown: this.filterRows(rows) })
  },

  // 搜索实时过滤（输入即过滤）；不保存搜索历史
  onSearch(e) {
    this.setData({ keyword: e.detail.value || '' }, () => this.applyFilter())
  },

  onSearchTap() {
    this.applyFilter()
  },

  // 清空搜索框 → 回原列表（筛选状态保留，两者可组合）
  onReset() {
    this.setData({ keyword: '' }, () => this.applyFilter())
  },

  tapStatus(e) {
    const status = e.currentTarget.dataset.status || 'all'
    if (status === this.data.status) return
    this.setData({ status: status }, () => this.applyFilter())
  },

  // 小类目胶囊切换（审查 S2：wxml 绑定 tapCat 但 js 无处理器，点胶囊无反应）
  tapCat(e) {
    const cat = String(e.currentTarget.dataset.cat || '')
    if (cat === String(this.data.catId || '')) return
    this.setData({ catId: cat }, () => this.applyFilter())
  },

  // 无结果页的「清除筛选」：关键词与状态一起清
  onClearFilter() {
    this.setData({ keyword: '', status: 'all' }, () => this.applyFilter())
  },

  goDetail(e) {
    if (this._navigating) return
    const id = e.currentTarget.dataset.id
    this._navigating = true
    nav.push('/pages/story-detail/story-detail?id=' + id, () => {
      this._navigating = false
    })
  },

  /* ---------------- 自选材料导入（demo screen='import' 1:1 文案） ---------------- */

  openImport() {
    this.setData({ importing: true, importError: '' })
  },

  closeImport() {
    this.setData({ importing: false, importError: '' })
  },

  onImportTitle(e) {
    // 标题 ≤80 字：超出直接截断（demo 用 maxlength=80，行为一致）
    this.setData({ importTitle: String(e.detail.value || '').slice(0, RETELL.title_max) })
  },

  onImportArticle(e) {
    const value = String(e.detail.value || '')
    // 正文计数是非空白字符（demo count 口径）；textarea maxlength 按 800 字宽松截断
    this.setData({
      importArticle: value,
      importCount: countNonSpace(value)
    })
  },

  submitImport() {
    if (this.data.importBusy) return
    const that = this
    // 重提先清掉上一轮的报错：旧错误挂在新一次提交上会误导用户，
    // 也让「等新报错出现」的自动化断言拿到旧消息（M30 时序修复）
    this.setData({ importError: '' })
    const title = String(this.data.importTitle || '').trim()
    const article = String(this.data.importArticle || '').trim()
    const count = countNonSpace(article)
    if (count < RETELL.min_chars || count > RETELL.max_chars) {
      this.setData({
        importError: '材料正文需为 ' + RETELL.min_chars + '–' + RETELL.max_chars + ' 字，目前 ' + count + ' 字。'
      })
      return
    }
    // 龙哥需求 12（2026-12-10）：导入预检前置——先过一遍服务端审核词表，
    // 违规当场提示，别让用户读到一半 / 提交失败才发现内容不能练。
    this.setData({ importBusy: true })
    api
      .materialCheck(title, article)
      .catch((err) => {
        if (err && err.code === 'material_violation') {
          // 422：details 是 {category, excerpt, suggestion}，把类别/建议拼进提示，用户知道往哪改
          const d = err.details || {}
          const label = d.category ? '（' + d.category + '）' : ''
          const sug = d.suggestion ? '建议：' + d.suggestion : '请调整后重试。'
          that.setData({
            importBusy: false,
            importError: '材料' + label + '包含不符合平台规范的内容。' + sug
          })
          return null
        }
        // 预检接口不可用：不阻断导入（finish 时服务端仍会兜底），控制台留痕
        console.warn('[stories] material check unavailable, fallback to server-side check', err)
        return true
      })
      .then((pass) => {
        if (pass !== true) return // 违规已提示 / Promise 链已结束
        // 组快照 → cacheRef（阅读页 load 优先走缓存）→ setPractice → 阅读页（读 60s → 录音 → 报告）
        const snap = buildCustomSnapshot(title, article)
        session.cacheRef('story:0', snap)
        session.setPractice(snap)
        nav.push('/pages/story-detail/story-detail?id=0', () => {
          if (!that._unloaded) that.setData({ importBusy: false })
        })
      })
  },

  onRetry() {
    this.load()
  }
})
