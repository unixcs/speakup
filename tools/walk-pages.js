/**
 * tools/walk-pages.js · 13 页全量走查（模拟器）
 * 用法：NODE_PATH=<全局 node_modules> node tools/walk-pages.js
 * 前提：DevTools 已用「无 plugins 块」的 app.json 编译且模拟器存活（见 miniprogram/README.md §4 补充）。
 * tabs 走 switchTab，其余 navigateTo（不带参数，验「能加载不崩」，带参页显示空态属正常）。
 * lands：无参进入时的预期落点（缺省为本页）。
 */
const automator = require('miniprogram-automator')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const PAGES = [
  { url: '/pages/home/home', tab: true },
  { url: '/pages/growth/growth', tab: true },
  { url: '/pages/me/me', tab: true },
  { url: '/pages/scenes/scenes' },
  { url: '/pages/stories/stories' },
  { url: '/pages/prep/prep' },
  { url: '/pages/record/record' },
  // PRD v2：独立打卡完成页已删（报告页内联打卡）
  { url: '/pages/topic-detail/topic-detail' },
  { url: '/pages/story-detail/story-detail' },
  { url: '/pages/report-load/report-load' },
  { url: '/pages/report/report' },
  // 注：独立会员页已于 272350a 删除（激活改为「我的」页弹窗），不再走查
]
async function main() {
  const mini = await automator.connect({ wsEndpoint: 'ws://127.0.0.1:9421' })
  const errors = []
  mini.on('console', (msg) => {
    if (msg.type === 'error') errors.push(String(msg.args && msg.args[0]).slice(0, 160))
  })
  let pass = 0, fail = 0
  for (const p of PAGES) {
    try {
      if (p.tab) await mini.switchTab(p.url)
      else await mini.navigateTo(p.url)
      await sleep(2500)
      const page = await mini.currentPage()
      const data = await page.data()
      const keys = Object.keys(data).filter((k) => k !== '__webviewId__')
      const ok = page.path === (p.lands || p.url.slice(1))
      console.log(ok ? 'PASS' : 'PATH-MISMATCH', p.url, '| dataKeys:', keys.slice(0, 8).join(','))
      ok ? pass++ : fail++
      if (!p.tab) { try { await mini.navigateBack() } catch (e) {} await sleep(400) }
    } catch (e) {
      console.log('FAIL', p.url, '|', e.message.slice(0, 140))
      fail++
    }
  }
  console.log(`console.error messages: ${errors.length}`)
  errors.slice(0, 10).forEach((e) => console.log('  [console.error]', e))
  console.log(`WALK ${pass} pass / ${fail} fail`)
  await mini.disconnect()
  process.exit(fail ? 1 : 0)
}
main().catch((e) => { console.error('walk fail:', e.message); process.exit(1) })
