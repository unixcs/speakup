/**
 * utils/audio.js · 本地录音试听播放器
 * 试听永远播本地文件（不依赖服务端音频），多段按顺序连播。
 */
let ctx = null
let files = []
let index = 0
let playing = false
let cb = {}
// play / stop / destroy 各自递增序号：上一次播放迟到的 onEnded / onStop / onError 直接忽略，
// 否则「停止后立刻再播」会被迟到的 onStop 把界面打回未播放态
let seq = 0
let playSeq = 0

function ensureCtx() {
  if (ctx) return ctx
  ctx = wx.createInnerAudioContext()
  // iOS 静音键：试听不跟随系统静音
  ctx.obeyMuteSwitch = false
  try {
    wx.setInnerAudioOption({ obeyMuteSwitch: false, mixWithOther: true })
  } catch (e) {
    /* 低版本忽略 */
  }
  ctx.onEnded(() => {
    if (playSeq !== seq) return
    index += 1
    if (index < files.length) {
      ctx.src = files[index]
      ctx.play()
      return
    }
    playing = false
    if (cb.onEnded) cb.onEnded()
  })
  ctx.onError((err) => {
    if (playSeq !== seq) return
    playing = false
    if (cb.onError) cb.onError(err)
  })
  ctx.onStop(() => {
    if (playSeq !== seq) return
    playing = false
    if (cb.onStop) cb.onStop()
  })
  return ctx
}

/**
 * @param {string[]} list 本地文件路径
 * @param {{onStart?:Function,onEnded?:Function,onError?:Function,onStop?:Function}} callbacks
 */
function play(list, callbacks) {
  const paths = (list || []).filter((p) => !!p)
  if (!paths.length) {
    if (callbacks && callbacks.onError) callbacks.onError({ errMsg: 'no audio' })
    return
  }
  const c = ensureCtx()
  files = paths
  index = 0
  cb = callbacks || {}
  playing = true
  playSeq = ++seq
  c.src = files[0]
  c.play()
  if (cb.onStart) cb.onStart()
}

function stop() {
  seq += 1 // 让在途的这次播放所有回调作废
  if (ctx) {
    try {
      ctx.stop()
    } catch (e) {
      /* ignore */
    }
  }
  playing = false
}

function isPlaying() {
  return playing
}

function destroy() {
  seq += 1
  if (ctx) {
    try {
      ctx.destroy()
    } catch (e) {
      /* ignore */
    }
    ctx = null
  }
  playing = false
}

module.exports = { play, stop, isPlaying, destroy }
