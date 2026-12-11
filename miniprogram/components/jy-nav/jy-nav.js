/**
 * components/jy-nav · 自定义导航条（2026-12-12 v5 · 拍板 D2-B）
 *
 * 背景：三个 tab 页 navigationStyle: custom 后，背景色延伸到状态栏后面（语落式沉浸），
 * 原生标题没了，这个组件负责：占住「状态栏 + 导航条」的高度 + 画标题。
 * 背景透明（页面 page 背景色 var(--bg) 自然铺满全屏），标题色 var(--text) 跟主题走。
 *
 * 高度算法（微信自定义导航标准公式）：
 *   总高 = 状态栏高度 + 导航条高度
 *   导航条高度 = 胶囊高度 + (胶囊top - 状态栏高度) × 2（上下留白对称，标题与胶囊垂直居中对齐）
 * 取不到胶囊/窗口信息的机型兜底 20 + 44（iPhone 经典值）。
 */
Component({
  properties: {
    title: { type: String, value: '' }
  },
  data: {
    statusBarHeight: 20,
    navBarHeight: 44
  },
  lifetimes: {
    attached: function () {
      let statusBarHeight = 20
      let navBarHeight = 44
      try {
        const win = (wx.getWindowInfo && wx.getWindowInfo()) || wx.getSystemInfoSync()
        if (win && win.statusBarHeight) statusBarHeight = win.statusBarHeight
      } catch (e) {}
      try {
        const capsule = wx.getMenuButtonBoundingClientRect && wx.getMenuButtonBoundingClientRect()
        if (capsule && capsule.height && capsule.top) {
          const gap = capsule.top - statusBarHeight
          if (gap > 0) navBarHeight = capsule.height + gap * 2
        }
      } catch (e) {}
      this.setData({ statusBarHeight: statusBarHeight, navBarHeight: navBarHeight })
    }
  }
})
