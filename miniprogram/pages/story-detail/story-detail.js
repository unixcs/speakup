/**
 * pages/story-detail · 阅读故事（步骤 1/2）
 * 故事正文来自 GET /v1/stories/:id 的 content（JSON 字符串数组）。
 * 2026-12-07 拍板：60 秒阅读倒计时；龙哥需求 6（2026-12-10）：读完（或点「读完了」）
 * 直接进录音页——复述独立准备页（story-prep）正式删除，骨架与引导问题保留在本页
 * （v0.2.18 重接龙哥 PR#2：「这次练习的目标」+「复述骨架」两卡回歸，自选材料换 RETELL_HINT）。
 * 自选材料（PRD §2.2）：id=0 时走 session 内存快照（cacheRef('story:0')，stories 页导入时挂入），
 * 不查库；label 显示「自选材料」而非「复述总结 · 自选」。
 */
const api = require('../../utils/api')
const session = require('../../utils/session')
const refUtil = require('../../utils/ref')
const nav = require('../../utils/nav')
const recorder = require('../../utils/recorder')
const theme = require('../../utils/theme')

const READ_COUNTDOWN = 60 // 拍板：阅读倒计时 60 秒，归零自动进录音页

// 自选材料复述提示（demo retellSettings.hint 1:1；龙哥 PR#2 v0.2.18 重接）
const RETELL_HINT = '先抓住核心观点，分点梳理，再用自己的话表达。'

const EMOJI_RULES = [
  { key: '蝎', emoji: '🚶' },
  { key: '龟', emoji: '🐢' },
  { key: '兔', emoji: '🐇' },
  { key: '狐', emoji: '🦊' },
  { key: '狼', emoji: '🐺' },
  { key: '鸟', emoji: '🐦' },
  { key: '马', emoji: '🐴' },
  { key: '鱼', emoji: '🐟' },
  { key: '树', emoji: '🌳' },
  { key: '花', emoji: '🌸' },
  { key: '灯', emoji: '🏮' },
  { key: '桥', emoji: '🌉' },
  { key: '雨', emoji: '🌧' },
  { key: '山', emoji: '⛰' },
  { key: '海', emoji: '🌊' }
]

function pickEmoji(title) {
  for (let i = 0; i < EMOJI_RULES.length; i++) {
    if (String(title).indexOf(EMOJI_RULES[i].key) >= 0) return EMOJI_RULES[i].emoji
  }
  return '📖'
}

const GOALS = ['把故事的冲突、行动、结局讲清楚', '尝试用自己的话重新组织句子', '结尾加上一句自己的理解']

// 复述骨架（原 story-prep 页内容并入：读完直接录，页面上给最后的提醒）
const SKELETON = [
  { key: '开头', text: '交代谁、在什么地方、遇到什么事（一到两句）' },
  { key: '经过', text: '讲清冲突和行动：他怎么想、怎么做' },
  { key: '转折', text: '最关键的一下（对话/意外/决定）' },
  { key: '结尾', text: '结局 + 一句自己的理解或感受' }
]

Page({
  data: {
    themeCls: '', // 主题类（竹青/墨夜/日光白）· 首帧快照，避免闪白闪黑
    loading: true,
    failed: false,
    id: 0,
    title: '',
    level: '入门',
    custom: false, // 自选材料：head 显示「自选材料」（PRD §2.2，id=0 走 session 快照）
    goals: GOALS,
    skeleton: SKELETON,
    paragraphs: [],
    questions: [],
    emoji: '📖',
    countdown: READ_COUNTDOWN,
    leaving: false
  },

  onLoad(options) {
    const id = Number((options && options.id) || 0)
    this._unloaded = false
    // 今日推荐链路（龙哥需求 1）：src=daily 时快照注入 source（审查 A1：story 不经过
    // prep（需求 6 删复述准备页），prep.js 注入点覆盖不到本页，须自接）
    this._dailySrc = (options && options.src) === 'daily'
    this.setData({ id: id })
    this.load(id)
  },

  onShow() {
    theme.apply(this) // 主题同步：切换主题后回页即时生效
    this._hidden = false
    // 从报告页返回（leaving 残留 true）：复位回可练状态，主按钮/倒计时恢复（审查 A5）
    if (this.data.leaving) {
      this.setData({ leaving: false, countdown: READ_COUNTDOWN })
    }
    if (this.data.paragraphs.length) this.startCountdown()
  },

  onHide() {
    // PRD v2 §5：阅读倒计时中切后台/锁屏 → 取消本次流程，回故事题库；再进来从头计时。
    // 主动跳录音页（leaving=true）不算：那是正常前进导航。
    this._hidden = true
    this.clearTimer()
    if (!this.data.leaving && this.data.countdown > 0 && !this._unloaded) {
      wx.navigateBack({ fail: () => {} })
    }
  },

  onUnload() {
    this._unloaded = true
    this.clearTimer()
  },

  load(id) {
    const that = this
    const cached = session.getCachedRef('story:' + id)
    if (cached) {
      this.apply(cached)
      return
    }
    this.setData({ loading: true, failed: false })
    api
      // 先确保有登录态再发请求：冷启动无 token 时省掉一轮「401 → 重登 → 重放」
      .ensureLogin()
      .catch(() => {})
      .then(() => api.story(id))
      .then((data) => {
        if (that._unloaded) return
        if (!data) {
          that.setData({ loading: false, failed: true })
          return
        }
        const snap = refUtil.normalize('story', data)
        if (this._dailySrc) snap.source = 'daily'
        session.cacheRef('story:' + id, snap)
        that.apply(snap)
      })
      .catch(() => {
        if (!that._unloaded) that.setData({ loading: false, failed: true })
      })
  },

  apply(snap) {
    // src=daily 链路无论走缓存还是新鲜数据都强制标注（审查 A1：缓存可能早于 daily 进入）
    if (this._dailySrc) snap.source = 'daily'
    this.snap = snap
    const custom = !!snap.custom
    this.setData({
      loading: false,
      failed: false,
      id: snap.refId,
      title: snap.title,
      level: custom ? '自选材料' : snap.level,
      custom: custom,
      paragraphs: snap.paragraphs || [],
      questions: (snap.questions || []).slice(0, 3),
      // 自选材料没有复述骨架（谁/哪里/冲突不适用），换 demo retellSettings.hint 一句提示
      skeleton: custom ? [{ key: '提示', text: RETELL_HINT }] : SKELETON,
      emoji: pickEmoji(snap.title),
      countdown: READ_COUNTDOWN
    })
    this.startCountdown()
    // 拍板：阅读期间提前要麦克风权限，读完直接开录不被授权弹窗打断（静默预检，被拒不打扰）
    recorder.checkPermission().catch(() => {})
  },

  startCountdown() {
    const that = this
    this.clearTimer()
    if (this.data.leaving || this._hidden) return // 页面不可见时不起计时器，onShow 再启动
    if (!this.data.paragraphs.length || this.data.loading || this.data.failed) return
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

  /** 读完了（按钮 / 倒计时归零）：redirectTo 录音页（龙哥需求 6，2026-12-10：
   *  复述独立准备页删除，阅读页读后直达录音；原文/骨架/引导问题保留在本页）。
   *  本页不进返回栈；录音页隐藏正文，凭记忆复述。 */
  goRecord() {
    const that = this
    const snap = this.snap
    if (!snap || this.data.leaving || this._unloaded) return
    this.clearTimer()
    this.setData({ leaving: true })
    session.setPractice(snap)
    nav.redirect('/pages/record/record?module=' + snap.module + '&ref_id=' + snap.refId, (ok) => {
      // 真跳不过去就复位闩锁，否则页面会卡成「按钮全灭」
      if (!ok && !that._unloaded) that.setData({ leaving: false })
    })
  },

  back() {
    nav.back()
  },

  onRetry() {
    this.load(this.data.id)
  },

  onShareAppMessage() {
    // 自选材料是用户私有的：分享文案不透出材料标题
    return {
      title: this.data.custom ? '来练复述总结' : '来练复述总结：' + this.data.title,
      path: '/pages/stories/stories'
    }
  }
})
