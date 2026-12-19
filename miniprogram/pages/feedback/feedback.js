/**
 * pages/feedback · 意见反馈（需求三，2026-12-18）
 *
 * 1:1 复刻微信官方反馈页动线（单页多状态机）：
 *   type 选择屏（功能异常/产品建议/违规举报）
 *     ├ 功能异常 → 8 项子屏（无法打开小程序/闪退/卡顿/黑屏白屏/死机/界面错位/加载慢/其他异常）
 *     ├ 违规举报 → 11 项原因子屏（欺诈/色情低俗/…）
 *     └ 产品建议 → 直接进表单（官方无子类）
 *   → 表单屏：描述 10-200 字（0/200 计数）+ 截图 0/4 + 联系方式（选填）
 *     + 「48小时内允许客服联系」默认勾选 + 提交按钮灰→绿
 *   → 成功态：官方口径「已收到你的反馈」
 *
 * 提交链路：截图先传 POST /v1/feedback/image 得 key（≤4），再 POST /v1/feedback
 * 引用 key 提交；单据自动携带登录用户身份（服务端从 token 取，不信任前端），
 * 商家后台「运营 / 用户反馈」可看内容并联系用户。
 *
 * 主题：themeCls 全 token 渲染（竹青/墨夜自动换肤），与全站一致。
 */
const api = require('../../utils/api')
const theme = require('../../utils/theme')

// 类型选择屏（官方三选项的图标与文案）
const TYPES = [
  { key: 'bug', icon: '⚠️', label: '功能异常', desc: '小程序无法正常使用、闪退、卡顿等' },
  { key: 'suggestion', icon: '💡', label: '产品建议', desc: '功能改进、体验优化等建议' },
  { key: 'report', icon: '🛡️', label: '违规举报', desc: '举报违法违规内容或行为' }
]

// 功能异常子类（官方 8 项，服务端白名单一一对应）
const BUG_ITEMS = [
  '无法打开小程序', '小程序闪退', '卡顿', '黑屏白屏', '死机', '界面错位', '界面加载慢', '其他异常'
]

// 违规举报原因（官方 11 项，服务端白名单一一对应）
const REPORT_ITEMS = [
  '欺诈', '色情低俗', '诱导', '传播不实信息', '违法犯罪', '骚扰',
  '侵权（诽谤、抄袭）', '混淆他人投诉', '恶意营销', '与服务类目不符', '其他投诉'
]

// 各类型表单文案（官方口径）
const PLACEHOLDERS = {
  bug: '请详细描述你遇到的问题，例如操作步骤、出现频率、影响范围等',
  suggestion: '请详细描述你的建议或期望的功能效果',
  report: '请详细描述举报内容，如涉及的具体页面、内容或行为'
}

const CONTENT_MIN = 10
const CONTENT_MAX = 200
const IMAGES_MAX = 4
const IMAGE_MAX_BYTES = 5 << 20

Page({
  data: {
    themeCls: '',
    // 状态机：type（类型选择）→ sub（子类选择，bug/report 才有）→ form（表单）→ done（成功）
    step: 'type',
    typeKey: '',
    typeLabel: '',
    bugItems: BUG_ITEMS,
    reportItems: REPORT_ITEMS,
    // 表单
    category: '',
    content: '',
    contentLen: 0,
    canSubmit: false,
    contact: '',
    allowContact: true,
    images: [], // [{ key, path }] key=服务端返回；path=本地临时路径（预览用）
    uploading: false,
    submitting: false,
    failed: false
  },

  onLoad() {
    theme.apply(this)
  },

  onShow() {
    theme.apply(this)
  },

  /* ---------- 状态机流转 ---------- */

  pickType(e) {
    const key = (e.currentTarget.dataset && e.currentTarget.dataset.key) || ''
    const t = TYPES.filter(function (x) { return x.key === key })[0]
    if (!t) return
    if (key === 'bug' || key === 'report') {
      this.setData({ step: 'sub', typeKey: key, typeLabel: t.label })
    } else {
      this.setData({ step: 'form', typeKey: key, typeLabel: t.label, category: '' })
    }
  },

  pickSub(e) {
    const cat = (e.currentTarget.dataset && e.currentTarget.dataset.cat) || ''
    if (!cat) return
    this.setData({ step: 'form', category: cat })
  },

  backToType() {
    this.setData({ step: 'type', typeKey: '', typeLabel: '', category: '' })
  },

  backToSub() {
    this.setData({ step: 'sub' })
  },

  /* ---------- 表单 ---------- */

  onContentInput(e) {
    const v = String(e.detail.value || '')
    const t = v.slice(0, CONTENT_MAX)
    const tt = t.trim()
    // canSubmit 与 canSubmit() 同口径（trim 后 10..200 字），按钮绿/灰与提交闸一致（对抗审查 P2）
    this.setData({
      content: t,
      contentLen: Math.min(t.length, CONTENT_MAX),
      canSubmit: tt.length >= CONTENT_MIN && tt.length <= CONTENT_MAX,
    })
  },

  onContactInput(e) {
    this.setData({ contact: String(e.detail.value || '').slice(0, 100) })
  },

  toggleContact(e) {
    this.setData({ allowContact: !!(e.detail.value && e.detail.value.length) })
  },

  // 提交按钮灰/绿：官方口径 = 描述 ≥10 字（截图与联系方式选填）
  canSubmit() {
    const d = this.data
    return !d.submitting && d.content.trim().length >= CONTENT_MIN && d.content.trim().length <= CONTENT_MAX
  },

  /* ---------- 截图上传 ---------- */

  addImage() {
    if (this.data.uploading) return
    const that = this
    const left = IMAGES_MAX - this.data.images.length
    if (left <= 0) {
      wx.showToast({ title: '截图最多 ' + IMAGES_MAX + ' 张', icon: 'none' })
      return
    }
    wx.chooseMedia({
      count: left,
      mediaType: ['image'],
      sourceType: ['album', 'camera'],
      sizeType: ['compressed'],
      success: function (res) {
        const files = (res.tempFiles || []).filter(function (f) { return f && f.tempFilePath })
        if (!files.length) return
        that.uploadImages(files)
      },
      fail: function (res) {
        // 用户取消选图是正常操作，静默；其它失败（隐私未授权/权限拦截等）给可行动的提示
        const msg = String((res && res.errMsg) || '')
        if (msg.indexOf('cancel') >= 0) return
        wx.showToast({ title: '无法打开相册或相机，请检查权限后重试', icon: 'none' })
      }
    })
  },

  uploadImages(files) {
    const that = this
    this.setData({ uploading: true })
    let pending = files.slice()
    const next = function () {
      if (!pending.length) {
        that.setData({ uploading: false })
        return
      }
      const f = pending.shift()
      if (f.size && f.size > IMAGE_MAX_BYTES) {
        wx.showToast({ title: '单张截图不能超过 5MB', icon: 'none' })
        next()
        return
      }
      api
        .uploadFeedbackImage(f.tempFilePath)
        .then(function (res) {
          if (res && res.key) {
            that.setData({
              images: that.data.images.concat([{ key: res.key, path: f.tempFilePath }])
            })
          }
          next()
        })
        .catch(function (err) {
          // 服务端未部署/版本未就绪时 404 会被全局映射成「内容不存在或已下线」，
          // 对截图场景误导（主人 2026-12-19 真机反馈）；换成明确文案
          const code = err && err.code
          const msg = (code === 'not_found' || code === 'bad_id' || code === 'content_not_found')
            ? '截图服务暂不可用，请稍后重试'
            : (err && err.message) || '截图上传失败，请重试'
          wx.showToast({ title: msg, icon: 'none' })
          next()
        })
    }
    next()
  },

  removeImage(e) {
    const idx = Number(e.currentTarget.dataset.idx)
    if (!(idx >= 0)) return
    const images = this.data.images.slice()
    images.splice(idx, 1)
    this.setData({ images: images })
  },

  previewImage(e) {
    const idx = Number(e.currentTarget.dataset.idx)
    const paths = this.data.images.map(function (x) { return x.path })
    if (!(idx >= 0) || !paths.length) return
    wx.previewImage({ current: paths[idx], urls: paths })
  },

  /* ---------- 提交 ---------- */

  submit() {
    if (!this.canSubmit()) {
      wx.showToast({ title: '请填写 ' + CONTENT_MIN + ' 个字以上的描述', icon: 'none' })
      return
    }
    if (this.data.uploading) {
      wx.showToast({ title: '截图还在上传，请稍候', icon: 'none' })
      return
    }
    const that = this
    this.setData({ submitting: true })
    api
      .submitFeedback({
        type: this.data.typeKey,
        category: this.data.category || '',
        content: this.data.content.trim(),
        contact: this.data.contact.trim(),
        allow_contact: this.data.allowContact,
        images: this.data.images.map(function (x) { return x.key })
      })
      .then(function () {
        that.setData({ step: 'done', submitting: false })
      })
      .catch(function (err) {
        that.setData({ submitting: false })
        const code = err && err.code
        const msg = (code === 'not_found' || code === 'bad_id' || code === 'content_not_found')
          ? '反馈服务暂不可用，请稍后重试'
          : (err && err.message) || '提交失败，请稍后再试'
        wx.showToast({ title: msg, icon: 'none' })
      })
  },

  backHome() {
    wx.navigateBack({ fail: function () { wx.switchTab({ url: '/pages/me/me' }) } })
  }
})
