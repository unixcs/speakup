/**
 * tools/mp-diag.js · 首页加载失败诊断（临时排查用）
 * 一次跑完：装请求钩子 → reLaunch 首页 → 等 8s → 打印请求明细 + 页面状态 + 一发裸请求对照
 */
const automator = require('miniprogram-automator')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const WS = process.env.MP_WS || 'ws://127.0.0.1:9421'
const URL = 'https://speakup-api.oiob.cn/v1/gate'

async function main() {
  const mini = await automator.connect({ wsEndpoint: WS })
  await mini.evaluate(() => {
    if (wx.__diag) return 'already'
    const D = (wx.__diag = { rows: [] })
    const orig = wx.request.bind(wx)
    wx.request = function (opt) {
      const url = String((opt && opt.url) || '')
      const row = { m: (opt && opt.method) || 'GET', u: url, st: null, e: '' }
      D.rows.push(row)
      return orig(
        Object.assign({}, opt, {
          success(res) {
            row.st = res.statusCode
            if (opt.success) opt.success(res)
          },
          fail(err) {
            row.st = 'FAIL'
            row.e = JSON.stringify(err)
            if (opt.fail) opt.fail(err)
          }
        })
      )
    }
    return 'ok'
  })
  await mini.reLaunch('/pages/home/home')
  await sleep(8000)
  const rows = await mini.evaluate(() => wx.__diag.rows)
  const page = await mini.currentPage()
  const data = await page.data()
  console.log('--- requests ---')
  rows.forEach((r) => console.log(` ${r.m} ${r.u} -> ${r.st} ${r.e}`))
  console.log('--- page ---')
  console.log(
    JSON.stringify(
      {
        path: page.path,
        failed: data.failed,
        loading: data.loading,
        hasData: data.hasData,
        daily: data.dailyTopic && data.dailyTopic.id,
        splashShow: data.splashShow,
        themeCls: data.themeCls,
        gate: data.gate
      },
      null,
      1
    )
  )
  const raw = await mini.evaluate(
    (url) =>
      new Promise((resolve) => {
        const t = setTimeout(() => resolve('TIMEOUT'), 12000)
        wx.request({
          url,
          method: 'GET',
          timeout: 10000,
          success: (r) => {
            clearTimeout(t)
            resolve('HTTP ' + r.statusCode)
          },
          fail: (e) => {
            clearTimeout(t)
            resolve('FAIL ' + JSON.stringify(e))
          }
        })
      }),
    URL
  )
  console.log('--- raw control ---', raw)
  await mini.disconnect()
  process.exit(0)
}
main().catch((e) => {
  console.error('diag fail:', e.message)
  process.exit(1)
})
