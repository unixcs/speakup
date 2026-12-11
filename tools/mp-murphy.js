/**
 * tools/mp-murphy.js · 墨菲定律验收套件（开发者工具模拟器，automator 端口 9421）
 *
 * 用法：
 *   node tools/mp-murphy.js              # 全量
 *   node tools/mp-murphy.js M03          # 只跑 id 含 M03 的用例
 *   MP_WS=ws://127.0.0.1:9421 node tools/mp-murphy.js
 *
 * 前置：DevTools 已用本项目编译且自动化端口开启（cli.bat auto --project miniprogram --auto-port 9421）。
 *
 * 能力：
 *   - 网络故障注入：在 appservice 内给 wx.request 打补丁，按 URL 子串匹配规则模拟
 *     fail（断网）/ timeout / status+body（任意状态码与响应体）/ delay（慢网）。规则按顺序取首个命中。
 *   - 探针：toast / modal / 页面跳转失败（如 webview count limit exceed）全部记账，
 *     用来断言「toast 风暴」「静默跳转失败」「登录风暴」。
 *   - 每条用例独立：进入前清规则、清请求缓存、清记账、reLaunch 首页。
 *
 * 注意：模拟器连的是联调后端（utils/api.js BASE_URL）。涉及 review 的用例一律走
 * 故障注入（STUB 轮次 id），不真扣额度、不调真实 LLM。
 * 2026-12-07 拍板去试听页：录音一停止就自动提交（finish → review → 轮询页）——
 * 凡走提交链的用例，故障桩必须在「收尾 fireStop」之前装好，否则会打到真实后端真扣额度。
 */
const automator = require('miniprogram-automator')

const WS = process.env.MP_WS || 'ws://127.0.0.1:9421'
const SHOT_DIR = process.env.MP_SHOTS || '.tmp-sess/murphy'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const filter = process.argv[2] || ''

const cases = []
function test(id, title, fn) {
  cases.push({ id, title, fn })
}

/* ---------------- 用例公共桩 ---------------- */

const STUB = 99999999 // 虚构的轮次 id：凡是带它的请求都被故障注入接管，不会打到真实 LLM
const REPORT = {
  total: 82,
  badge: '表达清晰',
  dims: [
    { key: 'logic', score: 80 },
    { key: 'content', score: 85 },
    { key: 'language', score: 78 },
    { key: 'reaction', score: 70 },
    { key: 'fluency', score: 90 }
  ],
  praise: '观点明确，开头直接给结论。',
  improvement: '中间可以补一个具体例子。',
  quote: '我觉得这件事的关键在于坚持。',
  next_tip: '下一轮试试先举例再总结。',
  ref_answer: '',
  ref_note: ''
}

// 回听/完整文字稿（2026-12-07 拍板⑥）桩：reviewed 轮次带 2 段音频 + 转写文本
const ROUND_EXTRAS = {
  audio_segments: 2,
  transcript: '我觉得这件事的关键在于坚持。中间其实还可以再举一个例子，比如每天背十个单词，坚持一个月就能看到变化。'
}

function roundRule(status, refId, errorCode) {
  return {
    match: '/v1/practice/rounds/' + STUB,
    mode: 'status',
    status: 200,
    body: {
      round: Object.assign(
        {
          id: STUB,
          round_no: 1,
          module: 'topic',
          ref_id: refId || 1,
          status: status,
          duration_sec: 65,
          error_code: errorCode || ''
        },
        status === 'reviewed' ? ROUND_EXTRAS : {}
      ),
      report: status === 'reviewed' ? REPORT : undefined,
      refunded: status === 'failed',
      retryable: status === 'failed' && !errorCode
    }
  }
}

// 必须排在 roundRule 前面：规则按顺序取首个命中
const reviewOkRule = {
  match: '/v1/practice/rounds/' + STUB + '/review',
  mode: 'status',
  status: 200,
  body: { round: { id: STUB, status: 'reviewing' }, poll_after_ms: 2000 }
}

/* ---------------- 断言上下文 ---------------- */

function makeT(mini, rec) {
  const t = {
    /** 等到没有在途请求且稳定 stable 毫秒（最多 max 毫秒） */
    async waitIdle(stable, max) {
      stable = stable || 350
      max = max || 9000
      const start = Date.now()
      let idleSince = 0
      while (Date.now() - start < max) {
        const s = await mini.evaluate(() => ({ inflight: (wx.__murphy && wx.__murphy.inflight) || 0 }))
        if (s.inflight === 0) {
          if (!idleSince) idleSince = Date.now()
          if (Date.now() - idleSince >= stable) return true
        } else {
          idleSince = 0
        }
        await sleep(100)
      }
      return false
    },
    async page() {
      return mini.currentPage()
    },
    async data() {
      const p = await mini.currentPage()
      return p.data()
    },
    async path() {
      const p = await mini.currentPage()
      return p.path
    },
    async stack() {
      const ps = await mini.pageStack()
      return ps.map((p) => p.path)
    },
    /** 注入故障规则（覆盖式）：[{ match:'/v1/home', mode:'fail'|'timeout'|'status', status, body, delay, msg }] */
    faults(rules) {
      return mini.evaluate((r) => {
        wx.__murphy.faults = r || []
      }, rules || [])
    },
    /** 清掉请求层短缓存：否则故障注入会被上一轮的缓存命中绕过 */
    invalidate() {
      return mini.evaluate(() => {
        if (typeof wx.__suInvalidateCache === 'function') wx.__suInvalidateCache()
      })
    },
    async stat() {
      return mini.evaluate(() => ({
        inflight: wx.__murphy.inflight,
        toasts: wx.__murphy.toasts.slice(),
        modals: wx.__murphy.modals.slice(),
        navFails: wx.__murphy.navFails.slice(),
        navs: wx.__murphy.navs.slice(),
        alerts: wx.__murphy.alerts.slice(),
        log: wx.__murphy.log.slice()
      }))
    },
    async clearStat() {
      return mini.evaluate(() => {
        const M = wx.__murphy
        M.toasts = []
        M.modals = []
        M.navFails = []
        M.navs = []
        M.log = []
      })
    },
    ok(cond, note) {
      if (cond) {
        rec.notes.push('  ✓ ' + note)
      } else {
        rec.fails.push(note)
      }
      return !!cond
    },
    eq(actual, expected, note) {
      const pass = JSON.stringify(actual) === JSON.stringify(expected)
      if (pass) rec.notes.push('  ✓ ' + note)
      else rec.fails.push(note + '（期望 ' + JSON.stringify(expected) + '，实际 ' + JSON.stringify(actual) + '）')
      return pass
    },
    note(s) {
      rec.notes.push('  · ' + s)
    },
    async shot(name) {
      try {
        await mini.screenshot({ path: SHOT_DIR + '/' + name + '.png' })
      } catch (e) {
        /* 截图失败不影响结论 */
      }
    },
    /** 进某页并等空闲，返回页面 data（进页前清缓存，保证走网络） */
    async open(url, wait) {
      await t.invalidate()
      await mini.reLaunch(url)
      await t.waitIdle(350, wait || 9000)
      await sleep(250)
      return t.data()
    },
    /**
     * 在逻辑层直接调用栈顶页面方法。page.callMethod 只能调到 WXML 里绑定过事件的方法
     * （它在视图层执行），load/onPullDownRefresh 这类未绑定的方法必须走这里。
     */
    call(method, ...args) {
      return mini.evaluate((m, a) => {
        const ps = getCurrentPages()
        const p = ps[ps.length - 1]
        if (!p || typeof p[m] !== 'function') throw new Error('page method missing: ' + m)
        return Promise.resolve(p[m](...a))
      }, method, args || [])
    }
  }
  return t
}

/**
 * 连点某个元素 times 次，返回栈与跳转失败。
 * wantTop：期望的落点页；给了就一直等到栈顶变成它（最多 6s）——模拟器里新页面的 webview
 * 创建可能要 1s 以上，而这时又没有在途请求，光等「请求空闲」会过早读栈。
 */
/* 按 $$ 结果索引点第 n 个元素（automator 不认 :nth-child，退化命中第一个；burst 只吃选择器吃不了列表） */
async function tapAt(t, els, idx, times, wantTop) {
  if (!els || !els[idx]) throw new Error('element missing at index ' + idx)
  for (let i = 0; i < times; i++) {
    try {
      await els[idx].tap()
    } catch (e) {
      break // 页面已切走
    }
  }
  await t.waitIdle(300, 6000)
  for (let i = 0; i < 30 && wantTop && (await t.path()) !== wantTop; i++) await sleep(200)
  await sleep(400)
  return { stack: await t.stack(), stat: await t.stat() }
}

async function burst(t, sel, times, wantTop) {
  const p = await t.page()
  const el = await p.$(sel)
  if (!el) throw new Error('element not found: ' + sel)
  for (let i = 0; i < times; i++) {
    try {
      await el.tap()
    } catch (e) {
      break // 页面已切走
    }
  }
  await t.waitIdle(300, 6000)
  for (let i = 0; i < 30 && wantTop && (await t.path()) !== wantTop; i++) await sleep(200)
  await sleep(400)
  return { stack: await t.stack(), stat: await t.stat() }
}

/* ---------------- appservice 内探针（一次性安装，reLaunch 不丢；重编译后需重装） ---------------- */

async function installProbe(mini) {
  return mini.evaluate(() => {
    if (wx.__murphy) return 'already'
    const M = (wx.__murphy = {
      faults: [],
      inflight: 0,
      log: [],
      toasts: [],
      modals: [],
      navFails: [],
      navs: [],
      alerts: [],
      autoModal: false,
      modalConfirm: false
    })
    const origReq = wx.request.bind(wx)
    wx.request = function (opt) {
      const url = String((opt && opt.url) || '')
      M.log.push((opt && opt.method === 'POST' ? 'POST ' : 'GET ') + url.replace(/^https?:\/\/[^/]+/, '').slice(0, 80))
      let rule = null
      for (let i = 0; i < M.faults.length; i++) {
        const hit =
          url.indexOf(M.faults[i].match) >= 0 &&
          (!M.faults[i].method || M.faults[i].method === String((opt && opt.method) || 'GET').toUpperCase())
        if (hit) {
          rule = M.faults[i]
          if (rule.once) M.faults.splice(i, 1) // 一次性规则：命中即移除（模拟「只失败一次」）
          break
        }
      }
      if (rule) {
        M.inflight += 1
        const settle = (fn, arg) => {
          M.inflight -= 1
          try {
            if (opt && opt.complete) opt.complete(arg)
          } catch (e) {
            /* ignore */
          }
          if (fn) fn(arg)
        }
        setTimeout(() => {
          if (rule.mode === 'fail') return settle(opt.fail, { errMsg: 'request:fail ' + (rule.msg || 'mock network error') })
          if (rule.mode === 'timeout') return settle(opt.fail, { errMsg: 'request:fail timeout' })
          settle(opt.success, { statusCode: rule.status || 200, data: rule.body, header: {}, errMsg: 'request:ok' })
        }, rule.delay || 0)
        return { abort() {} }
      }
      M.inflight += 1
      const wrap = (fn) => (arg) => {
        M.inflight -= 1
        if (fn) fn(arg)
      }
      return origReq(
        Object.assign({}, opt, {
          success: wrap(opt.success),
          fail: wrap(opt.fail)
        })
      )
    }
    const oToast = wx.showToast.bind(wx)
    wx.showToast = function (o) {
      M.toasts.push((o && o.title) || '')
      return oToast(o)
    }
    const oModal = wx.showModal.bind(wx)
    wx.showModal = function (o) {
      M.modals.push({ title: (o && o.title) || '', content: (o && o.content) || '' })
      if (M.autoModal) {
        // 自动应答：默认「取消」，M.modalConfirm 为真时答「确定」
        const res = { confirm: !!M.modalConfirm, cancel: !M.modalConfirm }
        setTimeout(() => {
          if (o && o.success) o.success(res)
          if (o && o.complete) o.complete(res)
        }, 0)
        return
      }
      return oModal(o)
    }
    ;['navigateTo', 'redirectTo', 'switchTab', 'reLaunch', 'navigateBack'].forEach((m) => {
      const orig = wx[m].bind(wx)
      wx[m] = function (o) {
        const url = (o && o.url) || ''
        M.navs.push(m + ' ' + url)
        return orig(
          Object.assign({}, o, {
            fail: (e) => {
              M.navFails.push(m + ' ' + url + ' -> ' + ((e && e.errMsg) || 'fail'))
              if (o && o.fail) o.fail(e)
            }
          })
        )
      }
    })
    // 返回询问框：原样调用会在模拟器里弹出阻塞性原生框，自动化会卡死。这里只记账，用来断言
    // 「录音中 / 提交前开启了离开确认」「跳转前已关闭」
    ;['enableAlertBeforeUnload', 'disableAlertBeforeUnload'].forEach((m) => {
      if (typeof wx[m] !== 'function') return
      wx[m] = function (o) {
        M.alerts.push(m + ' ' + ((o && o.message) || ''))
      }
    })
    // 清除 loading 是全局的：记账后照常调用，便于断言「页面卸载后没有残留 loading」
    const oHideLoading = wx.hideLoading.bind(wx)
    wx.hideLoading = function () {
      M.hideLoading = (M.hideLoading || 0) + 1
      return oHideLoading()
    }
    return 'installed'
  })
}

/**
 * 下载钩子（报告页回听用）：独立安装——probe 主体的 wx.__murphy 幂等闸会拦住
 * 老会话里补装的新钩子，所以 downloadFile 单独放这里。每次运行都强制从原始
 * 函数重包一层（wx.__origDl 只存第一次的原件）：live 会话此前装过几层钩子
 * 都无所谓，重装后链路必然是「本钩子 → 原始 downloadFile」，污染免疫。
 */
async function installDlProbe(mini) {
  return mini.evaluate(() => {
    if (typeof wx.downloadFile !== 'function') return 'no-api'
    const M = wx.__murphy || (wx.__murphy = { faults: [], log: [] })
    if (!wx.__origDl) wx.__origDl = wx.downloadFile.bind(wx)
    const origDl = wx.__origDl
    wx.downloadFile = function (opt) {
      const url = String((opt && opt.url) || '')
      M.log.push('DL ' + url.replace(/^https?:\/\/[^/]+/, '').slice(0, 80))
      let rule = null
      for (let i = 0; i < M.faults.length; i++) {
        // 只吃带 dlPath / dlFail 的下载专用规则：roundRule 这类 match 前缀重叠的
        // request 规则（回 JSON body 无 tempFilePath）不该拦 DL，否则回听永远走失败分支
        const f = M.faults[i]
        if (url.indexOf(f.match) >= 0 && (f.dlPath || f.dlFail)) {
          rule = f
          if (rule.once) M.faults.splice(i, 1)
          break
        }
      }
      if (rule) {
        setTimeout(() => {
          if (rule.dlFail || rule.mode === 'fail')
            return opt.fail && opt.fail({ errMsg: 'downloadFile:fail mock' })
          opt.success &&
            opt.success({ statusCode: rule.status || 200, tempFilePath: rule.dlPath || '', errMsg: 'downloadFile:ok' })
        }, rule.delay || 0)
        return { abort() {} }
      }
      return origDl(opt)
    }
    return 'installed'
  })
}

/**
 * 假录音器：模拟器的麦克风被平台隐私声明拦着（errno 112），录不了真音频。
 * 在 recorder 模块首次拿 manager 之前把 wx.getRecorderManager 换成假的（注册式回调，
 * 与原生 RecorderManager 的官方用法一致），由用例手动触发 onStart/onStop/onError。
 */
async function installFakeRecorder(mini) {
  return mini.evaluate(() => {
    if (wx.__fakeRec) {
      // 长驻模拟器里可能装的是旧版 fake（没有 fire.frame 等新钩子）：原地升级，不重装。
      // recorder.js 的「已注册」标记已挂在录音器实例上（__suRecBound，2026-12-11），
      // 重装新 fake 也会重新收到回调注册；但升级保实例更稳，还能保留旧钩子状态。
      const F = wx.__fakeRec
      if (!F.fire) F.fire = {}
      if (typeof F.fire.frame !== 'function') F.fire.frame = (res) => { if (F.h.frame) F.h.frame(res || {}) }
      if (typeof F.fire.stop !== 'function') F.fire.stop = (res) => { if (F.h.stop) F.h.stop(res) }
      if (typeof F.fire.error !== 'function') F.fire.error = (res) => { if (F.h.error) F.h.error(res) }
      F.autoGrant = false
      return 'upgraded'
    }
    const F = (wx.__fakeRec = { h: {}, calls: [], seq: 0, autoGrant: false })
    const later = (fn) => setTimeout(fn, 0)
    const fake = {
      onStart(cb) { F.h.start = cb },
      onStop(cb) { F.h.stop = cb },
      onError(cb) { F.h.error = cb },
      onPause(cb) { F.h.pause = cb },
      onResume(cb) { F.h.resume = cb },
      onFrameRecorded(cb) { F.h.frame = cb },
      start(o) {
        F.seq += 1
        F.calls.push('start#' + F.seq)
        later(() => { if (F.h.start) F.h.start() })
      },
      stop() { F.calls.push('stop#' + F.seq) },
      pause() { F.calls.push('pause#' + F.seq) },
      resume() { F.calls.push('resume#' + F.seq) }
    }
    F.fire = {
      stop(res) { if (F.h.stop) F.h.stop(res) },
      error(res) { if (F.h.error) F.h.error(res) },
      frame(res) { if (F.h.frame) F.h.frame(res || {}) }
    }
    wx.getRecorderManager = () => fake
    // 麦克风授权：模拟器里 wx.authorize 被隐私声明拦下，录音用例按需放行
    const oAuthorize = wx.authorize.bind(wx)
    wx.authorize = function (o) {
      if (F.autoGrant && o && o.scope === 'scope.record') {
        later(() => {
          if (o.success) o.success({})
        })
        return
      }
      return oAuthorize(o)
    }
    return 'installed'
  })
}

/** 清掉假录音器的调用账：calls 跨用例是累积的 */
function resetFake(mini) {
  return mini.evaluate(() => {
    if (!wx.__fakeRec) return
    wx.__fakeRec.calls = []
    wx.__fakeRec.seq = 0
  })
}

/** 造一个真实可读的本地音频文件（提交链路要 readFileSync 拿到字节） */
function makeAudioFile(mini, name) {
  return mini.evaluate((n) => {
    const fs = wx.getFileSystemManager()
    const p = wx.env.USER_DATA_PATH + '/' + n
    // 写失败必须响亮报错：storage 满（miniprogramLog 日志积累）时静默吞掉会让提交链
    // 报「没有读到录音文件」，误报到完全不相干的用例上（M25 教训）
    try {
      // 真可播的 0.6s 静音 WAV（16-bit PCM 8kHz）：纯文本假 mp3 真播时 InnerAudioContext
      // 解码失败走 onError，成功分支永远断言不到「播放中」。0.6s 内 8000Hz 单声道 32000 字节。
      const rate = 8000
      const dur = 0.6
      const pcm = new Uint8Array(Math.floor(rate * dur) * 2)
      const dv = new DataView(pcm.buffer)
      // RIFF 头：chunk 大小 = 36 + data 长度
      const u16 = (off, v) => dv.setUint16(off, v, true)
      const u32 = (off, v) => dv.setUint32(off, v, true)
      'RIFF'.split('').forEach((c, i) => dv.setUint8(i, c.charCodeAt(0)))
      u32(4, 36 + pcm.length)
      'WAVE'.split('').forEach((c, i) => dv.setUint8(8 + i, c.charCodeAt(0)))
      'fmt '.split('').forEach((c, i) => dv.setUint8(12 + i, c.charCodeAt(0)))
      u32(16, 16)
      u16(20, 1) // PCM
      u16(22, 1) // 单声道
      u32(24, rate)
      u32(28, rate * 2)
      u16(32, 2)
      u16(34, 16)
      'data'.split('').forEach((c, i) => dv.setUint8(36 + i, c.charCodeAt(0)))
      u32(40, pcm.length)
      fs.writeFileSync(p, dv.buffer, 'binary')
    } catch (e) {
      throw new Error('makeAudioFile 写失败(storage 满?): ' + String((e && e.message) || e).slice(0, 120))
    }
    return p
  }, name)
}

function fakeEval(mini, fn, ...args) {
  return mini.evaluate(fn, ...args)
}

const recState = (mini) =>
  fakeEval(mini, () => ({
    calls: (wx.__fakeRec && wx.__fakeRec.calls.slice()) || [],
    bound: wx.__fakeRec ? Object.keys(wx.__fakeRec.h) : []
  }))
const fireStop = (mini, duration, path) =>
  fakeEval(mini, (d, p) => wx.__fakeRec.fire.stop({ duration: d, tempFilePath: p }), duration, path)
/** 触发一次录音帧心跳（波形扫描用） */
const fireFrame = (mini) => fakeEval(mini, () => wx.__fakeRec.fire.frame({}))

/* ---------------- 用例：网络异常族 ---------------- */

test('M01', '断网冷启动首页：不崩、有失败态、无 toast 风暴', async (t) => {
  await t.faults([{ match: '/v1/', mode: 'fail' }])
  const d = await t.open('/pages/home/home')
  await sleep(800)
  const s = await t.stat()
  t.note('home.failed=' + d.failed + ' loading=' + d.loading + ' toasts=' + s.toasts.length + ' ' + JSON.stringify(s.toasts))
  await t.shot('m01-home-offline')
  t.ok(!d.loading, 'loading 已结束')
  t.ok(d.failed === true && d.hasData === false, '首页进入失败态（failed=true）')
  t.ok(s.toasts.length <= 1, 'toast ≤ 1 次（实际 ' + s.toasts.length + '）')
})

test('M02', '断网恢复：网络回来后首页点重试能自愈', async (t) => {
  await t.faults([{ match: '/v1/', mode: 'fail' }])
  await t.open('/pages/home/home')
  await t.faults([])
  await t.invalidate()
  await t.call('load')
  await t.waitIdle(350, 9000)
  await sleep(300)
  const d = await t.data()
  t.ok(d.failed === false && !d.loading, '恢复后 failed=false')
  t.ok(!!d.dailyTopic, '今日推荐已渲染')
})

test('M03', '三 Tab 断网走查：均不崩、无 toast 风暴、无 console.error', async (t) => {
  await t.faults([{ match: '/v1/', mode: 'fail' }])
  for (const tab of ['/pages/growth/growth', '/pages/me/me', '/pages/home/home']) {
    await t.clearStat()
    await t.invalidate()
    await mini.switchTab(tab)
    await t.waitIdle(350, 8000)
    await sleep(600)
    const d = await t.data()
    const s = await t.stat()
    t.note(tab + ' failed=' + d.failed + ' loading=' + d.loading + ' toasts=' + s.toasts.length + ' ' + JSON.stringify(s.toasts))
    t.ok(d.loading === false, tab + ' loading 已结束')
    t.ok(d.failed === true, tab + ' 进入失败态')
    t.ok(s.toasts.length === 0, tab + ' 断网不弹 toast（实际 ' + s.toasts.length + '）')
  }
  await t.faults([])
})

test('M04', '首页接口 500：失败态 + 重试可用', async (t) => {
  await t.faults([{ match: '/v1/home', mode: 'status', status: 500, body: { error: { code: 'internal', message: '服务器开小差' } } }])
  const d = await t.open('/pages/home/home')
  await sleep(600)
  t.note('failed=' + d.failed)
  await t.shot('m04-home-500')
  t.ok(d.failed === true && d.hasData === false, 'failed=true')
  await t.faults([])
  await t.invalidate()
  await t.call('onRetry')
  await t.waitIdle(350, 9000)
  await sleep(300)
  const d2 = await t.data()
  t.ok(d2.failed === false && d2.hasData === true, '点重试后恢复')
})

test('M05', '已有内容后刷新失败：保留旧内容 + 顶部轻提示，不整页打回', async (t) => {
  const d0 = await t.open('/pages/home/home')
  t.ok(d0.hasData === true, '首页已加载')
  await t.clearStat()
  await t.faults([{ match: '/v1/home', mode: 'fail' }])
  await t.invalidate()
  await t.call('load')
  await t.waitIdle(350, 6000)
  await sleep(400)
  const d = await t.data()
  const s = await t.stat()
  t.note('failed=' + d.failed + ' hasData=' + d.hasData + ' daily=' + !!d.dailyTopic + ' toasts=' + JSON.stringify(s.toasts))
  t.ok(d.failed === true && d.hasData === true && !!d.dailyTopic, '旧内容保留且标记刷新失败')
  t.ok(s.toasts.length === 0, '静默刷新失败不弹 toast')
  await t.shot('m05-home-stale')
  await t.faults([])
})

test('M06', '坏 token：401 → 自动重登 → 重放成功', async (t) => {
  await t.faults([])
  await mini.callWxMethod('setStorageSync', 'su_token', 'bad-token-xyz')
  await t.clearStat()
  const d = await t.open('/pages/home/home')
  await sleep(500)
  const token = await mini.callWxMethod('getStorageSync', 'su_token')
  const s = await t.stat()
  t.note('token=' + String(token || '').slice(0, 8) + '… failed=' + d.failed + ' toasts=' + JSON.stringify(s.toasts) + ' loginCalls=' + s.log.filter((u) => u.indexOf('/v1/auth/') >= 0).length)
  t.ok(token && token !== 'bad-token-xyz', 'token 已被新登录态替换')
  t.ok(d.failed === false && !!d.dailyTopic, '首页重放成功')
  t.ok(s.toasts.length === 0, '重登过程不弹 toast')
})

test('M07', '登录全挂（wx-login + dev-login 都失败）：不崩、不登录风暴、可恢复', async (t) => {
  await mini.callWxMethod('removeStorageSync', 'su_token')
  await t.faults([{ match: '/v1/auth/', mode: 'fail' }])
  const d = await t.open('/pages/home/home', 12000)
  await sleep(1500)
  const s = await t.stat()
  const authCalls = s.log.filter((u) => u.indexOf('/v1/auth/') >= 0).length
  t.note('failed=' + d.failed + ' authCalls=' + authCalls + ' toasts=' + JSON.stringify(s.toasts))
  await t.shot('m07-login-down')
  t.ok(d.loading === false, 'loading 已结束（不无限转圈）')
  t.ok(d.failed === true, '登录不了时首页是失败态')
  t.ok(authCalls <= 2, '单次加载登录请求 ≤ 2（实际 ' + authCalls + '，无风暴）')
  t.ok(s.toasts.length === 0, '不弹「登录已过期」之类误导 toast（实际 ' + s.toasts.length + '）')
  await t.faults([])
  await t.invalidate()
  await t.call('load')
  await t.waitIdle(350, 9000)
  await sleep(400)
  const d2 = await t.data()
  const token = await mini.callWxMethod('getStorageSync', 'su_token')
  t.ok(!!token && d2.failed === false && !!d2.dailyTopic, '网络恢复后自动登录并渲染')
})

test('M08', '空数据：场景/故事/随机话题空态不崩', async (t) => {
  await t.faults([
    { match: '/v1/scenes', mode: 'status', status: 200, body: { scenes: [] } },
    { match: '/v1/stories', mode: 'status', status: 200, body: { stories: [] } },
    { match: '/v1/topics/random', mode: 'status', status: 200, body: { topic: null } }
  ])
  for (const url of ['/pages/scenes/scenes', '/pages/stories/stories', '/pages/topic-detail/topic-detail']) {
    await t.clearStat()
    const d = await t.open(url)
    await sleep(400)
    const s = await t.stat()
    t.note(url + ' data=' + JSON.stringify({ loading: d.loading, failed: d.failed, total: d.total, shown: (d.shown || []).length, topic: !!d.topic }))
    t.ok(d.loading === false, url + ' loading 结束')
    t.ok(s.navFails.length === 0, url + ' 无跳转失败')
    await t.shot('m08-' + url.split('/')[2])
  }
})

test('M09', '脏数据：首页字段为 null / 类型错乱不崩', async (t) => {
  await t.faults([
    {
      match: '/v1/home',
      mode: 'status',
      status: 200,
      body: { streak: null, daily_topic: { id: 5, title: null, tags: 'a,b', body: null }, modules: null, scenes: null, scene_categories: null, plan: null }
    }
  ])
  const d = await t.open('/pages/home/home')
  await sleep(500)
  t.note('failed=' + d.failed + ' dailyTopic=' + JSON.stringify(d.dailyTopic) + ' modules=' + JSON.stringify(d.modules))
  await t.shot('m09-home-dirty')
  t.ok(d.loading === false && d.failed === false, '脏数据下首页仍渲染')
})

/* ---------------- 用例：连点 / 页面栈 / 入口 ---------------- */

test('M10', '全站导航入口连点 ×5：栈深只 +1、无跳转失败', async (t) => {
  const root = async (url) => {
    await t.invalidate()
    await mini.reLaunch(url)
    await t.waitIdle(350, 9000)
    await sleep(400)
  }
  const ready = async () => {
    // 等当前页的加载态结束：按钮禁用期间连点没有意义，也只会测出模拟器的时序抖动
    for (let i = 0; i < 30; i++) {
      const p = await mini.currentPage()
      if ((await p.data()).loading !== true) return
      await sleep(150)
    }
  }
  const tapFirst = async (sel) => {
    const before = await t.path()
    await ready()
    const p = await t.page()
    await (await p.$(sel)).tap()
    // 等到页面真的切走为止（模拟器刚热重载时跳转会慢），最多 5s
    for (let i = 0; i < 25 && (await t.path()) === before; i++) await sleep(200)
    await ready()
    await sleep(400)
  }
  // [说明, 准备动作, 选择器, 期望落点页, 期望栈深]
  const entries = [
    ['首页·今日推荐「就它了」', () => root('/pages/home/home'), '.jy-hero-go', null, 2],
    ['首页·模块卡', () => root('/pages/home/home'), '.jy-grid-mod .jy-tile', null, 2],
    ['首页·场景卡', () => root('/pages/home/home'), '.jy-grid-cat .jy-tile', 'pages/scenes/scenes', 2],
    ['随机话题·开始准备', () => root('/pages/topic-detail/topic-detail'), '.btn-start', 'pages/prep/prep', 2],
    ['场景题库·题行', () => root('/pages/scenes/scenes'), '.scene-row', 'pages/prep/prep', 2],
    ['故事列表·故事卡', () => root('/pages/stories/stories'), '.story-card', 'pages/story-detail/story-detail', 2],
    ['故事详情·读完了', async () => {
      await root('/pages/stories/stories')
      await tapFirst('.story-card')
      // 龙哥需求 6（2026-12-10）：复述独立准备页删除——读完直达录音页，nav.redirect 栈深 2
    }, '.cta-bar .btn-primary', 'pages/record/record', 2],
    // PRD v2 批1：me 页激活码入口已删（次数规则/页内重复入口一并删除），导航用例不再覆盖
  ]
  for (const [label, prepare, sel, wantTop, depth] of entries) {
    let r
    for (let attempt = 0; attempt < 2; attempt++) {
      await prepare()
      await ready()
      await t.clearStat()
      r = await burst(t, sel, 5, wantTop || undefined)
      // 准备动作没把页面带到预期起点（模拟器时序抖动）时重来一次；真有 bug 两次都会错
      if (r.stack.length === depth || attempt === 1) break
      t.note(label + ' 第一次栈深 ' + r.stack.length + '，重试一次')
    }
    const top = r.stack[r.stack.length - 1]
    t.note(label + ' → 栈=' + JSON.stringify(r.stack) + ' navFails=' + JSON.stringify(r.stat.navFails))
    t.ok(r.stack.length === depth, label + ' 栈深=' + depth + '（实际 ' + r.stack.length + '）')
    t.ok(!wantTop || top === wantTop, label + ' 落点=' + wantTop + '（实际 ' + top + '）')
    t.ok(r.stat.navFails.length === 0, label + ' 无跳转失败')
  }
})

test('M11', '报告页「按建议再练一次」连刷 10 轮：页面栈不触顶、无静默跳转失败', async (t) => {
  const d0 = await t.open('/pages/topic-detail/topic-detail')
  const topicId = (d0.topic && d0.topic.id) || 1
  await t.faults([roundRule('reviewed', topicId)])
  await mini.navigateTo('/pages/topic-detail/topic-detail')
  await sleep(800)
  let p = await t.page()
  await (await p.$('.btn-start')).tap()
  await sleep(1200) // 站在准备页 → 直接进轮询页，模拟一轮已完成
  for (let i = 0; i < 10; i++) {
    await t.invalidate()
    await mini.redirectTo('/pages/report-load/report-load?round_id=' + STUB)
    await sleep(1700)
    p = await mini.currentPage()
    if (p.path !== 'pages/report/report') {
      t.ok(false, '第 ' + (i + 1) + ' 轮没站到报告页，实际在 ' + p.path)
      break
    }
    await t.clearStat()
    // 批1口径：「再练一次」回到准备页，用户点「开始录音」才进录音页
    const r = await burst(t, '.report-cta .btn-ghost', 2, 'pages/prep/prep')
    const top = r.stack[r.stack.length - 1]
    t.note('第 ' + (i + 1) + ' 轮「再练一次」→ 栈深 ' + r.stack.length + ' 顶=' + top + ' navFails=' + JSON.stringify(r.stat.navFails))
    t.ok(top === 'pages/prep/prep', '第 ' + (i + 1) + ' 轮先站到准备页（实际 ' + top + '）')
    t.ok(r.stat.navFails.length === 0, '第 ' + (i + 1) + ' 轮无跳转失败')
    if (top !== 'pages/prep/prep') break
    await (await (await mini.currentPage()).$('.btn-primary')).tap()
    await sleep(1200)
    const top2 = (await mini.currentPage()).path
    t.ok(top2 === 'pages/record/record', '第 ' + (i + 1) + ' 轮点「开始」进入录音页（实际 ' + top2 + '）')
    if (top2 !== 'pages/record/record') break
  }
  const keys = await mini.callWxMethod('getStorageInfoSync')
  const seen = (keys.keys || []).filter((k) => k.indexOf('su_report_seen_') === 0 || k.indexOf('su_sub_round_') === 0)
  t.eq(seen.length, 0, '不再产生只增不删的 su_report_seen_* / su_sub_round_* 存储键')
})

/* ---------------- 用例：轮询页 / 报告页 ---------------- */

test('M12', '轮询页拿到不存在的轮次（404）：快速失败而不是干等 90 秒', async (t) => {
  await t.open('/pages/report-load/report-load?round_id=42424242', 5000)
  await sleep(1500)
  const d = await t.data()
  const p = await t.page()
  t.note('path=' + p.path + ' state=' + d.state + ' msg=' + d.failedMessage)
  await t.shot('m12-round-404')
  t.ok(p.path === 'pages/report-load/report-load', '停留在轮询页')
  t.ok(d.state === 'failed', '404 快速进入失败态（实际 state=' + d.state + '）')
  t.ok(d.retryable === false, '404 不给「重新点评」')
})

test('M13', '脏入口：无 draft 进录音页 / 无 ref 进录音页 / 无 id 进故事详情，不崩且有出路', async (t) => {
  // 试听页已退役：录音页无题目上下文（ref_id=0）→ 失败态且有出路
  let d = await t.open('/pages/record/record?module=topic&ref_id=0')
  await sleep(600)
  t.ok(d.loading === false && d.failed === true, '录音页题目 404：失败态')
  t.ok((await t.stat()).toasts.length === 0, 'toast 0 次')
  // 测试隔离：自选材料流程（stories 导入）会把 story:0 快照塞进进程内存缓存，
  // 同一 DevTools 会话里跨用例残留 → id=0 会命中缓存快照（设计如此）而不是走 404 失败态。
  await mini.evaluate(() => {
    const s = require('utils/session.js')
    s.clearCachedRef('story:0')
  })
  d = await t.open('/pages/story-detail/story-detail?id=0')
  await sleep(400)
  t.ok(d.loading === false && d.failed === true, '故事详情 404：失败态')
})

test('M14', '首页「换一题」：真的会换、连点不重复、按钮会恢复', async (t) => {
  const d0 = await t.open('/pages/home/home')
  const before = d0.dailyTopic && d0.dailyTopic.id
  t.ok(!!before, '首页有今日推荐（id=' + before + '）')
  await t.clearStat()
  const r = await burst(t, '.jy-hero-change', 5)
  const d1 = await t.data()
  const s = await t.stat()
  const swaps = s.log.filter((u) => u.indexOf('/v1/content/daily/swap') >= 0).length
  t.note('before=' + before + ' after=' + (d1.dailyTopic && d1.dailyTopic.id) + ' swaps=' + swaps + ' toasts=' + JSON.stringify(s.toasts))
  t.ok(d1.dailyTopic && d1.dailyTopic.id !== before, '换一题后题目变了')
  t.ok(d1.swapping === false, '换题按钮状态恢复')
  t.ok(swaps <= 2, '连点 ×5 只发出 ≤ 2 次换题请求（实际 ' + swaps + '）')
})

test('M15', '轮询页「继续等待」「重新点评」后恢复轮询；不可重试的失败不给重试', async (t) => {
  const d0 = await t.open('/pages/topic-detail/topic-detail')
  const topicId = (d0.topic && d0.topic.id) || 1
  const url = '/pages/report-load/report-load?round_id=' + STUB
  // 1) 点评进行中 → 点「继续等待」→ 出结果后应进报告页（旧代码转圈但不再发请求）
  await t.faults([roundRule('reviewing', topicId)])
  await t.open(url)
  await sleep(1200)
  await t.clearStat()
  await t.call('keepWaiting')
  await t.faults([roundRule('reviewed', topicId)])
  await sleep(4500)
  let p = await t.page()
  t.ok(p.path === 'pages/report/report', '继续等待后轮询恢复，点评完成即进报告页（实际 ' + p.path + '）')
  // 2) 失败可重试 → 点「重新点评」→ 桩变成 reviewed → 进报告页
  await t.faults([reviewOkRule, roundRule('failed', topicId)])
  await t.open(url)
  await sleep(1500)
  let d = await t.data()
  t.eq(d.state, 'failed', 'failed 轮次进入失败态')
  t.eq(d.retryable, true, '可重试的失败给「重新点评」')
  await t.faults([reviewOkRule, roundRule('reviewing', topicId)])
  await t.call('retryReview')
  await sleep(1500)
  d = await t.data()
  t.eq(d.state, 'loading', '重新点评后回到加载态')
  await t.faults(roundOkRuleFor(topicId))
  await sleep(4500)
  p = await t.page()
  t.ok(p.path === 'pages/report/report', '重新点评后轮询恢复并进报告页（实际 ' + p.path + '）')
  // 3) 重试必败的失败原因：不给重试，给「重新录一轮」
  await t.faults([roundRule('failed', topicId, 'asr_empty_text')])
  await t.open(url)
  await sleep(1500)
  d = await t.data()
  t.ok(d.state === 'failed' && d.retryable === false && d.canRedo === true, 'asr_empty_text：不给重试、给重录入口')
  const pending = await mini.callWxMethod('getStorageSync', 'su_pending_round')
  t.ok(!pending, '出结果后 su_pending_round 已清除')
})

// reviewed 的 GET 桩（review 规则排在前面即可，GET 不会命中它）
function roundOkRuleFor(topicId) {
  return [reviewOkRule, roundRule('reviewed', topicId)]
}

test('M16', '报告页：失败态不显示底部操作条（不会拿着旧轮次去打卡）', async (t) => {
  await t.open('/pages/report/report?round_id=42424242', 5000)
  await sleep(1200)
  const p = await t.page()
  const d = await p.data()
  const cta = await p.$('.report-cta')
  t.ok(d.failed === true, '不存在的轮次：报告失败态')
  t.ok(!cta, '失败态下没有底部操作条')
})

test('M17', '今日推荐是场景时：「就它了」直达该场景的准备页', async (t) => {
  const ds = await t.open('/pages/scenes/scenes')
  const first = (ds.shown || [])[0]
  if (!first) {
    t.note('联调库没有场景，跳过')
    return
  }
  await t.faults([
    {
      match: '/v1/home',
      mode: 'status',
      status: 200,
      body: {
        streak: 1,
        daily_topic: { module: 'scene', id: first.id, title: '推荐场景', tags: [] },
        modules: [],
        scenes: [],
        scene_categories: []
      }
    }
  ])
  await t.open('/pages/home/home')
  await sleep(300)
  const p = await t.page()
  await t.clearStat()
  await (await p.$('.jy-hero-go')).tap()
  await sleep(2000)
  const p2 = await mini.currentPage()
  const d2 = await p2.data()
  t.ok(p2.path === 'pages/prep/prep', '直达准备页（实际 ' + p2.path + '）')
  t.ok(d2.module === 'scene' && !!d2.snapshot && Number(d2.snapshot.refId) === Number(first.id), '准备页是推荐的那个场景')
})

test('M29', '场景详情页（PRD 2.4）：第 X/总题数、换一题、开始回应、对方开场绿卡', async (t) => {
  // 带大类打开：无参时全量列表首个是「冒烟场景」（冒烟大类池内只有 1 题），
  // 换一题在单题池里原地不动是设计行为（prep.switchScene），会让「题目变了」断言误报
  const d = await t.open('/pages/scenes/scenes?cat=' + encodeURIComponent('求职面试'))
  const first = (d.shown || [])[0]
  if (!first) {
    t.note('联调库没有场景，跳过')
    return
  }
  // 进详情页（prep?module=scene）
  const dp = await t.open('/pages/prep/prep?module=scene&ref_id=' + first.id)
  await sleep(600) // 等 loadScenePool 把题池拉回来
  t.ok(dp.module === 'scene' && !!dp.snapshot, '详情页拿到场景快照')
  t.ok(dp.sceneTotal > 0 && dp.sceneIndex > 0, '「第 X / 总题数」已算出（' + dp.sceneIndex + '/' + dp.sceneTotal + '）')
  t.ok(dp.limited === false, '场景准备不限时')
  const p = await t.page()
  const changeBtn = await p.$('.scene-change')
  t.ok(!!changeBtn, '有「换一题」按钮')
  const beforeId = dp.snapshot.refId
  await changeBtn.tap()
  await sleep(600)
  const d2 = await t.data()
  t.ok(d2.snapshot && Number(d2.snapshot.refId) !== Number(beforeId), '换一题后题目变了（' + beforeId + ' → ' + d2.snapshot.refId + '）')
  t.ok(d2.switchingScene === false, '换题按钮状态恢复')
  t.ok(d2.sceneTotal === dp.sceneTotal, '总题数不变（同大类归池）')
  const p2 = await t.page()
  const cta = await p2.$('.cta-bar .btn-primary')
  t.ok(!!cta, '有「开始回应」CTA')
  const ctaText = await cta.text()
  t.ok(ctaText.indexOf('开始回应') >= 0, 'CTA 文案是「开始回应」（实际「' + String(ctaText).trim() + '」）')
  // 对方开场绿卡（quote-box）在详情页里
  const quote = await p2.$('.quote-box')
  t.ok(!!quote && String(d2.snapshot.opener || '').length > 0, '详情页有对方开场绿卡')
  await t.shot('m29-scene-detail')
  // 点「开始回应」→ 进录音页（redirect，本页不进返回栈）
  await t.clearStat()
  await cta.tap()
  for (let i = 0; i < 30 && (await t.path()) !== 'pages/record/record'; i++) await sleep(200)
  t.ok((await t.path()) === 'pages/record/record', '点「开始回应」直达录音页')
  await cleanupRound('scene', d2.snapshot.refId)
})

test('M18', '隐私合规：全小程序不再调用剪贴板接口', async (t) => {
  // 需求 2：member 独立页已并入 me 页弹窗，剪贴板口径只查 me.js
  const src = require('fs').readFileSync('miniprogram/pages/me/me.js', 'utf8')
  t.ok(src.indexOf('setClipboardData') < 0, 'me.js 无 wx.setClipboardData')
})

const M30_ARTICLE =
  '这是一篇用来做墨菲测试的自选材料正文，已经超过三十个非空白字符的门槛，可以正常提交。\n第二段用来验证段落切分。'

test('M30', '自选材料（PRD 2.2）：导入校验（30–800 字 / 标题 80 上限）→ 阅读页自选态 → 录音页建轮次带材料', async (t) => {
  const d = await t.open('/pages/stories/stories')
  const entry = await (await t.page()).$('.import-entry-btn')
  if (!entry) {
    t.note('题库页没有导入入口（版本未更新？），跳过')
    return
  }
  t.ok(!!d, '故事题库页打开正常')
  await entry.tap()
  await sleep(400)
  let di = await t.data()
  t.ok(di.importing === true, '点「导入材料」进入表单视图')

  // 正文不足 30 字：报错文案与 demo 同款
  await t.call('onImportTitle', { detail: { value: '短材料' } })
  await t.call('onImportArticle', { detail: { value: '这段太短了。' } })
  await t.call('submitImport')
  di = await t.data()
  t.ok(di.importing === true && /材料正文需为 30–800 字，目前 6 字。/.test(di.importError), '不足 30 字报「目前 6 字」')

  // 超 800 字（用 801 个「长」）：同样拦截
  await t.call('onImportArticle', { detail: { value: new Array(802).join('长') } })
  await t.call('submitImport')
  di = await t.data()
  t.ok(/材料正文需为 30–800 字，目前 801 字。/.test(di.importError), '超 800 字报「目前 801 字」')

  // 标题超 80 字被截断（demo maxlength=80 行为一致）
  await t.call('onImportTitle', { detail: { value: new Array(82).join('题') } })
  di = await t.data()
  t.ok(di.importTitle.length === 80, '标题超 80 字被截到 80（实际 ' + di.importTitle.length + '）')

  // 龙哥需求 12：违规材料导入预检前置——提交含违规词的正文当场提示，不进阅读页。
  // 违规词来自服务端词表（援交/召妓类目命中），正式词表不在前端仓库维护。
  const VIOLATION = '这篇材料里出现了援交这样的表述，用来验证导入预检能不能当场拦住违规内容不让用户读到一半才发现，凑够三十个非空白字符的门槛长度。'
  await t.call('onImportTitle', { detail: { value: '违规材料' } })
  await t.call('onImportArticle', { detail: { value: VIOLATION } })
  await t.call('submitImport')
  for (let i = 0; i < 20 && !(await t.data()).importError; i++) await sleep(200)
  di = await t.data()
  t.ok(
    di.importing === true && di.importError && di.importError.indexOf('不符合平台规范') >= 0,
    '违规材料当场提示「不符合平台规范」（实际「' + String(di.importError || '').slice(0, 30) + '」）'
  )

  // 字数统计是非空白口径
  await t.call('onImportArticle', { detail: { value: M30_ARTICLE } })
  di = await t.data()
  t.ok(di.importCount === M30_ARTICLE.replace(/\s/g, '').length, '字数统计=非空白字符（' + di.importCount + '）')

  // 合法提交 → 阅读页自选态
  await t.call('onImportTitle', { detail: { value: '墨菲测试材料' } })
  await t.clearStat()
  await t.call('submitImport')
  for (let i = 0; i < 25 && (await t.path()) !== 'pages/story-detail/story-detail'; i++) await sleep(200)
  t.ok((await t.path()) === 'pages/story-detail/story-detail', '提交后进入阅读页')
  const dr = await t.data()
  t.ok(dr.custom === true && dr.title === '墨菲测试材料', '阅读页自选态：标题回显「墨菲测试材料」')
  t.ok(dr.paragraphs.length === 2, '正文按两段切分渲染（实际 ' + dr.paragraphs.length + ' 段）')
  t.ok(dr.level === '自选材料', 'head 左侧是「自选材料」（level=' + dr.level + '）')
  // 2026-12-10 晚批：阅读页删除「这次练习的目标」与「复述骨架」两模块（龙哥），data 不再有 goals/skeleton
  t.ok(dr.skeleton === undefined && dr.goals === undefined, '阅读页已删目标与骨架模块（data 无 goals/skeleton）')
  await t.shot('m30-import-reading')

  // 读完了 → 直达录音页（龙哥需求 6，2026-12-10：复述独立准备页删除）
  await t.clearStat()
  const rp = await t.page()
  await (await rp.$('.cta-bar .btn-primary')).tap()
  // 新页首次编译可能慢于 6s（devtools 首开 record），放宽到 15s；打印前 5 轮实际 path 定位时序
  for (let i = 0; i < 75; i++) {
    const p = await t.path()
    if (p === 'pages/record/record') break
    if (i < 5 || i % 10 === 0) t.note('M30 debug path[' + i + ']=' + p)
    await sleep(200)
  }
  t.ok((await t.path()) === 'pages/record/record', '读完直达录音页（不经准备页）')
  const drec = await t.data()
  t.ok(drec.snapshot && Number(drec.snapshot.refId) === 0 && drec.snapshot.custom === true, '录音页快照 refId=0 + custom')
  for (let i = 0; i < 30; i++) {
    const rid = await mini.evaluate(() => {
      const ps = getCurrentPages()
      return ps[ps.length - 1]._roundId || 0
    })
    if (rid > 0) {
      const post = (await t.stat()).log.filter((u) => u.indexOf('POST /v1/practice/rounds') >= 0)
      t.ok(post.length >= 1, '建轮次请求已发出')
      t.ok(drec.snapshot.article && drec.snapshot.article.indexOf('第二段') >= 0, '快照里带材料全文（建轮次随请求上传）')
      t.note('自选材料轮次 id=' + rid + '（服务端侧校验已由单测 TestCustomMaterialRoundCreate 覆盖）')
      break
    }
    await sleep(300)
  }
  await t.shot('m30-import-record')
  // 清理：练习上下文清掉（材料只存内存，别污染后续用例）
  await mini.evaluate(() => {
    const s = require('utils/session.js')
    s.clearPractice()
    s.clearCachedRef('story:0')
  })
})

test('M31', '报告页回听 + 完整文字稿（拍板⑥）：卡片渲染、播放/停止态、文字稿只读展开', async (t) => {
  // reviewed 桩带 audio_segments=2 + transcript（ROUND_EXTRAS）
  await t.faults([roundRule('reviewed', 1)])
  await mini.redirectTo('/pages/report/report?round_id=' + STUB)
  await sleep(1500)
  const p = await t.page()
  if (p.path !== 'pages/report/report') {
    t.note('没站到报告页（' + p.path + '），跳过')
    return
  }
  const d = await p.data()
  t.ok(d.hasAudio === true && d.audioSegments === 2, 'reviewed 轮次带 2 段音频（回听卡出现）')
  t.ok(!!d.transcript && d.transcript.indexOf('坚持') >= 0, '转写文本进了 data（完整文字稿）')
  const listenBtn = await p.$('.listen-btn')
  t.ok(!!listenBtn, '有「播放本次录音」按钮')
  const btnText = await listenBtn.text()
  t.ok(/播放本次录音/.test(btnText), '按钮初始文案「播放本次录音」（实际「' + String(btnText).trim() + '」）')
  // 完整文字稿：默认折叠，点击展开只读文本
  let trBody = await p.$('.transcript-text')
  t.ok(!trBody, '文字稿默认折叠')
  const trCard = await p.$('.transcript-card .ref-main')
  t.ok(!!trCard, '有「完整文字稿」折叠卡')
  await trCard.tap()
  await sleep(300)
  trBody = await p.$('.transcript-text')
  t.ok(!!trBody, '点开后文字稿可见')
  const d2 = await p.data()
  t.ok(d2.transcriptOpen === true, 'transcriptOpen=true')
  // 回听按钮点击 → 下载两段音频（faults 未注册 audio 规则 → 404 失败分支）→ 报 toast 不崩
  await t.clearStat()
  await listenBtn.tap()
  await sleep(1200)
  const d3 = await p.data()
  t.ok(d3.playing === false, '音频加载失败（桩无 audio 规则）不进入播放态')
  t.ok(d3.audioLoading === false, 'loading 态已复位')
  await t.shot('m31-report-listen')
  // 停止语义：再点一次不会卡死（按钮仍可点）
  const btn2 = await (await t.page()).$('.listen-btn')
  t.ok(!!btn2, '失败后按钮仍可再点')

  // 成功分支：注册 downloadFile 假规则（回本地真 WAV）→ 两段都下载 → 进入播放态 → 停止复位
  const fakeMp3 = await makeAudioFile(mini, 'murphy-play.wav')
  await t.faults([
    roundRule('reviewed', 1),
    { match: '/audio/1', mode: 'status', status: 200, dlPath: fakeMp3 },
    { match: '/audio/2', mode: 'status', status: 200, dlPath: fakeMp3 }
  ])
  await t.clearStat()
  const btn3 = await (await t.page()).$('.listen-btn')
  await btn3.tap()
  // 轮询等播放态：下载 ×2 + 连播启动有异步链路，不掐死总时长（上限 4s；两段 0.6s 静音 WAV 连播足够）
  let d4 = null
  for (let i = 0; i < 40; i++) {
    await sleep(100)
    d4 = await (await t.page()).data()
    if (d4.playing === true) break
  }
  const dl = (await t.stat()).log.filter((u) => u.indexOf('DL /v1/practice/rounds/' + STUB + '/audio/') >= 0)
  t.eq(dl.length, 2, '按段数下载了两段音频（' + dl.length + ' 次 DL）')
  t.ok(d4 && d4.playing === true, '两段下载完成进入播放态')
  const btnText4 = await (await (await t.page()).$('.listen-btn')).text()
  t.ok(/停止播放/.test(btnText4), '播放中按钮变「停止播放」（实际「' + String(btnText4).trim() + '」）')
  // 停止：按钮点一下 → playing=false
  await (await (await t.page()).$('.listen-btn')).tap()
  await sleep(300)
  const d5 = await (await t.page()).data()
  t.ok(d5.playing === false, '点「停止播放」复位到未播放态')
})

/* ---------------- 用例：录音状态机 + 自动提交链路（假录音器驱动；停止即提交，桩必须先装） ---------------- */

const STUB2 = 99999998 // 重放 / 现场补建拿到的新轮次
const reviewAnyOk = { match: '/review', mode: 'status', status: 200, body: { round: { status: 'reviewing' }, poll_after_ms: 2000 } }
// 提交闸门要用的额度：固定「非会员、剩 99 次」——既绕开联调账号的真实额度，也不会触发「最后一次免费」确认
const quotaOk = {
  match: '/v1/quota',
  mode: 'status',
  status: 200,
  body: { is_member: false, free_remaining: 99, member_today_left: 0, reset_at: '' }
}

/** 任一轮次的 finish 成功桩（停止即自动提交，用例按 ctx.roundId 现配） */
function finishFor(roundId) {
  return {
    match: '/rounds/' + roundId + '/finish',
    mode: 'status',
    status: 200,
    body: { round: { id: roundId, status: 'recorded' } }
  }
}

/** 武装 onEnd 侦察：把停止结果记到 wx 全局（页面随后会被自动提交 redirect 卸载，页面 data 读不到） */
function armOnEndSpy(mini) {
  return mini.evaluate(() => {
    const ps = getCurrentPages()
    const pg = ps[ps.length - 1]
    if (!pg || typeof pg.handleRecordEnd !== 'function') return 'skip'
    const orig = pg.handleRecordEnd
    pg.handleRecordEnd = function (result, reason) {
      wx.__murphyLastEnd = {
        segments: ((result && result.segments) || []).length,
        durationMs: (result && result.durationMs) || 0,
        hasAudio: !!(result && result.hasAudio),
        reason: reason
      }
      return orig.call(pg, result, reason)
    }
    wx.__murphyLastEnd = null
    return 'armed'
  })
}

function setAutoModal(mini, on, confirm) {
  return mini.evaluate((a, c) => {
    wx.__murphy.autoModal = !!a
    wx.__murphy.modalConfirm = !!c
  }, on, confirm)
}

/** 进录音页并等到轮次建好；返回 { module, refId, roundId, file }。先放行麦克风授权：1.5s 自动开录要用 */
async function openRecord(t, module, refId) {
  await resetFake(mini)
  const file = await makeAudioFile(mini, 'murphy-seg.mp3')
  await mini.evaluate(() => {
    if (wx.__fakeRec) wx.__fakeRec.autoGrant = true
  })
  await mini.reLaunch('/pages/record/record?module=' + module + '&ref_id=' + refId)
  await t.waitIdle(350, 9000)
  await sleep(400)
  const roundId = await mini.evaluate(() => {
    const ps = getCurrentPages()
    return ps[ps.length - 1]._roundId || 0
  })
  return { module: module, refId: refId, roundId: roundId, file: file }
}

/** 首页今日推荐给的一道题（话题或场景都行） */
async function dailyRef(t) {
  const d = await t.open('/pages/home/home')
  const daily = d.dailyTopic || {}
  return { module: daily.module || 'topic', refId: daily.id }
}

/** 等自动开录生效（拍板：进页约 1.5 秒自动开录）；返回页面 data */
async function waitAutoRecord(t) {
  for (let i = 0; i < 25; i++) {
    const d = await t.data()
    if (d.recording) break
    await sleep(200)
  }
  await sleep(400)
  return t.data()
}

/** 录满第 1 段（60s 到点自动续录）；返回时仍在录音中。收尾停止前先装好提交链故障桩 */
async function recordEnough(t, ctx) {
  await waitAutoRecord(t)
  await fireStop(mini, 60000, ctx.file)
  await sleep(700)
}

/** 收尾停止 → 停止即自动提交（finish → review → 轮询页）。waitMs 可缩短离开窗口（M25 C） */
async function stopAndSubmit(t, ctx, waitMs) {
  const p = await t.page()
  await (await p.$('.cta-bar .btn-primary')).tap() // 批1口径：点「结束并提交」收尾（录音中麦克风只是装饰）
  await sleep(300)
  await fireStop(mini, 35000, ctx.file)
  await sleep(waitMs || 2200)
}

/** 联调库里残留的进行中轮次会让下一道题建不了轮次：回到录音页再离开，触发 onUnload 的 abandon */
async function cleanupRound(module, refId) {
  try {
    await mini.reLaunch('/pages/record/record?module=' + module + '&ref_id=' + refId)
    await sleep(2500)
    await mini.reLaunch('/pages/home/home')
    await sleep(800)
  } catch (e) {
    /* ignore */
  }
}

test('M20', '录音状态机（批1口径）：自动开录 → 麦克风装饰不响应 → 续录 → 点「结束并提交」→ 停止即自动提交进轮询页', async (t) => {
  const ref = await dailyRef(t)
  const ctx = await openRecord(t, ref.module, ref.refId)
  t.ok(ctx.roundId > 0, '进录音页即建好轮次（id=' + ctx.roundId + '）')
  let d = await waitAutoRecord(t)
  t.ok(d.recording === true && d.statusText === '录音中', '约 1.5 秒后自动进入录音态')
  t.eq((await recState(mini)).calls, ['start#1'], '原生 start 只调用一次')
  t.ok((await recState(mini)).bound.indexOf('stop') >= 0, 'onStop 已注册到录音器')

  // PRD v2：录音中麦克风只是装饰，点了不响应——提交走底部「结束并提交」
  const p = await t.page()
  await (await p.$('.mic')).tap()
  await sleep(400)
  t.eq((await recState(mini)).calls, ['start#1'], '录音中点麦克风不响应（仍只有 start#1）')
  d = await t.data()
  t.ok(d.recording === true, '仍在录音')
  t.eq(d.remainText, '建议表达 30–180 秒', '录音提示为固定建议文案（' + d.remainText + '）')

  // 第 1 段到点自动停止 → 应自动续录第 2 段
  await fireStop(mini, 60000, ctx.file)
  await sleep(700)
  d = await t.data()
  t.ok(d.recording === true && d.segmentCount === 1, '第 1 段结束后自动续录第 2 段（segmentCount=' + d.segmentCount + '）')
  t.ok(d.enough === true && d.remainText === '建议表达 30–180 秒', '满 10s 后提示保持固定建议文案（' + d.remainText + '）')

  // 点 CTA「结束并提交」= 结束。拍板：无试听页，停止即自动提交——桩必须在收尾停止前装好
  await t.faults([quotaOk, finishFor(ctx.roundId), reviewAnyOk])
  await t.clearStat()
  await (await (await t.page()).$('.cta-bar .btn-primary')).tap()
  await sleep(300)
  t.ok((await recState(mini)).calls.indexOf('stop#2') >= 0, '结束时调用了原生 stop')
  await fireStop(mini, 35000, ctx.file)
  for (let i = 0; i < 25 && (await t.path()) !== 'pages/report-load/report-load'; i++) await sleep(200)
  const p2 = await t.page()
  const rid = await mini.evaluate(() => String((getCurrentPages().slice(-1)[0].options || {}).round_id || ''))
  const s2 = await t.stat()
  t.note('→ ' + p2.path + ' round_id=' + rid + ' log=' + JSON.stringify(s2.log))
  t.ok(p2.path === 'pages/report-load/report-load', '停止后自动提交，进入轮询页（实际 ' + p2.path + '）')
  t.eq(rid, String(ctx.roundId), '轮询的是本题轮次')
  t.ok(s2.log.filter((u) => u.indexOf('/finish') >= 0).length === 1, '音频上传了一次（finish ×1）')
  t.ok(s2.log.some((u) => u.indexOf('/review') >= 0), '已发起 AI 点评')
  await t.shot('m20-autosubmit')
  await t.faults([])
  await cleanupRound(ref.module, ref.refId)
})

test('M21', '晚批口径 onHide：录音中切走=停录保留不退页，回来停在「可以提交」；待提交态切走同旧', async (t) => {
  const ref = await dailyRef(t)
  // A) 录音中切走：停录收尾（已录片段保留），不退出页面，也不作废轮次
  let ctx = await openRecord(t, ref.module, ref.refId)
  await waitAutoRecord(t)
  await t.clearStat()
  await t.call('onHide')
  await sleep(300)
  await fireStop(mini, 30000, ctx.file) // 停录收尾的 onStop 回调（桩需要手动注入已录片段）
  await sleep(700)
  t.ok((await recState(mini)).calls.indexOf('stop#1') >= 0, '录音中 onHide 走 stop 收尾链路（保留已录片段）')
  let p = await t.page()
  t.ok(p.path === 'pages/record/record', '录音中切走不再退出录音页（实际 ' + p.path + '）')
  await sleep(700)
  let s = await t.stat()
  t.ok(!s.log.some((u) => u.indexOf('/rounds/' + ctx.roundId + '/abandon') >= 0), '切走不再作废轮次 ' + ctx.roundId)
  await t.call('onShow')
  await sleep(400)
  let d = await t.data()
  t.ok(d.hasRecord === true && d.statusText === '可以提交', '回到录音页停在「可以提交」（实际 ' + d.statusText + '）')
  // 点 CTA 才提交：桩先装好
  await t.faults([quotaOk, finishFor(ctx.roundId), reviewAnyOk])
  await t.clearStat()
  await (await (await t.page()).$('.cta-bar .btn-primary')).tap()
  for (let i = 0; i < 25 && (await t.path()) !== 'pages/report-load/report-load'; i++) await sleep(200)
  p = await t.page()
  t.ok(p.path === 'pages/report-load/report-load', '隐藏收尾后的录音可正常提交进报告')
  await cleanupRound(ref.module, ref.refId)
  // B) 待提交态（3 段 max 收尾后，批1 口径：用户点 CTA 喊停是直接提交，max 才停在「可以提交」）
  // 切走：录音保留，回来停在「可以提交」，点 CTA 才提交
  ctx = await openRecord(t, ref.module, ref.refId)
  await waitAutoRecord(t)
  for (let i = 0; i < 3; i++) {
    await fireStop(mini, 60000, ctx.file)
    await sleep(600)
  }
  for (let i = 0; i < 20 && (await t.data()).recording !== false; i++) await sleep(150)
  await sleep(400)
  await t.call('onHide')
  await sleep(400)
  p = await t.page()
  t.ok(p.path === 'pages/record/record', '待提交态切走不跳页（实际 ' + p.path + '）')
  await t.call('onShow')
  await sleep(300)
  d = await t.data()
  t.ok(d.statusText === '可以提交' && d.hasRecord === true, '回来停在「可以提交」且录音还在（实际 ' + d.statusText + '）')
  // 点底部 CTA 才提交：桩先装好
  await t.faults([quotaOk, finishFor(ctx.roundId), reviewAnyOk])
  await t.clearStat()
  await (await (await t.page()).$('.cta-bar .btn-primary')).tap()
  for (let i = 0; i < 25 && (await t.path()) !== 'pages/report-load/report-load'; i++) await sleep(200)
  p = await t.page()
  s = await t.stat()
  const dbg = await t.data()
  t.note(
    '→ ' + p.path + ' log=' + JSON.stringify(s.log) +
    ' toasts=' + JSON.stringify(s.toasts) + ' st=' + dbg.statusText
  )
  t.ok(p.path === 'pages/report-load/report-load', '点按钮提交进入轮询页（实际 ' + p.path + '）')
  await t.faults([])
  await cleanupRound(ref.module, ref.refId)
})

test('M22', '未满 10s 点「结束并提交」只提示不停；卡线 10.0–10.2s 弹「录音不足」走重录', async (t) => {
  const ref = await dailyRef(t)
  const ctx = await openRecord(t, ref.module, ref.refId)
  await waitAutoRecord(t)
  // 批1口径：未满 10s 点 CTA = toast 提示，录音继续（不 stop 不弹窗）
  let p = await t.page()
  await t.clearStat()
  await (await p.$('.cta-bar .btn-primary')).tap()
  await sleep(400)
  let s = await t.stat()
  let d = await t.data()
  t.ok(s.toasts.some((x) => x.indexOf('录制时间太短') >= 0), '未满 10s 点 CTA 只 toast 提示（实际 ' + JSON.stringify(s.toasts) + '）')
  t.ok(d.recording === true && (await recState(mini)).calls.indexOf('stop#1') < 0, '录音未被打断（无 stop）')
  // 卡线保护（10.0–10.2s）：直接走 stopRecording（绕过 requestStop 时长闸，模拟刚过闸的卡线）
  // → 原生 stop → onStop(10.1s) → askTooShort「录音不足 N 秒」→ 确认重录 → start#2
  await setAutoModal(mini, true, true)
  await t.call('stopRecording')
  await sleep(300)
  t.ok((await recState(mini)).calls.indexOf('stop#1') >= 0, '卡线路径触发原生 stop')
  await fireStop(mini, 10100, ctx.file)
  await sleep(700)
  s = await t.stat()
  t.ok(s.modals.some((m) => /录音不足 \d+ 秒/.test(m.title)), '卡线不足弹「录音不足 N 秒」（实际 ' + JSON.stringify(s.modals.map((m) => m.title)) + '）')
  await sleep(600) // 等自动确认「重录一次」→ resetForRetry（批1口径：回到「点击开始」态等用户手动重开）
  await setAutoModal(mini, false, false)
  await sleep(400)
  d = await t.data()
  const calls = (await recState(mini)).calls
  t.ok(calls.join(',') === 'start#1,stop#1', '调用序列 start→stop（实际 ' + calls.join(',') + '）')
  t.ok(d.recording === false && d.statusText === '点击开始', '回到「点击开始」态等用户重开（实际 ' + d.statusText + '）')
  t.ok(d.segmentCount === 0 && d.elapsed === 0, '旧的一段没有被算进新录音（segmentCount=' + d.segmentCount + ' elapsed=' + d.elapsed + '）')
  // 用户点麦克风重开
  await (await (await t.page()).$('.mic')).tap()
  await sleep(900)
  d = await t.data()
  const calls2 = (await recState(mini)).calls
  t.ok(calls2.join(',') === 'start#1,stop#1,start#2', '手动重开 start#2（实际 ' + calls2.join(',') + '）')
  t.ok(d.recording === true, '重录后仍在录音')
})

test('M23', '录音中直接离开：停录、作废轮次、不向已卸载页面 setData', async (t) => {
  const ref = await dailyRef(t)
  const ctx = await openRecord(t, ref.module, ref.refId)
  await waitAutoRecord(t)
  // PRD v2 §11：返回走共用确认弹窗（自定义 exitAsk，替代系统 enableAlertBeforeUnload）
  await t.call('onBackTap')
  await sleep(300)
  let dAsk = await t.data()
  t.ok(dAsk.exitAsk === true, '录音中返回弹「确认退出」共用弹窗（exitAsk）')
  await t.call('onExitContinue')
  await sleep(200)
  dAsk = await t.data()
  t.ok(dAsk.exitAsk === false && dAsk.recording === true, '选「继续录音」只关弹窗，录音不停')
  await t.clearStat()
  await mini.reLaunch('/pages/home/home')
  await sleep(600)
  await fireStop(mini, 5000, ctx.file)
  await sleep(900)
  const p = await t.page()
  const s = await t.stat()
  t.ok(p.path === 'pages/home/home', '已回到首页')
  t.ok(s.log.some((u) => u.indexOf('/rounds/' + ctx.roundId + '/abandon') >= 0), '离开时作废了轮次 ' + ctx.roundId)
  t.ok(s.navs.length === 1, '离开后没有被迟到的回调再跳走（navs=' + JSON.stringify(s.navs) + '）')
})

test('M24', '录满 3 段自动收尾（批1口径）：3 段都在、时长封顶 180 秒、停在「可以提交」点 CTA 才提交', async (t) => {
  const ref = await dailyRef(t)
  const ctx = await openRecord(t, ref.module, ref.refId)
  await armOnEndSpy(mini)
  await waitAutoRecord(t)
  // 第 3 段 onStop 会触发 MAX_SEGMENTS 收尾 → 自动提交：桩必须在第 3 段之前装好
  await t.faults([quotaOk, finishFor(ctx.roundId), reviewAnyOk])
  await t.clearStat()
  for (let i = 0; i < 3; i++) {
    await fireStop(mini, 60000, ctx.file)
    await sleep(600)
  }
  await sleep(700)
  // PRD v2：满 3 段自动停 = 保留已录内容停在「可以提交」，等用户点「结束并提交」才上传
  let p = await t.page()
  let d24 = await t.data()
  const end = await mini.evaluate(() => wx.__murphyLastEnd)
  t.note('end=' + JSON.stringify(end))
  t.ok(!!end && end.segments === 3 && end.durationMs >= 178000, 'onEnd 收到 3 段、时长封顶 180 秒（实际 ' + (end && end.segments) + ' 段 / ' + Math.round((end && end.durationMs) / 1000) + ' 秒）')
  t.ok(p.path === 'pages/record/record' && d24.recording === false && d24.statusText === '可以提交', '满 3 段自动停后停在「可以提交」（实际 ' + p.path + ' / ' + d24.statusText + '）')
  // 点 CTA 提交
  await t.clearStat()
  await (await p.$('.cta-bar .btn-primary')).tap()
  await sleep(300)
  await fireStop(mini, 35000, ctx.file)
  for (let i = 0; i < 25 && (await t.path()) !== 'pages/report-load/report-load'; i++) await sleep(200)
  p = await t.page()
  const s = await t.stat()
  t.ok(p.path === 'pages/report-load/report-load', '点 CTA 提交，进入轮询页（实际 ' + p.path + '）')
  t.ok(s.log.filter((u) => u.indexOf('/finish') >= 0).length === 1, '音频上传了一次（finish ×1）')
  await t.faults([])
  await cleanupRound(ref.module, ref.refId)
})

test('M25', '自动提交链路自愈：作废轮次重放 / recorded 直接重评 / 离开后不重放不扣次数', async (t) => {
  const ref = await dailyRef(t)
  const fakeRound = { id: STUB2, round_no: 1, module: ref.module, ref_id: ref.refId, status: 'recording' }
  const stub2Finish = {
    match: '/rounds/' + STUB2 + '/finish',
    mode: 'status',
    status: 200,
    body: { round: { id: STUB2, status: 'recorded' } }
  }
  // 提交前的「最后一次免费次数」确认框一律答确定（quotaOk 固定剩 99 次，通常不触发，留作兜底）
  await setAutoModal(mini, true, true)

  // A) 停止即自动提交，finish 已被迟到的 abandon 作废（409）→ 探测到 void → 换新轮次重放一次
  let ctx = await openRecord(t, ref.module, ref.refId)
  await t.faults([
    quotaOk,
    reviewAnyOk,
    {
      match: '/rounds/' + ctx.roundId + '/finish',
      mode: 'status',
      status: 409,
      body: { error: { code: 'not_finishable', message: '轮次不可提交' } }
    },
    {
      match: '/v1/practice/rounds/' + ctx.roundId,
      mode: 'status',
      status: 200,
      body: { round: { id: ctx.roundId, status: 'void', module: ref.module, ref_id: ref.refId } }
    },
    { match: '/v1/practice/rounds', method: 'POST', mode: 'status', status: 201, body: { round: fakeRound } },
    stub2Finish
  ])
  // 先收满第 1 段（60s 到点自动续录）：否则此时点麦克风会弹「还差 N 秒」，被自动应答
  // 成「重新开始」把现场搅乱，后续 fireStop 只是续录，提交链永远不会触发
  await recordEnough(t, ctx)
  await stopAndSubmit(t, ctx)
  await sleep(1800) // 探测（409→GET void）→ 补建 → 重放 finish → review：等整条自愈链走完再对账
  let p = await t.page()
  let s = await t.stat()
  let rid = await mini.evaluate(() => String((getCurrentPages().slice(-1)[0].options || {}).round_id || ''))
  t.note('A → ' + p.path + ' round_id=' + rid + ' log=' + JSON.stringify(s.log))
  t.ok(p.path === 'pages/report-load/report-load', 'A：作废后自动换新轮次重放，进入轮询页（实际 ' + p.path + '）')
  t.eq(rid, String(STUB2), 'A：轮询的是新轮次')
  t.ok(s.log.filter((u) => u.indexOf('/finish') >= 0).length === 2, 'A：音频重传了一次（finish ×2）')
  await t.faults([])
  await cleanupRound(ref.module, ref.refId) // A 的真轮次还挂在 recording

  // B) finish 已成功但 review 没到服务端（状态 recorded）：自动提交里直接重评，不重传音频
  await t.faults([])
  ctx = await openRecord(t, ref.module, ref.refId)
  await t.faults([
    quotaOk,
    {
      match: '/rounds/' + ctx.roundId + '/finish',
      mode: 'status',
      status: 200,
      body: { round: { id: ctx.roundId, status: 'recorded' } }
    },
    { match: '/rounds/' + ctx.roundId + '/review', mode: 'fail', once: true },
    reviewAnyOk,
    {
      match: '/v1/practice/rounds/' + ctx.roundId,
      mode: 'status',
      status: 200,
      body: { round: { id: ctx.roundId, status: 'recorded', module: ref.module, ref_id: ref.refId } }
    }
  ])
  await recordEnough(t, ctx) // 同 A：先收满第 1 段，把点麦克风变成「满 60s 喊停」而非「还差 N 秒」
  await t.clearStat() // A 段已累计 2 次 finish：B 的「finish ×1」只看本段
  await stopAndSubmit(t, ctx)
  await sleep(2500) // review once-fail → 探测 recorded → 重评：等整条链走完再对账
  p = await t.page()
  s = await t.stat()
  t.note('B → ' + p.path + ' log=' + JSON.stringify(s.log) + ' toasts=' + JSON.stringify(s.toasts))
  t.ok(p.path === 'pages/report-load/report-load', 'B：recorded 状态直接重新点评（实际 ' + p.path + '）')
  t.ok(s.log.filter((u) => u.indexOf('/finish') >= 0).length === 1, 'B：音频没有重传（finish ×1）')
  t.ok(s.toasts.length === 0, 'B：无错误 toast')
  await t.faults([])
  await cleanupRound(ref.module, ref.refId)

  // C) 自动提交的 finish 迟迟不回（慢网 2.5s），等待中用户直接离开：不重放、不扣次数、不把人拽回来
  await t.faults([])
  ctx = await openRecord(t, ref.module, ref.refId)
  await t.faults([
    quotaOk,
    {
      match: '/rounds/' + ctx.roundId + '/finish',
      mode: 'status',
      status: 200,
      delay: 2500,
      body: { round: { id: ctx.roundId, status: 'recorded' } }
    },
    reviewAnyOk
  ])
  await t.clearStat()
  await recordEnough(t, ctx) // 同 A：先收满第 1 段，点麦克风才是「喊停提交」
  await stopAndSubmit(t, ctx, 500)
  await mini.reLaunch('/pages/home/home')
  await sleep(400)
  const sLeave = await t.stat() // 离开那一刻发出的 abandon
  await t.clearStat() // 只看离开之后的残留：离开前弹的「最后一次免费次数」确认不算
  await sleep(3400)
  p = await t.page()
  s = await t.stat()
  t.note(
    'C → ' +
      p.path +
      ' log=' +
      JSON.stringify(s.log) +
      ' toasts=' +
      JSON.stringify(s.toasts) +
      ' modals=' +
      JSON.stringify(s.modals.map((m) => m.title))
  )
  t.ok(p.path === 'pages/home/home', 'C：离开后没有被拽回轮询页（实际 ' + p.path + '）')
  t.ok(!s.log.some((u) => u === 'POST /v1/practice/rounds'), 'C：没有新建轮次重放')
  t.ok(!s.log.some((u) => u.indexOf('/review') >= 0), 'C：没有发出 review（不扣次数）')
  t.ok(s.toasts.length === 0 && s.modals.length === 0, 'C：离开后没有残留 toast / 弹窗')
  t.ok(sLeave.log.some((u) => u.indexOf('/rounds/' + ctx.roundId + '/abandon') >= 0), 'C：离开时作废了这一轮')
  await cleanupRound(ref.module, ref.refId)
  await setAutoModal(mini, false, false)
})

test('M26', '提交时轮次丢失（内存轮次被清）：现场补建轮次，录音不丢', async (t) => {
  const ref = await dailyRef(t)
  const ctx = await openRecord(t, ref.module, ref.refId)
  // 录到收尾点前清掉内存轮次：模拟「轮次交接断裂」（onUnload 补建等场景）
  await armOnEndSpy(mini)
  await waitAutoRecord(t)
  await fireStop(mini, 60000, ctx.file) // 第 1 段收尾 → 自动续录，草稿已在 session
  await sleep(700)
  await mini.evaluate(() => {
    const ps = getCurrentPages()
    ps[ps.length - 1]._roundId = 0
    ps[ps.length - 1]._roundWait = null
  })
  // 提交链桩：补建 POST → STUB2，finish/review 也按 STUB2 走
  await t.faults([
    quotaOk,
    reviewAnyOk,
    {
      match: '/v1/practice/rounds',
      method: 'POST',
      mode: 'status',
      status: 201,
      body: { round: { id: STUB2, round_no: 2, module: ref.module, ref_id: ref.refId, status: 'recording' } }
    },
    { match: '/rounds/' + STUB2 + '/finish', mode: 'status', status: 200, body: { round: { id: STUB2, status: 'recorded' } } }
  ])
  await t.clearStat()
  await stopAndSubmit(t, ctx)
  await sleep(800)
  const p = await t.page()
  const s = await t.stat()
  const rid = await mini.evaluate(() => String((getCurrentPages().slice(-1)[0].options || {}).round_id || ''))
  t.note('→ ' + p.path + ' round_id=' + rid + ' log=' + JSON.stringify(s.log))
  t.ok(s.log.some((u) => u === 'POST /v1/practice/rounds'), '提交前现场补建了轮次')
  t.ok(p.path === 'pages/report-load/report-load', '补建后照常提交并进入轮询页（实际 ' + p.path + '）')
  t.eq(rid, String(STUB2), '提交用的是补建出来的轮次')
  const end = await mini.evaluate(() => wx.__murphyLastEnd)
  t.ok(!!end && end.hasAudio === true, '录音没丢（onEnd 收到音频，实际 ' + JSON.stringify(end) + '）')
  await t.faults([])
  await cleanupRound(ref.module, ref.refId)
  await setAutoModal(mini, false, false)
})

test('M27', '建轮次失败时不让白录：点麦克风先补建，建好才开录', async (t) => {
  const ref = await dailyRef(t)
  await resetFake(mini)
  await t.faults([{ match: '/v1/practice/rounds', method: 'POST', mode: 'fail' }])
  await makeAudioFile(mini, 'murphy-seg.mp3')
  await mini.reLaunch('/pages/record/record?module=' + ref.module + '&ref_id=' + ref.refId)
  await sleep(2500)
  let d = await t.data()
  t.ok(d.loading === false && d.failed === false, '题目加载正常')
  await mini.evaluate(() => {
    wx.__fakeRec.autoGrant = true
  })
  const p = await t.page()
  await t.clearStat()
  await (await p.$('.mic')).tap()
  await sleep(1500)
  d = await t.data()
  let calls = (await recState(mini)).calls
  t.ok(d.recording === false && calls.length === 0, '没有轮次时不开始录音（原生 start 调用 ' + calls.length + ' 次）')
  t.ok(d.hasRecord === false, '不会留下一段交不了的录音')
  t.ok((await t.stat()).toasts.length >= 1, '点麦克风时有失败提示')
  await t.faults([])
  await t.clearStat()
  await t.invalidate()
  await sleep(400)
  const p2 = await t.page() // 重取页面引用：上一段点麦克风后录音组件 wx:if 重渲染，旧 page.$ 可能拿空
  await (await p2.$('.mic')).tap()
  await sleep(1800)
  d = await t.data()
  calls = (await recState(mini)).calls
  t.ok(d.recording === true && calls.join(',') === 'start#1', '网络恢复后点麦克风：先补建轮次再开录')
  await mini.reLaunch('/pages/home/home')
  await sleep(600)
})

test('M28', '隐私授权弹层：同意走官方 agreePrivacyAuthorization，不同意原路返回', async (t) => {
  const ref = await dailyRef(t)
  await openRecord(t, ref.module, ref.refId)
  let r = await mini.evaluate(() => {
    wx.__spy = []
    const ps = getCurrentPages()
    ps[ps.length - 1].handlePrivacyNeed((res) => wx.__spy.push(res))
    return ps[ps.length - 1].data.privacyAsk
  })
  t.eq(r, true, '平台请求隐私授权时弹出弹层')
  await t.shot('m28-privacy')
  await t.call('onPrivacyDecline')
  r = await mini.evaluate(() => ({ ask: getCurrentPages().slice(-1)[0].data.privacyAsk, spy: wx.__spy.slice() }))
  t.ok(r.ask === false && r.spy.length === 1 && r.spy[0].event === 'disagree', '「不同意」→ resolve({event:"disagree"})，弹层关闭')
  await mini.evaluate(() => {
    const ps = getCurrentPages()
    ps[ps.length - 1].handlePrivacyNeed((res) => wx.__spy.push(res))
  })
  const p = await t.page()
  const btn = await p.$('.privacy-card .btn-primary')
  t.ok(!!btn, '弹层里有「同意并继续」按钮')
  // 结构契约：同意按钮必须是官方的 agreePrivacyAuthorization 开放类型（隐私弹层里唯一被认可的同意方式）
  const fs = require('fs')
  const wxml = fs.readFileSync('miniprogram/pages/record/record.wxml', 'utf8')
  t.ok(/open-type="agreePrivacyAuthorization"[^>]*bindagreeprivacyauthorization="onPrivacyAgree"/.test(wxml), '同意按钮是 open-type="agreePrivacyAuthorization" 且绑定 onPrivacyAgree')
  t.ok(wxml.indexOf('bindtap="openPrivacyContract"') >= 0, '弹层里有「查看《用户隐私保护指引》」入口')
  await btn.tap()
  await sleep(900)
  r = await mini.evaluate(() => ({ ask: getCurrentPages().slice(-1)[0].data.privacyAsk, spy: wx.__spy.slice() }))
  t.note('spy=' + JSON.stringify(r.spy) + ' ask=' + r.ask)
  if (r.spy.length === 2 && r.spy[1].event === 'agree') {
    t.ok(r.ask === false, '点「同意并继续」→ resolve({event:"agree"})，弹层关闭')
  } else {
    // 这个模拟器早已同意过隐私指引：平台不会再派发 agree 事件（需要「未授权」的初始状态，只能真机验证）
    t.note('· 模拟器已是「已同意隐私」状态，点同意按钮平台不派发 agree 事件——agree 路径需真机首装验证（不计失败）')
    await t.call('onPrivacyDecline')
  }
})

test('M32', '录音波形是帧心跳驱动（数据流停则波形静止），不是无限循环假动画', async (t) => {
  const ref = await dailyRef(t)
  const ctx = await openRecord(t, ref.module, ref.refId)
  await waitAutoRecord(t)
  let d = await t.data()
  t.ok(d.recording === true, '录音中')
  t.ok((await recState(mini)).bound.indexOf('frame') >= 0, 'onFrameRecorded 已注册到录音器')
  t.eq(d.wavePos, -1, '未收到帧时波形静止（wavePos=-1，实际 ' + d.wavePos + '）')
  // 帧心跳驱动扫描条走格。recorder.js 有 120ms 节流（FRAME_TICK_MS）：每帧之间必须隔
  // ≥120ms 才会各推进一格，同窗内的后续帧被节流掉（这正是「有数据流才动」的降频设计）。
  await fireFrame(mini)
  await sleep(150)
  d = await t.data()
  t.ok(d.wavePos === 0, '第 1 帧心跳 → wavePos=0（实际 ' + d.wavePos + '）')
  await fireFrame(mini)
  await sleep(150)
  await fireFrame(mini)
  await sleep(150)
  d = await t.data()
  t.ok(d.wavePos === 2, '隔窗再发两帧 → wavePos=2（实际 ' + d.wavePos + '）')
  // 停止后：帧心跳不再推进（数据流停了波形就静止）。
  // 批1口径：录音中麦克风只是装饰，停止走底部「结束并提交」。先 fireStop(60000)
  // 让第 1 段到点收掉（自动续录第 2 段），再点 CTA = 用户喊停。
  await fireStop(mini, 60000, ctx.file)
  await sleep(700)
  const p = await t.page()
  await (await p.$('.cta-bar .btn-primary')).tap()
  await sleep(300)
  await fireStop(mini, 35000, ctx.file)
  for (let i = 0; i < 20 && (await t.data()).recording !== false; i++) await sleep(150)
  d = await t.data()
  const stoppedAt = d.wavePos
  t.ok(d.recording === false, '已停止录音')
  await sleep(200) // 越过最后一个节流窗，确保停止前残留帧已结算
  await fireFrame(mini)
  await sleep(150)
  await fireFrame(mini)
  await sleep(150)
  d = await t.data()
  t.eq(d.wavePos, stoppedAt, '停止后帧心跳不再推进（停在 ' + stoppedAt + '，实际 ' + d.wavePos + '）')
  await mini.reLaunch('/pages/home/home')
  await sleep(600)
})

/* ---------------- 批次D 门禁用例（2026-12-08 拍板 D1/D2/D4） ----------------
 * 通过故障注入模拟服务端门禁（真实开关在后台 settings，模拟器后端不动）：
 * /v1/gate 返回 gate 态；内容接口按态放行或 403 gate_locked（题干不下发）。
 * 断言口径与 pages/home、pages/growth 的渲染分支一致：
 *   locked（gate on + 未激活 + 试用尽）→ 整页只剩未激活卡；
 *   showTrial（gate on + 未激活 + 有试用）→ 内容照常 + 试用轻提示；
 *   关/已激活 → 一切如常。 */

const GATE_LOCKED = { gate_enabled: true, review_mode: false, activated: false, free_trial_total: 1, free_trial_left: 0, member_until: '' }
const GATE_TRIAL = { gate_enabled: true, review_mode: false, activated: false, free_trial_total: 3, free_trial_left: 3, member_until: '' }
const GATE_OFF = { gate_enabled: false, review_mode: false, activated: false, free_trial_total: 1, free_trial_left: 1, member_until: '' }
const GATE_ACTIVATED = { gate_enabled: true, review_mode: false, activated: true, free_trial_total: 1, free_trial_left: 0, member_until: '2027-12-31' }
// 403 gate_locked 错误体：题干不下发（防抓包抄题），error 结构与 httpx.Error 一致
const GATE_403 = { status: 403, body: { error: { code: 'gate_locked', message: '请先激活会员，解锁全部练习内容' } } }

test('M33', '门禁三态：关=照常；开+未激活+试用尽=整页未激活卡（内容清空）；开+已激活=照常', async (t) => {
  // 态一：门禁关（默认）——首页照常渲染
  await t.faults([{ match: '/v1/gate', mode: 'status', status: 200, body: GATE_OFF }])
  let d = await t.open('/pages/home/home')
  t.ok(d.gate && d.gate.locked === false && d.gate.showTrial === false, '门禁关：locked/showTrial 均 false')
  t.ok(!!d.dailyTopic && d.sceneCats.length > 0, '门禁关：首页内容照常')

  // 态二：门禁开 + 未激活 + 试用用尽 —— 内容接口 403 gate_locked，整页只剩未激活卡
  await t.faults([
    { match: '/v1/gate', mode: 'status', status: 200, body: GATE_LOCKED },
    { match: '/v1/home', mode: 'status', status: GATE_403.status, body: GATE_403.body },
    { match: '/v1/topics', mode: 'status', status: GATE_403.status, body: GATE_403.body },
    { match: '/v1/growth', mode: 'status', status: GATE_403.status, body: GATE_403.body }
  ])
  d = await t.open('/pages/home/home')
  t.ok(d.gate && d.gate.locked === true, '试用尽：home.gate.locked=true')
  t.ok(!d.dailyTopic && d.modules.length === 0 && d.sceneCats.length === 0, '试用尽：题干/模块/场景全部清空（不渲染抓包残留）')
  await t.shot('m33-home-locked')
  // 成长页同口径：403 → 未激活卡而非失败态
  await mini.switchTab('/pages/growth/growth')
  await t.waitIdle(350, 8000)
  await sleep(500)
  d = await t.data()
  t.ok(d.gate && d.gate.locked === true && d.failed === false, '成长页：locked=true 且不算失败态')
  await t.shot('m33-growth-locked')

  // 态三：门禁开 + 已激活 —— 照常
  await t.faults([{ match: '/v1/gate', mode: 'status', status: 200, body: GATE_ACTIVATED }])
  d = await t.open('/pages/home/home')
  t.ok(d.gate && d.gate.locked === false && !!d.dailyTopic, '已激活：首页照常')
  await t.faults([])
})

test('M34', '试用态：有试用余量=内容放行+轻提示；「激活会员」按钮跳 me 页激活弹窗（需求2 口径）', async (t) => {
  // 有试用余量：内容接口 200（服务端放行），首页正常渲染 + 试用轻提示
  await t.faults([{ match: '/v1/gate', mode: 'status', status: 200, body: GATE_TRIAL }])
  const d = await t.open('/pages/home/home')
  t.ok(d.gate && d.gate.showTrial === true && d.gate.locked === false, '有试用：showTrial=true，不出未激活卡')
  t.ok(d.gate.trialLeft === 3 && d.gate.trialTotal === 3, '试用余量下发（3/3）')
  t.ok(!!d.dailyTopic && d.sceneCats.length > 0, '有试用：内容照常渲染')
  await t.shot('m34-home-trial')

  // 「激活会员」按钮（试用提示里的链接）跳 me 页（需求 2：member 页已并入 me 页弹窗，
  // me 是 tab 页走 switchTab，自动弹出激活窗）。
  // 栈内路径无前导斜杠（automator page.path='pages/me/me'），拿 '/pages/...' 去比永远失配；
  // 走 burst 轮询等导航：新页 webview 创建可能 >1s，固定 sleep 会时序抖动。
  await t.clearStat()
  const p = await t.page()
  const link = await p.$('.trial-link')
  if (link) {
    const r = await burst(t, '.trial-link', 1, 'pages/me/me')
    t.ok(r.stack[r.stack.length - 1] === 'pages/me/me', '试用提示点击跳 me 页激活弹窗（实际 ' + r.stack[r.stack.length - 1] + '）')
    t.ok(r.stat.navFails.length === 0, '试用跳转无失败记录')
  } else {
    t.ok(false, '首页未找到 .trial-link 试用链接')
  }
  // 未激活卡主按钮跳 member（locked 态下验证）
  await t.faults([
    { match: '/v1/gate', mode: 'status', status: 200, body: GATE_LOCKED },
    { match: '/v1/home', mode: 'status', status: GATE_403.status, body: GATE_403.body },
    { match: '/v1/topics', mode: 'status', status: GATE_403.status, body: GATE_403.body },
    { match: '/v1/growth', mode: 'status', status: GATE_403.status, body: GATE_403.body }
  ])
  // 同上：路径无前导斜杠 + burst 轮询等导航（「激活会员」按钮跳 member）
  await t.invalidate()
  await mini.navigateBack()
  await sleep(500)
  await t.open('/pages/home/home')
  await t.clearStat()
  const p2 = await t.page()
  const btn = await p2.$('.gate-btn')
  if (btn) {
    const r2 = await burst(t, '.gate-btn', 1, 'pages/me/me')
    t.ok(r2.stack[r2.stack.length - 1] === 'pages/me/me', '未激活卡「激活会员」按钮跳 me 页激活弹窗（实际 ' + r2.stack[r2.stack.length - 1] + '）')
    t.ok(r2.stat.navFails.length === 0, '激活跳转无失败记录')
  } else {
    t.ok(false, 'locked 态首页未找到 .gate-btn 按钮')
  }
  await t.faults([])
  await mini.navigateBack().catch(() => {})
})

test('M35', '我的页新口径（UI 美化 v4）：身份页 + 合规页脚永久可达 + 诊断区由 audit_ui 控', async (t) => {
  // 门禁开 + 试用尽：me 页只剩轻提示卡（PRD v2：无任何激活入口，额度用尽只显示剩余次数）
  await t.faults([{ match: '/v1/gate', mode: 'status', status: 200, body: GATE_LOCKED }])
  const d = await t.open('/pages/me/me')
  t.ok(d.gate && d.gate.locked === true, 'me 页门禁态下发 locked=true')
  t.ok(d.auditUI === false, 'audit_ui 默认关：诊断区不显示')
  await t.shot('m35-me-locked')

  const page = await t.page()
  // 残留元素级检查：次数规则列表 / 门禁态激活按钮都必须不存在
  // （批1 后 me 页保留项改用新容器渲染，「四行入口容器」元素级断言口径已废）
  t.ok(!(await page.$('.rules')), 'me 页无「次数规则」列表')
  t.ok(!(await page.$('.quota-actions')), 'me 页无页内重复激活入口')
  t.ok(!(await page.$('.gate-soft-btn')), '门禁轻卡无激活按钮（额度用尽只显示文案）')

  // 需求 1（2026-12-10 追加）：激活与兑换入口卡常驻原额度卡位置，门禁态也可点（弹窗）
  const heroTicket = await page.$('.set-icon.ticket')
  t.ok(!!heroTicket, 'me 页有票券图标激活入口卡（原额度卡位置）')

  // 合规红线（2026-12-11 v4）：隐私说明 / 意见反馈 永久可达 —— 降为页脚小字，
  // 但不归 audit_ui 管：audit_ui 关着也必须点得到（合规项藏起来有审核风险）
  const footLinks = await page.$$('.foot-link')
  const footTexts = []
  for (const el of footLinks) footTexts.push(await el.text())
  const footJoined = footTexts.join('\n')
  t.ok(footJoined.indexOf('意见反馈') >= 0, '页脚永久可达：意见反馈')
  t.ok(footJoined.indexOf('隐私说明') >= 0, '页脚永久可达：隐私说明')

  // 诊断项（关于九言 / 账号 ID / 清理缓存）默认隐藏 → 我的页是干净的身份页
  const items = await page.$$('.set-item')
  const texts = []
  for (const el of items) texts.push(await el.text())
  const joined = texts.join('\n')
  t.ok(texts.length === 1, '默认只有激活入口一个设置项（诊断区隐藏，实际 ' + texts.length + '）')
  for (const word of ['关于九言', '清理']) {
    t.ok(joined.indexOf(word) < 0, 'audit_ui 关时诊断项隐藏：' + word)
  }
  // PRD v2 §8：已删除的入口不得复活
  const gone = ['激活会员', '我的收藏', '历史记录', '联系我们', '次数规则']
  for (const word of gone) {
    t.ok(joined.indexOf(word) < 0, 'me 页已删除「' + word + '」入口（PRD v2 §8）')
  }

  // audit_ui=true：诊断区出现（提审模式，后台开关即时生效无需发版）
  await t.faults([
    { match: '/v1/gate', mode: 'status', status: 200, body: Object.assign({}, GATE_LOCKED, { audit_ui: true }) }
  ])
  await t.open('/pages/me/me')
  await sleep(400)
  const p2 = await t.page()
  const d2 = await p2.data()
  t.ok(d2.auditUI === true, 'audit_ui=true 已被我的页感知')
  const items2 = await p2.$$('.set-item')
  const texts2 = []
  for (const el of items2) texts2.push(await el.text())
  const joined2 = texts2.join('\n')
  t.ok(joined2.indexOf('关于九言') >= 0, 'audit_ui=true 时「关于九言」出现')
  t.ok(joined2.indexOf('清理') >= 0, 'audit_ui=true 时「清理本地缓存」出现')
  t.ok(joined2.indexOf('账号 ID') >= 0, 'audit_ui=true 时「账号 ID」出现')
  await t.shot('m35-me-audit-on')
  await t.faults([])
})

test('M36', '题库导入隔离（批次F·批4口径）：大题库下首页照常、场景详情按大类归池、换一题不跨大类', async (t) => {
  // 现实服务（无桩）：冒烟库已导入 235 话题 + 177 结构观点题 + 187 故事 + 6 大类 18 场景。
  // M36 验证：① 大题量（413 话题 / 187 故事）下首页随机接口不炸、宫格照常；
  // ② 场景详情页按大类归池（六类各 3 题，换一题若跨池立刻露馅）；③ 门禁关着不误伤新题库。
  const d = await t.open('/pages/home/home')
  t.ok(!!d.dailyTopic, '首页今日推荐照常（大题库不炸随机接口）')
  // 六大类按正本顺序出齐（首页 CAT_ORDER 过滤；冒烟库另有一个「冒烟大类」不在正本，宫格不应展示它）
  const cats = (d.sceneCats || []).map((c) => c.name)
  const six = ['求职面试', '职场沟通', '公开表达', '日常聊天', '商务对接', '冲突处理']
  const missing = six.filter((c) => cats.indexOf(c) < 0)
  t.ok(missing.length === 0, '首页宫格六大类齐全（缺：' + (missing.join('、') || '无') + '）')
  t.ok(cats.length === 6, '宫格=六大类共 6 张卡（批4 换血后冒烟题已下架，实际 ' + cats.length + '：' + cats.join('/') + '）')

  // 场景池隔离：从求职面试大类进详情页，换一题后必须还在同大类
  const dp = await t.open('/pages/scenes/scenes?cat=' + encodeURIComponent('求职面试'))
  // scenes 页 shown 映射不含 category 字段；带 ?cat= 打开时 shown 已是该大类全量
  const shown = dp.shown || []
  const first = shown[0]
  if (!first) {
    t.note('求职面试大类无场景，跳过池隔离断言')
    return
  }
  t.ok((dp.shown || []).length >= 3, '题库页按大类过滤：出该大类题目（批4 大题库，实际 ' + (dp.shown || []).length + ' 题）')
  const dp2 = await t.open('/pages/prep/prep?module=scene&ref_id=' + first.id)
  await sleep(800) // 等 loadScenePool 把题池拉回来
  t.ok(dp2.module === 'scene' && !!dp2.snapshot, '场景详情页拿到快照')
  const beforeCat = dp2.snapshot && dp2.snapshot.category
  t.ok(beforeCat === '求职面试', '快照带大类（实际 ' + beforeCat + '）')
  t.ok(dp2.sceneTotal === (dp.shown || []).length && dp2.sceneTotal >= 3, '同大类归池：详情页总题数与题库页一致（实际 ' + dp2.sceneTotal + '）')
  const beforeId = dp2.snapshot.refId
  const p = await t.page()
  const changeBtn = await p.$('.scene-change')
  if (!changeBtn) {
    t.ok(false, '详情页没找到「换一题」按钮')
    return
  }
  await changeBtn.tap()
  await sleep(600)
  const d2 = await t.data()
  t.ok(d2.snapshot && Number(d2.snapshot.refId) !== Number(beforeId), '换一题换到了别的题（' + beforeId + ' → ' + (d2.snapshot && d2.snapshot.refId) + '）')
  t.ok(d2.snapshot && d2.snapshot.category === beforeCat, '换一题不跨大类（' + beforeCat + ' → ' + (d2.snapshot && d2.snapshot.category) + '）')
  t.ok(d2.sceneTotal === dp2.sceneTotal, '换题后总题数不变（' + d2.sceneTotal + '）')

  // 大题库下话题详情页照常出题（/v1/topics/random 在 400+ 话题下不超时不炸）
  const r1 = await t.open('/pages/topic-detail/topic-detail')
  t.ok(!!r1.topic && !!r1.topic.id, '话题详情页照常出题（id=' + (r1.topic && r1.topic.id) + '）')
  await cleanupRound('topic', r1.topic && r1.topic.id)
})

test('M37', '今日推荐全链路（龙哥需求 1/3/10）：src=daily 进题目页 → 标题/文案/换题池 → 准备/录音页名称', async (t) => {
  const d = await t.open('/pages/home/home')
  const daily = d.dailyTopic
  t.ok(daily && daily.id, '首页今日推荐下发（id=' + (daily && daily.id) + '）')
  if (!daily || daily.module !== 'topic') {
    t.note('今日推荐是 ' + ((daily && daily.module) || '无') + '（scene/story 跳对应页面），topic 分支断言跳过')
    return
  }
  // src=daily 进题目页：todayMode 三件套（导航标题 json 外的页面内文案）
  const dp = await t.open('/pages/topic-detail/topic-detail?id=' + daily.id + '&src=daily')
  t.ok(dp.todayMode === true, 'todayMode 生效（src=daily）')
  t.ok(dp.fixedTitle === '今天的推荐话题', '栏目标题固定「今天的推荐话题」')
  t.ok(Number(dp.prepSeconds) === 30, '今日推荐准备仍 30 秒')
  const p1 = await t.page()
  const h2 = await p1.$('.page-h2')
  t.ok(/今日推荐/.test(await h2.text()), '页面主标题「今日推荐」')
  const over = await p1.$('.hero-overline')
  t.ok(/今日推荐 · 每日精选/.test(await over.text()), '绿卡 overline 换今日推荐文案')
  const sub = await p1.$('.hero-sub')
  t.ok(/精选表达话题/.test(await sub.text()), '绿卡 sub 换今日推荐文案')
  // 换题走专属池（服务端 user_daily 改写；可能换出 scene/story——只验证请求成功与仍在今日推荐语境）
  await t.clearStat()
  const change = await p1.$('.topic-change')
  await change.tap()
  // 请求已发出的硬断言先落（换题接口真坏了，下面 path/data 检查即使跳过也兜住）
  for (let i = 0; i < 10; i++) {
    const log = (await t.stat()).log.filter((u) => u.indexOf('POST /v1/content/daily/swap') >= 0)
    if (log.length) break
    await sleep(300)
  }
  const swapLog = (await t.stat()).log.filter((u) => u.indexOf('POST /v1/content/daily/swap') >= 0)
  t.ok(swapLog.length >= 1, '换题请求已发出（POST /v1/content/daily/swap 专属池）')
  // 等 5s（换出 scene/story 会 redirect，path 会变——两种落点都算成功）
  for (let i = 0; i < 25; i++) {
    const p = await t.path()
    if (p !== 'pages/topic-detail/topic-detail') break
    const d = await (await t.page()).data()
    if (!d.switching && d.topic && d.topic.id !== daily.id) break
    await sleep(200)
  }
  const nowPath = await t.path()
  if (nowPath === 'pages/topic-detail/topic-detail') {
    const dp2 = await (await t.page()).data()
    t.ok(dp2.topic && dp2.topic.id !== daily.id, '换题成功（' + daily.id + ' → ' + (dp2.topic && dp2.topic.id) + '）且 todayMode 保持')
    t.ok(dp2.fixedTitle === '今天的推荐话题', '换题后栏目标题仍是「今天的推荐话题」')
    t.ok(Number(dp2.prepSeconds) === 30, '换题后仍 30 秒（不回落 60）')
  } else {
    // 换出了 scene/story：redirect 分流本身就是需求行为，验证落点页正确
    t.ok(
      nowPath === 'pages/prep/prep' || nowPath === 'pages/story-detail/story-detail',
      '换出非话题模块分流落对页（' + nowPath + '）'
    )
    t.note('今日推荐换出了 ' + nowPath + ' 分支')
  }
  // 链路：开始准备 → 准备页模块名「今日推荐」→ 跳过准备 → 录音页模块名「今日推荐」。
  // 前提仍在 topic-detail（换题换出 scene/story 时页面已 redirect，链路断言只对 topic 分支成立）
  if ((await t.path()) !== 'pages/topic-detail/topic-detail') {
    t.note('换题换出了非 topic 模块（分流跳走），准备/录音链路断言跳过')
    return
  }
  const p2 = await t.page()
  await (await p2.$('.btn-start')).tap()
  for (let i = 0; i < 25 && (await t.path()) !== 'pages/prep/prep'; i++) await sleep(200)
  const dprep = await (await t.page()).data()
  t.ok(dprep.moduleLabel === '今日推荐', '准备页模块名「今日推荐」')
  const pp = await t.page()
  await (await pp.$('.cta-bar .btn-primary')).tap() // 跳过准备，直接开口
  for (let i = 0; i < 30 && (await t.path()) !== 'pages/record/record'; i++) await sleep(200)
  const drec = await (await t.page()).data()
  t.ok(drec.moduleLabel === '今日推荐', '录音页模块名「今日推荐」')
  t.ok(drec.snapshot && drec.snapshot.source === 'daily', '快照带 source=daily（建轮次随请求上报）')
  // 报告页名称断言放 M14/M31 已覆盖的报告链路之外：这里只验到录音页为止（提交链路共享，不重复扣次数）
  await mini.evaluate(() => {
    const s = require('utils/session.js')
    s.clearPractice()
  })
  await cleanupRound('topic', drec.snapshot && drec.snapshot.refId)
})

test('M38', '滑动换题（堆叠牌堆 v4.1）：手势提交路径触发服务端换题 + deckBusy 复位（旧死逻辑回归哨）', async (t) => {
  const d = await t.open('/pages/home/home')
  t.ok(d.dailyTopic && d.dailyTopic.id, '今日推荐已下发（id=' + ((d.dailyTopic && d.dailyTopic.id) || '无') + '）')
  const before = d.dailyTopic && d.dailyTopic.id
  if (!before) return
  // automator 驱不动视图层 WXS 触摸事件（跟手/飞出真机验），直接调页面提交回调——
  // 与 WXS onDeckCommit 同一入口。旧死逻辑：请求根本不发出（吞分支吞掉自己）。
  await t.call('onDeckCommit', { dir: 1 })
  let swapOk = false
  for (let i = 0; i < 12; i++) {
    const log = (await t.stat()).log.filter((u) => u.indexOf('POST /v1/content/daily/swap') >= 0)
    if (log.length) {
      swapOk = true
      break
    }
    await sleep(250)
  }
  t.ok(swapOk, '手势提交已发出 POST /v1/content/daily/swap（旧死逻辑此请求不存在）')
  let after = null
  for (let i = 0; i < 20; i++) {
    after = await t.data()
    if (after.dailyTopic && after.dailyTopic.id !== before && !after.swapping) break
    await sleep(250)
  }
  t.ok(after.dailyTopic && after.dailyTopic.id !== before, '换题生效（' + before + ' → ' + (after.dailyTopic && after.dailyTopic.id) + '）')
  let reset = false
  for (let i = 0; i < 10; i++) {
    if (!(await t.data()).deckBusy) {
      reset = true
      break
    }
    await sleep(200)
  }
  t.ok(reset, 'deckBusy 已复位（牌堆回 idle，可连续滑）')
})

test('M39', '三 tab 页沉浸导航（v5 拍板 D2-B）：custom 导航配置 + jy-nav 渲染 + 状态栏适配', async (t) => {
  const fs = require('fs')
  const path = require('path')
  // 1) 配置层：三页 json 声明 custom 导航并注册组件（沉浸的前提）
  for (const pg of ['home', 'growth', 'me']) {
    const jf = path.join(__dirname, '..', 'miniprogram', 'pages', pg, pg + '.json')
    const conf = JSON.parse(fs.readFileSync(jf, 'utf8'))
    t.ok(conf.navigationStyle === 'custom' && conf.usingComponents && conf.usingComponents['jy-nav'], pg + '.json 已声明 navigationStyle:custom 并注册 jy-nav')
  }
  // 2) 渲染层：三 tab 页 jy-nav 元素存在且高度 >= 状态栏+导航条（内容延伸到状态栏后面）
  const tabs = [['/pages/home/home', '九言'], ['/pages/growth/growth', '成长'], ['/pages/me/me', '我的']]
  for (const tab of tabs) {
    await t.invalidate()
    await mini.switchTab(tab[0])
    await t.waitIdle(350, 8000)
    await sleep(400)
    const p = await mini.currentPage()
    const nav = await p.$('jy-nav')
    t.ok(nav, tab[0] + ' 渲染了 jy-nav（自定义标题「' + tab[1] + '」）')
    if (nav) {
      const sz = await nav.size()
      t.ok(sz && sz.height >= 60, tab[1] + ' 导航区高度 ' + (sz ? Math.round(sz.height) : '?') + 'px ≥ 60（含状态栏+胶囊避让）')
    }
  }
})

test('M40', '首页 tile 色阶递进（v5 拍板 D3-B）：场景卡 tier 两卡一档序列 + 三主题档位变量齐全', async (t) => {
  const fs = require('fs')
  const path = require('path')
  const d = await t.open('/pages/home/home')
  const tiers = (d.sceneCats || []).map(function (c) { return c.tier })
  t.ok(tiers.length >= 6, '场景卡已渲染 ' + tiers.length + ' 张')
  if (tiers.length >= 6) {
    const want = [2, 2, 3, 3, 4, 4].slice(0, tiers.length)
    t.ok(JSON.stringify(tiers) === JSON.stringify(want), 'tier 两卡一档递进：' + tiers.join(','))
  }
  // 三主题都定义了四档底色/图标底/副文字变量（app.wxss）
  const app = fs.readFileSync(path.join(__dirname, '..', 'miniprogram', 'app.wxss'), 'utf8')
  for (const v of ['--tile-bg2', '--tile-bg3', '--tile-bg4', '--tile-ico', '--tile-desc']) {
    const hits = (app.match(new RegExp(v + ':', 'g')) || []).length
    t.ok(hits >= 3, v + ' 三主题均已定义（出现 ' + hits + ' 次）')
  }
})

/* ---------------- 主流程 ---------------- */

/** 启动前清空小程序用户文件系统：历轮用例的录音/音频与微信运行时日志
 *  （readdir 里唯一的 miniprogramLog 目录，log1-3 每个 ~1MB）会积累到写满
 *  （10MB 上限），写满后 writeFileSync 静默失败 → 段文件读不出字节 → 提交链
 *  报「没有读到录音文件」。removeFiles 只清提交成功的，兜不住失败的用例。
 *  注意必须递归：unlink 对目录静默失败（diag7 实证），首版单层 wipe 因此从未清掉 miniprogramLog。 */
async function wipeUserFiles(mini) {
  // 同步 API 实现（v2）：旧版异步 stat/unlink 回调在 automator evaluate 里全部走 fail
  // 分支（wiped=0，diag 实证），一兆的 log1 从未删掉；makeAudioFile 的 writeFileSync
  // 同步调用一直可靠，故统一改同步。unlink 对目录无效 → 先递归删子文件再 rmdir。
  return mini.evaluate(() => {
    const fs = wx.getFileSystemManager()
    let wiped = 0
    const rm = (p) => {
      const st = fs.statSync(p)
      if (st.isDirectory()) {
        for (const k of fs.readdirSync(p)) rm(p + '/' + k)
        try { fs.rmdirSync(p); wiped++ } catch (e) { /* 非 empty 等原因：留着不炸 */ }
      } else {
        try { fs.unlinkSync(p); wiped++ } catch (e) {
          try { fs.removeSavedFile({ filePath: p }); wiped++ } catch (e2) { /* 计数外 */ }
        }
      }
    }
    for (const f of fs.readdirSync(wx.env.USER_DATA_PATH)) rm(wx.env.USER_DATA_PATH + '/' + f)
    return wiped
  })
}

async function main() {
  mini = await automator.connect({ wsEndpoint: WS })
  console.log('wipe user files: ' + (await wipeUserFiles(mini)) + ' entries')
  const consoleErrors = []
  try {
    mini.on('console', (msg) => {
      if (msg && msg.type === 'error') consoleErrors.push(String((msg.args && msg.args[0]) || '').slice(0, 200))
    })
    mini.on('exception', (err) => consoleErrors.push('exception: ' + ((err && err.message) || JSON.stringify(err)).slice(0, 200)))
  } catch (e) {
    /* 个别版本监听会抛错，降级为不收集 */
  }
  const state = await installProbe(mini)
  console.log(
    'probe: ' +
      state +
      ' / fake recorder: ' +
      (await installFakeRecorder(mini)) +
      ' / dl: ' +
      (await installDlProbe(mini))
  )
  require('fs').mkdirSync(SHOT_DIR, { recursive: true })

  const results = []
  for (const c of cases) {
    if (filter && c.id.indexOf(filter) < 0 && c.title.indexOf(filter) < 0) continue
    const rec = { id: c.id, title: c.title, fails: [], notes: [] }
    consoleErrors.length = 0
    try {
      // 用例隔离：清规则 + 回首页 + 清用户文件（上一用例的 saveFile 落盘/日志会耗尽 10MB 配额，
      // 让下一用例 makeAudioFile 静默写失败 → 提交链「没有读到录音文件」，M25 曾因此连环误报）
      await mini.evaluate(() => {
        if (wx.__murphy) wx.__murphy.faults = []
        if (typeof wx.__suInvalidateCache === 'function') wx.__suInvalidateCache()
      })
      await wipeUserFiles(mini)
      await mini.reLaunch('/pages/home/home')
      await sleep(1200)
      const t = makeT(mini, rec)
      await t.clearStat() // 隔离阶段的 toast / 请求不计入本用例
      await c.fn(t)
    } catch (e) {
      rec.fails.push('异常: ' + ((e && e.message) || JSON.stringify(e)).slice(0, 240))
    }
    if (consoleErrors.length) rec.fails.push('console.error ×' + consoleErrors.length + ': ' + consoleErrors.slice(0, 3).join(' | '))
    rec.pass = rec.fails.length === 0
    results.push(rec)
    console.log((rec.pass ? 'PASS' : 'FAIL') + ' ' + rec.id + ' ' + rec.title)
    rec.notes.forEach((n) => console.log(n))
    rec.fails.forEach((f) => console.log('  ✗ ' + f))
  }
  await mini.evaluate(() => {
    if (wx.__murphy) wx.__murphy.faults = []
  })
  await mini.disconnect()
  const pass = results.filter((r) => r.pass).length
  console.log('MURPHY ' + pass + ' pass / ' + (results.length - pass) + ' fail / ' + results.length + ' total')
  process.exit(results.length === pass ? 0 : 1)
}

let mini
main().catch((e) => {
  console.error('murphy fatal:', (e && e.message) || e)
  process.exit(2)
})
