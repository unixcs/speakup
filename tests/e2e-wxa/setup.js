/**
 * wxa-runner setup · 九言 E2E 夹具（无后端、零生产接触）
 *
 * - storage 预置 su_token/su_device → ensureLogin() 直接短路，不走登录链
 * - network.routes 拦截 /v1/* 全部请求 → 本地夹具应答；auth 双保险（防止任何意外 401
 *   触发重登后把假 code 打到生产 dev-login 上——生产库不许被 E2E 摸）
 * - 夹具形状对齐 server/internal/api/content.go handleHome 的真实响应字段
 *   （streak / daily_topic / modules / scene_counts / scene_categories / new_modules）
 */
const { defineSetup } = require('@open-wxa/wxa-runner-core/setup')

const HOME = {
  streak: 3,
  daily_topic: {
    id: 't-e2e-001',
    module: 'topic',
    title: '如果可以回到十年前，你会对当时的自己说什么',
    body: '请结合一件具体的事展开：当时发生了什么，你现在怎么看，如果重来一次你会怎么做。',
    tags: ['自我对话', '复盘'],
    hint: '先说一件具体的事，再说说为什么'
  },
  modules: [
    { key: 'topic', title: '随机话题', description: '就一个话题开口说 1–3 分钟' },
    { key: 'story', title: '复述总结', description: '读完故事，用自己的话复述' }
  ],
  scene_counts: { 求职面试: 12, 职场沟通: 9, 公开表达: 7, 日常聊天: 15, 商务对接: 6, 冲突处理: 4 },
  scene_categories: [
    { name: '求职面试', description: '占位' },
    { name: '职场沟通', description: '占位' },
    { name: '公开表达', description: '占位' },
    { name: '日常聊天', description: '占位' },
    { name: '商务对接', description: '占位' },
    { name: '冲突处理', description: '占位' }
  ],
  new_modules: [],
  member_banner: { is_member: false, free_remaining: 1, member_today_left: 0, text: '免费体验 1 次 AI 点评，录音和重录都不扣次数' }
}

module.exports = defineSetup({
  storage: {
    su_token: 'e2e-fake-token',
    su_device: 'e2e-device-0001'
  },
  network: {
    routes: {
      // ---- 兜底（必须放最前：匹配是后注册优先，后面的具体路由会覆盖它）----
      // 其余 GET 一律本地 404，绝不穿透到生产域名
      'GET **/v1/**': { status: 404, body: { code: 'not_found', message: 'e2e fixture: no route' } },

      // ---- 双保险：登录链永远不出网（假 code 不许落到生产 wx-login/dev-login）----
      'POST **/v1/auth/wx-login': { status: 503, body: { code: 'wx_disabled', message: 'e2e: no wx login' } },
      'POST **/v1/auth/dev-login': { body: { token: 'e2e-fake-token', user: { id: 'e2e-user', nickname: 'E2E 冒烟' } } },

      // ---- 首页数据（对齐 handleHome 真实形状）----
      'GET **/v1/gate': { body: { gate_enabled: false, activated: false, free_trial_total: 1, free_trial_left: 1 } },
      'GET **/v1/home': { body: HOME },

      // ---- 我的页（需求1 三行身份卡，2026-12-18）：userView 形状（id 数字，五位数口径）----
      'GET **/v1/me': { body: { id: 10086, nickname: '踏实的羚羊', created_at: '2026-12-18T00:00:00Z' } },
      'GET **/v1/quota': { body: { is_member: false, member_until: '', free_remaining: 1, member_today_left: 1, bonus_remaining: 0 } },
      'GET **/v1/growth/summary': { body: { total_rounds: 12, checkin_days: 3, streak: 3, avg_score: 82 } },
      'GET **/v1/nickname/random': { body: { nickname: '聪明的白鹭' } },

      // ---- 今日推荐预取队列（2026-12-13 沉浸式滑动）：对齐 handleDailyQueue 的真实形状 ----
      'GET **/v1/content/daily/queue': {
        body: {
          queue: [
            {
              module: 'topic',
              id: 't-e2e-002',
              title: '你最近一次和人起冲突，是怎么收场的',
              body: '回想当时的具体场景：你说了什么，对方说了什么，最后怎么结束的。',
              tags: ['人际冲突', '复盘'],
              hint: '先说清楚当时在哪、对方说了什么'
            },
            {
              module: 'topic',
              id: 't-e2e-003',
              title: '你最近一次拒绝别人，是怎么说的',
              body: '说清楚你拒绝的是什么、为什么，以及你给了什么替代方案。',
              tags: ['边界表达'],
              hint: '把拒绝和理由连成一句完整的话'
            },
            { module: 'topic', id: 't-e2e-004', title: '你最近一次做决定，是怎么权衡利弊的', body: '说清楚你在哪几个选项之间犹豫，最后的依据是什么。', tags: ['决策'], hint: '先讲当时有哪些选项' },
            { module: 'topic', id: 't-e2e-005', title: '你最近一次道歉，是怎么说的', body: '说清楚你为什么道歉，以及你希望对方听到什么。', tags: ['沟通'], hint: '把原因和态度讲成一句完整的话' },
            { module: 'topic', id: 't-e2e-006', title: '你最近一次坚持己见，结果怎么样', body: '讲清楚你坚持的是什么、当时怎么说的、结果如何。', tags: ['表达'], hint: '先说结论再说过程' }
          ]
        }
      },
      'POST **/v1/content/daily/commit': { body: { ok: true } }
    }
  }
})
