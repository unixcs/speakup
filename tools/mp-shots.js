/**
 * tools/mp-shots.js · 三主题截图矩阵（验收用）
 *
 * 用法（Windows 上跑）：
 *   node tools\mp-shots.js            # 三主题 × 11 页
 *   set MP_REPORT_ROUND=156            # 报告页带真实轮次（默认 156，需先造轮次）
 *   node tools\mp-shots.js ink        # 只跑一个主题
 * 产出：D:\mnt\Projects\speakup\.shots\<theme>\<page>.png
 *
 * 说明：
 * - 主题靠 storage 同步快照（jy_theme），写完立刻 reLaunch 让首帧就是目标主题；
 * - 每页等 2.2s 等接口回填再截图；
 * - 失败不影响其余页面（单页 try/catch）。
 */
const automator = require('miniprogram-automator')
const fs = require('fs')
const path = require('path')

const WS = process.env.MP_WS || 'ws://127.0.0.1:9421'
const OUT = path.join(__dirname, '..', '.shots')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const PAGES = [
  ['home', '/pages/home/home'],
  ['growth', '/pages/growth/growth'],
  ['me', '/pages/me/me'],
  ['prep', '/pages/prep/prep?module=topic&ref_id=1'],
  ['record', '/pages/record/record'],
  ['report-load', '/pages/report-load/report-load'],
  ['report', '/pages/report/report?round_id=' + (process.env.MP_REPORT_ROUND || '156')],
  ['scenes', '/pages/scenes/scenes'],
  ['stories', '/pages/stories/stories'],
  ['story-detail', '/pages/story-detail/story-detail?id=1'],
  ['topic-detail', '/pages/topic-detail/topic-detail?id=1']
]

async function main() {
  const themes = process.argv[2] ? [process.argv[2]] : ['bamboo', 'ink', 'paper']
  const mini = await automator.connect({ wsEndpoint: WS })
  for (const theme of themes) {
    const dir = path.join(OUT, theme)
    fs.mkdirSync(dir, { recursive: true })
    await mini.callWxMethod('setStorageSync', 'jy_theme', theme)
    // 换主题后回到首页：首帧快照 + 原生 chrome 都在首页统一落一次
    await mini.reLaunch('/pages/home/home')
    await sleep(2600)
    for (const [name, url] of PAGES) {
      try {
        await mini.reLaunch(url)
        await sleep(2200)
        const file = path.join(dir, name + '.png')
        await mini.screenshot({ path: file })
        console.log('shot', theme, name, fs.existsSync(file) ? fs.statSync(file).size + 'B' : 'MISSING')
      } catch (e) {
        console.log('shot FAIL', theme, name, e.message)
      }
    }
  }
  await mini.disconnect()
  process.exit(0)
}
main().catch((e) => {
  console.error('shots fail:', e.message)
  process.exit(1)
})
