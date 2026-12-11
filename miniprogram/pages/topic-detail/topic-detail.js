/**
 * pages/topic-detail · 随机话题卡 / 今日推荐题目页
 * 支持三种进入方式：
 *  - 无参数：GET /v1/topics/random 抽一题（随机话题模块）
 *  - ?id=123&src=daily：今日推荐入口（龙哥需求 1：全链路「今日推荐」，换题走专属池）
 *  - 换题后（todayMode 保持）：仍用今日推荐专属池，名称/归属不变
 */
const api = require('../../utils/api')
const session = require('../../utils/session')
const ref = require('../../utils/ref')
const nav = require('../../utils/nav')
const theme = require('../../utils/theme')

const PREP_SECONDS = 60 // 2026-12-07 拍板：随机话题准备 60 秒
const DAILY_PREP_SECONDS = 30 // 今日推荐仍 30 秒（拍板决议②；换题后保持，不回落 60）

Page({
  data: {
    themeCls: '', // 主题类（竹青/墨夜/日光白）· 首帧快照，避免闪白闪黑
    loading: true,
    failed: false,
    topic: null,
    tags: [],
    level: '初级',
    prepSeconds: PREP_SECONDS,
    fixedTitle: '今天的随机话题',
    fixedId: 0,
    switching: false,
    // 今日推荐模式（src=daily）：页面主标题/绿卡文案/换题行为全套切换（龙哥需求 1/2/3）
    todayMode: false
  },

  onLoad(options) {
    theme.apply(this) // 主题首帧快照：同步 setData，首帧就带对主题
    this.fixedId = options && options.id ? Number(options.id) : 0
    this.todayMode = Boolean(options && options.src === 'daily')
    // 顶部导航按模块切换（json 里是静态标题，运行时覆盖）
    wx.setNavigationBarTitle({ title: this.todayMode ? '今日推荐' : '随机话题' })
    this.setData({
      todayMode: this.todayMode,
      // 龙哥需求 3：今日推荐模式栏目标题固定「今天的推荐话题」，换题后也不变；
      // 随机话题模式保持原分支（指定 id 直进时显示「话题」）
      fixedTitle: this.todayMode
        ? '今天的推荐话题'
        : this.fixedId
        ? '话题'
        : '今天的随机话题',
      fixedId: this.fixedId,
      prepSeconds: this.fixedId ? DAILY_PREP_SECONDS : PREP_SECONDS
    })
    this.load()
  },

  onShow() {
    // 换主题回本页：同步重刷主题类（首帧快照逻辑在 onLoad，这里补回页场景）
    theme.apply(this)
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
    if (this.todayMode) {
      // 龙哥需求 1/3：今日推荐换题走专属池（服务端 /v1/content/daily/swap，
      // 与首页「换一题」同源；池里可能换出 scene/story，redirect 分流到对应入口）
      api
        .swapDaily()
        .then((daily) => {
          if (!daily || !daily.id) {
            wx.showToast({ title: '没有更多题目了', icon: 'none' })
            that.setData({ switching: false })
            return
          }
          if (daily.module === 'scene') {
            // 换出场景：直达它的准备页（与首页推荐卡 goDaily 同款跳法），栈内替换
            nav.redirect('/pages/prep/prep?module=scene&ref_id=' + daily.id + '&src=daily')
            return
          }
          if (daily.module === 'story') {
            nav.redirect('/pages/story-detail/story-detail?id=' + daily.id + '&src=daily')
            return
          }
          // 换出话题：留在本页，todayMode/fixedId 保持（准备仍 30 秒）；
          // switching 必须复位，否则按钮永远停在「换题中…」点不动（审查修正 2）
          that.fixedId = daily.id
          that.setData({
            switching: false,
            fixedId: daily.id,
            fixedTitle: '今天的推荐话题',
            prepSeconds: DAILY_PREP_SECONDS
          })
          // 换题已改写服务端 user_daily：首页推荐卡缓存失效，回去看到的就是同一道题
          api.invalidate('/v1/home')
          that.load()
        })
        .catch(() => {
          // 抽题接口是静默的：不补一句 toast，断网 / 只有一道题时点了就像没反应
          wx.showToast({ title: '换题失败，请稍后再试', icon: 'none' })
          that.setData({ switching: false })
        })
      return
    }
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
    if (this.todayMode) snap.source = 'daily' // 龙哥需求 1：快照带来源，录音页 label「今日推荐」+ 建轮次 source=daily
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
    return { title: this.todayMode ? '今天的推荐话题，开口说说看' : '抽一道话题，开口说说看', path: '/pages/topic-detail/topic-detail' }
  }
})
