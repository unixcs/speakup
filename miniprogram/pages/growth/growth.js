/**
 * pages/growth · 成长 Tab
 * GET /v1/growth/summary?month=YYYY-MM ＋ GET /v1/growth/history
 * calendar 元素：{date, checked, is_today, in_plan, future}
 * 渲染规则（PRD §5）：checked=绿实心；in_plan && !checked=空心；is_today=橙色圆环叠加。
 * 批1：删「近 7 天得分趋势」区块（含空态占位与 trend 计算）；练习记录/打卡日历/21 天计划保留。
 */
const api = require('../../utils/api')
const fmt = require('../../utils/format')
const copy = require('../../utils/copy')
const config = require('../../utils/config')
const nav = require('../../utils/nav')
const theme = require('../../utils/theme')

function addDays(dateStr, n) {
  if (!dateStr || dateStr.length < 10) return ''
  const y = Number(dateStr.slice(0, 4))
  const m = Number(dateStr.slice(5, 7))
  const d = Number(dateStr.slice(8, 10))
  return fmt.todayStr(new Date(y, m - 1, d + n))
}

// 练习记录筛选 chips：固定全套（2026-12-10 对齐审计，demo 0 条也显示；逐字与 demo 一致）
const HIST_CHIPS = [
  { name: '全部' },
  { name: '今日推荐' },
  { name: '复述总结' },
  { name: '随机话题' },
  { name: '求职面试' },
  { name: '职场沟通' },
  { name: '公开表达' },
  { name: '日常聊天' },
  { name: '商务对接' },
  { name: '冲突处理' }
]

Page({
  data: {
    themeCls: '', // 主题类（竹青/墨夜/日光白）· 首帧快照，避免闪白闪黑
    loading: true,
    failed: false,
    hasData: false,
    month: fmt.monthStr(),
    monthLabel: fmt.monthLabel(fmt.monthStr()),
    streak: 0,
    totalRounds: 0,
    avgScore: '—',
    // 龙哥 2026-12-11（阶段二）：主标题字号自适应类（按数字位数切换）
    titleCls: 'gt-title-md',
    cells: [],
    weekHeads: ['日', '一', '二', '三', '四', '五', '六'],
    canNext: false,
    plan: { started: false, day: 0, totalDays: config.PLAN_TOTAL_DAYS, startDate: '', endDate: '' },
    shownHistory: [],
    historyFailed: false,
    histChips: HIST_CHIPS,
    activeHistChip: '全部',
    monthLoading: false, // 切月请求在途：日历略降透明度，别让旧月份的格子看起来像新月份
    // 批次D：门禁态（locked 时整页只出未激活卡）
    gate: null
  },

  onLoad() {
    this._loadedMonth = fmt.monthStr() // 日历上实际渲染着的月份（切月失败时退回它）
    this.setData({ month: fmt.monthStr(), monthLabel: fmt.monthLabel(fmt.monthStr()) })
  },

  onShow() {
    theme.apply(this) // 主题同步：切换主题后回页即时生效
    this.load()
  },

  onPullDownRefresh() {
    this.load(true)
  },

  load(fromPull, fresh) {
    const that = this
    const seq = (this._seq = (this._seq || 0) + 1)
    // 首次显示加载态；之后回本页 / 切月都静默刷新（旧日历先留着，避免空态卡闪烁）
    if (!this.data.hasData) this.setData({ loading: true })
    const opt = { fresh: !!(fromPull || fresh) }
    api
      // 先确保有登录态再发请求：冷启动无 token 时省掉一轮「401 → 重登 → 重放」
      .ensureLogin()
      .catch(() => {})
      .then(() =>
        Promise.all([
          api.gate({ fresh: opt.fresh }).catch(() => null),
          // 403 gate_locked 也是 reject：接住错误对象交给下面按门禁态渲染，别让它把 Promise.all 打翻进失败态
          api.growthSummary(this.data.month, opt).catch((err) => err)
        ])
      )
      .then(([gate, res]) => {
        if (seq !== that._seq) {
          that.finishPull(fromPull) // 被更新的一次加载取代：下拉动画也要收起
          return
        }
        that.finishPull(fromPull)
        // 门禁锁死：成长接口 403 gate_locked，按未激活卡渲染（不算失败态）
        if (res && res.code === 'gate_locked') {
          that.setData({ loading: false, failed: false, gate: that.gateView(gate) })
          return
        }
        // reject 后被 .catch((err) => err) 接住的 err 是 {code,message,status:0} 形状，
        // 没有 error 字段——只判 res.error 会把断网当成功滑进 apply 渲染假空日历
        if (!res || res.error || res.status === 0) {
          that.failLoad()
          return
        }
        that.apply(res, gate)
        that.loadHistory(opt)
      })
      .catch(() => {
        if (seq !== that._seq) {
          that.finishPull(fromPull)
          return
        }
        that.finishPull(fromPull)
        that.failLoad()
      })
  },

  finishPull(fromPull) {
    if (fromPull) wx.stopPullDownRefresh()
  },

  /**
   * 加载失败：没有数据 = 整页失败态（别在下面铺一屏「0 天 / 还没有记录」的假空态）；
   * 已有数据 = 顶部轻提示；切月失败 = 退回已经渲染着的那个月份，别让标题和格子对不上。
   */
  failLoad() {
    const patch = { loading: false, failed: true, monthLoading: false }
    if (this.data.month !== this._loadedMonth) {
      patch.month = this._loadedMonth
      patch.monthLabel = fmt.monthLabel(this._loadedMonth)
      patch.canNext = this._loadedMonth < fmt.monthStr()
      wx.showToast({ title: '这个月的数据加载失败，请稍后再试', icon: 'none' })
    }
    this.setData(patch)
  },

  /** 练习记录（一次拉全量记录，前端筛选；与月份无关，切月不重复请求） */
  loadHistory(opt) {
    const that = this
    api
      .growthHistory(null, opt)
      .then((res) => {
        const rows = (res && res.history) || []
        that.setData({ historyFailed: false })
        that.applyHistory(rows)
      })
      .catch(() => {
        that.setData({ historyFailed: true })
      })
  },

  onRetryHistory() {
    this.loadHistory({ fresh: true })
  },

  applyHistory(rows) {
    // 练习记录（最新在前，最多展示 50 条）；源列表放页面实例上，只把筛选结果下发到视图
    const history = rows.slice(0, 50).map((r) => {
      const meta = copy.MODULE_META[r.module] || {}
      return {
        id: r.id,
        title: r.title || meta.label || '练习',
        moduleLabel:
          r.source === 'daily' ? '今日推荐' : meta.label || r.module || '练习',
        date: r.date || '',
        score: Number(r.total) || 0
      }
    })
    // 2026-12-10 对齐审计：筛选 chips 固定全套（demo 0 条记录也显示全部筛选标签），不再随历史动态增减
    this._history = history
    this.setData({ histChips: HIST_CHIPS })
    this.filterHistory(this.data.activeHistChip)
  },

  filterHistory(label) {
    const history = this._history || []
    const shown = label === '全部' ? history : history.filter((h) => h.moduleLabel === label)
    this.setData({ activeHistChip: label, shownHistory: shown })
  },

  tapHistChip(e) {
    this.filterHistory(e.currentTarget.dataset.chip || '全部')
  },

  goHistoryItem(e) {
    const id = Number(e.currentTarget.dataset.id)
    if (!id) return
    nav.push('/pages/report/report?round_id=' + id)
  },

  goActivate() {
    // me 是 tab 页：switchTab + 全局标记触发自动弹窗（需求 2）
    getApp().globalData.pendingRedeem = true
    wx.switchTab({ url: '/pages/me/me' })
  },

  /** 21 天计划开始后没有中止接口：先确认一次 */
  startPlanTap() {
    const that = this
    if (this.data.plan.started || this._starting) return
    wx.showModal({
      title: '开始 21 天表达计划',
      content: '从今天起连续 21 天，每天完成一轮 AI 点评并打卡。开始后不能中途取消，确定开始吗？',
      confirmText: '开始计划',
      cancelText: '再想想',
      success: (res) => {
        if (res.confirm) that.startPlan()
      }
    })
  },

  startPlan() {
    const that = this
    if (this._starting) return
    this._starting = true
    api
      .startPlan()
      .then(() => {
        wx.showToast({ title: '计划已开始', icon: 'success' })
        // 写操作后的刷新必须绕过缓存读：否则可能复用「开始」之前就在途的旧 summary
        that.load(false, true)
      })
      .catch(() => wx.showToast({ title: '开始失败，请重试', icon: 'none' }))
      .then(() => {
        that._starting = false
      })
  },

  // 门禁态派生（与 home 同口径）：locked=门禁开+未激活+试用尽（wxml 只出未激活卡）
  // memberUiHidden = 2026-12-10 审核联动（任务A）：隐藏会员/付费 UI（口径见 home.js gateView）
  gateView(gate) {
    const g = gate || {}
    const enabled = !!g.gate_enabled
    const activated = !!g.activated
    const left = Math.max(0, Number(g.free_trial_left || 0))
    return {
      locked: enabled && !activated && left <= 0,
      showTrial: enabled && !activated && left > 0,
      memberUiHidden: !!g.review_mode || g.member_ui_visible === false,
      trialLeft: left
    }
  },

  apply(res, gate) {
    const gv = this.gateView(gate)
    const calendar = res.calendar || []
    const cells = []

    // 本月 1 号是周几 → 前面补空格，保证日历对齐
    if (calendar.length) {
      const pad = fmt.weekdayOf(calendar[0].date)
      for (let i = 0; i < pad; i++) {
        cells.push({ key: 'pad-' + i, blank: true, day: '' })
      }
    }
    for (let i = 0; i < calendar.length; i++) {
      const d = calendar[i]
      // PRD §5：已打卡 = 绿实心 > 计划内未练 = 空心（含未来的计划日）> 未来 = 暗 > 其余
      let cls = 'day-empty'
      if (d.checked) cls = 'day-checked'
      else if (d.in_plan) cls = 'day-plan'
      else if (d.future) cls = 'day-future'
      cells.push({
        key: d.date || 'd' + i,
        blank: false,
        day: fmt.dayNum(d.date),
        date: d.date,
        cls: cls,
        today: !!d.is_today
      })
    }

    const nowMonth = fmt.monthStr()
    const plan = res.plan || {}
    const started = !!plan.started
    // 龙哥 2026-12-11（阶段二）：主标题「坚持 N 天，每次开口都算数」单行自适应——按数字位数选字号
    const streakNum = Number(res.streak || 0)
    const digitLen = String(Math.abs(streakNum)).length
    const titleCls = digitLen <= 2 ? 'gt-title-md' : (digitLen <= 4 ? 'gt-title-sm' : 'gt-title-xs')
    this._loadedMonth = this.data.month
    this.setData({
      loading: false,
      failed: false,
      hasData: true,
      monthLoading: false,
      gate: gv,
      streak: streakNum,
      titleCls: titleCls,
      totalRounds: Number(res.total_rounds || 0),
      avgScore: fmt.scoreText(res.avg_score),
      cells: cells,
      monthLabel: fmt.monthLabel(this.data.month),
      canNext: this.data.month < nowMonth,
      plan: {
        started: started,
        day: Number(plan.day || 0),
        totalDays: Number(plan.total_days || config.PLAN_TOTAL_DAYS),
        startDate: plan.start_date || '',
        endDate: plan.start_date
          ? addDays(plan.start_date, Number(plan.total_days || config.PLAN_TOTAL_DAYS) - 1)
          : ''
      }
    })
  },

  shiftMonth(delta) {
    const month = fmt.shiftMonth(this.data.month, delta)
    if (month === this.data.month) return
    this.setData(
      { month: month, monthLabel: fmt.monthLabel(month), canNext: month < fmt.monthStr(), monthLoading: true, failed: false },
      () => this.load()
    )
  },

  prevMonth() {
    this.shiftMonth(-1)
  },

  nextMonth() {
    if (!this.data.canNext) return
    this.shiftMonth(1)
  },

  showLegend() {
    wx.showModal({
      title: '日历怎么看',
      content:
        '绿色实心：已打卡；空心圆：21 天计划内还没练；橙色圆圈：今天。\n打卡按自然日统计：完成一次 AI 点评后点「完成打卡」，一天只记一次。',
      showCancel: false,
      confirmText: '知道了'
    })
  },

  onRetry() {
    this.setData({ failed: false })
    if (!this.data.hasData) this.setData({ loading: true })
    this.load(false, true)
  },

  onShareAppMessage() {
    const s = Number(this.data.streak || 0)
    return {
      title: s > 0 ? '我在九言表达训练，已经连续打卡 ' + s + ' 天' : '我在九言表达训练，已经开始打卡',
      path: '/pages/home/home'
    }
  }
})
