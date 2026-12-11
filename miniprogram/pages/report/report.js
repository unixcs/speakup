/**
 * pages/report · AI 点评报告
 * 报告结构（PRD §3 + 五维拍板）：总分+徽章 / 五维雷达 canvas / 这次做得好 /
 * 最重要的一个改进 / 你的原话·AI 摘录 / 下一轮提示 / 参考答案（内联折叠）/
 * 底部按钮。旧三维报告自动降级为评分条展示。
 * reviewed 之后在这里请求打卡提醒订阅消息，并把授权结果上报 /v1/subscriptions。
 */
const api = require('../../utils/api')
const session = require('../../utils/session')
const copy = require('../../utils/copy')
const fmt = require('../../utils/format')
const config = require('../../utils/config')
const audio = require('../../utils/audio')
const nav = require('../../utils/nav')
const theme = require('../../utils/theme')

// 「这轮报告已经问过订阅」的轮次 id 存一个 key 里的滚动列表（最多留 20 个），别每轮留一个 storage 键
const SUB_KEY = 'su_sub_rounds'
const SUB_KEEP = 20

// 服务端维度 key：logic/content/language/reaction/fluency（旧三维及旧别名兜底）
const DIM_LABELS = {
  logic: '观点逻辑',
  relevance: '观点逻辑',
  topic: '观点逻辑',
  content: '内容有效',
  concrete: '内容有效',
  detail: '内容有效',
  language: '语言精准',
  reaction: '即时反应',
  fluency: '流畅节奏',
  duration: '流畅节奏',
  sustain: '流畅节奏',
  output: '流畅节奏'
}

// 五维固定顺序（雷达图轴序）
const DIM_ORDER = ['logic', 'content', 'language', 'reaction', 'fluency']

function parseDims(dims) {
  let arr = dims
  if (typeof dims === 'string') {
    try {
      arr = JSON.parse(dims)
    } catch (e) {
      arr = []
    }
  }
  if (!arr || !arr.length) return []
  const list = arr.map((d, i) => {
    const key = d.key || ''
    const score = Math.max(0, Math.min(100, Number(d.score) || 0))
    const orderIn = DIM_ORDER.indexOf(key)
    return {
      key: key,
      label: d.label || DIM_LABELS[key] || '维度',
      score: Math.round(score),
      percent: score,
      order: orderIn >= 0 ? orderIn : 100 + i
    }
  })
  // 按五维固定轴序排序；旧三维数据仍能按轴序展示
  list.sort((a, b) => a.order - b.order)
  return list
}

/**
 * 参考答案下的补充说明：场景快照里存的是 tips 的 JSON 数组串，
 * 原样显示会看到 `["先接住…", "再…"]`——解析成一行一条。
 */
function parseRefNote(v) {
  if (!v) return []
  if (Array.isArray(v)) return v.filter((x) => !!x).map((x) => String(x))
  const str = String(v).trim()
  if (!str) return []
  if (str.charAt(0) === '[') {
    try {
      const arr = JSON.parse(str)
      if (Array.isArray(arr)) return arr.filter((x) => !!x).map((x) => String(x))
    } catch (e) {
      /* 不是合法 JSON：按纯文本处理 */
    }
  }
  return str.split(/\n+/).filter((x) => !!x)
}

Page({
  data: {
    themeCls: '', // 主题类（竹青/墨夜/日光白）· 首帧快照，避免闪白闪黑
    loading: true,
    failed: false,
    moduleLabel: '',
    roundNo: 1,
    total: 0,
    badge: '',
    dims: [],
    praise: '',
    improvement: '',
    quote: '',
    nextTip: '',
    degraded: false,
    durationText: '',
    hasRefAnswer: false,
    refAnswer: '',
    refNotes: [],
    refOpen: false,
    submitted: false,
    checkinDone: false,
    // PRD v2：打卡后才正式保存（批2 落库），页脚文案随打卡状态切换
    footNote: '',
    // 左上角返回确认弹窗（PRD v2：未打卡报告返回弹「退出报告？」；系统返回手势直接退出不弹窗）
    exitAsk: false,
    // 自定义导航（navigationStyle: custom）需状态栏高度让出顶部
    statusBarH: 20,
    // 回听 + 完整文字稿（2026-12-07 拍板⑥）：reviewed 轮次才有
    hasAudio: false,
    audioSegments: 0,
    playing: false,
    audioLoading: false,
    transcript: '',
    transcriptOpen: false
  },

  onLoad(options) {
    this._lastTheme = theme.apply(this) // 主题首帧快照：同步 setData，首帧就带对主题
    this.roundId = Number((options && options.round_id) || 0)
    this._unloaded = false
    const win = wx.getWindowInfo ? wx.getWindowInfo() : {}
    this.setData({
      statusBarH: (win && win.statusBarHeight) || 20,
      footNote: '完成打卡后，本轮成绩和录音才会正式保存'
    })
    this.load()
  },

  onShow() {
    // 从「我的」换完主题回本页：主题类要重刷，雷达 canvas 颜色不跟 CSS 变量走，得重画
    const key = theme.apply(this)
    if (this._lastTheme && this._lastTheme !== key) {
      if (this.data.dims && this.data.dims.length >= 3) this.drawRadar(this.data.dims)
    }
    this._lastTheme = key
  },

  onUnload() {
    this._unloaded = true
    // 回听播放器是页级资源：离开报告页就停掉销毁，别让声音跨页漂着
    audio.stop()
    audio.destroy()
  },

  load() {
    const that = this
    this.setData({ loading: true, failed: false })
    if (!this.roundId) {
      this.setData({ loading: false, failed: true })
      return
    }
    api
      .getRound(this.roundId)
      .then((res) => {
        if (that._unloaded) return
        const round = (res && res.round) || {}
        if (round.status === 'reviewing') {
          nav.redirect('/pages/report-load/report-load?round_id=' + that.roundId)
          return
        }
        const report = (res && res.report) || null
        if (!report) {
          that.setData({ loading: false, failed: true })
          return
        }
        const module = round.module || (session.getPractice() || {}).module || 'topic'
        const meta = copy.MODULE_META[module] || copy.MODULE_META.topic
        // 龙哥需求 1（2026-12-10）：今日推荐全链路名称——报告页也显示「今日推荐」。
        // 只信服务端 round.source（rounds 落库）：本地快照兜底会给旧轮次误挂「今日推荐」（审查修正 12）
        const isDaily = round.source === 'daily'
        session.setReport({ round: round, report: report })
        that.round = round // 本页自己留一份：session.round 可能被录音页卸载时清掉
        that.setData({
          loading: false,
          failed: false,
          moduleLabel: isDaily ? '今日推荐' : meta.label,
          roundNo: round.round_no || 1,
          total: Math.round(Number(report.total) || 0),
          badge: report.badge || '勇敢开口了',
          dims: parseDims(report.dims),
          praise: report.praise || '',
          improvement: report.improvement || '',
          quote: report.quote || '',
          nextTip: report.next_tip || '',
          degraded: !!report.degraded,
          durationText: fmt.fmtClock(round.duration_sec || 0),
          hasRefAnswer: !!(report.ref_answer || report.refAnswer),
          refAnswer: report.ref_answer || report.refAnswer || '',
          refNotes: parseRefNote(report.ref_note || report.refNote),
          refOpen: false,
          hasAudio: Number(round.audio_segments || 0) > 0,
          audioSegments: Number(round.audio_segments || 0) || 0,
          playing: false,
          audioLoading: false,
          // 转写文本（只读展示）：空说明服务端还没转出来（ASR 关闭/失败），不硬凑内容
          transcript: String(round.transcript || ''),
          transcriptOpen: false
        }, () => {
          // 雷达图的 canvas 是这次 setData 才渲染出来的：等视图更新完再查节点
          if (!that._unloaded) that.drawRadar(that.data.dims)
        })
      })
      .catch(() => {
        if (!that._unloaded) that.setData({ loading: false, failed: true })
      })
  },

  /**
   * 打卡提醒订阅：每轮只问一次，授权结果上报服务端（本版不实发）。
   * wx.requestSubscribeMessage 必须由点击手势触发——所以放在「完成打卡」的 tap 回调里
   * 同步调用，弹窗关闭后在 complete 里继续打卡。
   * @returns {boolean} 是否弹了授权框（弹了就由它负责续跑）
   */
  askSubscribe(then) {
    const tmpl = config.SUBSCRIBE_TMPL_ID
    if (!tmpl || tmpl.indexOf('REPLACE') === 0) return false
    let asked = []
    try {
      asked = wx.getStorageSync(SUB_KEY) || []
    } catch (e) {
      return false
    }
    if (!Array.isArray(asked)) asked = []
    if (asked.indexOf(this.roundId) >= 0) return false
    try {
      wx.requestSubscribeMessage({
        tmplIds: [tmpl],
        success: (res) => {
          const accepted = res[tmpl] === 'accept'
          api.subscription(tmpl, accepted).catch(() => {})
          asked.push(this.roundId)
          try {
            wx.setStorageSync(SUB_KEY, asked.slice(-SUB_KEEP))
          } catch (e) {
            /* ignore */
          }
        },
        fail: () => {},
        complete: () => {
          if (then) then()
        }
      })
    } catch (e) {
      return false
    }
    return true
  },

  /** 参考答案内联展开（原 ref-answer 独立页退役） */
  goRefAnswer() {
    if (!this.data.hasRefAnswer) return
    this.setData({ refOpen: !this.data.refOpen })
  },

  /** 完整文字稿（只读）展开/收起 */
  toggleTranscript() {
    if (!this.data.transcript) return
    this.setData({ transcriptOpen: !this.data.transcriptOpen })
  },

  /**
   * 回听本次录音：服务端分段音频要 Authorization 头，InnerAudioContext.src
   * 带不了 token——先逐段 downloadFile 落临时文件，再交给 utils/audio 连播
   * （连播语义与退役试听页 1:1：一段结束自动播下一段，任一段失败即停）。
   */
  togglePlay() {
    const that = this
    if (this.data.audioLoading) return
    if (this.data.playing) {
      audio.stop()
      this.setData({ playing: false })
      return
    }
    if (this._localFiles && this._localFiles.length) {
      this.startPlayback()
      return
    }
    this.setData({ audioLoading: true })
    const segs = []
    const fetch = (n) =>
      api
        .downloadRoundAudio(this.roundId, n)
        .then((path) => {
          segs.push(path)
          if (n < that.data.audioSegments) return fetch(n + 1)
        })
    fetch(1)
      .then(() => {
        if (that._unloaded) return
        that._localFiles = segs
        that.setData({ audioLoading: false })
        that.startPlayback()
      })
      .catch(() => {
        if (that._unloaded) return
        that.setData({ audioLoading: false, playing: false })
        wx.showToast({ title: '回听加载失败，请稍后重试', icon: 'none' })
      })
  },

  startPlayback() {
    const that = this
    this.setData({ playing: true })
    audio.play(this._localFiles, {
      onStop: () => that.setData({ playing: false }),
      onEnded: () => that.setData({ playing: false }),
      onError: () => {
        that.setData({ playing: false })
        wx.showToast({ title: '播放失败，请重试', icon: 'none' })
      }
    })
  },

  /** 五维雷达：canvas 2d，轴序 logic→content→language→reaction→fluency */
  drawRadar(dims) {
    if (!dims || dims.length < 3) return
    const query = wx.createSelectorQuery()
    query
      .select('#radar')
      .fields({ node: true, size: true })
      .exec((res) => {
        if (!res || !res[0] || !res[0].node) return
        const node = res[0].node
        const width = res[0].width
        const height = res[0].height
        const ctx = node.getContext('2d')
        // canvas 拿不到 CSS 变量：颜色走 theme 的同口径色表（墨夜下深绿会糊）
        const C = theme.canvasColors(theme.current())
        const dpr = (wx.getWindowInfo && wx.getWindowInfo().pixelRatio) || 2
        node.width = width * dpr
        node.height = height * dpr
        ctx.scale(dpr, dpr)

        const cx = width / 2
        const cy = height / 2
        const r = Math.min(width, height) / 2 - 42
        const n = dims.length
        const angle = (i) => (Math.PI * 2 * i) / n - Math.PI / 2

        // 网格环
        ctx.strokeStyle = C.grid
        ctx.lineWidth = 1
        for (let ring = 1; ring <= 3; ring++) {
          ctx.beginPath()
          for (let i = 0; i <= n; i++) {
            const a = angle(i % n)
            const rr = (r * ring) / 3
            const x = cx + rr * Math.cos(a)
            const y = cy + rr * Math.sin(a)
            if (i === 0) ctx.moveTo(x, y)
            else ctx.lineTo(x, y)
          }
          ctx.stroke()
        }

        // 轴
        ctx.strokeStyle = C.axis
        for (let i = 0; i < n; i++) {
          const a = angle(i)
          ctx.beginPath()
          ctx.moveTo(cx, cy)
          ctx.lineTo(cx + r * Math.cos(a), cy + r * Math.sin(a))
          ctx.stroke()
        }

        const scoreOf = (i) => Math.max(4, Math.min(100, Number(dims[i % n].score) || 0))

        // 分值多边形
        ctx.beginPath()
        for (let i = 0; i <= n; i++) {
          const a = angle(i % n)
          const rr = (r * scoreOf(i)) / 100
          const x = cx + rr * Math.cos(a)
          const y = cy + rr * Math.sin(a)
          if (i === 0) ctx.moveTo(x, y)
          else ctx.lineTo(x, y)
        }
        ctx.closePath()
        ctx.fillStyle = C.area
        ctx.fill()
        ctx.strokeStyle = C.line
        ctx.lineWidth = 2
        ctx.stroke()

        // 数据点 + 轴标签
        for (let i = 0; i < n; i++) {
          const a = angle(i)
          const rr = (r * scoreOf(i)) / 100
          ctx.beginPath()
          ctx.arc(cx + rr * Math.cos(a), cy + rr * Math.sin(a), 3, 0, Math.PI * 2)
          ctx.fillStyle = C.line
          ctx.fill()

          const lx = cx + (r + 14) * Math.cos(a)
          const ly = cy + (r + 12) * Math.sin(a)
          ctx.font = '12px sans-serif'
          ctx.textBaseline = 'middle'
          if (Math.abs(Math.cos(a)) < 0.35) {
            ctx.textAlign = 'center'
          } else {
            ctx.textAlign = Math.cos(a) > 0 ? 'left' : 'right'
          }
          ctx.fillStyle = C.label
          ctx.fillText(dims[i].label + ' ' + dims[i].score, lx, ly)
        }
      })
  },

  /** 再练一遍（PRD v2）：保持原题直接进入准备阶段；复述总结不再重新阅读，直达录音 */
  retrySame() {
    if (this._navigating) return
    const round = this.round || session.getRound() || {}
    if (!round.ref_id) {
      wx.showToast({ title: '题目信息缺失，请回首页重新选择', icon: 'none' })
      return
    }
    this._navigating = true
    const mod = round.module || 'topic'
    // 今日推荐轮「再练一遍」保持 daily 链路（审查 B3：prep 带 src=daily →
    // 30 秒/今日推荐名/rounds.source 都不丢；story 不回阅读页直达录音，无 prep）
    const dailyQ = round.source === 'daily' ? '&src=daily' : ''
    const url =
      mod === 'story'
        ? '/pages/record/record?module=story&ref_id=' + round.ref_id + dailyQ
        : '/pages/prep/prep?module=' + mod + '&ref_id=' + round.ref_id + dailyQ
    nav.push(url, () => {
      this._navigating = false
    })
  },

  doCheckin() {
    if (this.data.checkinDone || this.data.submitted) return
    if (this.askSubscribe(() => this.doCheckinRequest())) return
    this.doCheckinRequest()
  },

  doCheckinRequest() {
    if (this.data.checkinDone || this.data.submitted) return
    const that = this
    this.setData({ submitted: true })
    wx.showLoading({ title: '打卡中', mask: true })
    api
      .checkinRound(this.roundId)
      .then((res) => {
        wx.hideLoading()
        if (that._unloaded) return
        that.setData({
          submitted: false,
          checkinDone: true,
          // PRD v2：打卡成功页已删除，页脚文案切为已保存口径
          footNote: '本轮时长 ' + that.data.durationText + ' · 已保存到成长'
        })
        // 自选材料（PRD §2.2）：正文仅本次练习内存使用——完成打卡即清空（内存快照 + 题库缓存两处）
        const practice = session.getPractice()
        if (practice && practice.custom) {
          session.clearPractice()
          session.clearCachedRef('story:0')
        }
        wx.showToast({ title: (res && res.already) ? '今天已打过卡' : '打卡成功', icon: 'success' })
        // PRD v2：打卡后返回来源（今日推荐→首页；各库→来源题库；自选→来源入口）；首页/题库都在页面栈里
        setTimeout(() => {
          if (that._unloaded) return
          wx.navigateBack({
            fail: () => wx.switchTab({ url: '/pages/home/home' })
          })
        }, 900)
      })
      .catch((err) => {
        wx.hideLoading()
        if (that._unloaded) return
        // PRD v2：保存失败留在报告页，保留报告和录音提示重试
        that.setData({ submitted: false })
        wx.showToast({ title: (err && err.message) || '打卡失败，请重试', icon: 'none' })
      })
  },

  /* ---------------- 左上角返回（PRD v2：未打卡弹「退出报告？」；系统返回手势直接退出） ---------------- */

  /** 自定义导航左上角返回：已打卡/已提交 → 直接退；未打卡 → 弹确认弹窗 */
  onBackTap() {
    if (this.data.checkinDone || this.data.submitted) {
      this.exitNow()
      return
    }
    this.setData({ exitAsk: true })
  },

  /** 「继续查看」：只关弹窗，报告保留 */
  onExitContinue() {
    this.setData({ exitAsk: false })
  },

  /** 「退出报告」：退出并丢弃（未打卡报告不会保存，批2 落库后由 janitor 清理） */
  onExitConfirm() {
    this.exitNow()
  },

  exitNow() {
    this.setData({ exitAsk: false })
    wx.navigateBack({
      fail: () => wx.switchTab({ url: '/pages/home/home' })
    })
  },

  onRetry() {
    this.load()
  },

  onShareAppMessage() {
    return {
      title: 'AI 给我的表达打了 ' + this.data.total + ' 分，你也来试试',
      path: '/pages/home/home'
    }
  }
})
