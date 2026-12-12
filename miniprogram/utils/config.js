/** utils/config.js · 运行时常量（需要人工替换的项目集中在这里） */

module.exports = {
  // 打卡提醒订阅消息模板 id：在「小程序后台 → 订阅消息」申请后填入真实 id
  SUBSCRIBE_TMPL_ID: 'REPLACE_WITH_SUBSCRIBE_TEMPLATE_ID',
  // 「练习提醒」入口总开关：模板 id 已申请、且服务端能实发之后再打开。
  // 现在服务端只存授权结果不实发——入口露出来就是一个「可见但不可用」的功能，提审必挑。
  REMIND_READY: false,

  APP_NAME: '九言表达训练',
  // 「我的」页版本号兜底：体验版/正式版优先取 wx.getAccountInfoSync 的真实版本，取不到才用这里
  APP_VERSION: 'v0.2.17',
  PLAN_TOTAL_DAYS: 21,

  // 免费用户总额度 / 会员每日额度（服务端是唯一真相，这里只用于进度条分母展示）
  FREE_TOTAL: 1,
  MEMBER_DAILY: 10,

  // 可提交 AI 点评的最短录音（秒）。与服务端 minDurationSec
  // （server/internal/api/practice.go）必须一致，改一处要同步另一处。
  // 2026-12-08 PRD v2：门槛 10s；建议表达 30–180s 只是文案口径（SUGGESTED_*）。
  MIN_DURATION_SEC: 10,

  // 会员时长（运营配置，接口未提供 → 先放前端常量）。
  // 合规口径：小程序内不出现价格、支付引导、「套餐」等交易字样，这里只展示权益与时长，
  // 开通方式统一走「获取激活码」；发放与收款在小程序外完成
  PLANS: [
    {
      id: 'year',
      name: '年卡',
      days: 365,
      desc: '365 天会员权益，每天 10 次 AI 点评'
    },
    {
      id: 'two-year',
      name: '双年卡',
      days: 730,
      desc: '730 天会员权益，每天 10 次 AI 点评'
    }
  ],

  // AI 生成内容公示（提审要求：显著标识 + 模型名称与备案号）。
  // MODEL_NAME / MODEL_FILING_NO 请按所用模型的实际备案信息填写；查不到就留空，不要编。
  ABOUT_TEXT: '九言表达训练是一款口语表达训练工具：录下你的表达，AI 根据语音转写给出点评与改进建议。\n点评内容由 AI 生成，仅供参考，可能存在不准确或错误，不构成专业测评结论。',
  MODEL_NAME: '',
  MODEL_FILING_NO: ''
}
