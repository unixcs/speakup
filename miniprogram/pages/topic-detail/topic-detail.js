/**
 * pages/topic-detail · 随机话题卡
 * 支持两种进入方式：
 *  - 无参数：GET /v1/topics/random 抽一题
 *  - ?id=123：GET /v1/topics/:id 指定题目（首页每日推荐）
 */
const api = require('../../utils/api')
const session = require('../../utils/session')
const ref = require('../../utils/ref')
const nav = require('../../utils/nav')

const PREP_SECONDS = 60 // 2026-12-07 拍板：随机话题准备 60 秒
const DAILY_PREP_SECONDS = 30 // 今日推荐仍 30 秒（拍板决议②）

Page({
  data: {
    loading: true,
    failed: false,
    topic: null,
    tags: [],
    level: '初级',
    prepSeconds: PREP_SECONDS,
    fixedTitle: '今天的随机话题',
    fixedId: 0,
    switching: false
  },

  onLoad(options) {
    this.fixedId = options && options.id ? Number(options.id) : 0
    // 指定题目进来（首页今日推荐 / 换题后）：它不是「随机」抽到的；今日推荐准备仍 30 秒
    this.setData({
      fixedTitle: this.fixedId ? '话题' : '今天的随机话题',
      fixedId: this.fixedId,
      prepSeconds: this.fixedId ? DAILY_PREP_SECONDS : PREP_SECONDS
    })
    this.load()
  },

  load() {
    const that = this
    this.setData({ loading: true, failed: false })
    api
      // 先确保有登录态再发请求：冷启动无 token 时省掉一轮「401 → 重登 → 重放」
      .ensureLogin()
      .catch(() => {})
      .then(() => (this.fixedId ? api.topic(this.fixedId) : api.randomTopic(0)))
      .then((data) => {
      if (!data || data.error) {
        that.setData({ loading: false, failed: true })
        return
      }
      const snap = ref.normalize('topic', data)
      session.cacheRef('topic:' + snap.refId, snap)
      that.setData({
        loading: false,
        failed: false,
        topic: data,
        tags: snap.tags,
        level: snap.level || '初级'
      })
    }).catch(() => {
      that.setData({ loading: false, failed: true })
    })
  },

  switchTopic() {
    if (this.data.switching) return
    const that = this
    this.setData({ switching: true })
    const exclude = this.data.topic ? this.data.topic.id : 0
    api
      .randomTopic(exclude)
      .then((data) => {
        that.fixedId = 0
        // wxml 的标题/加载文案分支按 data.fixedId 判断：换题后要一起归零；换题后回到 60 秒准备
        that.setData({ fixedId: 0, fixedTitle: '今天的随机话题', prepSeconds: PREP_SECONDS })
        const snap = ref.normalize('topic', data)
        if (snap) session.cacheRef('topic:' + snap.refId, snap)
        that.setData({
          switching: false,
          loading: false,
          failed: false,
          topic: data,
          tags: snap ? snap.tags : [],
          level: (snap && snap.level) || '初级'
        })
      })
      .catch(() => {
        // 抽题接口是静默的：不补一句 toast，断网 / 只有一道题时点了就像没反应
        wx.showToast({ title: '换题失败，请稍后再试', icon: 'none' })
        that.setData({ switching: false })
      })
  },

  start() {
    if (this._navigating) return
    const snap = ref.normalize('topic', this.data.topic)
    if (!snap) return
    this._navigating = true
    session.setPractice(snap)
    // 今日推荐（指定 id）进入仍 30 秒准备，随机抽题 60 秒
    const limit = this.fixedId ? DAILY_PREP_SECONDS : PREP_SECONDS
    nav.push('/pages/prep/prep?module=topic&ref_id=' + snap.refId + '&limit=' + limit, () => {
      this._navigating = false
    })
  },

  onRetry() {
    this.load()
  },

  onShareAppMessage() {
    return { title: '抽一道话题，开口说说看', path: '/pages/topic-detail/topic-detail' }
  }
})
