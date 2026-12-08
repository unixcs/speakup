/**
 * pages/favorites · 我的收藏（占位）
 * 批次E 拍板 D7：我的页四行入口的「我的收藏」落点。收藏接口未上线（无 /v1/favorites），
 * 本页先做空态占位——入口先通，功能后补，别让四行里出现「点了没反应」的死链。
 */
Page({
  data: {
    empty: true
  },

  goHome() {
    wx.switchTab({ url: '/pages/home/home' })
  }
})
