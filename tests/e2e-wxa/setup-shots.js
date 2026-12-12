/**
 * wxa-runner setup · 九言 UI 截图专用夹具（比 smoke.js 数据更满，供 UI 评审用）
 * 用法: JY_THEME=bamboo|ink npx wxa-runner dev ../../miniprogram --no-watch --setup ./setup-shots.js -p 3212
 * 与 smoke.js 同纪律：零后端依赖、auth 双保险永不落生产。
 */
const { defineSetup } = require('@open-wxa/wxa-runner-core/setup')

const THEME = process.env.JY_THEME || 'bamboo'

// ---- 通用内容 ----
const TOPIC = {
  id: 101,
  title: '如果可以回到十年前，你会对当时的自己说什么',
  body: '请结合一件具体的事展开：当时发生了什么，你现在怎么看，如果重来一次你会怎么做。',
  tags: ['自我对话', '复盘'],
  hint: '先说一件具体的事，再说说为什么',
  ref_answer: '十年前的我正处于毕业抉择期…（参考答案示例文本，供 UI 版式评审用）'
}

const STORY = {
  id: 201,
  title: '把预约时间挪开，用自己的话复述全文',
  level: '入门',
  read_seconds: 90,
  content: JSON.stringify([
    '图书馆要给培训各名志愿者。',
    '第一天有八个人在下午两点准时到，管理员要教他们登记。只要换掉穿着，结果没有人讲等了半小时。',
    '第二天，管理员把签到间分成三段，每段两人，安排一名老志愿者示范。',
    '新人要找到签到位，错开台也没有出现排队。'
  ]),
  questions: JSON.stringify(['这个故事里志愿者要学什么？', '管理员分了哪三段？', '老志愿者的作用是什么？']),
  ref_answer: '图书馆培训志愿者：登记、分段教学、老带新，避免排队。',
  category: '经典复述'
}

const STORY_LIST_ITEM = (i) => ({
  id: 200 + i,
  title: ['把预约时间挪开，用自己的话复述全文', '把预约时间挪开，把零散的前后变化梳理到挂钩优患', '把预约时间挪开，先结论后论，再补上最重要的优化'][i % 3],
  level: i % 2 === 0 ? '入门' : '进阶',
  read_seconds: 80 + i * 10,
  content: JSON.stringify(['第一段正文示例。', '第二段正文示例。']),
  questions: JSON.stringify(['问题一示例']),
  category: i % 2 === 0 ? '经典复述' : '资讯复述'
})

const SCENE = (i, cat) => ({
  id: 300 + i,
  title: ['用一分钟让面试官记住你最适合这个岗位', '如果只做一条自我介绍给自己，你会说什么', '怎样在第一次见面就让人听你说话舒服又信任你'][i % 3],
  description: '准备时间约 30 秒，表达时长 30–90 秒',
  opener: '面试官您好，我想先从一件事说起…',
  tips: JSON.stringify(['先说结论', '再给一个具体例子', '收尾回到岗位要求']),
  category: cat
})

const HOME = {
  streak: 6,
  daily_topic: { id: 100, module: 'topic', title: '复习更需要重读还是多做回忆?', body: '就你的复习习惯说说：重读一遍和闭卷回忆，哪个真的帮你记住了。', tags: ['发育题库', '单向复述'], hint: '先说结论，再举一次真实复习的例子' },
  modules: [
    { key: 'topic', title: '随机话题', description: '就一个话题开口说 1–3 分钟' },
    { key: 'story', title: '复述总结', description: '读完故事，用自己的话复述' }
  ],
  scene_counts: { 求职面试: 12, 职场沟通: 9, 公开表达: 7, 日常聊天: 15, 商务对接: 6, 冲突处理: 4 },
  scene_categories: [
    { id: 1, name: '求职面试', emoji: '💼', description: '自我介绍、岗位匹配、离职原因' },
    { id: 2, name: '职场沟通', emoji: '🤝', description: '一周挺进度，跟一段四路影响' },
    { id: 3, name: '公开表达', emoji: '🎤', description: '台下有领导线上也有同事时刻' },
    { id: 4, name: '日常聊天', emoji: '☕', description: '聊天不千万变，基本上上下天' },
    { id: 5, name: '商务对接', emoji: '📋', description: '令度偶微不失端' },
    { id: 6, name: '冲突处理', emoji: '⚡', description: '要求？这要写同七在物流网' }
  ],
  new_modules: [],
  member_banner: { is_member: false, free_remaining: 3, member_today_left: 0, text: '免费体验 3 次 AI 点评，录音和重录都不扣次数' }
}

// ---- growth/summary：按当前月生成日历（server 启动时算一次即可）----
function buildSummary() {
  const now = new Date()
  const y = now.getFullYear()
  const m = now.getMonth() + 1
  const month = y + '-' + String(m).padStart(2, '0')
  const today = now.getDate()
  const days = new Date(y, m, 0).getDate()
  const checkedSet = new Set([1, 2, 3, 4, 5, 6, 8, 9, 11, today - 1 >= 1 ? today - 1 : today])
  const calendar = []
  for (let d = 1; d <= days; d++) {
    const ds = month + '-' + String(d).padStart(2, '0')
    calendar.push({ date: ds, checked: checkedSet.has(d) || d === today, is_today: d === today, in_plan: d <= today + 5, future: d > today })
  }
  return {
    month: month,
    streak: 6,
    total_rounds: 12,
    checkin_days: 10,
    avg_score: 82,
    calendar: calendar,
    plan: { started: true, day: 6, total_days: 21, start_date: month + '-13' }
  }
}

const ROUND = {
  id: 901,
  user_id: 1,
  round_no: 13,
  module: 'topic',
  ref_id: 101,
  status: 'reviewed',
  duration_sec: 95,
  transcript: '十年前我刚好在准备毕业和第一份工作之间摇摆，如果回到那时候，我想告诉自己：别把第一份工作看得太重，真正重要的是你有没有持续练习把话说清楚…',
  invalid: false,
  attempt_count: 1,
  audio_segments: 2,
  topic_title: TOPIC.title,
  topic_snapshot: { module: 'topic', title: TOPIC.title, body: TOPIC.body, tags: '自我对话,复盘', hint: TOPIC.hint, ref_answer: TOPIC.ref_answer },
  refunded: false,
  retryable: false,
  created_at: new Date().toISOString(),
  updated_at: new Date().toISOString()
}

const REPORT = {
  total: 82,
  badge: '结构清晰',
  dims: [
    { key: 'structure', label: '结构完整', score: 85 },
    { key: 'fluency', label: '流利度', score: 78 },
    { key: 'content', label: '内容具体', score: 88 },
    { key: 'logic', label: '逻辑连贯', score: 80 },
    { key: 'expression', label: '表达自然', score: 76 }
  ],
  degraded: false,
  praise: '开头直接给了具体场景（毕业与第一份工作之间摇摆），一听就知道后面要讲什么，这个习惯很好。',
  improvement: '中间「别把第一份工作看得太重」之后可以马上补一个你自己的例子，不然听起来像道理，不像你的故事。',
  quote: '真正重要的是你有没有持续练习把话说清楚',
  next_tip: '下次先说结论，再补一个具体例子收尾。',
  ref_answer: TOPIC.ref_answer,
  ref_note: '',
  model: 'glm-4.7-flash',
  latency_ms: 4200,
  created_at: new Date().toISOString()
}

module.exports = defineSetup({
  storage: {
    su_token: 'e2e-fake-token',
    su_device: 'e2e-device-0001',
    jy_theme: THEME
  },
  network: {
    routes: {
      // ---- 兜底（必须放最前：匹配是后注册优先）----
      'GET **/v1/**': { status: 404, body: { code: 'not_found', message: 'shots fixture: no route' } },

      // ---- 双保险：登录链永不出去 ----
      'POST **/v1/auth/wx-login': { status: 503, body: { code: 'wx_disabled', message: 'shots: no wx login' } },
      'POST **/v1/auth/dev-login': { body: { token: 'e2e-fake-token', user: { id: 'e2e-user', nickname: '截图预览' } } },

      // ---- 首页 / 门禁 ----
      'GET **/v1/gate': { body: { gate_enabled: false, activated: false, free_trial_total: 3, free_trial_left: 3 } },
      'GET **/v1/home': { body: HOME },
      'POST **/v1/content/daily/swap': { body: { daily: HOME.daily_topic } },

      // ---- 成长 ----
      'GET **/v1/growth/summary': { body: buildSummary() },
      'GET **/v1/growth/checkins': { body: { ref_ids: [101, 201, 202, 301, 302] } },
      'GET **/v1/growth/history': { body: { rounds: [ROUND] } },

      // ---- 我的 ----
      'GET **/v1/me': { body: { user: { id: 1, nickname: '截图预览', is_demo: false, is_member: false, member_until: '', plan_start_date: '', created_at: '2026-11-02T10:00:00Z' } } },
      'GET **/v1/quota': { body: { is_member: false, member_until: '', free_remaining: 3, member_today_left: 0, bonus_remaining: 2, reset_at: new Date().toISOString() } },

      // ---- 内容 ----
      'GET **/v1/topics/random': { body: { topic: TOPIC } },
      'GET **/v1/topics/101': { body: { topic: TOPIC } },
      'GET **/v1/topics/100': { body: { topic: HOME.daily_topic } },
      'GET **/v1/stories': { body: { stories: [STORY_LIST_ITEM(0), STORY_LIST_ITEM(1), STORY_LIST_ITEM(2), STORY_LIST_ITEM(3), STORY_LIST_ITEM(4), STORY_LIST_ITEM(5)] } },
      'GET **/v1/stories/201': { body: STORY },
      'GET **/v1/scenes': { body: { scenes: [SCENE(0, '求职面试'), SCENE(1, '职场沟通'), SCENE(2, '公开表达'), SCENE(3, '日常聊天'), SCENE(4, '商务对接'), SCENE(5, '冲突处理')] } },
      'GET **/v1/scene-categories': { body: { scene_categories: HOME.scene_categories } },
      'GET **/v1/categories': { body: { module: 'story', parent: 0, categories: [
        { id: 11, name: '经典复述', emoji: '📖', description: '结构完整的故事' },
        { id: 12, name: '资讯复述', emoji: '📰', description: '新闻与科普材料' }
      ] } },

      // ---- 练习链路 ----
      'POST **/v1/practice/rounds': { body: { round: ROUND } },
      'GET **/v1/practice/rounds/901': { body: { round: ROUND, refunded: false, retryable: false, report: REPORT } },
      'POST **/v1/practice/rounds/901/finish': { body: { round: ROUND } },
      'POST **/v1/practice/rounds/901/review': { body: { round: ROUND, report: REPORT } },
      'POST **/v1/practice/rounds/901/abandon': { body: { ok: true } },
      'POST **/v1/practice/rounds/901/checkin': { body: { streak: 7, total_days: 11, moduleLabel: '随机话题' } },
      'POST **/v1/modules/visit': { body: { ok: true } },
      'GET **/v1/templates/current': { body: { id: 1, name: '默认订阅模板', formula: '', steps: [] } }
    }
  }
})
