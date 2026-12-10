/**
 * app.js · 入口
 *
 * ⚠️ 人工接入前置（详见 README.md）：
 * 1) 后台《用户隐私保护指引》需声明「麦克风」用途（否则真机录音授权被拦）。
 * 2) request / uploadFile 合法域名需配置 HTTPS 域名（BASE_URL 见 utils/api.js）。
 * 3) 录音用原生 RecorderManager（utils/recorder.js 是唯一实现），转写在服务端 ASR 完成
 *    （finish 可空 transcript）。不声明麦克风的直接后果见 docs/ARCHITECTURE.md「接入前置」。
 */
const api = require('./utils/api')
const theme = require('./utils/theme')

App({
  globalData: {
    user: null,
    quota: null,
    scenes: null,
    launchAt: Date.now()
  },

  onLaunch() {
    this.setupPrivacy()
    // 主题：启动就按 storage 里的 key 刷原生部件（导航栏/tabBar/下拉底色）
    // —— 小程序原生部件不在 DOM 里，靠 API 才能跟上主题；页面自身的 class 由各页 onLoad 同步 setData
    theme.applyChrome(theme.current())
    // 静默登录：wx-login 失败（未配置 WX_APPID / 503）时自动降级 dev-login，两者都失败则访客态
    api.ensureLogin()
      .then((res) => {
        this.globalData.user = res.user || null
      })
      .catch(() => {
        this.globalData.user = null
      })
  },

  /**
   * 隐私授权：能触发隐私接口的只有录音页（麦克风授权）。平台通过 onNeedPrivacyAuthorization
   * 把「同意 / 不同意」的决定权交给小程序——转给当前页面弹自定义弹层（record 页：
   * 「同意并继续」是 open-type="agreePrivacyAuthorization" 的 button，另有「查看指引」和「不同意」）。
   * 基础库 2.32.3+ 才会触发 onNeedPrivacyAuthorization。
   */
  setupPrivacy() {
    if (!wx.onNeedPrivacyAuthorization) return
    wx.onNeedPrivacyAuthorization((resolve) => {
      const pages = getCurrentPages()
      const top = pages[pages.length - 1]
      if (top && typeof top.handlePrivacyNeed === 'function') {
        top.handlePrivacyNeed(resolve)
        return
      }
      // 兜底（当前页面没有弹层能力时）：系统弹窗，「拒绝」原样回给平台
      wx.showModal({
        title: '隐私授权提示',
        content: '为了录制你的口头表达并生成 AI 点评，需要你同意《用户隐私保护指引》。',
        confirmText: '同意',
        cancelText: '拒绝',
        success: (res) => {
          resolve({ event: res.confirm ? 'agree' : 'disagree' })
        },
        fail: () => {
          resolve({ event: 'disagree' })
        }
      })
    })
  }
})
