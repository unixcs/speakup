/** utils/copy.js · 模块元信息与页面文案（纯展示层，不含业务数据） */

const MODULE_META = {
  story: {
    key: 'story',
    label: '复述总结',
    homeDesc: '提炼内容转化为\n自身表述',
    trainDesc: '理解故事，练习语言组织和连贯表达',
    icon: 'book',
    tint: 'tint-1',
    route: '/pages/stories/stories'
  },
  topic: {
    key: 'topic',
    label: '随机话题', // 2026-12-07 拍板：「自由论述」改名「随机话题」
    homeDesc: '选定话题自主表达\n限时口述',
    trainDesc: '面对一个新话题，独立组织语言',
    icon: 'chat-pen',
    tint: 'tint-2',
    route: '/pages/topic-detail/topic-detail'
  },
  scene: {
    key: 'scene',
    label: '场景模拟',
    homeDesc: '六大类实战场景 · 对方先开口，你来回应',
    trainDesc: '六大类实战场景 · 对方先开口，你来回应',
    icon: 'people-chat',
    tint: 'tint-4',
    route: '/pages/scenes/scenes'
  }
}

// 录音/准备页顶部 hero 文案（按模块切换，对标截图）
const HERO_COPY = {
  topic: {
    overline: '随机话题',
    title: '针对这个话题，说出你的想法',
    sub: '5—10 秒内开口，持续表达，不追求完美'
  },
  story: {
    overline: '复述总结',
    title: '用自己的话，把内容讲完整',
    sub: '说清冲突、行动和结局'
  },
  scene: {
    overline: '场景模拟',
    title: '对方先开口，你来接话',
    sub: '先接住话，再说清自己的立场'
  }
}

// 场景模拟六模块逐字文案（2026-12-10 对齐审计：demo bank 每模块 line1/line2 + sceneHero + guidance + speaker）
// hooks = 首页场景卡两行痛点文案；hero = 题库页深绿大卡标题/副标题；
// guidance = 题目详情页灰字回应建议；speaker = 「对方开场」卡的说话人标签。
const SCENE_COPY = {
  求职面试: {
    key: 'interview',
    hooks: '简历看着亮眼\n一问就卡壳',
    heroTitle: '从容回应面试提问',
    heroSub: '抓住经历重点，清楚表达岗位匹配',
    guidance: '建议回应 30 秒至 3 分钟，讲清一个具体例子。',
    speaker: '面试官问'
  },
  职场沟通: {
    key: 'work',
    hooks: '一汇报就乱\n一被追问就结巴',
    heroTitle: '把工作沟通讲清楚',
    heroSub: '汇报进展、回应追问，表达更有条理',
    guidance: '用一次清楚的回应交代重点、影响和下一步。',
    speaker: '同事问'
  },
  公开表达: {
    key: 'public',
    hooks: '台下侃侃而谈\n上台就结巴发抖',
    heroTitle: '站上台，也能讲明白',
    heroSub: '组织观点和事例，练习公开表达',
    guidance: '说明场合，再用开头、正文和收尾组织发言。',
    speaker: '现场要求'
  },
  日常聊天: {
    key: 'chat',
    hooks: '脑子千言万语\n嘴上接不上话',
    heroTitle: '自然接话，聊得更顺畅',
    heroSub: '从日常场景开始，练习清楚回应',
    guidance: '自然地回一句就可以继续，录音最长 3 分钟。',
    speaker: '对方说'
  },
  商务对接: {
    key: 'business',
    hooks: '前期聊得不错\n最后很难成交',
    heroTitle: '把合作意图说清楚',
    heroSub: '把握需求和重点，推进有效沟通',
    guidance: '先确认对方的诉求，再给出方案和下一步。',
    speaker: '合作方问'
  },
  冲突处理: {
    key: 'conflict',
    hooks: '明明占着道理\n一争辩就慌乱',
    heroTitle: '稳住情绪，讲清诉求',
    heroSub: '面对分歧，练习有边界地回应',
    guidance: '先确认事实和感受，讲清立场与下一步。',
    speaker: '对方说'
  }
}

// 场景题库 hero 兜底（大类没配文案时）
const SCENE_HERO_FALLBACK = { title: '练习真实场景中的表达', sub: '挑一道题，练习清楚回应' }

// 复述·独立准备页（demo preparing 屏）：30 秒自动进录音 + 固定切入点三行
const RETELL_PREP_SECONDS = 30
const RETELL_ENTRY = ['交代发生了什么', '讲清两条关键信息', '用一句话收尾']

// 准备页「脑袋空白时的展开方向」
const PREP_DIRECTIONS = [
  '我怎么理解这个话题',
  '为什么会有这样的情况',
  '可以怎么办',
  '给我的感受是什么'
]

const STORY_PREP_TIPS = [
  '先讲清人物、冲突，再说行动和结局',
  '试着用自己的话，不要背原文',
  '最后补一句这个故事说明了什么'
]

const PREP_TIPS = {
  topic: '先抓一个关键词，围绕它向外展开，不要求一次想完整。',
  scene: '先接住对方的话，再表达自己的立场；先说完整，再讲清楚。'
}

// 次数规则文案（PRD §4；2026-12-07 拍板：独立试听页退役，回听并入报告页）
const QUOTA_RULES = [
  '录音 / 重录：完全免费',
  '提交 AI 点评：消耗 1 次',
  '免费次数：共 1 次（一次性，不按天重置）',
  '会员：每天 10 次，每天 0 点重置',
  '点评失败：次数自动归还'
]

const QUOTA_SHORT =
  '每位新用户有 1 次免费 AI 点评（三个模块共用）。重录不消耗次数；AI 点评失败会自动归还次数。会员有效期内不消耗免费次数。'

const REMIND_TIP = '微信一次性订阅：授权一次发一条，练完会再问你一次'

module.exports = {
  MODULE_META,
  HERO_COPY,
  SCENE_COPY,
  SCENE_HERO_FALLBACK,
  RETELL_PREP_SECONDS,
  RETELL_ENTRY,
  PREP_DIRECTIONS,
  PREP_TIPS,
  STORY_PREP_TIPS,
  QUOTA_RULES,
  QUOTA_SHORT,
  REMIND_TIP
}
