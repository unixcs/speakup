/**
 * pages/stories · 故事题库（demo sp-story-page 1:1 复刻，2026-12-07）
 * GET /v1/stories → [{id,title,level,read_seconds,content,...}]
 * demo 形态：h2 + hero + 搜索 + 「推荐故事/搜索结果」summary + 浅绿底卡列表
 * （等级筛选 chips 为旧 UI，demo 无，已移除）
 * 自选材料（PRD §2.2，2026-12-07 拍板）：页内「导入材料」表单 → 标题（选填 ≤80 字）+
 * 正文（30–800 非空白字符）→ 组 story 快照（refId=0）走 阅读页 → 录音 → 报告 同链路。
 * 正文仅本次练习内存使用（session），不入公共题库；完成打卡后由报告页清空。
 */
const api = require('../../utils/api')
const session = require('../../utils/session')
const refUtil = require('../../utils/ref')
const nav = require('../../utils/nav')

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
    loading: true,
    failed: false,
    keyword: '',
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

  onUnload() {
    this._unloaded = true
  },

  load() {
    const that = this
    this.setData({ loading: true, failed: false })
    api
      // 先确保有登录态再发请求：冷启动无 token 时省掉一轮「401 → 重登 → 重放」
      .ensureLogin()
      .catch(() => {})
      .then(() => api.stories())
      .then((list) => {
        const rows = (list || []).map((s) => {
          const paragraphs = refUtil.parseJsonArray(s.content)
          const chars = paragraphs.join('').replace(/<[^>]+>/g, '').length
          return {
            id: s.id,
            title: s.title || '',
            level: s.level || '入门',
            chars: chars,
            summary: s.summary || s.desc || s.moral || '',
            readSeconds: s.read_seconds || 0
          }
        })
        that.setData({ loading: false, failed: false, list: rows, total: rows.length })
        that.applyFilter()
      })
      .catch(() => that.setData({ loading: false, failed: true }))
  },

  applyFilter() {
    const kw = String(this.data.keyword || '').trim()
    let shown = this.data.list
    if (kw) shown = shown.filter((s) => s.title.indexOf(kw) >= 0)
    this.setData({ shown: shown })
  },

  // 搜索实时过滤（对齐 demo onChange）；搜索钮/确认键走这里避免 tap 事件无 detail.value
  onSearch(e) {
    this.setData({ keyword: e.detail.value || '' }, () => this.applyFilter())
  },

  onSearchTap() {
    this.applyFilter()
  },

  onReset() {
    this.setData({ keyword: '' }, () => this.applyFilter())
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
    const title = String(this.data.importTitle || '').trim()
    const article = String(this.data.importArticle || '').trim()
    const count = countNonSpace(article)
    if (count < RETELL.min_chars || count > RETELL.max_chars) {
      this.setData({
        importError: '材料正文需为 ' + RETELL.min_chars + '–' + RETELL.max_chars + ' 字，目前 ' + count + ' 字。'
      })
      return
    }
    // 组快照 → cacheRef（阅读页 load 优先走缓存）→ setPractice → 阅读页（读 60s → 录音 → 报告）
    const snap = buildCustomSnapshot(title, article)
    session.cacheRef('story:0', snap)
    session.setPractice(snap)
    this.setData({ importBusy: true })
    nav.push('/pages/story-detail/story-detail?id=0', () => {
      if (!this._unloaded) this.setData({ importBusy: false })
    })
  },

  onRetry() {
    this.load()
  }
})
