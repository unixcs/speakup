/**
 * pages/me · 我的 Tab
 * 数据：GET /v1/me、GET /v1/quota、GET /v1/growth/summary（三指标）
 * 批1（PRD v2）：删「激活会员 / 输入激活码 / 我的收藏 / 历史记录 / 联系我们 / 次数规则」入口与文案；
 * 批1 v2（2026-12-16 龙哥拍板）：页面级门禁退役（gate-soft 卡删），拦截统一收敛到首页动作门（弹码卡）；
 * 本页只保留审核联动（memberUiHidden 控 act-card / member-badge）与诊断区开关（auditUI）。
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

/** 审核联动派生（批1 v2）：memberUiHidden 控会员入口显隐；auditUI 控诊断区。页面级门禁已退役 */
function gateView(gate) {
  const g = gate || {}
  return {
    memberUiHidden: !!g.review_mode || g.member_ui_visible === false,
    // audit_ui（2026-12-11 UI 美化 v4）：我的页诊断区开关。老后端无该字段 → false（干净版）
    auditUI: !!g.audit_ui
  }
}

/** 审查 F-12：makeError 返回 {code,message,status}（无 error 字段），status 是数字即失败 */
function isErr(x) {
  return !x || !!x.error || typeof x.status === 'number'
}

/** 把 gate 结果并进本页 patch；查询失败不影响其它区块 */
function patchGate(patch, gate) {
  if (!gate || gate.error) return
  const view = gateView(gate)
  patch.gate = view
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
    // 关于九言弹窗（2026-12-16）：卡片退役收进页脚小字，点链接/版本行弹主题化弹窗
    aboutOpen: false,
    aboutTitle: '',
    aboutBody: '',
    aboutExtra: '',
    // 改名底部弹层（需求1 01，2026-12-18）：输入 + 随机重摇；重名允许（主人拍板）
    renameOpen: false,
    renameValue: '',
    renameBusy: false,
    renameShuffling: false, // v0.2.62：重摇在飞标志，防连点刷请求（bug2）
    renameErr: '',
    totalRounds: 0,
    totalDays: 0,
    avgScore: '—',
    remindOn: false,
    remindTime: '20:00',
    remindReady: !!config.REMIND_READY,
    remindTip: copy.REMIND_TIP,
    accountId: '',
    version: realVersion(),
    // 批1 v2：审核联动派生（memberUiHidden 控 act-card/member-badge；页面级门禁已退役，拦截收敛到首页动作门）
    gate: null,
    // audit_ui（2026-12-11）：我的页诊断区（账号 ID / 关于 / 清理缓存）显示开关
    auditUI: false,
    // 外观（2026-12-11 v4 · P3）：三主题切换器
    themes: theme.THEMES,
    themeKey: theme.current()
  },

  onShow() {
    theme.apply(this) // 主题同步：切换主题后回页即时生效
    // 需求 03：custom tabBar 路由/主题同步（组件自渲染，原生 setTabBarItem 已停用）
    if (typeof this.getTabBar === 'function' && this.getTabBar()) {
      this.getTabBar().sync(theme.current())
    }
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
          api.gate(opt).catch(() => null),
          // 界面文案 override（含「关于九言」弹窗文案）：home 冷启动已拉过，60s 缓存去重，失败静默回落默认
          api.getAppConfig().catch(() => null)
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
      const appCfg = res[4]
      if (appCfg && appCfg.ui_copy) copy.applyUICopy(appCfg.ui_copy)
      if (!isErr(user)) {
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
      if (isErr(quota)) {
        // 次数没拿到：别停在「0 / 1 次」上误导用户
        patch.quotaFailed = true
        patch.quotaPill = '次数加载失败，点击重试'
      } else {
        patch.quotaFailed = false
        const isMember = !!quota.is_member
        // bonus = 后台赠送次数（2026-12-10）：永久不过期，叠加进余量展示
        const bonus = Math.max(0, Number(quota.bonus_remaining || 0))
        const rawMemberLeft = Number(quota.member_today_left)
        // 会员有效期内不限次（2026-12-16）：服务端用 -1 哨兵表示 unlimited
        const memberUnlimited = isMember && rawMemberLeft < 0
        const baseTotal = isMember ? config.MEMBER_DAILY : config.FREE_TOTAL
        const baseLeft = isMember ? (memberUnlimited ? 0 : Math.max(0, rawMemberLeft)) : Number(quota.free_remaining || 0)
        const total = baseTotal + bonus
        const left = baseLeft + bonus
        patch.isMember = isMember
        // 需求 3：永久码哨兵 9999-12-31（服务端 redeem days=0 写入）
        patch.memberPermanent = isMember && String(quota.member_until || '') >= '9999'
        patch.memberUntil = patch.memberPermanent ? '' : fmt.fmtDateCn(quota.member_until)
        patch.memberUnlimited = memberUnlimited
        patch.quotaLeft = left
        patch.quotaTotal = total
        patch.quotaPercent = memberUnlimited ? 100 : (total ? Math.round((left / total) * 100) : 0)
        // 审核联动（任务A）：隐藏会员入口时头像下方 pill 用中性口径，不露会员/免费身份
        const uiHidden = !!(patch.gate && patch.gate.memberUiHidden)
        // 2026-12-16 五章 D1：免费额度清零——未激活不显示任何额度 pill（「未激活会员」口径退役）
        patch.quotaLabel = isMember ? '会员权益' : '免费体验剩余'
        patch.quotaPill = uiHidden
          ? (memberUnlimited ? '会员 · 不限次' : '剩余 ' + left + '/' + total + ' 次')
          : isMember
          ? (memberUnlimited
              ? '会员 · 有效期内不限次' + (bonus ? '，另赠 ' + bonus + ' 次' : '')
              : '会员 · 今日剩余 ' + baseLeft + ' 次' + (bonus ? '，另赠 ' + bonus + ' 次' : ''))
          : ''
      }
      // 审查 F-12：err 形状 {code,message,status} 没有 error 字段，status 数字即失败
      if (!isErr(growth)) {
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
  /** 次数加载失败时点击 pill 重试（审查 F-29） */
  onTapQuota() {
    if (!this.data.quotaFailed) return
    this.load(false, true)
  },

  /* ---------- 昵称（需求1 01，2026-12-18） ---------- */

  // 打开改名底部弹层：种子值 = 当前昵称；空昵称（极端情况）先摇一个
  editNickname() {
    if (!this.data.user) {
      this.onRetry()
      return
    }
    const seed = this.data.nickname
    // v0.2.62 bug2：打开先复位上一轮的错误提示，避免旧文案残留误导
    this.setData({ renameOpen: true, renameValue: seed || '', renameErr: '' })
    this.setTabBarHidden(true) // 底部弹层期间隐藏自定义 tabBar（框架层 tabBar 渲染在页面之上，会截断保存按钮）
    if (!seed) {
      this.renameShuffle()
    }
  },

  // v0.2.62：底部弹层期间隐藏/恢复自定义 tabBar。getTabBar 仅 tabBar 页可用，非 tab 页静默跳过
  setTabBarHidden(hidden) {
    const tb = typeof this.getTabBar === 'function' ? this.getTabBar() : null
    if (tb && tb.setData) tb.setData({ hidden: !!hidden })
  },

  onRenameInput(e) {
    this.setData({ renameValue: String(e.detail.value || '').slice(0, 12) })
  },

  // 随机重摇：服务端词池（积极形容词+动物，如「聪明的白鹭」），与注册分配同源。
  // v0.2.62 bug2 三重修复：①重摇中禁重入，防连点刷请求；②429 限流给诚实文案（旧「网络开小差了」
  // 把限流伪装成网络故障，用户以为点坏了）；③错误提示改卡片内行内条，3s 自动消失
  renameShuffle() {
    if (this.data.renameShuffling) return
    this.setData({ renameShuffling: true, renameErr: '' })
    api
      .randomNickname()
      .then((res) => {
        if (res && res.nickname) this.setData({ renameValue: res.nickname })
      })
      .catch((err) => {
        // 429=限流（令牌桶 30/min，补 1 枚约 2s），其余按网络故障；文案必须与原因一致
        this.setData({ renameErr: err && err.status === 429 ? '换得太快啦，歇几秒再点' : '网络开小差了，请稍后再试' })
        clearTimeout(this._renameErrTimer)
        this._renameErrTimer = setTimeout(() => {
          this.setData({ renameErr: '' })
          this._renameErrTimer = null
        }, 3000)
      })
      .then(() => {
        this.setData({ renameShuffling: false })
      })
  },

  // 保存改名：允许与在用用户名重复（微信同款，主人拍板）；本地即时回显
  renameSave() {
    const name = String(this.data.renameValue || '').trim()
    if (!name) {
      wx.showToast({ title: '昵称不能为空', icon: 'none' })
      return
    }
    if (this.data.renameBusy) return
    this.setData({ renameBusy: true })
    api
      .updateMe(name)
      .then(() => {
        this.setData({
          renameOpen: false,
          nickname: name,
          avatarText: name.slice(0, 1)
        })
        this.setTabBarHidden(false) // 与 closeRename 对齐：所有关闭路径都要恢复 tabBar
        wx.showToast({ title: '已保存', icon: 'success' })
      })
      .catch((err) => {
        wx.showToast({ title: (err && err.message) || '保存失败，请稍后再试', icon: 'none' })
      })
      .then(() => {
        // 兑底：无论成败都解锁（旧实现在 then/catch 各设一次，漏一条路径就永久卡死）
        if (this.data.renameBusy) this.setData({ renameBusy: false })
      })
  },

  closeRename() {
    if (this.data.renameBusy || this.data.renameShuffling) return
    this.setData({ renameOpen: false })
    this.setTabBarHidden(false)
  },

  /* ---------- 意见反馈（需求三，2026-12-18） ---------- */

  // 页脚「意见反馈」→ 自建反馈页（1:1 复刻官方 UI，提交落商家后台）。
  // v0.2.55 起「关于九言点不动」的根因就是官方 feedback 透明按钮盖住右侧四字，
  // 本入口切换后该按钮整体退役。
  goFeedback() {
    wx.navigateTo({ url: '/pages/feedback/feedback' })
  },

  /* ---------- 外观（主题切换，2026-12-11 v4 · P3） ---------- */

  // 切主题：落 storage + 立刻刷当前页与原生部件（导航栏/tabBar/图标）
  pickTheme(e) {
    const key = (e.currentTarget && e.currentTarget.dataset.key) || ''
    if (!key || key === this.data.themeKey) return
    theme.set(key)
    this.setData({ themeKey: key })
    theme.apply(this)
    // 需求 03：切主题当页不重播 onShow，直接让 custom tabBar 换配色/图标
    if (typeof this.getTabBar === 'function' && this.getTabBar()) {
      this.getTabBar().sync(theme.current())
    }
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
    this.setData({ redeemOpen: true, code: '', redeemErr: '', redeeming: false })
  },

  closeRedeem() {
    // 需求 2：关闭弹窗返回原「我的」页面状态，不强制刷新
    this.setData({ redeemOpen: false, code: '', redeemErr: '', redeeming: false })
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
        that.setData({ redeemOpen: false, code: '', redeemErr: '', redeeming: false })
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

  // 批B：协议入口进 agreement 页（tab=privacy 隐私+用户 / tab=voice 声纹授权），内容后台可编辑
  goAgreement(e) {
    const tab = (e && e.currentTarget && e.currentTarget.dataset && e.currentTarget.dataset.tab) || 'privacy'
    wx.navigateTo({ url: '/pages/agreement/agreement?tab=' + tab })
  },

  // 关于九言弹窗（2026-12-16 卡片退役收进页脚小字）：主题化居中弹窗，每次打开现读
  // copy.ABOUT_COPY（后台「界面文案·关于九言」override 已随 getAppConfig 灌入）；
  // 备案信息与版本号由客户端追加，不随后台文字丢失。
  showAbout() {
    const filing = config.MODEL_FILING_NO
      ? '所用模型：' + config.MODEL_NAME + '\n算法备案号：' + config.MODEL_FILING_NO
      : ''
    this.setData({
      aboutOpen: true,
      aboutTitle: copy.ABOUT_COPY.title,
      aboutBody: copy.ABOUT_COPY.body,
      aboutExtra: filing
    })
  },

  closeAbout() {
    this.setData({ aboutOpen: false })
  },

  clearCache() {
    const that = this
    wx.showModal({
      title: '清理本地缓存',
      content: '会删除本机保存的录音临时文件，不影响云端记录与会员权益。',
      success: (res) => {
        if (!res.confirm) return
        const fs = wx.getFileSystemManager()
        // 两路都清（对抗审查 P1-7）：saveFile 产物走 getSavedFileList/removeSavedFile；
        // recorder wav（USER_DATA_PATH 的 rec_*.wav）不在 savedFileList 里，
        // 漏了这路 10MB 配额会被弃录残留耗尽（写盘 fail → 段回退裸流上传必炸）
        let cleaned = 0
        let remaining = 0 // 未完成的文件删除数
        let openBranches = 2 // 未收口的列表分支（readdir / getSavedFileList）
        const maybeFinish = () => {
          if (openBranches === 0 && remaining === 0) {
            wx.showToast({ title: cleaned ? '已清理 ' + cleaned + ' 个文件' : '没有可清理的文件', icon: 'none' })
            that.load()
          }
        }
        const branchDone = () => {
          openBranches -= 1
          maybeFinish()
        }
        fs.readdir({
          dirPath: wx.env.USER_DATA_PATH,
          success: (r) => {
            const wavs = (r.files || []).filter((n) => /^rec_.*\.wav$/.test(n))
            cleaned += wavs.length
            wavs.forEach((n) => {
              remaining += 1
              fs.unlink({
                filePath: wx.env.USER_DATA_PATH + '/' + n,
                complete: () => {
                  remaining -= 1
                  maybeFinish()
                }
              })
            })
            branchDone()
          },
          fail: branchDone
        })
        fs.getSavedFileList({
          success: (list) => {
            const files = list.fileList || []
            cleaned += files.length
            files.forEach((f) => {
              remaining += 1
              fs.removeSavedFile({
                filePath: f.filePath,
                complete: () => {
                  remaining -= 1
                  maybeFinish()
                }
              })
            })
            branchDone()
          },
          fail: branchDone
        })
      }
    })
  },

  onShareAppMessage() {
    return { title: '每天开口一分钟，越说越清楚｜九言表达训练', path: '/pages/home/home' }
  }
})
