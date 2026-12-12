/**
 * pages/report-load · 点评加载页（四步动画 + 轮询）
 *
 * 轮询：GET /v1/practice/rounds/:id，间隔 2s，最长等 90s；超时提示「稍后查看」而不是一直转圈。
 * 状态机：reviewing → reviewed（跳报告页）/ failed（可重试，失败次数已归还）。
 * 「继续等待」「重新点评」必须重新放行轮询（stopAll 复位），否则界面转圈但再无请求。
 */
const api = require('../../utils/api')
const session = require('../../utils/session')
const copy = require('../../utils/copy')
const nav = require('../../utils/nav')
const theme = require('../../utils/theme')

const POLL_MS = 2000
const TIMEOUT_MS = 90000
const STEP_TITLES = ['整理录音', '语音转写', 'AI 分析表达', '生成改进建议']
// 这些失败原因重试必然再败：换环境重录才有意义
const NO_RETRY_CODES = ['asr_empty_text', 'asr_bad_audio', 'asr_disabled', 'llm_not_configured']

function redoUrlOf(round) {
  const refId = Number((round && round.ref_id) || 0)
  if (!refId) return ''
  return '/pages/record/record?module=' + ((round && round.module) || 'topic') + '&ref_id=' + refId
}

Page({
  data: {
    themeCls: '', // 主题类（竹青/墨夜/日光白）· 首帧快照，避免闪白闪黑
    moduleLabel: '',
    roundNo: 1,
    steps: STEP_TITLES,
    activeStep: 0,
    state: 'loading', // loading | timeout | failed
    failedMessage: '',
    failedNote: '',
    retryable: false,
    refunded: false,
    canRedo: false,
    redoUrl: '',
    needCode: false // 次数不足：给「输入激活码」这个下一步，别只丢一句说明
  },

  onLoad(options) {
    const roundId = Number((options && options.round_id) || 0)
    this.roundId = roundId
    this.stopAll = false
    this._visible = true
    this._pendingRedirect = ''
    this.startAt = Date.now()

    // 标题里的模块/轮次：内存里有同一轮就用，否则等轮询回来再补
    const cached = session.getRound()
    if (cached && Number(cached.id) === roundId) this.applyLabels(cached)

    if (!roundId) {
      this.fail('没有拿到练习轮次，请重新练一次', '', false)
      return
    }
    // 记一笔「进行中的点评」：等不及离开后，再练新题撞上 round_in_progress 时有路可回
    session.setPendingRound(roundId)
    this.advanceSteps()
    this.poll()
  },

  onShow() {
    theme.apply(this) // 主题同步：切换主题后回页即时生效
    this._visible = true
    // 后台里点评完成时 redirectTo 可能失败：回前台后补跳
    if (this._pendingRedirect) this.go(this._pendingRedirect)
  },

  onHide() {
    this._visible = false
  },

  onUnload() {
    this.stopAll = true
    this.clearTimers()
  },

  clearTimers() {
    if (this.pollTimer) {
      clearTimeout(this.pollTimer)
      this.pollTimer = null
    }
    if (this.stepTimer) {
      clearInterval(this.stepTimer)
      this.stepTimer = null
    }
  },

  applyLabels(round) {
    const meta = copy.MODULE_META[round.module] || copy.MODULE_META.topic
    // 今日推荐轮次：中转页与前后页同口径显示「今日推荐」（审查 B2）
    const label = round.source === 'daily' ? '今日推荐' : meta.label
    this.setData({ moduleLabel: label, roundNo: round.round_no || 1 })
  },

  /** 页面内跳转：失败则记下，onShow 时补一次；前台里 redirectTo 都失败就退 reLaunch */
  go(url) {
    const that = this
    this._pendingRedirect = url
    wx.redirectTo({
      url: url,
      success: () => {
        that._pendingRedirect = ''
      },
      fail: () => {
        if (that._visible) {
          wx.reLaunch({
            url: url,
            complete: () => {
              that._pendingRedirect = ''
            }
          })
        }
      }
    })
  },

  fail(message, note, retryable) {
    this.clearTimers()
    this.setData({
      state: 'failed',
      failedMessage: message,
      failedNote: note || '',
      retryable: !!retryable,
      canRedo: false,
      redoUrl: '',
      needCode: false
    })
  },

  /** 四步文案逐个点亮：2.4s 一步，走到最后一步保持（不假装完成） */
  advanceSteps() {
    if (this.stepTimer) clearInterval(this.stepTimer)
    let index = this.data.activeStep
    this.stepTimer = setInterval(() => {
      if (index >= STEP_TITLES.length - 1) {
        clearInterval(this.stepTimer)
        this.stepTimer = null
        return
      }
      index = Math.min(index + 1, STEP_TITLES.length - 1)
      this.setData({ activeStep: index })
    }, 2400)
  },

  /** 超时就停；否则隔 ms 再轮询一次 */
  schedule(ms) {
    if (Date.now() - this.startAt > TIMEOUT_MS) {
      this.clearTimers()
      this.setData({ state: 'timeout' })
      return
    }
    this.pollTimer = setTimeout(() => this.poll(), ms)
  },

  poll() {
    if (this.stopAll) return
    const that = this
    api
      .getRound(this.roundId)
      .then((res) => {
        if (that.stopAll) return
        const round = (res && res.round) || {}
        const status = round.status
        if (!that._labeled) {
          that._labeled = true
          that.applyLabels(round)
        }
        if (status === 'reviewed') {
          session.clearPendingRound(that.roundId)
          that.clearTimers()
          that.go('/pages/report/report?round_id=' + that.roundId)
          return
        }
        if (status === 'failed' || status === 'void') {
          session.clearPendingRound(that.roundId)
          that.showFailed(round, res)
          return
        }
        // reviewing / recorded：继续等
        that.schedule(POLL_MS)
      })
      .catch((err) => {
        if (that.stopAll) return
        // 4xx（除 401 重登 / 408 / 429）不是瞬时错误：轮次不存在或无权查看，继续轮询只是干等
        const s = (err && err.status) || 0
        if (s >= 400 && s < 500 && s !== 401 && s !== 408 && s !== 429) {
          session.clearPendingRound(that.roundId)
          that.fail(s === 404 ? '没有找到这轮练习' : '暂时无法查看这轮点评', '它可能已被清理，或者不属于当前账号。', false)
          return
        }
        // 网络抖动不打断：继续轮询，直到超时
        that.schedule(POLL_MS * 1.5)
      })
  },

  showFailed(round, res) {
    const redoUrl = redoUrlOf(round)
    if (round.status === 'void') {
      this.setData({
        state: 'failed',
        failedMessage: '这一轮已作废',
        failedNote: '可能是离开时被自动作废了，重新练一次就好。',
        retryable: false,
        refunded: false,
        canRedo: !!redoUrl,
        redoUrl: redoUrl,
        needCode: false
      })
      return
    }
    const code = String(round.error_code || '')
    const hopeless = NO_RETRY_CODES.indexOf(code) >= 0
    const refunded = !!(res && res.refunded)
    // 标题如实反映次数状态：没拿到 refunded 就别写「已归还」
    const title = refunded ? 'AI 点评失败，次数已归还' : 'AI 点评失败'
    if (hopeless) {
      // 「换个安静环境重录」只对语音识别类失败成立；AI 服务本身不可用时重录也没用
      const isAsr = code.indexOf('asr_') === 0
      this.setData({
        state: 'failed',
        failedMessage: isAsr ? '没有识别到有效的语音' : 'AI 点评服务暂时不可用',
        failedNote: isAsr
          ? (refunded ? '重试也会失败，次数已归还。' : '重试也会失败。') +
            '请换个安静些的环境、离麦克风近一点重录一次。'
          : '重试也会失败，请稍后再来练一次。',
        retryable: false,
        refunded: refunded,
        canRedo: !!redoUrl,
        redoUrl: redoUrl,
        needCode: false
      })
      return
    }
    this.setData({
      state: 'failed',
      failedMessage: title,
      failedNote: '通常是网络或服务的临时波动，可以直接重试。',
      retryable: !!(res && res.retryable),
      refunded: refunded,
      canRedo: !!redoUrl,
      redoUrl: redoUrl,
      needCode: false
    })
  },

  /** 失败后重试：再 POST 一次 review（服务端 attempt_count<3 才允许） */
  retryReview() {
    const that = this
    if (this._retrying) return
    this._retrying = true
    wx.showLoading({ title: '重新点评', mask: true })
    api
      .reviewRound(this.roundId)
      .then(() => {
        wx.hideLoading()
        that._retrying = false
        that.startAt = Date.now()
        that.setData({ state: 'loading', failedMessage: '', failedNote: '', retryable: false, activeStep: 2, needCode: false })
        // 失败态清过「进行中的点评」指针：重新点评成功后补回去，期间离开再练新题才有路可回
        session.setPendingRound(that.roundId)
        that.resume()
      })
      .catch((err) => {
        wx.hideLoading()
        that._retrying = false
        const code = (err && err.code) || ''
        if (code === 'retry_limit' || code === 'not_reviewable' || code === 'quota_exhausted') {
          that.setData({
            retryable: false,
            failedMessage: code === 'quota_exhausted' ? 'AI 点评次数已用完' : '这一轮不能再重新点评',
            failedNote: code === 'quota_exhausted'
              ? '免费次数已用完。输入激活码后，每天可提交 10 次 AI 点评。'
              : '可以换个环境重新录一轮。',
            needCode: code === 'quota_exhausted'
          })
          return
        }
        wx.showToast({ title: (err && err.message) || '重试失败', icon: 'none' })
      })
  },

  /** 重新放行轮询（超时 / 失败之后点「继续等待」「重新点评」） */
  resume() {
    this.stopAll = false
    this.clearTimers()
    this.advanceSteps()
    this.poll()
  },

  /** 超时后继续等 */
  keepWaiting() {
    this.startAt = Date.now()
    this.setData({ state: 'loading' })
    this.resume()
  },

  /** 放弃这一轮，回到录音页重来 */
  redo() {
    if (this.data.redoUrl) nav.redirect(this.data.redoUrl)
  },

  goHome() {
    this.stopAll = true
    this.clearTimers()
    wx.switchTab({ url: '/pages/home/home' })
  },

  goGrowth() {
    this.stopAll = true
    this.clearTimers()
    wx.switchTab({ url: '/pages/growth/growth' })
  },

  goRedeem() {
    nav.push('/pages/member/member')
  }
})
