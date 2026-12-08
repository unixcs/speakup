/**
 * utils/nav.js · 页面跳转兜底
 *
 * - push(url, complete)：栈未满走 navigateTo；页面栈将触顶（小程序上限 10 层）时自动
 *   降级 redirectTo，避免「webview count limit exceed」让按钮静默失效。同一 url 400ms
 *   内重复调用只执行一次（全局防连点，兜住没写页面级闩锁的入口）。
 * - redirect(url, done)：redirectTo；万一失败再退 reLaunch，保证流程页之间不卡死。
 * - back(fallback)：栈里只有当前页时 navigateBack 既不返回也不回调 fail（模拟器实测），
 *   显式回首页或指定 tab。
 */
const MAX_STACK = 10
const TAP_GAP_MS = 400

let lastUrl = ''
let lastAt = 0

function depth() {
  try {
    return (getCurrentPages() || []).length
  } catch (e) {
    return 0
  }
}

/** @returns {Promise<boolean>} 是否真的发起了跳转 */
function push(url, complete) {
  const now = Date.now()
  if (url === lastUrl && now - lastAt < TAP_GAP_MS) {
    // 被去重的这一次也要回调：调用方靠它复位页面上的「跳转中」闩锁
    if (complete) complete()
    return Promise.resolve(false)
  }
  lastUrl = url
  lastAt = now
  const method = depth() >= MAX_STACK ? 'redirectTo' : 'navigateTo'
  return new Promise((resolve) => {
    wx[method]({
      url: url,
      success: () => resolve(true),
      fail: () => resolve(false),
      complete: () => {
        if (complete) complete()
      }
    })
  })
}

/** redirectTo，失败再退 reLaunch；done(ok) 用于复位页面上的「离开中」闩锁 */
function redirect(url, done) {
  wx.redirectTo({
    url: url,
    success: () => {
      if (done) done(true)
    },
    fail: () => {
      wx.reLaunch({
        url: url,
        success: () => {
          if (done) done(true)
        },
        fail: () => {
          if (done) done(false)
        }
      })
    }
  })
}

function back(fallback) {
  const home = fallback || '/pages/home/home'
  if (depth() > 1) {
    wx.navigateBack({
      delta: 1,
      fail: () => wx.switchTab({ url: home })
    })
    return
  }
  wx.switchTab({ url: home })
}

module.exports = { push, redirect, back, MAX_STACK }
