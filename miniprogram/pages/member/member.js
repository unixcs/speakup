/**
 * pages/member · 会员权益与激活
 * 数据：GET /v1/quota（当前是否会员、到期时间、剩余次数）
 * 激活：POST /v1/member/redeem（服务端唯一账本，幂等）
 * 合规口径：小程序内不出现价格、支付引导、「套餐」等交易字样；开通只走「输入激活码」。
 */
const api = require('../../utils/api')
const copy = require('../../utils/copy')
const config = require('../../utils/config')
const fmt = require('../../utils/format')

const BENEFITS = [
  '每天 10 次 AI 点评，每天 0 点重置',
  '故事 / 话题 / 场景 三个模块通用',
  '练习记录、成长日历随账号保留',
  '会员有效期内不消耗免费次数'
]

Page({
  data: {
    loading: true,
    failed: false,
    isMember: false,
    memberUntil: '',
    freeRemaining: 0,
    freeTotal: config.FREE_TOTAL,
    memberDaily: config.MEMBER_DAILY,
    memberTodayLeft: config.MEMBER_DAILY,
    plans: config.PLANS,
    benefits: BENEFITS,
    code: '',
    redeeming: false,
    rules: copy.QUOTA_RULES
  },

  onLoad() {
    this.load()
  },

  onShow() {
    if (!this.data.loading) this.load()
  },

  load(fresh) {
    const that = this
    api
      // 先确保有登录态再发请求：冷启动无 token 时省掉一轮「401 → 重登 → 重放」
      .ensureLogin()
      .catch(() => {})
      .then(() => api.quota({ fresh: !!fresh }))
      .then((q) => {
        const quota = (q && q.quota) || q || {}
        that.setData({
          loading: false,
          failed: false,
          isMember: !!quota.is_member,
          memberUntil: fmt.fmtDateCn(quota.member_until),
          freeRemaining: Number(quota.free_remaining || 0),
          memberTodayLeft: Number(quota.member_today_left == null ? config.MEMBER_DAILY : quota.member_today_left)
        })
      })
      .catch(() => this.setData({ loading: false, failed: true }))
  },

  onCodeInput(e) {
    this.setData({ code: e.detail.value })
  },

  redeem() {
    const code = String(this.data.code || '').trim()
    if (!code) {
      wx.showToast({ title: '请输入激活码', icon: 'none' })
      return
    }
    if (this.data.redeeming) return
    const that = this
    this.setData({ redeeming: true })
    api
      .redeem(code)
      .then((res) => {
        wx.showModal({
          title: '激活成功',
          content: '会员有效期至 ' + fmt.fmtDateCn((res && res.member_until) || '') + '，每天 10 次 AI 点评。',
          showCancel: false,
          confirmText: '知道了',
          success: () => {
            that.setData({ code: '' })
            that.load()
          }
        })
      })
      .catch((err) => {
        wx.showModal({
          title: err && err.code === 'code_used' ? '激活码已使用' : '激活失败',
          content: (err && err.message) || '请检查激活码是否正确',
          showCancel: false,
          confirmText: '知道了'
        })
      })
      .then(() => {
        that.setData({ redeeming: false })
      })
  },

  tapPlan(e) {
    const id = e.currentTarget.dataset.id
    let plan = null
    for (let i = 0; i < this.data.plans.length; i++) {
      if (this.data.plans[i].id === id) plan = this.data.plans[i]
    }
    if (!plan) return
    wx.showModal({
      title: plan.name,
      content: '向服务方获取激活码，在本页输入即可解锁 ' + plan.days + ' 天会员权益。',
      showCancel: false,
      confirmText: '知道了'
    })
  },

  showRules() {
    wx.showModal({
      title: '次数怎么算',
      content: copy.QUOTA_SHORT,
      showCancel: false,
      confirmText: '知道了'
    })
  },

  goMe() {
    wx.switchTab({ url: '/pages/me/me' })
  },

  onRetry() {
    this.load(true)
  }
})
