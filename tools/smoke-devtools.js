/**
 * smoke-devtools.js · speakup 小程序 DevTools 冒烟（automator, 端口 9421）
 * 前置：cli.bat auto --project miniprogram --auto-port 9421
 * 断言：①连接 ②首页在栈 ③首页拉到 dell 后端真数据（loading 结束且非 failed）④Tab 页可切换
 */
const automator = require('miniprogram-automator')

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function main() {
  const mini = await automator.connect({ wsEndpoint: 'ws://127.0.0.1:9421' })
  console.log('[1] connected')

  const sys = await mini.systemInfo()
  console.log('[2] envVersion=', sys.envVersion, 'platform=', sys.platform, 'SDK=', sys.SDKVersion)

  let pages = await mini.pageStack()
  console.log('[3] pageStack =', pages.map((p) => p.path))
  let home = pages.find((p) => p.path === 'pages/home/home')
  if (!home) home = await mini.switchTab('/pages/home/home')
  if (!home) throw new Error('home page not reachable')

  // 等首页数据（dell 后端）：loading=false 且 failed=false，最多 15s
  let data = null
  for (let i = 0; i < 15; i++) {
    await sleep(1000)
    data = await home.data()
    if (data && data.loading === false && data.failed === false) break
  }
  console.log('[4] home.data keys =', Object.keys(data || {}).join(','))
  console.log('[4] loading=', data.loading, 'failed=', data.failed)
  if (data.loading || data.failed) throw new Error('home data not loaded from backend (loading/failed stuck)')

  // 找一个非空数据字段佐证真数据
  const sampleKeys = Object.keys(data).filter((k) => {
    const v = data[k]
    return Array.isArray(v) ? v.length > 0 : v && typeof v === 'object' ? Object.keys(v).length > 0 : typeof v === 'string' ? v.length > 0 : false
  })
  console.log('[5] non-empty fields:', sampleKeys.slice(0, 12).join(','))
  if (!sampleKeys.length) throw new Error('home data all empty')

  // Tab 切换走查
  for (const tab of ['pages/growth/growth', 'pages/me/me']) {
    const p = await mini.switchTab('/' + tab)
    console.log('[6] switchTab', tab, '->', p && p.path)
  }

  await mini.disconnect()
  console.log('SMOKE PASS')
}

main().catch((e) => {
  console.error('SMOKE FAIL:', e && e.message)
  process.exit(1)
})
