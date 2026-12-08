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
  PREP_DIRECTIONS,
  PREP_TIPS,
  STORY_PREP_TIPS,
  QUOTA_RULES,
  QUOTA_SHORT,
  REMIND_TIP
}
