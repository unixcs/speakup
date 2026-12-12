/**
 * pages/prep · 准备页
 * 参数：module=topic|scene&ref_id=xx[&limit=秒数]
 * 随机话题：60 秒倒计时（2026-12-07 拍板）；今日推荐入口显式传 limit=30 仍 30 秒。
 * 场景（PRD 2.4 详情页）：不限时；「第 X / 总题数」、换一题（客户端从 /v1/scenes 同大类随机排除，
 * 与题库页「随机一题」同口径，服务端无 scenes/random）、对方开场绿卡、「开始回应」。
 * 复述总结已删独立准备页（龙哥需求 6）：阅读页读完后直达录音页，本页不再承接 story。
 * 倒计时结束或点主按钮 → redirectTo 录音页（本页不进返回栈）
 */
const api = require('../../utils/api')
const session = require('../../utils/session')
const ref = require('../../utils/ref')
const copy = require('../../utils/copy')
const nav = require('../../utils/nav')
const recorder = require('../../utils/recorder')
const theme = require('../../utils/theme')

const TOPIC_COUNTDOWN = 60 // 2026-12-07 拍板：随机话题准备 60 秒

Page({
  data: {
    themeCls: '', // 主题类（竹青/墨夜/日光白）· 首帧快照，避免闪白闪黑
    module: 'topic',
    moduleLabel: '随机话题',
    hero: copy.HERO_COPY.topic,
    snapshot: null,
    countdown: TOPIC_COUNTDOWN,
    limitSec: TOPIC_COUNTDOWN,
    limited: true,
    directions: copy.PREP_DIRECTIONS,
    prepTip: copy.PREP_TIPS.topic,
    loading: true,
    failed: false,
    leaving: false,
    // 场景详情页（PRD 2.4）：第 X / 总题数、换一题
    sceneIndex: 0,
    sceneTotal: 0,
    switchingScene: false,
    // 2026-12-10 对齐审计：场景卡说话人标签（面试官问/对方问/现场要求…）+ 参考回应折叠
    sceneSpeaker: '对方说',
    sceneGuidance: '',
    showRef: false,
    hasRef: false,
    // 龙哥 2026-12-11：场景描述卡默认折叠，点卡片展开/收起
    sceneDescOpen: false
  },

  onLoad(options) {
    const module = (options && options.module) || 'topic'
    const refId = Number((options && options.ref_id) || 0)
    const meta = copy.MODULE_META[module] || copy.MODULE_META.topic
    // 硬倒计时：随机话题 60s（今日推荐入口传 limit=30）；场景不限时。
    // story 已不进准备页（龙哥需求 6：阅读页直达录音），这里不再有 story 分支。
    const argLimit = Number((options && options.limit) || 0)
    const limitSec = module === 'topic' ? (argLimit > 0 ? argLimit : TOPIC_COUNTDOWN) : 0
    this.refId = refId
    this._hidden = false
    this._unloaded = false
    this._loadSeq = 0
    this._sceneSeq = 0
    this._scenePool = null
    // 今日推荐直达场景准备页时 URL 带 src=daily（home goDaily / topic-detail 换题分流同款）
    this._dailySrc = Boolean(options && options.src === 'daily')
    // 龙哥需求 1：今日推荐（src=daily）全链路名称——准备页/录音页的模块名显示「今日推荐」。
    // 快照在 topic-detail.start() 已写入（snap.source='daily'），onLoad 时直接可读。
    const cached = session.getPractice()
    const isToday = module === 'topic' && cached && cached.source === 'daily'
    this.setData({
      module: module,
      moduleLabel: isToday ? '今日推荐' : meta.label,
      hero: copy.HERO_COPY[module] || copy.HERO_COPY.topic,
      prepTip: copy.PREP_TIPS[module] || copy.PREP_TIPS.topic,
      // 「我怎么理解这个话题」这组展开方向只对话题成立
      directions: module === 'topic' ? copy.PREP_DIRECTIONS : [],
      limitSec: limitSec,
      limited: limitSec > 0,
      countdown: limitSec || 0
    })
    this.hydrate()
    // 2026-12-07 拍板：准备页提前要麦克风权限——倒计时走完直接开录，别让授权弹窗打断流程。
    // 静默预检（首次会弹微信授权框）；被拒了不打扰，录音页里有完整的「去设置」引导。
    recorder.checkPermission().catch(() => {})
  },

  onShow() {
    theme.apply(this) // 主题同步：切换主题后回页即时生效
    this._hidden = false
    if (this.data.snapshot) this.startCountdown()
  },

  onHide() {
    // PRD v2 §5：准备倒计时中切后台/锁屏 → 取消本次流程，回题目/材料页；再进来从头计时。
    // 主动跳录音页（leaving=true）不算：那是正常前进导航；不限时模块（场景）只暂停不取消。
    this._hidden = true
    this.clearTimer()
    if (!this.data.leaving && this.data.limited && !this._unloaded) {
      wx.navigateBack({ fail: () => {} })
    }
  },

  onUnload() {
    this._unloaded = true
    this._hidden = true
    this.clearTimer()
  },

  /** 场景元信息回填：说话人标签 / demo guidance / 参考回应有无（换题也复用） */
  applySceneMeta(snap) {
    if (!snap || this.data.module !== 'scene') return
    const meta = copy.SCENE_COPY[snap.category] || {}
    this.setData({
      sceneSpeaker: meta.speaker || '对方说',
      sceneGuidance: meta.guidance || '',
      hasRef: Boolean(snap.refAnswer),
      showRef: false,
      sceneDescOpen: false
    })
  },

  // 龙哥 2026-12-11：场景描述卡展开/收起（话题形态卡片不响应）
  onSceneCardTap() {
    if (this.data.module !== 'scene') return
    this.setData({ sceneDescOpen: !this.data.sceneDescOpen })
  },

  hydrate() {
    const that = this
    const seq = ++this._loadSeq
    const cached = session.getPractice()
    if (cached && Number(cached.refId) === Number(this.refId) && cached.module === this.data.module) {
      this.setData({ snapshot: cached, loading: false, failed: false })
      this.applySceneMeta(cached)
      this.startCountdown()
      this.loadScenePool()
      return
    }
    this.setData({ loading: true, failed: false })
    api
      // 先确保有登录态再发请求：冷启动无 token 时省掉一轮「401 → 重登 → 重放」
      .ensureLogin()
      .catch(() => {})
      .then(() => ref.loadRef(this.data.module, this.refId))
      .then((snap) => {
        if (that._unloaded || seq !== that._loadSeq) return
        if (!snap) {
          that.setData({ loading: false, failed: true })
          return
        }
        // 龙哥需求 1：场景/复述被今日推荐换出或指定时（URL 带 src=daily），快照注入来源——
        // 录音页 createRound 据此上报 source=daily，rounds.source 统计口径全模块贯通
        if (this._dailySrc && snap.module !== 'topic') snap.source = 'daily'
        session.setPractice(snap)
        that.setData({ snapshot: snap, loading: false, failed: false })
        that.applySceneMeta(snap)
        that.startCountdown()
        that.loadScenePool()
      })
      .catch(() => {
        if (that._unloaded || seq !== that._loadSeq) return
        that.setData({ loading: false, failed: true })
      })
  },

  /**
   * 场景详情页（PRD 2.4）：拉同大类全量题池，算出「第 X / 总题数」。
   * 服务端没有 scenes/random：场景本来就是全量列表下发（loadRef 也依赖它），
   * 换一题在客户端随机排除当前题，与题库页「随机一题」同口径。
   */
  loadScenePool() {
    if (this.data.module !== 'scene') return
    const that = this
    const seq = ++this._sceneSeq
    api
      .scenes()
      .then((list) => {
        if (that._unloaded || seq !== that._sceneSeq) return
        // 今日推荐可能指定了 category；题库入口按 ?cat 传（prep 页暂无 cat 参数）→ 用当前题的 category 归池
        const cur = that.data.snapshot
        const cat = (cur && cur.category) || ''
        const pool = cat ? list.filter((s) => (s.category || '') === cat) : list
        that._scenePool = pool
        that.applySceneIndex()
      })
      .catch(() => {
        // 拉不到题池只影响「第 X / 总题数」展示，不阻断练习
      })
  },

  applySceneIndex() {
    const pool = this._scenePool || []
    const curId = Number(this.refId)
    let idx = 0
    for (let i = 0; i < pool.length; i++) {
      if (Number(pool[i].id) === curId) {
        idx = i + 1
        break
      }
    }
    this.setData({ sceneIndex: idx, sceneTotal: pool.length })
  },

  /** 换一题：同大类随机排除当前题；只有一个题时原地不动 */
  switchScene() {
    if (this.data.switchingScene || this.data.leaving) return
    if (!this._scenePool) {
      // 题池还没回来（慢网 / 刚进页）：触发一次加载，别误报「只有这一题」
      this.loadScenePool()
      return
    }
    const pool = this._scenePool.filter((s) => Number(s.id) !== Number(this.refId))
    if (!pool.length) {
      wx.showToast({ title: '这个大类暂时只有这一题', icon: 'none' })
      return
    }
    const that = this
    this.setData({ switchingScene: true })
    const pick = pool[Math.floor(Math.random() * pool.length)]
    const snap = ref.normalize('scene', pick)
    if (!snap) {
      that.setData({ switchingScene: false })
      return
    }
    that.refId = snap.refId
    // 今日推荐链路换题不丢 source（审查 A2：重建快照须继承 _dailySrc，否则
    // 建轮次回落无 source、报告页「今日推荐」标消失）
    if (this._dailySrc) snap.source = 'daily'
    session.setPractice(snap)
    session.cacheRef('scene:' + snap.refId, snap)
    that.setData({ snapshot: snap, switchingScene: false, loading: false, failed: false })
    that.applySceneMeta(snap)
    that.applySceneIndex()
  },

  /** 参考回应（demo question 页折叠块）：默认收起，点击展开/收起 */
  toggleRef() {
    this.setData({ showRef: !this.data.showRef })
  },

  startCountdown() {
    const that = this
    this.clearTimer()
    if (this.data.leaving || this._hidden) return // 页面不可见时不起计时器，onShow 再启动
    if (!this.data.limited) return // 不限时模块不倒数，等用户自己点
    this.timer = setInterval(() => {
      const next = that.data.countdown - 1
      if (next <= 0) {
        that.clearTimer()
        that.setData({ countdown: 0 })
        that.goRecord()
        return
      }
      that.setData({ countdown: next })
    }, 1000)
  },

  clearTimer() {
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }
  },

  skip() {
    this.clearTimer()
    this.goRecord()
  },

  /** 不限时模块的主按钮 */
  onStart() {
    this.clearTimer()
    this.goRecord()
  },

  goRecord() {
    const that = this
    const snap = this.data.snapshot
    if (this.data.leaving || !snap) return
    this.setData({ leaving: true })
    session.setPractice(snap)
    nav.redirect('/pages/record/record?module=' + snap.module + '&ref_id=' + snap.refId, (ok) => {
      // 真跳不过去就复位闩锁，否则页面会卡成「按钮全灭」
      if (!ok && !that._unloaded) that.setData({ leaving: false })
    })
  },

  onRetry() {
    this.setData({ failed: false })
    this.hydrate()
  }
})
