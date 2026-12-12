/**
 * utils/theme.js · 三主题（竹青 / 墨夜 / 日光白）
 *
 * 2026-12-11 UI 美化 v4 · P3：主题切换器 + 动态 tabBar + 首帧快照。
 *
 * 机制说明：
 * 1) CSS 变量在 app.wxss 的 `page` 上给默认值（竹青），三套主题各自的变量组在
 *    `.jy-theme-*` 类里；页面根 view 带上 `{{themeCls}}` 即可整体换肤（变量沿 DOM 继承）。
 * 2) 首帧快照：主题 key 存在 storage（同步读，无异步），页面 onLoad 里同步 setData，
 *    首帧渲染前就带上正确的主题类 → 不闪白也不闪黑；读失败/未知 key 一律回退竹青。
 * 3) 原生部件（导航栏 / tabBar / 下拉背景）不在 DOM 里，用官方 API 同步切换。
 * 4) tabBar 图标是位图：每个主题一套 PNG（assets/tabbar/*-<theme>.png），切主题时
 *    用 wx.setTabBarItem 换 iconPath / selectedIconPath。
 *
 * 红线：主题只改颜色与质感，不改任何业务逻辑与接口契约；不引入外部字体/图标库。
 */

// 主题清单：顺序即切换器里的展示顺序
const THEMES = [
  {
    key: 'bamboo',
    name: '竹青',
    desc: '默认',
    // 2026-12-12 v5（拍板 D3-B）：底色往绿压一档（原 #F2F6F3 与日光白 #F4F2EE 肉眼难辨），
    // 白卡在更绿的底上才浮得起来；swatch 同步。
    swatch: ['#E6EEE7', '#DCEAE0', '#397D64'],
    navBg: '#E6EEE7',
    navText: '#000000', // 微信只认 #ffffff/#000000（2026-12-12 修 bug：原来传 'black' 整笔失败被静默吞）
    tabBg: '#E6EEE7',
    tabColor: '#3D5148',
    tabSelected: '#397D64',
    pageBg: '#E6EEE7',
    icons: { home: 'home', growth: 'growth', me: 'me' },
    // canvas / 内联 SVG 拿不到 CSS 变量，这里维护一份同口径的色值
    canvas: {
      icon: '#286451', // 线性图标描边（浅底）
      iconAlt: '#245848', // 次按钮内的描边（浅底）
      iconSolid: '#FFFFFF', // 主按钮内的实心图标
      grid: 'rgba(57, 125, 100, 0.14)',
      axis: 'rgba(57, 125, 100, 0.10)',
      area: 'rgba(57, 125, 100, 0.16)',
      line: '#397D64',
      label: 'rgba(23, 46, 37, 0.72)'
    }
  },
  {
    key: 'ink',
    name: '墨夜',
    desc: '深色护眼',
    swatch: ['#101512', '#1D2A24', '#86C0A6'],
    navBg: '#101512',
    navText: '#ffffff', // 2026-12-12 修 bug：原来传 'white' 不是合法值
    tabBg: '#101512',
    tabColor: '#7E8C85',
    tabSelected: '#86C0A6',
    pageBg: '#101512',
    icons: { home: 'home-ink', growth: 'growth-ink', me: 'me-ink' },
    canvas: {
      icon: '#86C0A6', // 墨夜：描边改浅荷绿，压暗底才看得清
      iconAlt: '#86C0A6',
      iconSolid: '#0F1512', // 墨夜主按钮是浅荷绿，图标跟文字同色
      grid: 'rgba(134, 192, 166, 0.16)',
      axis: 'rgba(134, 192, 166, 0.12)',
      area: 'rgba(134, 192, 166, 0.18)',
      line: '#86C0A6',
      label: 'rgba(233, 239, 234, 0.78)'
    }
  },
  {
    key: 'paper',
    name: '日光白',
    desc: '暖白纸感',
    // 2026-12-12 v5（拍板 D3-B）：往暖纸压一档（原 #F4F2EE 近似竹青），色温拉开后切换一眼可辨
    swatch: ['#F6F0E3', '#EFE7D2', '#2F6350'],
    navBg: '#F6F0E3',
    navText: '#000000', // 2026-12-12 修 bug：原来传 'black' 不是合法值
    tabBg: '#F6F0E3',
    tabColor: '#5A5346',
    tabSelected: '#2F6350',
    pageBg: '#F6F0E3',
    icons: { home: 'home-paper', growth: 'growth-paper', me: 'me-paper' },
    canvas: {
      icon: '#24503F',
      iconAlt: '#24503F',
      iconSolid: '#FFFFFF',
      grid: 'rgba(47, 99, 80, 0.14)',
      axis: 'rgba(47, 99, 80, 0.10)',
      area: 'rgba(47, 99, 80, 0.16)',
      line: '#2F6350',
      label: 'rgba(29, 42, 35, 0.72)'
    }
  }
]

const STORAGE_KEY = 'jy_theme'
const DEFAULT_KEY = 'bamboo'

function byKey(key) {
  for (let i = 0; i < THEMES.length; i++) {
    if (THEMES[i].key === key) return THEMES[i]
  }
  return null
}

/** 当前主题 key：storage 同步读；异常/未知值一律回退竹青（防闪白闪黑的第一道闸） */
function current() {
  try {
    const k = wx.getStorageSync(STORAGE_KEY)
    return byKey(k) ? k : DEFAULT_KEY
  } catch (e) {
    return DEFAULT_KEY
  }
}

/** 当前主题对象 */
function currentTheme() {
  return byKey(current()) || THEMES[0]
}

/** canvas / 内联 SVG 用的色值（CSS 变量取不到，只能走这份同口径表） */
function canvasColors(key) {
  const t = byKey(key) || THEMES[0]
  return t.canvas || THEMES[0].canvas
}

/** 页面根节点要挂的主题类 */
function cls(key) {
  return 'jy-theme-' + (byKey(key) ? key : DEFAULT_KEY)
}

/**
 * 应用到页面：同步 setData → 首帧即带正确主题（无异步、无闪白）
 * page 可选；不传就只刷原生部件
 */
function apply(page) {
  const key = current()
  if (page && typeof page.setData === 'function') {
    const patch = { themeCls: cls(key) }
    // 避免重复 setData（同值时微信仍会走一次 diff，白白多一次渲染）
    if (page.data && page.data.themeCls !== patch.themeCls) page.setData(patch)
  }
  applyChrome(key)
  return key
}

/** 原生部件换肤：导航栏 / tabBar / 下拉背景 / tabBar 图标 */
function applyChrome(key) {
  const t = byKey(key) || THEMES[0]
  // 导航栏
  // 2026-12-12 修白块 bug：fail 不再静默——页面转场动画期间调用会 fail，
  // 延迟 300ms 重试一次；仍失败打 warn 留痕（探针 tools/probe-chrome.js 可实测）。
  try {
    wx.setNavigationBarColor({
      frontColor: t.navText,
      backgroundColor: t.navBg,
      success: function () {},
      fail: function (e) {
        setTimeout(function () {
          wx.setNavigationBarColor({
            frontColor: t.navText,
            backgroundColor: t.navBg,
            success: function () {},
            fail: function (e2) {
              console.warn('[theme] setNavigationBarColor fail:', (e2 && e2.errMsg) || e)
            }
          })
        }, 300)
      }
    })
  } catch (e) {}
  // 下拉刷新背景（露底色）
  try {
    wx.setBackgroundColor({
      backgroundColor: t.pageBg,
      backgroundColorTop: t.pageBg,
      backgroundColorBottom: t.pageBg,
      success: function () {},
      fail: function () {}
    })
  } catch (e) {}
  // tabBar 配色
  // 2026-12-12 修白块 bug：与导航栏同参数——参数本身合法，疑似转场竞态 fail，同样重试一次
  try {
    wx.setTabBarStyle({
      color: t.tabColor,
      selectedColor: t.tabSelected,
      backgroundColor: t.tabBg,
      borderStyle: 'white',
      success: function () {},
      fail: function (e) {
        setTimeout(function () {
          wx.setTabBarStyle({
            color: t.tabColor,
            selectedColor: t.tabSelected,
            backgroundColor: t.tabBg,
            borderStyle: 'white',
            success: function () {},
            fail: function (e2) {
              console.warn('[theme] setTabBarStyle fail:', (e2 && e2.errMsg) || e)
            }
          })
        }, 300)
      }
    })
  } catch (e) {}
  // tabBar 图标（位图按主题换一套）
  const names = ['home', 'growth', 'me']
  for (let i = 0; i < names.length; i++) {
    const n = names[i]
    try {
      wx.setTabBarItem({
        index: i,
        iconPath: '/assets/tabbar/' + t.icons[n] + '.png',
        selectedIconPath: '/assets/tabbar/' + t.icons[n] + '-active.png',
        success: function () {},
        fail: function () {}
      })
    } catch (e) {}
  }
}

/**
 * 切换主题：落 storage + 立刻刷原生部件。
 * 页面自身的 class 由调用方 apply(page) 同步（避免跨页通信的异步延迟）。
 */
function set(key) {
  if (!byKey(key)) key = DEFAULT_KEY
  try {
    wx.setStorageSync(STORAGE_KEY, key)
  } catch (e) {
    // 存不下（隐私模式等）：本次仍然生效，只是下次启动回默认
  }
  applyChrome(key)
  return key
}

module.exports = {
  THEMES: THEMES,
  STORAGE_KEY: STORAGE_KEY,
  DEFAULT_KEY: DEFAULT_KEY,
  current: current,
  currentTheme: currentTheme,
  cls: cls,
  canvasColors: canvasColors,
  apply: apply,
  applyChrome: applyChrome,
  set: set
}
