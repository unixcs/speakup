// custom-tab-bar · 需求 03（2026-12-14 · 龙哥9项批B）
// 启用自定义底栏：实心/空心双态图标 + 按压反馈（80ms 缩至 92%、松开 150ms 平滑恢复）
// + 两主题配色（竹青/墨夜）+ 页面 onShow 按实际路由同步选中项。
// 图标位图 assets/tabbar/*.png（PIL 重制：空心=线稿，实心=填充+留白，仅变色不合格已被否）。
// 红线：不增加胶囊背景、顶部短线、额外圆形底板或厚重阴影；保持底栏高度及底部安全区。
const theme = require('../utils/theme.js')

/** 三个一级入口：顺序与 app.json tabBar.list 一致 */
const TABS = [
  { pagePath: '/pages/home/home', text: '首页', icon: 'home' },
  { pagePath: '/pages/growth/growth', text: '成长', icon: 'growth' },
  { pagePath: '/pages/me/me', text: '我的', icon: 'me' }
]

/** 当前页面路由 → 入口下标（找不到时 0，与原生行为一致） */
function routeIndex() {
  try {
    const pages = getCurrentPages()
    const cur = '/' + (pages[pages.length - 1] || {}).route
    for (let i = 0; i < TABS.length; i++) {
      if (TABS[i].pagePath === cur) return i
    }
  } catch (e) {}
  return 0
}

Component({
  data: {
    selected: 0,
    themeKey: 'bamboo',
    press: undefined, // 正在按压的入口下标（undefined=无按压）
    hidden: false, // v0.2.62：页面底部弹层期间隐藏底栏（getTabBar().setData({hidden:true})）
    tabs: []
  },

  lifetimes: {
    attached() {
      this.refresh(theme.current())
    }
  },

  methods: {
    /** 页面 onShow 调用：路由定选中项、主题定配色（需求 03「状态同步」）。
     *  selected/themeKey 有变化才 setData，避免每页 onShow 白走渲染。 */
    sync(key) {
      const idx = routeIndex()
      const patch = {}
      if (this.data.selected !== idx) patch.selected = idx
      if (this.data.themeKey !== key) patch.themeKey = key
      if (Object.keys(patch).length) this.setData(patch)
      this.refresh(key, idx)
    },

    /** 按主题重建图标路径表（竹青 home.png/home-active.png；墨夜 home-ink/*.png） */
    refresh(key) {
      const t = theme.byKey ? theme.byKey(key) : null
      const conf = t || theme.currentTheme()
      const tabs = TABS.map(function (item) {
        const stem = '/assets/tabbar/' + conf.icons[item.icon]
        return {
          pagePath: item.pagePath,
          text: item.text,
          iconPath: stem + '.png',
          iconActPath: stem + '-active.png'
        }
      })
      this.setData({ tabs: tabs, themeKey: (conf && conf.key) || 'bamboo' })
    },

    onTap(e) {
      const idx = e.currentTarget.dataset.idx
      if (idx === undefined || idx === null) return
      // 需求 03：重复点击当前项不重复加载页面（switchTab 同页会重触发 onShow，直接拦）
      if (idx === this.data.selected) return
      const tab = (this.data.tabs || [])[idx]
      if (!tab) return
      // 切换失败（页面未注册等）保持原选中；按压态由 touchend/touchcancel 复原
      wx.switchTab({ url: tab.pagePath })
    },

    /** 按压反馈：只缩放目标图标、文字不移动（transform 不占布局）。
     *  滑出取消（touchcancel）或松开都复原，不误跳转。 */
    onTouchStart(e) {
      const idx = e.currentTarget.dataset.idx
      this._pressAt = Date.now()
      this.setData({ press: idx })
    },
    onTouchEnd() {
      if (this.data.press !== undefined) this.setData({ press: undefined })
      this._pressAt = 0
    },
    onTouchCancel() {
      if (this.data.press !== undefined) this.setData({ press: undefined })
      this._pressAt = 0
    }
  }
})
