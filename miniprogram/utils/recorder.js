/**
 * utils/recorder.js · 分段录音（原生 RecorderManager，单例）
 *
 * 2026-12-05 录音方案切换：从「微信同声传译插件」切到原生 wx.getRecorderManager()。
 * 识别改由服务端完成——finish 允许空 transcript，review 时服务端 ASR 自动转写再点评
 * （见 server/internal/api/practice.go transcribeRound，2026-12-03 批次C 已就绪）。
 * 插件降级为可选增强：将来要恢复「边说边出字」，把 app.json plugins 块加回 +
 * 本文件 getManager() 换回 requirePlugin('WechatSI') 即可，分段框架不变。
 * 对外接口与返回结构不变：{ segments, text, durationSec, durationMs, hasAudio }，text 恒为 ''。
 *
 * 不可改的红线（沿用原设计）：
 * 1. 单段 60s 上限：start({ duration: 60000, format: 'mp3' })；onStop 里立刻
 *    fs.saveFile 持久化（temp 会被系统清），随后自动 start 下一段 → 分段循环，
 *    最多 3 段（3 分钟）。
 * 2. onStop 用 segStopped 布尔位防 iOS 双触发写成两段。
 * 3. onError 不能只 toast：保住已录的段，允许续段，连续两次报错才收尾。
 * 4. 全系统只此一个 recorder：RecorderManager 是全局单例（wx.getRecorderManager()
 *    返回同一实例），绝不要再造第二个录音实现。
 *
 * 用法：
 *   const recorder = require('../../utils/recorder')
 *   recorder.init({ onUpdate, onError, onEnd })
 *   recorder.start()
 *   recorder.stop().then(result => ...)   // result: { segments, text, durationSec, durationMs }
 *   recorder.cancel().then(() => recorder.start())   // 重录：等原生停稳再开新的一段
 *   recorder.removeFiles(paths)           // 上传成功 / 放弃草稿后清本地文件
 */
const SEGMENT_MS = 60000 // 单段上限（RecorderManager duration 最大 60000ms）
const MAX_SEGMENTS = 3 // 60s * 3 = 3 分钟
const MAX_TOTAL_MS = 180000
const SEGMENT_GAP_MS = 260 // 续段之间留一点喘息，避免 start 太急
const PERSIST_WAIT_MS = 2000 // 落盘兜底：saveFile 迟迟不回调也要把结果交出去
const CANCEL_WAIT_MS = 1500 // cancel 后等原生 onStop 的上限（与 stop() 兜底同量级）

let handlers = { onUpdate: null, onError: null, onEnd: null, onFrame: null }
let st = freshState()
let lastResult = null
let pendingResolve = null
let cancelWaiters = []
// 没等到原生回调就超时放行的那一次 stop：在 orphanUntil 之前到的 onStop 都先当成它的迟到回调
// （否则会被算成新录音第一段的停止）。给个保质期，原生真不回调时别一直误伤后面的录音。
let orphanUntil = 0
const ORPHAN_TTL_MS = 5000

function freshState() {
  return {
    recording: false,
    segStopped: true, // 当前段是否已经收尾（防双触发）
    stopRequested: false, // 用户/页面主动结束
    ended: false,
    segments: [], // { tempFilePath, text, durationSec }
    segStart: 0,
    totalMs: 0,
    shownMs: 0, // 已回显过的最大时长（计时只增不减）
    ticker: null,
    consecutiveErrors: 0,
    pendingPersist: [] // 未完成的 saveFile
  }
}

function noop() {}

/* ---------------- 原生 RecorderManager ---------------- */

/**
 * 回调绑定。原生 RecorderManager 的官方写法是注册方法 manager.onStop(cb)（回调存进内部回调表）；
 * 旧代码沿用了插件时代的属性赋值 manager.onStop = fn —— 那等于把注册方法覆盖成一个普通函数，
 * 原生侧根本不会调它（表现：点停止后永远收不到 onStop，只能等 1.5s 兜底，提示「没有录到音频」）。
 * 两种实现都兼容：属性是「不是我们自己挂上去的函数」就按注册方法调用；否则（纯属性分发的 manager）
 * 才赋值。
 */
function bindHandler(m, name, fn) {
  fn.__suHandler = true
  const orig = m[name]
  if (typeof orig === 'function' && !orig.__suHandler) {
    orig.call(m, fn)
    return
  }
  m[name] = fn
}

function getManager() {
  // 每次都取：wx.getRecorderManager() 返回的是全局单例，不缓存——自动化测试才能在中途换成假的录音器
  // 「已注册」标记挂实例不挂模块：真机单例恒定 → 仍只注册一次（不会重复挂回调）；
  // 测试中途换成假录音器 → 新实例没有标记 → 自动把回调注册到新实例上（模块级 bound 的旧写法
  // 会让装晚了的 fake 永远收不到 onStop/onFrame，录音链路测试全断，2026-12-11 墨菲 M20-M32 实证）
  const m = wx.getRecorderManager()
  if (m.__suRecBound) return m
  m.__suRecBound = true
  bindHandler(m, 'onStop', onStop)
  bindHandler(m, 'onError', onError)
  bindHandler(m, 'onFrameRecorded', onFrame)
  return m
}

/* ---------------- 帧心跳（录音波形的真实数据源） ---------------- */

// onFrameRecorded 在 mp3 下按帧到达（约 26ms/帧）：透传给页面做「有数据流才动」的波形。
// 帧本身是压缩字节，拿不到响度（真音量条见 ARCHITECTURE.md 记档）；节流 ~120ms
// 是因为 200ms 的计时 ticker 之外没必要按帧频 setData。
const FRAME_TICK_MS = 120
let lastFrameAt = 0

function onFrame() {
  if (!st.recording || st.ended) return
  const now = Date.now()
  if (now - lastFrameAt < FRAME_TICK_MS) return
  lastFrameAt = now
  if (handlers.onFrame) handlers.onFrame()
}

/* ---------------- 时长/结果 ---------------- */

function elapsedMs() {
  const live = st.recording && !st.segStopped ? Date.now() - st.segStart : 0
  const ms = Math.min(st.totalMs + live, MAX_TOTAL_MS)
  // 只增不减：段边界上真实时长（res.duration）比墙钟估算略小，直接回显会看到计时往回跳
  if (ms >= st.shownMs) st.shownMs = ms
  return st.shownMs
}

function buildResult() {
  const parts = []
  for (let i = 0; i < st.segments.length; i++) parts.push(st.segments[i].text || '')
  return {
    segments: st.segments.slice(),
    text: parts.join('').trim(),
    durationSec: Math.round(elapsedMs() / 1000),
    durationMs: elapsedMs(),
    hasAudio: st.segments.some((s) => !!s.tempFilePath)
  }
}

function emitUpdate(final) {
  if (!handlers.onUpdate) return
  handlers.onUpdate(buildResult().text, {
    elapsedMs: elapsedMs(),
    durationSec: Math.round(elapsedMs() / 1000),
    segmentIndex: Math.min(st.segments.length + 1, MAX_SEGMENTS),
    segmentCount: st.segments.length,
    maxMs: MAX_TOTAL_MS,
    recording: st.recording,
    hasAudio: st.segments.some((s) => !!s.tempFilePath),
    final: !!final
  })
}

/* ---------------- 计时器 ---------------- */

function startTicker() {
  stopTicker()
  const s = st
  st.ticker = setInterval(() => {
    if (st !== s) return // 属于已结束的旧会话
    if (!st.recording) return
    emitUpdate()
  }, 200)
}

function stopTicker() {
  if (st.ticker) {
    clearInterval(st.ticker)
    st.ticker = null
  }
}

/* ---------------- 分段循环 ---------------- */

function beginSegment() {
  st.segStopped = false
  st.segStart = Date.now()
  try {
    // duration 到点自动 onStop（上限 60s），我们接着开下一段
    getManager().start({
      duration: SEGMENT_MS,
      format: 'mp3',
      sampleRate: 16000,
      numberOfChannels: 1,
      encodeBitRate: 48000
    })
  } catch (e) {
    onError({ errMsg: '录音启动失败' })
  }
}

function scheduleNextSegment(delay) {
  const s = st
  setTimeout(() => {
    // 旧会话的续段定时器晚到：别在用户已重新开始的新录音上再开一段
    if (st !== s) return
    if (st.recording && !st.stopRequested && !st.ended) beginSegment()
  }, delay || SEGMENT_GAP_MS)
}

function shouldStop() {
  return st.segments.length >= MAX_SEGMENTS || st.totalMs >= MAX_TOTAL_MS - 400
}

/* ---------------- 录音回调 ---------------- */

function flushCancelWaiters() {
  const list = cancelWaiters
  cancelWaiters = []
  for (let i = 0; i < list.length; i++) list[i]()
}

function onStop(res) {
  flushCancelWaiters() // 原生已回 stop：cancel 后等着重录的调用可以放行
  // cancel / stop 兜底等不到原生 onStop 就超时放了行，新录音已经开始：这时迟到的 onStop 属于旧录音。
  // 只吞「新一段刚开录、也不是用户主动喊停」的那一次（用户主动点停时 stopRequested 为真，不会被误吞）
  const orphan = Date.now() < orphanUntil
  if (orphan) orphanUntil = 0
  if (!st.recording) return
  // 旧 stop 的迟到回调 FIFO 必先到：orphan 期内第一个 onStop 无条件吞（除非是用户主动喊停）
  if (orphan && !st.stopRequested) return
  if (st.segStopped) return // ⚠️ 防 iOS 双触发：一段只处理一次
  st.segStopped = true
  st.consecutiveErrors = 0

  const durMs = Number((res && res.duration) || 0) || Math.max(Date.now() - st.segStart, 0)
  const tempFilePath = (res && res.tempFilePath) || ''

  if (!tempFilePath) {
    // 本段没拿到音频文件：按软错误处理，保住前面的段，连续两次才收尾
    st.consecutiveErrors += 1
    emitUpdate()
    if (st.consecutiveErrors >= 2 || shouldStop()) {
      finish('error')
      return
    }
    scheduleNextSegment(500)
    return
  }

  st.totalMs += durMs
  const seg = {
    tempFilePath: tempFilePath,
    text: '', // 原生方案不产出实时文本，识别由服务端 ASR 完成
    durationSec: Math.round(durMs / 1000)
  }
  st.segments.push(seg)
  // ⚠️ 立刻持久化：temp 文件会被系统清理，保存失败则退回 temp 路径（当次仍可上传）
  st.pendingPersist.push(
    persistFile(tempFilePath).then((saved) => {
      if (saved) seg.tempFilePath = saved
    })
  )

  emitUpdate()

  if (st.stopRequested) {
    finish('user')
    return
  }
  if (shouldStop()) {
    finish('max')
    return
  }
  scheduleNextSegment()
}

function onError(res) {
  flushCancelWaiters()
  if (!st.recording) return
  if (st.stopRequested) {
    finish('user')
    return
  }
  if (st.segStopped) return
  st.segStopped = true
  st.consecutiveErrors += 1

  // ⚠️ 报错也要保住已录的段（segments 保留），允许续段
  const msg = (res && (res.errMsg || res.msg || res.message)) || '录音中断'
  const fatal = /privacy|not declared|auth|deny|permission/i.test(msg)
  if (handlers.onError) {
    handlers.onError({
      code: fatal ? 'record_denied' : 'record_error',
      message: msg,
      retcode: (res && res.retcode) || 0,
      keptText: buildResult().text
    })
  }
  emitUpdate()

  // 没权限 / 隐私接口未声明：续录也没用，直接收尾
  if (fatal) {
    finish('error')
    return
  }
  // 连续两次报错就收尾，避免无限重试把用户卡住
  if (st.consecutiveErrors >= 2 || shouldStop()) {
    finish('error')
    return
  }
  scheduleNextSegment(500)
}

/* ---------------- 收尾 ---------------- */

function finish(reason) {
  if (st.ended) return
  st.ended = true
  st.recording = false
  st.segStopped = true
  stopTicker()
  lastFrameAt = 0

  const s = st
  let flushed = false
  const done = () => {
    if (flushed) return
    flushed = true
    if (st !== s) return // 等落盘期间被 cancel / 重新 start：这次结果作废
    const result = buildResult()
    lastResult = result
    emitUpdate(true)

    if (handlers.onEnd) handlers.onEnd(result, reason)

    const resolve = pendingResolve
    pendingResolve = null
    if (resolve) resolve(result)
  }

  // 等 saveFile 落盘再交结果：saveFile 是把临时文件「搬走」，试听页若先拿到 temp 路径会放不出也传不上
  const waits = s.pendingPersist
  if (!waits.length) {
    done()
    return
  }
  Promise.all(waits).then(done, done)
  setTimeout(done, PERSIST_WAIT_MS)
}

function persistFile(tempFilePath) {
  return new Promise((resolve) => {
    try {
      wx.getFileSystemManager().saveFile({
        tempFilePath: tempFilePath,
        success: (res) => resolve(res.savedFilePath || tempFilePath),
        fail: () => resolve(tempFilePath)
      })
    } catch (e) {
      resolve(tempFilePath)
    }
  })
}

/** 当前（或刚结束）会话已拿到的分段文件：onUnload 清残留用。草稿建立前只有这里能拿到 */
function lastSegments() {
  return ((lastResult && lastResult.segments) || st.segments || []).slice()
}

/** 删除本地录音文件（上传成功 / 放弃草稿后调用）；失败静默，留给「清理本地缓存」兜底。
 *  ⚠️ FileSystemManager 没有 remove 方法（旧代码 fs.remove 永远抛错被吞，文件从未删掉过）：
 *  saveFile 落盘的文件用 removeSavedFile 删，其余（temp 残留）用 unlink 删。 */
function removeFiles(paths) {
  const list = (Array.isArray(paths) ? paths : [paths]).filter((p) => !!p)
  if (!list.length) return
  const fs = wx.getFileSystemManager()
  list.forEach((p) => {
    try {
      fs.removeSavedFile({
        filePath: p,
        fail: () => {
          try {
            fs.unlink({ filePath: p, fail: noop })
          } catch (e) {
            /* ignore */
          }
        },
        complete: () => {}
      })
    } catch (e) {
      /* ignore */
    }
  })
}

/* ---------------- 对外 API ---------------- */

function init(opts) {
  handlers = {
    onUpdate: (opts && opts.onUpdate) || noop,
    onError: (opts && opts.onError) || noop,
    onEnd: (opts && opts.onEnd) || noop,
    onFrame: (opts && opts.onFrame) || null
  }
  getManager()
}

function start() {
  if (st.recording) return Promise.resolve()
  st = freshState()
  st.recording = true
  lastFrameAt = 0
  startTicker()
  beginSegment()
  emitUpdate()
  return Promise.resolve()
}

function stop() {
  if (!st.recording) return Promise.resolve(lastResult || buildResult())
  const s = st
  st.stopRequested = true
  const p = new Promise((resolve) => {
    pendingResolve = resolve
  })
  try {
    if (st.segStopped) finish('user')
    else getManager().stop()
  } catch (e) {
    finish('user')
  }
  // 兜底：个别机型 onStop 不回调，1.5s 后强制收尾（保留已录的段）
  setTimeout(() => {
    if (st === s && st.recording) {
      orphanUntil = Date.now() + ORPHAN_TTL_MS // 迟到的 onStop 别算进用户紧接着重开的新录音
      finish('user')
    }
  }, 1500)
  return p
}

/**
 * 作废当前录音。正在录时等原生 onStop 回来（或 CANCEL_WAIT_MS 超时）才 resolve：
 * 紧接着 start 会把这次迟到的 onStop 当成新一段的停止。
 */
function cancel() {
  const s = st
  stopTicker() // 旧会话的计时器要先清：换了状态对象之后它只会空转，永远不会被停
  st = freshState()
  pendingResolve = null
  if (s.recording && !s.segStopped) {
    return new Promise((resolve) => {
      let settled = false
      const done = (timedOut) => {
        if (settled) return
        settled = true
        // 超时放行：原生若之后才回 onStop，onStop 会把它当旧录音的迟到回调
        if (timedOut) orphanUntil = Date.now() + ORPHAN_TTL_MS
        resolve()
      }
      cancelWaiters.push(() => done(false))
      setTimeout(() => done(true), CANCEL_WAIT_MS)
      try {
        getManager().stop()
      } catch (e) {
        done(false)
      }
    })
  }
  return Promise.resolve()
}

function isRecording() {
  return !!st.recording
}

function getResult() {
  return lastResult || buildResult()
}

/**
 * 检查/申请麦克风权限：返回 Promise<'granted' | 'denied' | 'unavailable'>
 * - denied：用户拒绝过 → 页面引导去设置打开
 * - unavailable：授权本身被平台拦下（如 errno 112：后台《用户隐私保护指引》没声明麦克风），
 *   去设置里也开不了，只能提示稍后再试
 */
function checkPermission() {
  return new Promise((resolve) => {
    wx.getSetting({
      success: (res) => {
        const auth = res.authSetting || {}
        if (auth['scope.record'] === false) {
          resolve('denied')
          return
        }
        wx.authorize({
          scope: 'scope.record',
          success: () => resolve('granted'),
          fail: (e) => {
            const msg = (e && e.errMsg) || ''
            if (/not declared in the privacy agreement/.test(msg)) {
              resolve('unavailable')
              return
            }
            resolve('denied')
          }
        })
      },
      fail: () => resolve('granted')
    })
  })
}

module.exports = {
  init: init,
  start: start,
  stop: stop,
  cancel: cancel,
  isRecording: isRecording,
  getResult: getResult,
  getElapsedMs: elapsedMs,
  removeFiles: removeFiles,
  lastSegments: lastSegments,
  checkPermission: checkPermission,
  MAX_SEGMENTS: MAX_SEGMENTS,
  MAX_TOTAL_MS: MAX_TOTAL_MS,
  SEGMENT_MS: SEGMENT_MS
}
