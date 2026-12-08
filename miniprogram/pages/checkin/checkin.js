/**
 * pages/checkin · 打卡完成（对标产品的底部弹层，这里做成整页 sheet）
 * 数据由 report 页 POST /v1/practice/rounds/:id/checkin 后写入 session。
 */
const session = require('../../utils/session')

Page({
  data: {
    streak: 0,
    totalDays: 0,
    moduleLabel: '随机话题',
    durationText: '00:00',
    already: false
  },

  onLoad() {
    const c = session.getCheckin() || {}
    this.setData({
      streak: Number(c.streak || 0),
      totalDays: Number(c.totalDays || c.streak || 0),
      moduleLabel: c.moduleLabel || '随机话题',
      durationText: c.durationText || '00:00',
      already: !!c.already
    })
  },

  later() {
    wx.switchTab({ url: '/pages/home/home' })
  },

  goGrowth() {
    wx.switchTab({ url: '/pages/growth/growth' })
  },

  onShareAppMessage() {
    const s = Number(this.data.streak || 0)
    return {
      title: s > 0 ? '我在九言表达训练，已经连续打卡 ' + s + ' 天' : '我在九言表达训练，已经开始打卡',
      path: '/pages/home/home'
    }
  }
})
