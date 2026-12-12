/**
 * pages/record · 录音页（核心）
 *
 * 录音一律走 utils/recorder.js（原生 RecorderManager 单例，60s 自动分段，最多 3 段），
 * 识别在服务端完成。2026-12-07 拍板：独立试听页退役——停止后本页直接走提交链路
 * finish → review → redirectTo report-load（提交链路自愈逻辑自 listen 页迁入）。
 * 状态机（拍板补齐）：即将开始录音 → 正在连接麦克风 → 录音中 → 正在处理录音 → 报告。
 * 自动开录：2026-12-08 PRD v2——进页约 0.5 秒自动开录（旧 1.5s 口径作废）；权限/隐私预检失败停手动态，
 * 由用户点麦克风走手动授权流程。
 * 提交门槛（PRD v2）：10s 为可提交硬门槛（建议表达 30–180s 只是文案口径）；未满 10s 点「结束并提交」
 * 不停止录音，只提示「录制时间太短，建议十秒以上」；满 10s 停录即上传进报告；3 分钟自动停止但
 * 不自动提交，等用户手动点「结束并提交」。
 * 离开语义（2026-12-10 晚批修订）：录音中隐藏（切后台/锁屏/右上角菜单进小程序主页）→ 停录但
 * **保留已录片段、不退出页面**，回来停在「可以提交」由用户决定；系统级麦克风中断（来电/占用）
 * 走 recorder interrupt 错误链路。上传/生成中切走任务继续，回来接着等同一份报告；左上角返回弹确认弹窗（继续录音/退出录音），
 * 系统返回手势/物理返回键直接退出并丢弃不弹窗。麦克风圆形只是装饰，不是暂停/结束按钮。
 * 轮次纪律：录音必须挂在「本题」的轮次上——没有轮次先补建，建好才开录；拿到别的题目的
 * 残留轮次一律作废重建（否则音频会提交到旧题上、按旧题点评并扣额度）。
 * 提交链路自愈：轮次被迟到的 abandon 作废、或 review 响应丢失时，先探测轮次真实状态，
 * 再决定「去轮询 / 直接重评 / 换新轮次重放一次 / 提示重录」——不让用户原地打转，也不重复扣费。
 * 离开语义：提交是唯一扣次数的操作。用户中途离开后不再重放、不再重评（onUnload 已作废轮次）；
 * 只有 review 已经发出去、确认已扣次数时，才留一个「进行中的点评」指针让用户找得回来。
 */
const api = require('../../utils/api')
const session = require('../../utils/session')
const ref = require('../../utils/ref')
const copy = require('../../utils/copy')
const fmt = require('../../utils/format')
const config = require('../../utils/config')
const recorder = require('../../utils/recorder')
const nav = require('../../utils/nav')
const theme = require('../../utils/theme')

const DOTS = 16
const MAX_SEC = 180
// 可提交的最短时长：与服务端 too_short 阈值同源（config.MIN_DURATION_SEC）
const MIN_MS = config.MIN_DURATION_SEC * 1000
// 服务端按 mp3 帧算时长，可能比客户端记录的少几十毫秒：卡线停止（不足 10.2s）不自动提交
const TOO_SHORT_MS = MIN_MS + 200
const AUTO_START_MS = 500 // 2026-12-08 PRD v2：进录音页约 0.5 秒自动开录（旧 1.5s 口径作废）
const SUGGEST_TEXT = '建议表达 30–180 秒' // PRD v2：固定建议文案（30s 旧倒计时口径已删）

// 题目卡上那句「卡住了怎么办」：按模块给，话题向的提示对故事 / 场景并不准确
const STUCK_HINTS = {
  topic: '5—10 秒内开口，卡住时换角度 / 举例 / 说感受 / 追问 / 总结，别退出。',
  story: '用自己的话讲，不必和原文一样；卡住时按「开头 → 经过 → 转折 → 结尾」往下推。',
  scene: '先接住对方的话，再说自己的立场；卡住时可以先把对方的话复述一遍。'
}

function buildDots() {
  const arr = []
  for (let i = 0; i < DOTS; i++) arr.push(i)
  return arr
}

/** 原生录音错误 → 用户能看懂的一句话 */
function friendlyRecordError(err) {
  const msg = String((err && err.message) || '')
  if (/privacy|not declared/i.test(msg)) return '录音功能暂不可用，请稍后再试'
  if (/auth|deny|permission/i.test(msg)) return '没有麦克风权限，录音没能开始'
  if (/interrupt/i.test(msg)) return '录音被打断（来电或其他应用占用了麦克风）'
  if (/storage|space/i.test(msg)) return '手机存储空间不足，无法保存录音'
  return '录音中断，正在尝试续录'
}

/** session 里草稿的本地文件路径 */
function draftFiles() {
  const draft = session.getDraft()
  return ((draft && draft.segments) || []).map((s) => s.tempFilePath).filter((p) => !!p)
}

Page({
  data: {
    themeCls: '', // 主题类（竹青/墨夜/日光白）· 首帧快照，避免闪白闪黑
    module: 'topic',
    moduleLabel: '随机话题',
    hero: copy.HERO_COPY.topic,
    snapshot: null,
    roundNo: 1,
    statusText: '即将开始录音',
    recording: false,
    started: false,
    elapsed: 0,
    elapsedText: '00:00',
    maxText: '03:00',
    filled: 0,
    dots: buildDots(),
    // 录音波形：帧心跳驱动的扫描位置（0–15），有数据流才动——不是无限循环的假动画
    wavePos: -1,
    transcript: '',
    segmentCount: 0,
    hasRecord: false,
    canSwitchTopic: false,
    // 最短可提交时长的实时提示：录短了不能提交也不能续录，别白录一场
    minSec: config.MIN_DURATION_SEC,
    enough: false,
    remainText: '',
    ctaText: '结束并提交',
    stuckHint: STUCK_HINTS.topic,
    // 平台隐私授权弹层（见 handlePrivacyNeed）
    privacyAsk: false,
    // 左上角返回确认弹窗（PRD v2：录音中/待提交时返回弹「退出录音？」；系统返回手势不弹窗直接丢弃）
    exitAsk: false,
    // 自定义导航（navigationStyle: custom）需状态栏高度让出顶部
    statusBarH: 20,
    submitting: false,
    loading: true,
    failed: false
  },

  onLoad(options) {
    const module = (options && options.module) || 'topic'
    const refId = Number((options && options.ref_id) || 0)
    // 来源路由（PRD v2 §10）：今日推荐入口链路带 src=daily，建轮次时随请求上送。
    // 龙哥需求 1（2026-12-10）：prep.goRecord 不再透传 src，从练习快照 snap.source 补判——
    // topic-detail.start() 已在 setPractice 前注入 source='daily'，链路不再断。
    const cached0 = session.getPractice()
    // 快照判定要求 refId+module 双匹配：随机抽题撞上残留快照的同一题时不再误标 daily；
    // 同题重练（快照就是本次练习上下文）则合理继承 source
    const snapMatch =
      cached0 && Number(cached0.refId) === refId && (cached0.module || 'topic') === module
    const isDaily =
      (options && options.src) === 'daily' || (snapMatch && cached0.source === 'daily')
    this._src = isDaily ? 'daily' : ''
    this._snapDaily = Boolean(snapMatch && cached0.source === 'daily')
    const meta = copy.MODULE_META[module] || copy.MODULE_META.topic
    this._navigated = false
    this._paused = false
    this._unloaded = false
    this._roundSeq = 0
    this._roundId = 0
    this._roundPending = false
    this._stopAsked = false
    this._reviewSent = false // review 已发出（次数可能已扣）：离开时不再作废轮次
    this._submitted = false // 提交链路已成功走完：本地文件已在 onSubmitted 清掉
    this._tooShort = false // 本地已判定卡线不足：CTA 再点不白跑一趟服务端
    this.refId = refId
    const win = wx.getWindowInfo ? wx.getWindowInfo() : {}
    this.setData({
      module: module,
      // 龙哥需求 1：今日推荐全链路名称——录音页/报告页头部显示「今日推荐」而非「随机话题」
      moduleLabel: isDaily ? '今日推荐' : meta.label,
      hero: copy.HERO_COPY[module] || copy.HERO_COPY.topic,
      // 今日推荐轮次不给「换一题」：换题只能走题目页的专属池（/v1/content/daily/swap），
      // 录音页 randomTopic 会绕过专属池且丢 source（审查修正 4）
      canSwitchTopic: module === 'topic' && !this._snapDaily,
      stuckHint: STUCK_HINTS[module] || STUCK_HINTS.topic,
      remainText: SUGGEST_TEXT,
      statusBarH: (win && win.statusBarHeight) || 20
    })
    this.bindRecorder()
    this.hydrate()
  },

  onShow() {
    theme.apply(this) // 主题同步：切换主题后回页即时生效
    // onHide 停录后回来：解除「导航离开」标记；待提交的录音等用户点按钮。
    // 注意不在这里清 _paused：隐藏态 stop 的 onEnd 回调可能迟到，
    // 清早了会把迟到的收尾误判成正常结束而自动提交（快照消费在 handleRecordEnd）。
    this._navigated = false
    if (this.data.hasRecord && !this.data.recording && !this.data.submitting) {
      this.setData({ statusText: '可以提交' })
    }
    // 之前没拿到轮次（建轮次失败，或「上一轮还在点评中」弹窗后回来）：现在补建
    if (this.data.snapshot && !this._roundId && !this._roundPending && !this.data.failed && !this.data.hasRecord) {
      this.ensureRound()
    }
  },

  onHide() {
    // 2026-12-10 晚批（龙哥 bug）：录音中点右上角菜单再点「小程序名称」进小程序主页也会触发
    // onHide——原实现 cancel + navigateBack，返回后掉回上一级（准备页），录音白录。
    // 改为：隐藏时把当前录音 stop 收尾，已录片段保留不丢弃，也**不退出本页**；
    // 一次性闩锁 _paused 让收尾停在「可以提交」（快照消费在 handleRecordEnd），由用户决定提交或重录。
    // 真正的系统级中断（来电/占用麦克风）走 recorder 原生 interrupt 错误链路，与 onHide 无关。
    if (this.data.recording && !this.data.submitting && !this._submitted && !this._unloaded) {
      this._paused = true
      this.setData({ recording: false, wavePos: -1, statusText: '正在处理录音' })
      recorder.stop().catch(() => {})
      return
    }
    // 已停止待提交（3min 自动停/隐藏收尾）时切走：录音保留，回来后停在「可以提交」由用户决定
  },

  onUnload() {
    this._unloaded = true
    this._roundSeq += 1 // 在途的建轮次回调作废（孤儿轮次交给服务端 / 下次建轮次时回收）
    recorder.cancel()
    this._navigated = true
    if (this.data.submitting) wx.hideLoading() // loading 是全局的：不清会留在用户回到的那一页上
    // review 已发出（次数可能已扣）或已提交成功：轮次交给服务端状态机，不在离开时作废，
    // 本地文件也不删（提交成功的已在 onSubmitted 清掉；review 失败的自愈走 onChainError 的离开分支）。
    if (!this._reviewSent && !this._submitted) {
      // 没提交就离开（用户按返回）：草稿连同本地文件一起作废，别让残留被下一道题误用；
      // 草稿在 onEnd 才建立；录音中每段已 saveFile 落盘的文件从这里补删（10MB 配额）
      recorder.removeFiles(draftFiles())
      recorder.removeFiles(recorder.lastSegments().map(function (s) { return s.tempFilePath }))
      session.clearDraft()
      // 录音没走完就离开：作废本页建的轮次，避免「进行中」轮次卡住下一次练习
      if (this._roundId) {
        api.abandonRound(this._roundId).catch(() => {})
        session.clearRound()
      }
    }
    // 隐私弹层还开着就离开：按「不同意」回给平台，别让挂起的授权一直等
    if (this._privacyResolve) {
      this._privacyResolve({ event: 'disagree' })
      this._privacyResolve = null
    }
  },

  /* ---------------- 初始化 ---------------- */

  bindRecorder() {
    const that = this
    recorder.init({
      onUpdate(text, info) {
        that.applyRecorderUpdate(text, info)
      },
      onError(err) {
        that.handleRecordError(err)
      },
      onEnd(result, reason) {
        that.handleRecordEnd(result, reason)
      },
      // mp3 帧到达心跳（约 120ms 一个）：波形扫描条走一格。录音停了心跳就停，
      // 波形自然静止——比纯 CSS 无限循环诚实（帧里没有响度，见 ARCHITECTURE.md 记档）
      onFrame() {
        that.setData({ wavePos: ((that.data.wavePos || 0) + 1) % DOTS })
      }
    })
  },

  /** 录音出错：权限类给「去设置」的出路，其它只提示；收尾时不再重复弹同一句话 */
  handleRecordError(err) {
    this._errToastAt = Date.now()
    const msg = String((err && err.message) || '')
    if (/auth|deny|permission/i.test(msg) && !/privacy|not declared/i.test(msg)) {
      wx.showModal({
        title: '需要麦克风权限',
        content: '录音需要用到麦克风，请在设置里打开「麦克风」后重试。',
        confirmText: '去设置',
        success: (res) => {
          if (res.confirm) wx.openSetting({})
        }
      })
      return
    }
    wx.showToast({ title: friendlyRecordError(err), icon: 'none' })
  },

  hydrate() {
    const that = this
    const cached = session.getPractice()
    if (cached && cached.module === this.data.module && Number(cached.refId) === this.refId) {
      this.setData({ snapshot: cached, loading: false, failed: false })
      this.ensureRound()
      this.scheduleAutoStart()
      return
    }
    this.setData({ loading: true, failed: false })
    api
      // 先确保有登录态再发请求：冷启动无 token 时省掉一轮「401 → 重登 → 重放」
      .ensureLogin()
      .catch(() => {})
      .then(() => ref.loadRef(this.data.module, this.refId))
      .then((snap) => {
        if (that._unloaded) return
        if (!snap) {
          that.setData({ loading: false, failed: true })
          return
        }
        session.setPractice(snap)
        that.setData({ snapshot: snap, loading: false, failed: false })
        that.ensureRound()
        that.scheduleAutoStart()
      })
      .catch(() => {
        if (that._unloaded) return
        that.setData({ loading: false, failed: true })
      })
  },

  /* ---------------- 自动开录 ---------------- */

  /** 2026-12-07 拍板：进录音页约 1.5 秒自动开录。权限静默预检（不弹「去设置」），失败停手动态 */
  scheduleAutoStart() {
    const that = this
    if (this._autoTimer) clearTimeout(this._autoTimer)
    this._autoTimer = setTimeout(() => {
      this._autoTimer = null
      that.tryAutoStart()
    }, AUTO_START_MS)
  },

  tryAutoStart() {
    if (this._unloaded || this.data.failed || this.data.loading) return
    if (this.data.recording || this.data.hasRecord || this.data.submitting || this._submitted) return
    if (this._permAsking) return
    const that = this
    this._permAsking = true
    recorder.checkPermission().then((state) => {
      that._permAsking = false
      if (that._unloaded) return
      if (state !== 'granted') {
        // 前置失败（权限拒绝 / 隐私未声明）：停在手动态，用户点麦克风走手动授权流程
        that.setData({ statusText: '点击开始' })
        return
      }
      that.withRound().then(
        () => {
          if (!that._unloaded && !that.data.recording && !that.data.hasRecord) that.startRecord()
        },
        (err) => that.handleRoundError(err)
      )
    })
  },

  /* ---------------- 轮次 ---------------- */

  /**
   * 确保有属于本题的轮次：返回 Promise<轮次 id>。没有轮次的录音是交不了的，
   * 所以开录前一律先过这里（补建期间与页面加载时的建轮次请求合并）。
   */
  withRound() {
    if (this._roundId) return Promise.resolve(this._roundId)
    if (!this._roundWait) {
      this._roundWait = this.requestRound().then(
        (id) => {
          this._roundWait = null
          return id
        },
        (err) => {
          this._roundWait = null
          throw err
        }
      )
    }
    return this._roundWait
  },

  /** 建轮次：POST /v1/practice/rounds；失败自己提示（页面加载 / 切回 / 重置时用） */
  ensureRound() {
    return this.requestRound().catch((err) => this.handleRoundError(err))
  },

  /** 建轮次请求本体：成功 resolve 轮次 id；被更新的请求取代 / 页面已离开 → reject {code:'stale'} */
  requestRound() {
    const seq = ++this._roundSeq
    this._roundPending = true
    // 自选材料（refId<=0）：材料全文随建轮次带上（服务端存 topic_snapshot，不入公共题库）
    const snap = this.data.snapshot
    const custom = snap && Number(this.refId) <= 0 ? { title: snap.title, article: snap.article } : null
    return api
      // 先确保有登录态再建轮次：冷启动无 token 时省掉一轮「401 → 重登 → 重放」
      .ensureLogin()
      .catch(() => {})
      .then(() => api.createRound(this.data.module, this.refId, custom, this._src))
      .then((round) => this.acceptRound(round, seq, false))
  },

  /**
   * 建轮次回调。必须校验轮次属于本题：服务端对「已有活跃轮次」是原样返回的，
   * 一旦拿到别的题目的残留轮次，录音会提交到旧题上、按旧题点评并扣额度。
   */
  acceptRound(round, seq, retried) {
    const that = this
    this._roundPending = false
    const stale = { code: 'stale' }
    if (!round || !round.id) return Promise.reject({ code: 'round_lost' })
    const mine = round.module === this.data.module && Number(round.ref_id) === this.refId
    if (!mine) {
      if (this._unloaded) return Promise.reject(stale)
      // 兼容未修复的服务端：作废残留轮次后重建一次
      if (retried) {
        api.abandonRound(round.id).catch(() => {})
        return Promise.reject({ code: 'foreign', message: '上一轮还没处理完，请稍后再试' })
      }
      return api
        .abandonRound(round.id)
        .catch(() => {})
        .then(() => api.createRound(this.data.module, this.refId, null, this._src))
        .then((r2) => that.acceptRound(r2, seq, true))
    }
    if (this._unloaded) return Promise.reject(stale) // 页面已离开：孤儿轮次不在这里作废（避免误伤重进后复用的同一轮）
    if (seq !== this._roundSeq) return Promise.reject(stale) // 已被更新的建轮次请求取代
    this._roundId = round.id
    session.setRound(round)
    this.setData({ roundNo: round.round_no || 1 })
    return Promise.resolve(round.id)
  },

  handleRoundError(err) {
    this._roundPending = false
    if (this._unloaded || !err || err.code === 'stale') return
    if (err.code === 'round_in_progress') {
      const pending = session.getPendingRound()
      wx.showModal({
        title: '上一轮还在点评中',
        content: '这一轮点评完成后才能开始新的练习，可以先回去看看它的进度。',
        cancelText: '回首页',
        confirmText: pending ? '查看进度' : '知道了',
        success: (res) => {
          if (res.confirm && pending) {
            nav.push('/pages/report-load/report-load?round_id=' + pending)
          } else {
            wx.switchTab({ url: '/pages/home/home' })
          }
        }
      })
      return
    }
    // 页面加载与点麦克风可能先后失败：同一句话 1.5 秒内只弹一次
    const msg = err.message || '没能开始这一轮，请再点一次麦克风'
    const now = Date.now()
    if (msg === this._roundErrMsg && now - (this._roundErrAt || 0) < 1500) return
    this._roundErrMsg = msg
    this._roundErrAt = now
    wx.showToast({ title: msg, icon: 'none', duration: 2400 })
  },

  /* ---------------- 录音 ---------------- */

  /** 计时下方的进度提示（PRD v2：删「说满 X 秒才能提交」倒计时口径，固定建议文案） */
  hintText(recording, hasAudio, elapsedMs) {
    if (!recording && hasAudio) return '已停止录音，点「结束并提交」生成 AI 点评'
    return SUGGEST_TEXT
  },

  applyRecorderUpdate(text, info) {
    const patch = {}
    const sec = info.durationSec || 0
    if (sec !== this.data.elapsed) {
      patch.elapsed = sec
      patch.elapsedText = fmt.fmtClock(sec)
      patch.filled = Math.min(DOTS, Math.round((sec / MAX_SEC) * DOTS))
    }
    const remainText = this.hintText(!!info.recording, !!info.hasAudio, info.elapsedMs || 0)
    if (remainText !== this.data.remainText) patch.remainText = remainText
    const enough = (info.elapsedMs || 0) >= MIN_MS
    if (enough !== this.data.enough) patch.enough = enough
    if (text !== this.data.transcript) patch.transcript = text
    if (info.segmentCount !== this.data.segmentCount) patch.segmentCount = info.segmentCount
    if (info.elapsedMs > 0 && !this.data.started) patch.started = true
    if (Object.keys(patch).length) this.setData(patch)
  },

  onTapMic() {
    if (this._permAsking) return
    if (this.data.loading || this.data.failed) {
      wx.showToast({ title: '题目还没加载好，请先重新加载', icon: 'none' })
      return
    }
    // PRD v2：录音中麦克风只是装饰，不是暂停/结束按钮——点了不响应（提交走底部「结束并提交」）
    if (this.data.recording) return
    if (this.data.hasRecord) {
      // 已有一段录音：误触不该直接覆盖
      wx.showModal({
        title: '重新录制',
        content: '重录会覆盖刚才的录音，确定吗？',
        confirmText: '重录',
        cancelText: '取消',
        success: (res) => {
          if (res.confirm) this.beginWithPermission()
        }
      })
      return
    }
    this.beginWithPermission()
  },

  beginWithPermission() {
    const that = this
    if (this._permAsking) return
    // 授权弹窗期间连点会发出两次 wx.authorize，第二次失败会在录音中误弹「需要麦克风权限」
    this._permAsking = true
    this.setData({ statusText: '正在连接麦克风' })
    recorder.checkPermission().then((state) => {
      that._permAsking = false
      if (that._unloaded) return
      if (state === 'unavailable') {
        // 平台侧拦下了授权（多半是后台隐私指引没声明麦克风）：去设置里也开不了，别误导用户
        that.setData({ statusText: '点击开始' })
        wx.showToast({ title: '录音功能暂不可用，请稍后再试', icon: 'none', duration: 2400 })
        return
      }
      if (state === 'denied') {
        that.setData({ statusText: '点击开始' })
        wx.showModal({
          title: '需要麦克风权限',
          content: '录音需要用到麦克风，请在设置里打开「麦克风」后重试。',
          confirmText: '去设置',
          success: (res) => {
            if (res.confirm) wx.openSetting({})
          }
        })
        return
      }
      // 先拿到本题的轮次再开录：没有轮次的录音交不了，白录一场
      that.withRound().then(
        () => {
          if (!that._unloaded) that.startRecord()
        },
        (err) => {
          that.setData({ statusText: '点击开始' })
          that.handleRoundError(err)
        }
      )
    })
  },

  startRecord() {
    if (!this._roundId) return
    // 上一段没提交的录音不再需要：连同本地文件一起清掉
    recorder.removeFiles(draftFiles())
    session.clearDraft()
    this._tooShort = false
    this.setData({
      hasRecord: false,
      statusText: '录音中',
      recording: true,
      started: false,
      elapsed: 0,
      elapsedText: '00:00',
      filled: 0,
      segmentCount: 0,
      wavePos: -1,
      enough: false,
      ctaText: '结束并提交',
      remainText: SUGGEST_TEXT
    })
    recorder.start()
  },

  /**
   * 录音中点「结束并提交」（PRD v2）：未满 10s → 不停止录音，只提示；满 10s → 停录即上传进报告。
   * 旧「重新开始」确认弹窗随 30s 口径一并删除。
   */
  requestStop() {
    if (this._stopAsked) return
    if (recorder.getElapsedMs() < MIN_MS) {
      wx.showToast({ title: '录制时间太短，建议十秒以上', icon: 'none' })
      return
    }
    this.stopRecording()
  },

  /** 作废当前录音并立刻重开（保留给麦克风重录路径） */
  restartRecord() {
    const that = this
    // 等原生 onStop 回来再开新录音，否则迟到的 onStop 会被当成新一段的停止
    recorder.cancel().then(() => {
      if (that._unloaded) return
      that.resetForRetry()
      that.startRecord()
    })
  },

  /** 时长已够：停录，onEnd 回来后统一进入提交流程 */
  stopRecording() {
    if (this._stopAsked) return
    if (!recorder.isRecording()) return
    this._stopAsked = true
    this.setData({ statusText: '正在处理录音' })
    recorder.stop()
  },

  /** 底部主按钮：录音中 = 结束并提交（不足 10s 只提示不停）；已停录 = 提交点评 */
  onSubmitTap() {
    if (this.data.recording) {
      this.requestStop()
      return
    }
    if (!this.data.hasRecord || this.data.submitting || this._submitted) return
    if (this._tooShort) {
      // 本地已判定卡线不足：不再白跑一趟服务端，直接引导重录
      const d = session.getDraft() || {}
      this.askTooShort(Math.round(Number(d.durationMs || 0) / 1000))
      return
    }
    this.gateThenSubmit()
  },

  handleRecordEnd(result, reason) {
    if (this._unloaded) return
    this._stopAsked = false // 收尾完成：解除 stopRecording 的防重入闩锁（下次开录后还能停）
    // 隐藏态收尾（onHide 里 stop）是一次性闩锁：快照后立即清除，防迟到回调遇上新 onShow 误判
    const paused = this._paused
    this._paused = false
    const hasAudio = !!result.hasAudio
    // 草稿一定先落 session 再谈提交：收尾结果无论何时回来，用户回来点按钮要用它
    if (hasAudio) session.setDraft(result)
    else session.clearDraft()
    const tooShort = hasAudio && Number(result.durationMs || 0) < TOO_SHORT_MS
    this._tooShort = tooShort
    // PRD v2：3 分钟自动停止 = 保留已录内容、显示可提交状态，等用户手动点「结束并提交」
    const maxStop = reason === 'max'
    this.setData({
      recording: false,
      hasRecord: hasAudio,
      statusText: !hasAudio ? '点击开始' : this._navigated || paused || maxStop ? '可以提交' : '正在处理录音',
      ctaText: '结束并提交'
    })
    if (!hasAudio) {
      // 没有音频（权限 / 系统异常）：不提交，提示重录（刚弹过出错原因就不再叠一句）
      this.setData({ started: false })
      if (Date.now() - (this._errToastAt || 0) > 2500) {
        wx.showToast({ title: '没有录到音频，请再试一次', icon: 'none' })
      }
      return
    }
    // 提交时机（PRD v2）：只有用户主动点「结束并提交」（满 10s）才上传进报告。
    // 3 分钟自动停、隐藏态（右上角菜单/主页/切后台）收尾都不自动提交，等用户点按钮。
    if (this._navigated || paused || maxStop) return
    if (tooShort) {
      this.askTooShort(Math.round(Number(result.durationMs || 0) / 1000))
      return
    }
    this.afterRecordEnd()
  },

  /** 卡线停止（客户端时长不足 10.2s，服务端实测可能 <10s）：不发起提交，引导重录 */
  askTooShort(sec) {
    const that = this
    const minSec = config.MIN_DURATION_SEC
    wx.showModal({
      title: '录音不足 ' + minSec + ' 秒',
      content:
        '只录了 ' + sec + ' 秒，说满 ' + minSec + ' 秒才能提交 AI 点评。中途停下就不能接着录了，请重录一次。',
      confirmText: '重录一次',
      cancelText: '返回',
      success: (res) => {
        if (that._unloaded) return
        if (res.confirm) that.resetForRetry()
        else that.setData({ statusText: '可以提交' })
      }
    })
  },

  /* ---------------- 提交（自 listen 页迁入：finish → review → 轮询页） ---------------- */

  /** 停止成功（时长够）：先拿最新额度过提交闸门（提交是唯一扣次数的操作，扣之前让用户看见还剩多少） */
  afterRecordEnd() {
    const that = this
    this.setData({ statusText: '正在处理录音' })
    wx.showLoading({ title: '准备提交', mask: true })
    api
      .quota({ fresh: true })
      .then((q) => {
        if (that._unloaded) return
        const src = (q && q.quota) || q || {}
        const isMember = !!src.is_member
        const left = isMember ? Number(src.member_today_left || 0) : Number(src.free_remaining || 0)
        that.quota = { isMember: isMember, left: left }
        wx.hideLoading()
        that.gateThenSubmit()
      })
      .catch(() => {
        // 拿不到额度不拦提交：服务端 review 时还有 402 兜底
        if (that._unloaded) return
        wx.hideLoading()
        that.submitNow()
      })
  },

  /** 提交闸门：免费次数用完引导激活码；只剩最后 1 次先确认；其余直接提交 */
  gateThenSubmit() {
    const that = this
    const q = this.quota
    if (q && !q.isMember) {
      if (q.left <= 0) {
        this.askRedeem()
        return
      }
      if (q.left === 1) {
        wx.showModal({
          title: '提交 AI 点评',
          content: '提交后将用掉你最后一次免费 AI 点评次数。',
          confirmText: '确认提交',
          cancelText: '暂不提交',
          success: (res) => {
            if (that._unloaded) return
            if (res.confirm) that.submitNow()
            else that.setData({ statusText: '可以提交' })
          }
        })
        return
      }
    }
    this.submitNow()
  },

  /** 免费次数已用完：给「输入激活码」这个下一步 */
  askRedeem() {
    const that = this
    this.setData({ statusText: '可以提交' })
    wx.showModal({
      title: 'AI 点评次数已用完',
      content: '免费次数已用完。输入激活码后，每天可提交 10 次 AI 点评。',
      confirmText: '输入激活码',
      cancelText: '稍后再说',
      success: (res) => {
        if (that._unloaded) return
        // member 页已并入 me 页弹窗（需求 2）：me 是 tab 页，switchTab + 全局标记触发自动弹窗
        if (res.confirm) {
          getApp().globalData.pendingRedeem = true
          wx.switchTab({ url: '/pages/me/me' })
        }
      }
    })
  },

  submitNow() {
    if (this.data.submitting || this._submitted) return
    const that = this
    const draft = session.getDraft() || {}
    const payload = {
      segments: draft.segments || [],
      transcript: draft.text || '',
      durationSec: draft.durationSec || 0
    }
    this.setData({ submitting: true, statusText: '正在处理录音' })
    wx.showLoading({ title: '准备提交', mask: true })
    this.withRound().then(
      (roundId) => {
        if (that._unloaded) return
        wx.showLoading({ title: '上传录音', mask: true })
        that.runChain({ id: roundId, module: this.data.module, ref_id: this.refId }, payload, 0)
      },
      (err) => that.failChain(err, { id: this._roundId, module: this.data.module })
    )
  },

  /** finish → review，成功后进轮询页 */
  runChain(round, payload, replayed) {
    const that = this
    api
      .finishRound(round.id, payload)
      .then(() => {
        // finish 回来时用户已经离开：不发起 review（review 才扣次数），这一轮交给 onUnload 的 abandon
        if (that._unloaded) throw { code: 'left' }
        wx.showLoading({ title: '提交点评', mask: true })
        that._reviewSent = true
        return api.reviewRound(round.id)
      })
      .then(() => that.onSubmitted(round))
      .catch((err) => that.onChainError(err, round, payload, replayed))
  },

  onSubmitted(round) {
    wx.hideLoading()
    this._submitted = true
    session.clearDraft()
    // 音频已上传，本地文件不再需要
    recorder.removeFiles(draftFiles())
    // 用户已经离开：次数已扣，点评在后台照常进行——留个指针，不把人拽回来
    if (this._unloaded) {
      session.setPendingRound(round.id)
      return
    }
    this.setData({ submitting: false })
    nav.redirect('/pages/report-load/report-load?round_id=' + round.id)
  },

  /**
   * 请求可能已经到过服务端（响应丢了 / 轮次被作废）：先看一眼轮次状态再决定。
   *   reviewing / reviewed → 直接去轮询，不重复提交
   *   failed             → 直接重试 review（failed 允许重新 review）
   *   recorded           → 音频已在服务端，直接重评（不重传）
   *   void / 不存在       → 换一个新轮次重放一次
   */
  onChainError(err, round, payload, replayed) {
    const code = (err && err.code) || ''
    if (code === 'left') return // 还没发出 review 用户就离开了：没什么可补救的
    if (this._unloaded) {
      // 离开之后才失败的 review：发出去过就有可能已经扣了次数——确认一下并留个指针
      if (!this._reviewSent || (code !== 'network' && code !== 'timeout')) return
      return api
        .getRound(round.id)
        .then((res) => {
          const st = (res && res.round && res.round.status) || ''
          if (st === 'reviewing' || st === 'reviewed') session.setPendingRound(round.id)
        })
        .catch(() => {})
    }
    const maybeStarted =
      code === 'timeout' || code === 'network' || code === 'not_finishable' || code === 'not_reviewable'
    if (!maybeStarted) {
      this.failChain(err, round)
      return
    }
    const that = this
    wx.showLoading({ title: '确认状态', mask: true })
    api
      .getRound(round.id)
      .then((res) => {
        const rd = (res && res.round) || {}
        if (rd.status === 'reviewing' || rd.status === 'reviewed') return that.onSubmitted(round)
        // failed / recorded 都允许重新 review：音频已在服务端，不必让用户再传一遍
        if (rd.status === 'failed' || rd.status === 'recorded') {
          wx.showLoading({ title: '提交点评', mask: true })
          that._reviewSent = true
          return api.reviewRound(round.id).then(() => that.onSubmitted(round))
        }
        if (rd.status === 'void' || !rd.status) return that.replay(round, payload, replayed)
        throw err
      })
      .catch((e) => {
        if (e && e.status === 404) return that.replay(round, payload, replayed)
        throw e
      })
      .catch((e) => that.failChain(e || err, round))
  },

  /** 轮次已作废：为同一道题新建轮次，用同一份录音重放一次 */
  replay(round, payload, replayed) {
    const refId = Number(round.ref_id) || 0
    // 用户已经离开就不重放了：重放会真的扣次数，还会把人拽回轮询页
    // 自选材料 refId=0 合法（2026-12-07 拍板）；普通模块 refId=0 说明轮次数据损坏，照旧拒绝
    const custom = refId <= 0 && round.module === 'story'
    if (this._unloaded || replayed || (refId <= 0 && !custom)) {
      return Promise.reject({ code: 'round_lost' })
    }
    wx.showLoading({ title: '重新提交', mask: true })
    const snap = this.data.snapshot
    const reqCustom = custom && snap ? { title: snap.title, article: snap.article } : null
    return api
      .createRound(round.module || this.data.module, refId, reqCustom, this._src)
      .then((fresh) => {
        if (!fresh || !fresh.id || Number(fresh.ref_id) !== refId) {
          throw { code: 'round_lost' }
        }
        this._roundId = fresh.id // 同步：onUnload 的 abandon 守卫按 roundId 比对
        session.setRound(fresh)
        this.runChain(fresh, payload, 1)
      })
  },

  failChain(err, round) {
    wx.hideLoading()
    if (this._unloaded) return
    this.setData({ submitting: false, statusText: '可以提交' })
    this.handleSubmitError(err, round)
  },

  handleSubmitError(err, round) {
    const code = (err && err.code) || ''
    const minSec = config.MIN_DURATION_SEC
    if (code === 'quota_exhausted') {
      this.askRedeem()
      return
    }
    // 自选材料内容审核未过（批次G）：服务端 details 带类别/违规片段/修改建议，modal 逐条展示
    if (code === 'material_violation') {
      const det = (err && err.details) || {}
      const lines = []
      if (det.category) lines.push('违规类别：' + det.category)
      if (det.excerpt) lines.push('违规片段：' + det.excerpt)
      if (det.suggestion) lines.push('修改建议：' + det.suggestion)
      wx.showModal({
        title: '材料未通过内容审核',
        content: lines.length ? lines.join('\n') : '材料含不允许的内容，请修改后重新导入。',
        showCancel: false,
        confirmText: '返回修改',
        success: () => {
          // 退回导入表单：录音页没有可重试的轮次（服务端未建轮）
          nav.back()
        }
      })
      return
    }
    if (code === 'already_reviewing' || code === 'round_in_progress') {
      // 已经有一轮在点评：直接去轮询，不重复扣费
      nav.redirect('/pages/report-load/report-load?round_id=' + round.id)
      return
    }
    // 录音本身的校验不过：只给用户看得懂的说法，不透出服务端的原始报错
    const redoCopy = {
      too_short: '说满 ' + minSec + ' 秒才能提交 AI 点评，请重录一次。',
      too_long: '单次录音最长 3 分钟，请重新录一次。',
      duration_mismatch: '这段录音无法确认时长，请重录一次。',
      audio_required: '没有读到录音文件，请重录一次。',
      empty_transcript: '没有识别到有效的语音。请换个安静些的环境、离麦克风近一点重录一次。'
    }
    if (redoCopy[code]) {
      wx.showModal({
        title: code === 'too_short' ? '录音不足 ' + minSec + ' 秒' : code === 'too_long' ? '录音太长了' : '没有识别到有效内容',
        content: redoCopy[code],
        showCancel: false,
        confirmText: '重录一次',
        success: (res) => {
          if (res.confirm) this.resetForRetry()
        }
      })
      return
    }
    if (code === 'not_finishable' || code === 'not_reviewable' || code === 'round_lost') {
      wx.showToast({ title: '这次练习已失效，请重录一次', icon: 'none', duration: 2400 })
      return
    }
    wx.showToast({ title: (err && err.message) || '提交失败，请重试', icon: 'none', duration: 2400 })
  },

  /* ---------------- 左上角返回（PRD v2：录音中/待提交弹确认；系统返回手势直接丢弃） ---------------- */

  /** 自定义导航左上角返回：提交中=允许取消本次提交直接退出；录音中/待提交=弹确认弹窗 */
  onBackTap() {
    if (this.data.submitting || this._submitted) {
      this.exitNow()
      return
    }
    if (this.data.recording || this.data.hasRecord) {
      this.setData({ exitAsk: true })
      return
    }
    this.exitNow()
  },

  /** 「继续录音」：只关弹窗，录音和计时不停（弹窗期间本来就没停） */
  onExitContinue() {
    this.setData({ exitAsk: false })
  },

  /** 「退出录音」：丢弃本次录音并返回题目/材料页 */
  onExitConfirm() {
    this.exitNow()
  },

  exitNow() {
    this.setData({ exitAsk: false })
    wx.navigateBack({
      fail: () => wx.switchTab({ url: '/pages/home/home' })
    })
  },

  /* ---------------- 重置 ---------------- */

  resetForRetry() {
    this._navigated = false
    this._tooShort = false
    this.setData({
      started: false,
      recording: false,
      elapsed: 0,
      elapsedText: '00:00',
      filled: 0,
      segmentCount: 0,
      wavePos: -1,
      hasRecord: false,
      enough: false,
      submitting: false,
      ctaText: '结束并提交',
      remainText: SUGGEST_TEXT,
      statusText: '点击开始'
    })
    // 被作废的那段录音，本地文件也要一起清掉
    recorder.removeFiles(draftFiles())
    session.clearDraft()
    if (!this._roundId && !this._roundPending) this.ensureRound()
  },

  /* ---------------- 隐私授权弹层 ---------------- */

  /**
   * 平台隐私授权：app.js 把 wx.onNeedPrivacyAuthorization 转给当前页面。
   * 「同意并继续」是 open-type="agreePrivacyAuthorization" 的 button——用户点它才算同意
   * （官方流程），弹层里另给「查看指引」和「不同意」。
   */
  handlePrivacyNeed(resolve) {
    this._privacyResolve = resolve
    this.setData({ privacyAsk: true })
  },

  onPrivacyAgree() {
    const resolve = this._privacyResolve
    this._privacyResolve = null
    this.setData({ privacyAsk: false })
    if (resolve) resolve({ event: 'agree' })
  },

  onPrivacyDecline() {
    const resolve = this._privacyResolve
    this._privacyResolve = null
    this.setData({ privacyAsk: false })
    if (resolve) resolve({ event: 'disagree' })
  },

  openPrivacyContract() {
    wx.openPrivacyContract({})
  },

  /* ---------------- 换一题（仅随机话题） ---------------- */

  onChangeTopic() {
    if (!this.data.canSwitchTopic) return
    const that = this
    if (this.data.recording) {
      wx.showToast({ title: '先结束录音再换题', icon: 'none' })
      return
    }
    wx.showModal({
      title: '换一题',
      content: '当前这一轮会作废，重新抽一道题？',
      confirmText: '换一题',
      success: (res) => {
        if (!res.confirm) return
        that.switchTopic()
      }
    })
  },

  switchTopic() {
    const that = this
    const seq = ++this._roundSeq // 让在途的旧建轮次回调作废
    this._roundPending = false
    const oldId = this._roundId
    const exclude = this.refId || 0
    this._roundId = 0
    wx.showLoading({ title: '换题中', mask: true })
    const abandon = oldId ? api.abandonRound(oldId).catch(() => {}) : Promise.resolve()
    abandon
      .then(() => api.randomTopic(exclude))
      .then((data) => {
        const snap = ref.normalize('topic', data)
        if (!snap || !snap.refId) {
          throw { code: 'not_found', message: '暂时没有别的题目了，稍后再试试' }
        }
        session.setPractice(snap)
        that.refId = snap.refId
        that.setData({ snapshot: snap })
        return api.createRound('topic', snap.refId)
      })
      .then((newRound) => that.acceptRound(newRound, seq, false))
      .then(() => {
        wx.hideLoading()
        that.resetForRetry()
      })
      .catch((err) => {
        wx.hideLoading()
        if (that._unloaded) return
        wx.showToast({ title: (err && err.message) || '换题失败', icon: 'none' })
        // 换题半途失败：旧轮次可能已作废，给当前题目补建一个
        that.ensureRound()
      })
  },

  onRetry() {
    this.setData({ failed: false })
    this.hydrate()
  },

  onShareAppMessage() {
    return { title: '一起来练表达', path: '/pages/home/home' }
  }
})
