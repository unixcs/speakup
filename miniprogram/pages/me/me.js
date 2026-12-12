/**
 * pages/me · 我的 Tab
 * 数据：GET /v1/me、GET /v1/quota、GET /v1/growth/summary（三指标）
 * 批1（PRD v2）：删「激活会员 / 输入激活码 / 我的收藏 / 历史记录 / 联系我们 / 次数规则」入口与文案；
 * 门禁态只说明「剩余 0 次」，不提供激活入口；保留免费体验剩余次数 / 意见反馈 / 账号 ID / 关于 / 隐私 / 清理缓存。
 */
const api = require('../../utils/api')
const copy = require('../../utils/copy')
const fmt = require('../../utils/format')
const config = require('../../utils/config')
const theme = require('../../utils/theme')

const REMIND_KEY = 'su_remind_on'

function realVersion() {
  // 体验版 / 正式版取真实版本号；开发工具里为空，退回 config 里的兜底值
  try {
    const v = (wx.getAccountInfoSync().miniProgram || {}).version
    return v ? 'v' + v : config.APP_VERSION
  } catch (e) {
    return config.APP_VERSION
  }
}

/** 门禁态派生（与 home/growth 同口径）：locked=门禁开+未激活+试用用尽；memberUiHidden=审核联动（任务A） */
function gateView(gate) {
  const g = gate || {}
  const enabled = !!g.gate_enabled
  const activated = !!g.activated
  const left = Math.max(0, Number(g.free_trial_left || 0))
  return {
    locked: enabled && !activated && left <= 0,
    showTrial: enabled && !activated && left > 0,
    memberUiHidden: !!g.review_mode || g.member_ui_visible === false,
    trialLeft: left, // 审查 S2：门禁卡「剩余 N 次」与额度卡同源，不再写死 0
    // audit_ui（2026-12-11 UI 美化 v4）：我的页诊断区开关。老后端无该字段 → false（干净版）
    auditUI: !!g.audit_ui
  }
}

/** 把 gate 结果并进本页 patch；查询失败不影响其它区块（locked 只在有明确结果时才显示） */
function patchGate(patch, gate) {
  if (!gate || gate.error) return
  const view = gateView(gate)
  patch.gate = view
  patch.gateTrialLeft = view.trialLeft
  patch.auditUI = view.auditUI
}

Page({
  data: {
    themeCls: '', // 主题类（竹青/墨夜/日光白）· 首帧快照，避免闪白闪黑
    loading: true,
    failed: false,
    user: null,
    nickname: '',
    avatarText: '练',
    quotaPill: '',
    quotaLabel: '免费体验剩余',
    quotaLeft: 0,
    quotaTotal: config.FREE_TOTAL,
    quotaPercent: 0,
    quotaFailed: false,
    isMember: false,
    memberUntil: '',
    memberPermanent: false, // 需求 3：永久码（member_until 哨兵 9999-12-31）显示「会员有效期永久」
    redeemOpen: false, // 需求 2：激活弹窗（替代独立 member 页）
    code: '',
    redeeming: false,
    redeemErr: '',
    totalRounds: 0,
    totalDays: 0,
    avgScore: '—',
    remindOn: false,
    remindTime: '20:00',
    remindReady: !!config.REMIND_READY,
    remindTip: copy.REMIND_TIP,
    accountId: '',
    version: realVersion(),
    appName: config.APP_NAME,
    // 批次E：门禁态（locked 时给激活引导轻卡；me 页接口无 403 风险，仅提示用）
    gate: null,
    // audit_ui（2026-12-11）：我的页诊断区（账号 ID / 关于 / 清理缓存）显示开关
    auditUI: false,
    // 外观（2026-12-11 v4 · P3）：三主题切换器
    themes: theme.THEMES,
    themeKey: theme.current()
  },

  onShow() {
    theme.apply(this) // 主题同步：切换主题后回页即时生效
    this.setData({ remindOn: !!wx.getStorageSync(REMIND_KEY) })
    this.load()
    // 需求 2：record 升级引导 / growth / home 会员卡跳过来时自动弹出激活窗
    //（me 是 tab 页，switchTab 不能带参，走 globalData 标记）
    const app = getApp()
    if (app && app.globalData && app.globalData.pendingRedeem) {
      app.globalData.pendingRedeem = false
      this.openRedeem()
    }
  },

  onPullDownRefresh() {
    this.load(true)
  },

  load(fromPull, fresh) {
    const that = this
    const force = !!(fromPull || fresh)
    // 首次显示加载态；之后回到本页静默刷新
    if (!force && !this.data.user) this.setData({ loading: true })
    const seq = (this._seq = (this._seq || 0) + 1)
    const opt = { fresh: force }
    api
      // 先确保有登录态再发请求：冷启动无 token 时省掉一轮「401 → 重登 → 重放」
      .ensureLogin()
      .catch(() => {})
      .then(() =>
        Promise.all([
          api.me(opt).catch(() => null),
          api.quota(opt).catch(() => null),
          api.growthSummary(fmt.monthStr(), opt).catch(() => null),
          api.gate(opt).catch(() => null)
        ])
      )
      .then((res) => {
        if (seq !== that._seq) {
          if (fromPull) wx.stopPullDownRefresh() // 被后到的 onShow 加载取代：下拉动画也要收起
          return
        }
        if (fromPull) wx.stopPullDownRefresh()
      const user = res[0]
      const quota = res[1]
      const growth = res[2]
      const patch = { loading: false }
      patchGate(patch, res[3])
      if (user && !user.error) {
        patch.failed = false
        patch.user = user
        patch.nickname = user.nickname || ''
        patch.avatarText = (user.nickname || '练').slice(0, 1)
        // 账号 ID 用 <text user-select> 长按可选，不走剪贴板接口（隐私指引里没有声明剪贴板）
        patch.accountId = user.id ? String(user.id) : ''
      } else {
        // 账号信息都拿不到（断网 / 登录失败）：整页按失败处理，别停在「正在加载…」
        patch.failed = true
        patch.user = null
      }
      if (!quota || quota.error) {
        // 次数没拿到：别停在「0 / 1 次」上误导用户
        patch.quotaFailed = true
        patch.quotaPill = '次数加载失败，点击重试'
      }
      if (quota && !quota.error) {
        patch.quotaFailed = false
        const isMember = !!quota.is_member
        // bonus = 后台赠送次数（2026-12-10）：永久不过期，叠加进余量展示
        const bonus = Math.max(0, Number(quota.bonus_remaining || 0))
        const baseTotal = isMember ? config.MEMBER_DAILY : config.FREE_TOTAL
        const baseLeft = isMember ? Number(quota.member_today_left || 0) : Number(quota.free_remaining || 0)
        const total = baseTotal + bonus
        const left = baseLeft + bonus
        patch.isMember = isMember
        // 需求 3：永久码哨兵 9999-12-31（服务端 redeem days=0 写入）
        patch.memberPermanent = isMember && String(quota.member_until || '') >= '9999'
        patch.memberUntil = patch.memberPermanent ? '' : fmt.fmtDateCn(quota.member_until)
        patch.quotaLeft = left
        patch.quotaTotal = total
        patch.quotaPercent = total ? Math.round((left / total) * 100) : 0
        // 审核联动（任务A）：隐藏会员入口时头像下方 pill 用中性口径，不露会员/免费身份
        const uiHidden = !!(patch.gate && patch.gate.memberUiHidden)
        patch.quotaLabel = isMember ? '今日会员剩余' : '免费体验剩余'
        patch.quotaPill = uiHidden
          ? '剩余 ' + left + '/' + total + ' 次'
          : isMember
          ? '会员 · 今日剩余 ' + baseLeft + ' 次' + (bonus ? '，另赠 ' + bonus + ' 次' : '')
          : '免费用户 · 剩余 ' + left + '/' + total + ' 次'
      }
      // err 形状（{code,message,status:0}）没有 error 字段，status===0 才是断网/请求失败
      if (growth && !growth.error && growth.status !== 0) {
        patch.totalRounds = Number(growth.total_rounds || 0)
        // 累计打卡天数；旧版服务端没有 checkin_days 时退回连续天数
        patch.totalDays = Number(growth.checkin_days != null ? growth.checkin_days : growth.streak || 0)
        patch.avgScore = fmt.scoreText(growth.avg_score)
      }
      that.setData(patch)
    })
  },
  onRetry() {
    this.setData({ failed: false })
    if (!this.data.user) this.setData({ loading: true })
    this.load(false, true)
  },

  /* ---------- 昵称 ---------- */

  editNickname() {
    if (!this.data.user) {
      this.onRetry()
      return
    }
    const that = this
    wx.showModal({
      title: '修改昵称',
      editable: true,
      placeholderText: '输入昵称（最多 12 个字）',
      content: this.data.nickname,
      success: (res) => {
        if (!res.confirm) return
        const name = String(res.content || '').trim().slice(0, 12)
        if (!name) {
          wx.showToast({ title: '昵称不能为空', icon: 'none' })
          return
        }
        api
          .updateMe(name)
          .then(() => {
            that.setData({
              nickname: name,
              avatarText: name.slice(0, 1)
            })
            wx.showToast({ title: '已保存', icon: 'success' })
          })
          .catch(() => {})
      }
    })
  },

  /* ---------- 外观（主题切换，2026-12-11 v4 · P3） ---------- */

  // 切主题：落 storage + 立刻刷当前页与原生部件（导航栏/tabBar/图标）
  pickTheme(e) {
    const key = (e.currentTarget && e.currentTarget.dataset.key) || ''
    if (!key || key === this.data.themeKey) return
    theme.set(key)
    this.setData({ themeKey: key })
    theme.apply(this)
    wx.showToast({ title: '已切换到「' + theme.currentTheme().name + '」', icon: 'none' })
  },

  /* ---------- 帮助与设置 ---------- */

  /* ---------- 训练提醒（一次性订阅消息） ---------- */

  onRemindChange(e) {
    const on = !!e.detail.value
    if (!on) {
      wx.setStorageSync(REMIND_KEY, false)
      this.setData({ remindOn: false })
      return
    }
    const tmpl = config.SUBSCRIBE_TMPL_ID
    if (!tmpl || tmpl.indexOf('REPLACE') === 0) {
      // 模板 id 还没配：别去调接口（会把开发者文案甩给用户，还可能把占位 id 写进库）
      this.setData({ remindOn: false })
      wx.showToast({ title: '提醒功能即将上线', icon: 'none' })
      return
    }
    const that = this
    wx.requestSubscribeMessage({
      tmplIds: [tmpl],
      success: (res) => {
        const accepted = res[tmpl] === 'accept'
        api.subscription(tmpl, accepted).catch(() => {})
        wx.setStorageSync(REMIND_KEY, accepted)
        that.setData({ remindOn: accepted })
        wx.showToast({
          title: accepted ? '已开启，练完会再问你一次' : '未授权，随时可以再开',
          icon: 'none'
        })
      },
      fail: () => {
        wx.setStorageSync(REMIND_KEY, false)
        that.setData({ remindOn: false })
        wx.showToast({ title: '订阅未完成，请稍后再试', icon: 'none' })
      }
    })
  },

  changeRemindTime() {
    wx.showToast({ title: '提醒时间本版固定 20:00', icon: 'none' })
  },

  /* ---------- 帮助与设置 ---------- */

  /* ---------- 激活与兑换弹窗（需求 1/2：入口卡 + 居中精简弹窗，替代独立 member 页） ---------- */

  openRedeem() {
    this.setData({ redeemOpen: true, code: '', redeemErr: '' })
  },

  closeRedeem() {
    // 需求 2：关闭弹窗返回原「我的」页面状态，不强制刷新
    this.setData({ redeemOpen: false, code: '', redeemErr: '' })
  },

  /** wxml catchtap 占位：阻止冒泡关闭弹窗 */
  noop() {},

  onCodeInput(e) {
    this.setData({ code: e.detail.value, redeemErr: '' })
  },

  /** 激活码兑换（需求 2 交互：失败留弹窗显示错误可改后重试；成功关弹窗刷新会员信息） */
  redeem() {
    const code = String(this.data.code || '').trim()
    if (!code) {
      this.setData({ redeemErr: '请输入激活码' })
      return
    }
    if (this.data.redeeming) return
    const that = this
    this.setData({ redeeming: true, redeemErr: '' })
    api
      .ensureLogin()
      .catch(() => {})
      .then(() => api.redeem(code))
      .then((res) => {
        const permanent = !!(res && res.permanent) || String((res && res.member_until) || '') >= '9999'
        wx.showToast({
          title: permanent ? '已开通永久会员' : '激活成功',
          icon: 'success'
        })
        that.setData({ redeemOpen: false, code: '', redeemErr: '' })
        // 需求 3：激活成功关闭弹窗时立即更新会员信息（额度/有效期/门禁）
        that.load(true)
      })
      .catch((err) => {
        // 失败留在弹窗内显示错误，允许修改后重试（需求 2）
        that.setData({
          redeeming: false,
          redeemErr: (err && err.message) || (err && err.code === 'code_used' ? '激活码已被使用' : '激活失败，请检查激活码')
        })
      })
  },

  showPrivacy() {
    wx.showModal({
      title: '隐私说明',
      content:
        '我们收集：微信登录标识、你自己填写的昵称、你的录音文件、语音转写文本、点评结果与打卡记录。\n录音和文字会交由第三方语音识别与 AI 服务处理，仅用于生成点评，结果保存在你的账号下；我们不向他人出售你的数据。\n我们不收集：通讯录、位置、相册、剪贴板。',
      showCancel: false,
      confirmText: '知道了'
    })
  },

  showAbout() {
    wx.showModal({
      title: '关于' + config.APP_NAME,
      content:
        config.ABOUT_TEXT +
        (config.MODEL_FILING_NO ? '\n所用模型：' + config.MODEL_NAME + '\n算法备案号：' + config.MODEL_FILING_NO : '') +
        '\n版本 ' + this.data.version,
      showCancel: false,
      confirmText: '知道了'
    })
  },

  clearCache() {
    const that = this
    wx.showModal({
      title: '清理本地缓存',
      content: '会删除本机保存的录音临时文件，不影响云端记录与会员权益。',
      success: (res) => {
        if (!res.confirm) return
        const fs = wx.getFileSystemManager()
        fs.getSavedFileList({
          success: (list) => {
            const files = list.fileList || []
            let pending = files.length
            if (!pending) {
              wx.showToast({ title: '没有可清理的文件', icon: 'none' })
              return
            }
            files.forEach((f) => {
              fs.removeSavedFile({
                filePath: f.filePath,
                complete: () => {
                  pending -= 1
                  if (pending === 0) {
                    wx.showToast({ title: '已清理 ' + files.length + ' 个文件', icon: 'none' })
                    that.load()
                  }
                }
              })
            })
          },
          fail: () => wx.showToast({ title: '清理失败', icon: 'none' })
        })
      }
    })
  },

  onShareAppMessage() {
    return { title: '每天开口一分钟，越说越清楚｜九言表达训练', path: '/pages/home/home' }
  }
})
