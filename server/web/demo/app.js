/* 九言表达训练 · H5 演示站（vanilla JS，零构建、零外部依赖） */
(function () {
  'use strict';

  /* ============================================================
   * 1. 常量与内置 mock 数据
   * ============================================================ */

  var TOKEN_KEY = 'speakup_demo_token';
  var DEVICE_KEY = 'speakup_demo_device';

  var MODULE_META = {
    topic: { label: '自由论述', char: '话', desc: '就一个话题开口说 1–3 分钟' },
    story: { label: '复述总结', char: '事', desc: '读完故事，用自己的话复述' },
    scene: { label: '场景模拟', char: '景', desc: '六大类实战场景 · 对方先开口，你来回应' }
  };

  /* 八模块入口正本（2026-12-03 批次C，来自交接件 bank.modules，顺序/文案禁改）。
     retell=stories 表 / opinion=topics 表 / 其余六项=scene_categories 六类。 */
  var PRAC_MODULES = [
    { id: 'retell',    name: '复述总结', line1: '梳理繁杂信息', line2: '提炼核心内容', type: 'story' },
    { id: 'opinion',   name: '自由论述', line1: '依托自身思考', line2: '系统阐述观点', type: 'topic' },
    { id: 'interview', name: '求职面试', line1: '简历看着亮眼', line2: '一问就卡壳',     type: 'scene', cat: '求职面试' },
    { id: 'work',      name: '职场沟通', line1: '一汇报就乱',   line2: '一被追问就结巴', type: 'scene', cat: '职场沟通' },
    { id: 'public',    name: '公开表达', line1: '台下侃侃而谈', line2: '上台就结巴发抖', type: 'scene', cat: '公开表达' },
    { id: 'chat',      name: '日常聊天', line1: '脑子千言万语', line2: '嘴上接不上话',   type: 'scene', cat: '日常聊天' },
    { id: 'business',  name: '商务对接', line1: '前期聊得不错', line2: '最后很难成交',   type: 'scene', cat: '商务对接' },
    { id: 'conflict',  name: '冲突处理', line1: '明明占着道理', line2: '一争辩就慌乱',   type: 'scene', cat: '冲突处理' }
  ];

  // 场景六大类（与 scene_categories 表同构；痛点文案后台可改）
  var SCENE_CATS = [
    { name: '日常聊天', emoji: '☕️', description: '打完招呼，就没话了？怕冷场？练练怎么开口' },
    { name: '职场沟通', emoji: '🏢', description: '领导问「进展怎么样」，怎么一句话说到重点？' },
    { name: '冲突处理', emoji: '⚡️', description: '被误会、被指责，明明不愿意，却开不了口拒绝？' },
    { name: '公开表达', emoji: '🎤', description: '轮到你发言，第一句怎么说？台下想好了，上台全忘了？' },
    { name: '商务对接', emoji: '🤝', description: '客户说「我再考虑一下」，接下来怎么聊？' },
    { name: '求职面试', emoji: '💼', description: '自我介绍总说成流水账？面试官一追问，你就卡壳？' }
  ];

  var MOCK = {
    topics: [
      {
        id: 1,
        title: '最近一次让你改变想法的对话',
        body: '回想一次别人说服了你、或者你自己想通了的对话。当时你原本怎么想？对方说了什么让你动摇？最后你为什么会改变？用 1 分钟把这段过程讲清楚。',
        tags: ['自我认知', '叙事'],
        hint: '可以按「原来的想法 → 卡住的地方 → 新信息 → 现在的想法」四步讲，例子越具体越好。',
        ref_answer: '我原来一直觉得，加班到最晚的人才是最努力的人。\n上个月和组长聊完，我改了这个想法。\n那段时间我每天十点走，但白天效率很低，还在群里刷存在感。组长问我：你这一周做完了哪三件事？我一下子答不上来。\n他说，努力不是待在工位上的时长，是能被说出来的产出。\n所以现在我下班前会先写三行今天完成的事，写完再走。'
      },
      {
        id: 2,
        title: '用三句话介绍你正在做的事',
        body: '假设对方完全不了解你的工作或专业，用三句话讲清楚：你在做什么、为什么这件事重要、最近的一个小进展。',
        tags: ['职场', '表达结构'],
        hint: '第一句给结论，第二句给价值，第三句给例子。别从背景讲起。',
        ref_answer: '我在做一个帮人练口语表达的 App，核心是让人每天开口说一分钟。\n它重要是因为大部分人不是不会说，而是从来没被完整听过一次。\n上周我们上线了 AI 点评，有个用户第一次看到自己的转写稿，说「原来我一直在重复同一个词」。'
      },
      {
        id: 3,
        title: '说服朋友跟你一起早起',
        body: '你的朋友总说想早起但起不来。请用一段话说服他，从明天开始和你一起早起 30 分钟。',
        tags: ['说服', '说服力'],
        hint: '先站到对方的处境里，再给一个足够小的第一步，最后说清楚你能提供什么。',
        ref_answer: '我知道你不是懒，你是晚上舍不得睡，早上起不来。\n我们不从五点开始，就从明天开始早起二十分钟，只做一件事：把窗户打开。\n你只要做到这一步，就算成功，我七点钟给你发消息确认。'
      },
      {
        id: 4,
        title: '描述你城市里最喜欢的一个角落',
        body: '选一个你熟悉的小地方——一条巷子、一家店、一个路口。让别人听完能在脑海里画出画面。',
        tags: ['描写', '画面感'],
        hint: '不要只说「很好看」。说光线、声音、气味，说你在那里做过的一件小事。',
        ref_answer: '我家楼下有个修车摊，师傅每天下午三点把收音机调到评书频道。\n摊子边上有一棵香樟树，夏天树荫刚好盖住两把塑料凳。\n我高考完那天下午就坐在那儿，什么也没干，听完了半回《三国》。\n现在路过，我还会下意识放慢脚步。'
      },
      {
        id: 5,
        title: '上一次失败教会了你什么',
        body: '挑一次失败，不算太大的那种。讲清楚发生了什么、你当时的判断错在哪、后来你改了什么做法。',
        tags: ['反思', '成长'],
        hint: '失败本身不是重点，重点是那句「如果我当时知道……」。别急着升华，先讲事实。',
        ref_answer: '去年我准备一场分享，稿子写了八千字，现场讲了十二分钟就讲完了。\n我以为内容够多就是准备充分，其实我从没完整地站着讲过一遍。\n后来我改了一个笨办法：每页只留一句必须说出口的话，其余全删。\n第二场讲完，台下有人举手提问，那是我第一次觉得分享是双向的。'
      },
      {
        id: 6,
        title: '如果有人误解了你，你会怎么解释',
        body: '同事在群里说了一句让你背锅的话。你既不想撕破脸，也不想默认。请说出你准备怎么回应。',
        tags: ['沟通', '边界感'],
        hint: '先承认对方的感受，再补充事实，最后给下一步。避免「你总是」「你根本」。',
        ref_answer: '我理解你现在很急，这个时间点确实是我这边没提前同步。\n补充一个事实：需求变更是周三下午才确认的，我在群里发过一版排期，可能被刷过去了。\n我现在能做的是把今天要先上的部分拆出来，六点前给你。剩下的我们明天早上十分钟对一下。'
      },
      {
        id: 7,
        title: '你最近学到的一个新知识',
        body: '讲一个你最近才知道的概念或方法。假设听众完全没基础，用生活里的例子解释它。',
        tags: ['知识', '类比'],
        hint: '先给一个熟悉的场景，再引出概念，最后说它能帮你解决什么。',
        ref_answer: '你有没有发现，越提醒自己「别紧张」，手越抖？\n心理学里叫白熊效应：你越禁止自己去想一只白熊，脑子里越是那只白熊。\n所以现在我上台前不再跟自己说别紧张，而是告诉自己：慢一点，第一句说完停半秒。\n把注意力从「不要」挪到「要做什么」，紧张就没那么有存在感了。'
      },
      {
        id: 8,
        title: '给三年后的自己说一段话',
        body: '三年后的你可能会听到这段话。你想提醒他什么？想感谢现在的自己什么？',
        tags: ['独白', '情感'],
        hint: '别喊口号。说一件具体的小事，比如你现在正在坚持的习惯。',
        ref_answer: '如果三年后的你还在听这段录音，我想先问一句：你还有没有每天留十分钟给自己？\n我现在每天下班回家，会站在阳台上把这天讲一遍，讲得乱七八糟也没关系。\n我不是要你变成多厉害的人，我只是希望你还保留着这点笨拙的诚实。\n对了，如果你已经很久没给妈打电话，今天打一个。'
      }
    ],
    stories: [
      {
        id: 1,
        title: '最后一班公交车',
        level: '入门',
        read_seconds: 90,
        content: [
          '老周开 17 路公交开了二十三年，最后一班车永远是十一点发车。',
          '那天雨很大，站台上只剩一个女孩，怀里抱着一个纸箱，箱角被雨泡软了。她上车后没有坐下，站在门口，一直看着窗外。',
          '到了终点站，女孩没动。老周说：到站了。她愣了一下，说：师傅，能不能再往前开一点？就一点点。',
          '老周没问为什么，把车往前开了两百米，停在她家巷口。女孩下车，把纸箱放在门房，朝他鞠了一躬。',
          '后来老周才知道，那天是她父亲出院的第三天，箱子里是医院带回来的东西。'
        ],
        questions: [
          '故事里最打动你的细节是哪一个？为什么？',
          '如果老周当时拒绝了她，故事会变成什么样？',
          '用一句话概括老周这个人。'
        ],
        ref_answer: '老周开最后一班车二十三年。一个雨夜，一个抱纸箱的女孩错过了下车的时机，小声请求他再往前开一点点。他没多问，把车开到了她家巷口。这个故事说的不是善良有多宏大，而是善良常常只是「多开两百米」这样一件小事。'
      },
      {
        id: 2,
        title: '一碗面的温度',
        level: '进阶',
        read_seconds: 120,
        content: [
          '面馆开在写字楼背面，只有六个座位，老板娘一个人忙。',
          '每天中午，穿西装的人排到门口，她记得每个人的口味：谁不要葱，谁要加辣，谁总是打包。',
          '有个年轻人连续来了一个月，每次都点最便宜的素面。有一天他坐下，老板娘端上来一碗牛肉面，说：今天牛肉多煮了，卖不掉浪费。',
          '年轻人低头吃了很久，走的时候把钱压在碗底，多放了十块。',
          '第二天，老板娘把那十块钱夹在他的餐巾纸里，还附了一张纸条：下次还来就行。'
        ],
        questions: [
          '老板娘为什么说「牛肉多煮了」？',
          '年轻人为什么多放十块钱？',
          '这个故事里，谁在照顾谁的面子？'
        ],
        ref_answer: '写字楼背后的面馆里，一个连续一个月只点素面的年轻人，某天收到了一碗「多煮了」的牛肉面。他走时多压了十块钱，第二天那十块钱又被夹回餐巾纸里。这碗面的温度不在于牛肉，而在于两个人都小心地绕开了「施舍」这个词。'
      },
      {
        id: 3,
        title: '会议室里的空椅子',
        level: '高级',
        read_seconds: 150,
        content: [
          '每周一早上九点，产品会。长桌尽头永远空着一把椅子。',
          '新来的实习生问：那是留给谁的？没人回答，组长只是把水杯放在那把椅子前面。',
          '后来实习生才知道，那把椅子属于上一任负责人。他做了三年，把产品从零带到十万用户，然后在一个周五下午提交了离职。',
          '他走之前留下一句话：以后开会，给我留个位置，我想听听你们怎么吵。',
          '于是每周一，那把椅子都会摆上一杯水。有人提案时，会下意识朝那个方向看一眼，好像那里坐着一个人，会问一句：用户真的需要吗？'
        ],
        questions: [
          '那把空椅子真正代表什么？',
          '为什么大家会朝那个方向看一眼？',
          '如果你是新实习生，你会怎么理解这个仪式？'
        ],
        ref_answer: '会议室尽头那把永远空着的椅子，属于一位离开的负责人。他留下的要求是「给我留个位置，我想听听你们怎么吵」。于是每周一，那把椅子前都会放一杯水。空椅子不是怀念某个人，而是把「用户真的需要吗」这句话固定在了会议桌上，让每个提案的人都要先回答它。'
      }
    ],
    scenes: [
      {
        id: 1,
        title: '同事闲聊 · 周末计划',
        category: '日常聊天',
        description: '周五下班前，同事问你周末有什么安排。你其实只想在家躺着，但又不想显得很无趣。',
        opener: '「周末有安排吗？我们几个打算去露营。」',
        tips: ['先回应对方的邀请', '给出真实但不扫兴的理由', '主动提出下次参与的方式']
      },
      {
        id: 2,
        title: '向上汇报进展',
        category: '职场沟通',
        description: '领导在电梯里问你：「那个项目现在什么情况？」你只有三十秒。',
        opener: '「哎，那个项目现在进展到哪了？」',
        tips: ['结论先行', '给一个具体进度数字', '说清风险和需要的支持']
      },
      {
        id: 3,
        title: '客户说「我再考虑一下」',
        category: '商务对接',
        description: '交付要晚两天。客户在电话里语气已经不太好了。你要解释，但不能找借口。',
        opener: '「你们上次说的周三，今天已经周四了。」',
        tips: ['先承认事实，不急着解释原因', '给出新的明确时间', '提供补偿或替代方案']
      },
      {
        id: 4,
        title: '年会致辞开场',
        category: '公开表达',
        description: '你参加一个行业活动，被主持人点名用一分钟介绍自己。台下都是陌生人。',
        opener: '「要不请这位朋友先跟大家介绍一下自己？」',
        tips: ['一句话说清你是谁', '给一个别人记得住的细节', '把话题抛回给听众']
      },
      {
        id: 5,
        title: '面试官问离职原因',
        category: '求职面试',
        description: '面试官问：「你觉得自己最大的缺点是什么？」你不想背模板答案。',
        opener: '「说说你最大的缺点吧，真实的那个。」',
        tips: ['选一个真实但不致命的缺点', '说明你正在怎么改', '给一个最近的具体例子']
      },
      {
        id: 6,
        title: '拒绝同事的临时请求',
        category: '冲突处理',
        description: '孩子把书包一扔说不想写作业。你知道直接吼没用，但也不知道怎么说。',
        opener: '「我今天就是不想写作业！」',
        tips: ['先接住情绪，不急着讲道理', '把任务拆到足够小', '让孩子自己选顺序']
      }
    ],
    reports: [
      {
        total: 78,
        badge: '表达有画面感',
        dims: [
          { key: 'logic', label: '观点逻辑', score: 82 },
          { key: 'content', label: '内容有效', score: 78 },
          { key: 'language', label: '语言精准', score: 74 },
          { key: 'reaction', label: '即时反应', score: 70 },
          { key: 'fluency', label: '流畅节奏', score: 80 }
        ],
        praise: '你开头就用「我家楼下有个修车摊」把场景立住了，后面收音机里的评书、香樟树的树荫、两把塑料凳这些细节，让人几乎能闻到夏天的味道。',
        improvement: '「什么也没干」这句话可以再具体一点——你当时是坐着发呆，还是在看别人下棋？把动作换成一句具体的描写，画面会更完整。',
        quote: '我高考完那天下午就坐在那儿，什么也没干，听完了半回《三国》。',
        next_tip: '下一轮练同一个地方，试着只用一句话写出声音：你最先听到的是哪三种声音？',
        ref_answer: '我家楼下有个修车摊，师傅每天下午三点把收音机调到评书频道。\n摊子边上有一棵香樟树，夏天树荫刚好盖住两把塑料凳。\n我高考完那天下午就坐在那儿，什么也没干，听完了半回《三国》。\n现在路过，我还会下意识放慢脚步。'
      },
      {
        total: 52,
        badge: '勇敢开口了',
        dims: [
          { key: 'logic', label: '观点逻辑', score: 58 },
          { key: 'content', label: '内容有效', score: 52 },
          { key: 'language', label: '语言精准', score: 46 },
          { key: 'reaction', label: '即时反应', score: 44 },
          { key: 'fluency', label: '流畅节奏', score: 50 }
        ],
        praise: '你完整说完了 1 分 12 秒，没有中途退出，而且开头那句「我原来一直觉得」很自然地交代了立场，这是很好的起点。',
        improvement: '中间「反正就是感觉不太对」之后停了两秒。下次卡住时，不要重复「不太对」，直接举一个上周发生的小事，哪怕只说三十秒也不会断。',
        quote: '反正就是感觉不太对，说不上来哪里不对。',
        next_tip: '下一轮只准备一件事：说一个具体到日期和地点的例子，其他都不用管。',
        ref_answer: '我原来一直觉得，加班到最晚的人才是最努力的人。\n上个月和组长聊完，我改了这个想法。\n那段时间我每天十点走，但白天效率很低，还在群里刷存在感。组长问我：你这一周做完了哪三件事？我一下子答不上来。\n他说，努力不是待在工位上的时长，是能被说出来的产出。'
      }
    ]
  };

  var SIM_TRANSCRIPT = '我原来一直觉得，周末就该把时间填满，不然会觉得浪费。后来有一次我什么都没安排，在家附近的公园坐了整整一个下午。刚开始特别不习惯，手机拿出来又放下，总觉得应该做点什么。后来我看一个老大爷在放风筝，线放得很慢，他一直在抬头看。我跟着看了大概二十分钟，突然觉得很久没有这么安静过了。那天回家，我第一次没有因为「什么都没做」而内疚。所以我现在觉得，空白的时间不是浪费，它是在把注意力还给你自己。';

  var FEATURE_ROWS = [
    ['首页 / 今日推荐', 'pages/home/home', '话题管理'],
    ['随机话题练习', 'pages/topic-detail → prep → record → listen', '话题管理'],
    ['复述总结', 'pages/stories · story-detail · story-prep', '故事管理'],
    ['场景模拟（六大类宫格）', 'pages/home 宫格 → scenes → prep', '场景管理 / 场景大类管理'],
    ['AI 点评报告（五维雷达）', 'pages/report-load · report（参考答案内联）', '练习记录'],
    ['打卡 / 成长 / 趋势 / 记录', 'pages/growth · checkin', '看板 / 练习记录'],
    ['21 天计划', 'pages/growth 计划行', '用户（plan_start_date）'],
    ['会员兑换', 'pages/member', '兑换码'],
    ['我的', 'pages/me', '用户']
  ];

  /* ============================================================
   * 2. 工具函数
   * ============================================================ */

  function esc(value) {
    if (value === null || value === undefined) return '';
    return String(value).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function asArray(value) {
    if (Array.isArray(value)) return value;
    if (typeof value === 'string' && value.trim()) {
      try {
        var parsed = JSON.parse(value);
        if (Array.isArray(parsed)) return parsed;
      } catch (err) {
        return value.split(/[,，;；、\n]/).map(function (s) { return s.trim(); }).filter(Boolean);
      }
    }
    return [];
  }

  function pad2(n) { return (n < 10 ? '0' : '') + n; }

  function fmtClock(sec) {
    sec = Math.max(0, Math.floor(sec || 0));
    return Math.floor(sec / 60) + ':' + pad2(sec % 60);
  }

  function fmtDate(value) {
    var d = new Date(value);
    if (isNaN(d.getTime())) return value || '';
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }

  function fmtDateTime(value) {
    var d = new Date(value);
    if (isNaN(d.getTime())) return value || '';
    return fmtDate(d) + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  }

  function todayStr() {
    var d = new Date();
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }

  function greeting() {
    var h = new Date().getHours();
    if (h < 5) return '夜深了';
    if (h < 11) return '早上好';
    if (h < 14) return '中午好';
    if (h < 18) return '下午好';
    return '晚上好';
  }

  function deviceId() {
    var id = '';
    try { id = localStorage.getItem(DEVICE_KEY) || ''; } catch (err) { id = ''; }
    if (!id) {
      id = 'demo-' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
      try { localStorage.setItem(DEVICE_KEY, id); } catch (err) { /* 隐私模式忽略 */ }
    }
    return id;
  }

  function $(sel, root) { return (root || document).querySelector(sel); }

  function showToast(message) {
    var el = $('#toast');
    if (!el) return;
    el.textContent = message;
    el.classList.add('show');
    clearTimeout(showToast._t);
    showToast._t = setTimeout(function () { el.classList.remove('show'); }, 2600);
  }

  /* 主题（与 index.html 早期脚本同一套约定：localStorage > 系统偏好） */
  function currentTheme() {
    return document.documentElement.getAttribute('data-theme') || 'light';
  }
  function applyTheme(t) {
    document.documentElement.setAttribute('data-theme', t);
    try { localStorage.setItem('sk-theme', t); } catch (err) { /* 隐私模式 */ }
    var m = document.querySelector('meta[name="theme-color"]');
    if (m) m.setAttribute('content', t === 'dark' ? '#121714' : '#F4F3EF');
  }

  function skeleton() {
    return '<div class="loading"><div class="spinner"></div><span>正在准备演示数据…</span></div>';
  }

  function errorCard(message) {
    return '<div class="card"><h2>页面加载失败</h2><p class="small muted mt6">' +
      esc(message || '未知错误') + '</p><button class="btn block mt14" data-action="reload">重新加载</button></div>';
  }

  /* ============================================================
   * 3. 状态 / 网络 / 数据读取（失败回落 mock）
   * ============================================================ */

  var state = {
    token: '',
    user: null,
    online: false,
    sessionChecked: false,
    route: 'home',
    cache: {},
    homeTopicId: 1,
    homeTopic: null,
    stories: [],
    scenes: [],
    lastRoundId: null,
    report: null
  };

  var practice = null;
  var timers = [];

  function loadToken() {
    try { state.token = localStorage.getItem(TOKEN_KEY) || ''; } catch (err) { state.token = ''; }
  }

  function saveToken(token) {
    state.token = token || '';
    try {
      if (token) localStorage.setItem(TOKEN_KEY, token);
      else localStorage.removeItem(TOKEN_KEY);
    } catch (err) { /* ignore */ }
  }

  function every(fn, ms) {
    var id = setInterval(fn, ms);
    timers.push(id);
    return id;
  }

  function clearTimers() {
    timers.forEach(function (id) { clearInterval(id); });
    timers = [];
  }

  function sleep(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }

  async function api(path, options) {
    options = options || {};
    var headers = { 'Accept': 'application/json' };
    if (state.token) headers['Authorization'] = 'Bearer ' + state.token;
    var body = options.body;
    if (body && !(body instanceof FormData)) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(body);
    }
    var ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    var timer = null;
    if (ctrl) timer = setTimeout(function () { ctrl.abort(); }, options.timeout || 8000);
    try {
      var res = await fetch(path, {
        method: options.method || 'GET',
        headers: headers,
        body: body,
        signal: ctrl ? ctrl.signal : undefined,
        credentials: 'same-origin'
      });
      var text = await res.text();
      var data = null;
      try { data = text ? JSON.parse(text) : null; } catch (err) { data = null; }
      if (!res.ok) {
        var msg = data && data.error && data.error.message ? data.error.message : '请求失败（' + res.status + '）';
        var e = new Error(msg);
        e.status = res.status;
        e.code = data && data.error ? data.error.code : '';
        throw e;
      }
      return data;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async function ensureSession() {
    if (state.sessionChecked) return state.online;
    state.sessionChecked = true;
    if (state.token) {
      try {
        var me = await api('/v1/me', { timeout: 4000 });
        state.user = me && me.user ? me.user : null;
        state.online = true;
        return true;
      } catch (err) {
        saveToken('');
      }
    }
    try {
      var login = await api('/v1/auth/dev-login', {
        method: 'POST',
        body: { device_id: deviceId() },
        timeout: 4000
      });
      if (login && login.token) {
        saveToken(login.token);
        state.user = login.user || null;
        state.online = true;
        return true;
      }
    } catch (err) { /* 未开启 dev-login：演示模式 */ }
    state.online = false;
    return false;
  }

  function mockHome() {
    var topic = MOCK.topics[0];
    return {
      demo: true,
      streak: 3,
      daily_topic: Object.assign({}, topic, { ref_answer: '' }),
      modules: Object.keys(MODULE_META).map(function (key) {
        return { key: key, title: MODULE_META[key].label, description: MODULE_META[key].desc };
      }),
      scenes: MOCK.scenes,
      scene_categories: SCENE_CATS,
      member_banner: {
        is_member: false,
        free_remaining: 1,
        member_today_left: 0,
        text: '免费体验 1 次 AI 点评，录音和重录都不扣次数'
      },
      plan: { started: true, day: 6, total_days: 21, start_date: '' }
    };
  }

  async function loadHome() {
    if (state.cache.home) return state.cache.home;
    await ensureSession();
    if (state.online) {
      try {
        var data = await api('/v1/home');
        state.cache.home = data;
        return data;
      } catch (err) {
        state.online = false;
      }
    }
    state.cache.home = mockHome();
    return state.cache.home;
  }

  async function loadTopic(id) {
    await ensureSession();
    if (state.online) {
      try {
        var data = await api('/v1/topics/' + encodeURIComponent(id));
        if (data && data.topic) return data.topic;
      } catch (err) { /* fall through */ }
    }
    return MOCK.topics.filter(function (t) { return String(t.id) === String(id); })[0] || MOCK.topics[0];
  }

  async function loadStories() {
    await ensureSession();
    if (state.online) {
      try {
        var data = await api('/v1/stories');
        if (data && Array.isArray(data.stories)) {
          state.stories = data.stories;
          return data.stories;
        }
      } catch (err) { /* fall through */ }
    }
    state.stories = MOCK.stories;
    return MOCK.stories;
  }

  // 话题列表（自由论述模块列表页；2026-12-03 批次C 新端点 GET /v1/topics）
  async function loadTopics() {
    await ensureSession();
    if (state.online) {
      try {
        var data = await api('/v1/topics?limit=20');
        if (data && Array.isArray(data.topics) && data.topics.length) {
          state.topics = data.topics;
          return data.topics;
        }
      } catch (err) { /* fall through */ }
    }
    state.topics = MOCK.topics;
    return MOCK.topics;
  }

  async function loadScenes() {
    await ensureSession();
    if (state.online) {
      try {
        var data = await api('/v1/scenes');
        if (data && Array.isArray(data.scenes)) {
          state.scenes = data.scenes;
          return data.scenes;
        }
      } catch (err) { /* fall through */ }
    }
    state.scenes = MOCK.scenes;
    return MOCK.scenes;
  }

  async function loadGrowth() {
    await ensureSession();
    if (state.online) {
      try {
        var data = await api('/v1/growth/summary');
        if (data && Array.isArray(data.calendar)) return data;
      } catch (err) { /* fall through */ }
    }
    return mockGrowth();
  }

  function mockGrowth() {
    var now = new Date();
    var year = now.getFullYear();
    var month = now.getMonth();
    var days = new Date(year, month + 1, 0).getDate();
    var today = now.getDate();
    var checked = {};
    [Math.max(1, today - 4), Math.max(1, today - 2), Math.max(1, today - 1), today].forEach(function (d) { checked[d] = true; });
    var calendar = [];
    for (var d = 1; d <= days; d++) {
      var dateStr = year + '-' + pad2(month + 1) + '-' + pad2(d);
      calendar.push({
        date: dateStr,
        checked: !!checked[d],
        is_today: d === today,
        in_plan: d <= today,
        future: d > today
      });
    }
    return { month: year + '-' + pad2(month + 1), streak: 3, total_rounds: 7, avg_score: 71, calendar: calendar };
  }

  /* ============================================================
   * 4. 顶栏 / 路由
   * ============================================================ */

  function setTop(options) {
    options = options || {};
    var top = $('#topbar');
    var html = '';
    if (options.back) {
      html += '<a class="back" href="' + esc(options.back) + '" aria-label="返回">‹</a>';
    }
    html += '<div class="tb-main"><h1 class="tb-title">' + esc(options.title || '九言表达训练') + '</h1>';
    if (options.sub) html += '<p class="tb-sub">' + esc(options.sub) + '</p>';
    html += '</div>';
    html += '<div class="tb-right">' + (options.right || '') + '</div>';
    top.innerHTML = html;
  }

  function updateTabs() {
    var map = {
      home: 'home',
      topic: 'home', prep: 'home', record: 'home', listen: 'home', report: 'home',
      stories: 'home', scenes: 'home',
      growth: 'growth', me: 'me'
    };
    var active = map[state.route] || 'home';
    Array.prototype.forEach.call(document.querySelectorAll('.tab'), function (el) {
      el.classList.toggle('active', el.getAttribute('data-tab') === active);
    });
  }

  var ROUTES = [
    { name: 'home', re: /^\/home$/, view: viewHome },
    { name: 'practice', re: /^\/practice\/([\w-]+)$/, view: viewPractice },
    { name: 'topic', re: /^\/topic\/([\w-]+)$/, view: viewTopic },
    { name: 'prep', re: /^\/prep$/, view: viewPrep },
    { name: 'record', re: /^\/record$/, view: viewRecord },
    { name: 'listen', re: /^\/listen$/, view: viewListen },
    { name: 'report', re: /^\/report\/([\w-]+)$/, view: viewReport },
    { name: 'stories', re: /^\/stories$/, view: viewStories },
    { name: 'scenes', re: /^\/scenes$/, view: viewScenes },
    { name: 'growth', re: /^\/growth$/, view: viewGrowth },
    { name: 'me', re: /^\/me$/, view: viewMe }
  ];

  var renderSeq = 0;

  async function render() {
    var seq = ++renderSeq;
    cleanupView();
    var raw = (location.hash || '#/home').replace(/^#/, '') || '/home';
    var path = raw.split('?')[0];
    var matched = null;
    var params = null;
    for (var i = 0; i < ROUTES.length; i++) {
      var m = path.match(ROUTES[i].re);
      if (m) { matched = ROUTES[i]; params = m; break; }
    }
    if (!matched) {
      location.replace('#/home');
      return;
    }
    state.route = matched.name;
    updateTabs();
    var main = $('#main');
    if (!state.cache.home || state.route !== 'home') main.innerHTML = skeleton();
    try {
      var out = await matched.view(params);
      if (seq !== renderSeq) return;
      main.innerHTML = out.html;
      if (out.mount) out.mount();
      main.scrollTop = 0;
    } catch (err) {
      if (seq !== renderSeq) return;
      main.innerHTML = errorCard(err && err.message ? err.message : '');
    }
  }

  function navigate(hash) {
    if (location.hash === hash) {
      render();
    } else {
      location.hash = hash;
    }
  }

  /* ============================================================
   * 5. 练习过程
   * ============================================================ */

  function startPractice(module, refId, title, extra) {
    practice = Object.assign({
      module: module,
      refId: refId,
      title: title || MODULE_META[module].label,
      body: '',
      hint: '',
      prepNotes: '',
      roundId: null,
      duration: 0,
      demoRecord: false,
      audioUrl: null,
      blob: null,
      transcript: '',
      demo: !state.online
    }, extra || {});
    state.report = null;
    navigate('#/prep');
  }

  var rec = {
    active: false,
    demo: false,
    startedAt: 0,
    stream: null,
    mr: null,
    chunks: [],
    liveTimer: null
  };

  function recordButton() { return $('#micBtn'); }

  function setRecordUI() {
    var btn = recordButton();
    var wave = $('#wave');
    if (!btn || !wave) return;
    if (rec.active) {
      btn.classList.add('on');
      btn.textContent = '结束录音';
      wave.classList.add('live');
      wave.classList.toggle('demo', rec.demo);
    } else {
      btn.classList.remove('on');
      btn.textContent = '开始录音';
      wave.classList.remove('live', 'demo');
    }
  }

  function tickRecord() {
    var timerEl = $('#recTimer');
    if (!timerEl || !rec.active) return;
    var elapsed = (Date.now() - rec.startedAt) / 1000;
    if (rec.demo) {
      var simulated = Math.min(60, elapsed * 10);
      timerEl.textContent = fmtClock(simulated);
      timerEl.classList.toggle('warn', simulated < 60);
      var hintEl = $('#recHint');
      if (hintEl) hintEl.textContent = '演示模式：模拟录音中，还剩 ' + Math.ceil(60 - simulated) + ' 秒（真实录音需要允许麦克风权限）';
      if (simulated >= 60) {
        finishDemoRecording(68);
      }
      return;
    }
    var sec = Math.floor(elapsed);
    timerEl.textContent = fmtClock(sec);
    timerEl.classList.toggle('warn', sec < 60);
    var hint = $('#recHint');
    if (hint) {
      hint.textContent = sec < 60
        ? '录音不足 60 秒，继续说一会儿（当前 ' + sec + ' 秒）'
        : '已经可以说结束录音了，建议讲到 ' + (sec < 90 ? '90 秒以上更有内容' : '2 分钟左右，观点更完整');
    }
  }

  async function startRecording() {
    if (rec.active) return;
    rec.chunks = [];
    rec.stream = null;
    rec.mr = null;
    rec.demo = false;

    if (practice.roundId == null && state.online) {
      createRoundQuietly();
    }

    var stream = null;
    try {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || typeof MediaRecorder !== 'function') {
        throw new Error('media api unavailable');
      }
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (err) {
      startDemoRecording();
      return;
    }

    rec.stream = stream;
    rec.chunks = [];
    try {
      var mr = new MediaRecorder(stream);
      mr.ondataavailable = function (e) {
        if (e.data && e.data.size) rec.chunks.push(e.data);
      };
      mr.onstop = function () {
        finalizeRealRecording();
      };
      mr.start();
      rec.mr = mr;
    } catch (err) {
      startDemoRecording();
      return;
    }

    rec.active = true;
    rec.startedAt = Date.now();
    setRecordUI();
    var note = $('#modeNote');
    if (note) {
      note.hidden = false;
      note.textContent = '正在录音。浏览器不做实时转写，提交点评时会使用演示转写文本。';
    }
    rec.liveTimer = every(tickRecord, 250);
  }

  function startDemoRecording() {
    if (rec.stream) {
      rec.stream.getTracks().forEach(function (t) { t.stop(); });
      rec.stream = null;
    }
    rec.demo = true;
    rec.active = true;
    rec.startedAt = Date.now();
    setRecordUI();
    var timerEl = $('#recTimer');
    if (timerEl) {
      timerEl.textContent = '0:00';
      timerEl.classList.add('warn');
    }
    var note = $('#modeNote');
    if (note) {
      note.hidden = false;
      note.textContent = '演示模式：模拟录音。浏览器或当前环境不支持麦克风录音，这里按 60 秒模拟一段表达。';
    }
    rec.liveTimer = every(tickRecord, 200);
    showToast('未获取到麦克风，已切换为演示模式：模拟录音');
  }

  function finalizeRealRecording() {
    var elapsed = (Date.now() - rec.startedAt) / 1000;
    var blob = new Blob(rec.chunks, { type: (rec.mr && rec.mr.mimeType) || 'audio/webm' });
    if (rec.stream) {
      rec.stream.getTracks().forEach(function (t) { t.stop(); });
      rec.stream = null;
    }
    rec.active = false;
    if (practice.audioUrl) URL.revokeObjectURL(practice.audioUrl);
    practice.blob = blob;
    practice.audioUrl = URL.createObjectURL(blob);
    practice.duration = Math.round(elapsed);
    practice.transcript = ''; // 真实链路：留空由服务端自动转写（2026-12-03 批次C）
    practice.demoRecord = true;
    navigate('#/listen');
  }

  function finishDemoRecording(duration) {
    if (!rec.active) return;
    rec.active = false;
    rec.demo = false;
    clearInterval(rec.liveTimer);
    practice.blob = null;
    practice.audioUrl = null;
    practice.duration = duration;
    practice.transcript = ''; // 同上：服务端自动转写
    practice.demoRecord = true;
    navigate('#/listen');
  }

  function stopRecording() {
    if (!rec.active) return;
    var elapsed = (Date.now() - rec.startedAt) / 1000;
    if (rec.demo) {
      finishDemoRecording(68);
      return;
    }
    if (elapsed < 60) {
      showToast('录音不足 60 秒，再说一会儿（本轮不计入有效练习）');
      return;
    }
    clearInterval(rec.liveTimer);
    if (rec.mr && rec.mr.state !== 'inactive') {
      try {
        rec.mr.stop();
      } catch (err) {
        finalizeRealRecording();
      }
    } else {
      finalizeRealRecording();
    }
  }

  function stopRecordingSilently() {
    if (rec.liveTimer) clearInterval(rec.liveTimer);
    if (rec.mr && rec.mr.state && rec.mr.state !== 'inactive') {
      rec.mr.onstop = null;
      try { rec.mr.stop(); } catch (err) { /* ignore */ }
    }
    if (rec.stream) {
      rec.stream.getTracks().forEach(function (t) { t.stop(); });
      rec.stream = null;
    }
    rec.active = false;
    rec.demo = false;
  }

  function createRoundQuietly() {
    if (!practice || practice.roundId != null) return;
    api('/v1/practice/rounds', {
      method: 'POST',
      body: { module: practice.module, ref_id: practice.refId }
    }).then(function (data) {
      if (data && data.round && data.round.id) {
        practice.roundId = data.round.id;
        state.lastRoundId = data.round.id;
      }
    }).catch(function () { /* 演示模式忽略 */ });
  }

  function mockReport(seed) {
    var idx = Math.abs(Number(seed) || 0) % MOCK.reports.length;
    return JSON.parse(JSON.stringify(MOCK.reports[idx]));
  }

  function useMockReport(notice) {
    var seed = practice ? (practice.title || '').length + (practice.duration || 0) : 0;
    var idx = seed % MOCK.reports.length;
    var report = mockReport(idx);
    if (!report.ref_answer && practice && practice.body) report.ref_answer = practice.body;
    state.report = { data: report, demo: true, roundId: null, demoId: 'demo-' + (idx + 1) };
    if (notice) showToast(notice);
    navigate('#/report/demo-' + (idx + 1));
  }

  async function submitReview(btn) {
    if (btn) { btn.disabled = true; btn.textContent = '上传中…'; }
    try {
      if (!state.online || !practice || practice.roundId == null || !practice.blob) {
        useMockReport('演示模式：未上传音频，已生成演示报告');
        return;
      }
      var fd = new FormData();
      var fileName = 'segment1.mp3';
      var file = new File([practice.blob], fileName, { type: 'audio/mpeg' });
      fd.append('audio', file);
      // 2026-12-03 批次C：转写真实化——留空由服务端自动 ASR；手动补写则用手动文本
      var tEdit = document.getElementById('transcript-edit');
      fd.append('transcript', (tEdit && tEdit.value.trim()) || practice.transcript || '');
      fd.append('client_duration_sec', String(practice.duration || 60));
      await api('/v1/practice/rounds/' + practice.roundId + '/finish', {
        method: 'POST',
        body: fd,
        timeout: 40000
      });
      await api('/v1/practice/rounds/' + practice.roundId + '/review', {
        method: 'POST',
        body: {},
        timeout: 60000
      });
      if (btn) btn.textContent = 'AI 正在点评…';
      for (var i = 0; i < 24; i++) {
        await sleep(2000);
        var data = await api('/v1/practice/rounds/' + practice.roundId);
        if (data && data.report) {
          state.report = { data: data.report, demo: false, roundId: practice.roundId };
          navigate('#/report/' + practice.roundId);
          return;
        }
        if (data && data.round && data.round.status === 'failed') {
          throw new Error('点评失败，次数已自动归还');
        }
      }
      throw new Error('点评超时，可稍后在练习记录里查看');
    } catch (err) {
      var reason = err && err.message ? err.message : '提交失败';
      useMockReport(reason + '，已切换演示报告');
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = '提交 AI 点评'; }
    }
  }

  /* ============================================================
   * 6. 页面：首页
   * ============================================================ */

  // 首页八卡：顺序/文案来自交接件 bank.modules（禁改），点击进入 #/practice/:id
  function renderPracCards() {
    return PRAC_MODULES.map(function (m) {
      return '<a class="module-card prac" href="#/practice/' + esc(m.id) + '">' +
        '<span class="module-ico">' + esc(m.name.charAt(0)) + '</span>' +
        '<span class="module-arrow">›</span>' +
        '<h3>' + esc(m.name) + '</h3>' +
        '<p>' + esc(m.line1) + '，' + esc(m.line2) + '</p>' +
        '</a>';
    }).join('');
  }

  function renderDailyTopic(topic) {
    var tags = asArray(topic.tags);
    return '<div class="card topic-card" id="dailyTopic">' +
      '<div class="row between"><p class="eyebrow">每日推荐话题</p>' +
      '<span class="tag orange">约 1–3 分钟</span></div>' +
      '<h2 class="topic-title">' + esc(topic.title) + '</h2>' +
      '<p class="topic-body">' + esc(topic.body) + '</p>' +
      '<div class="chips mt10">' + tags.map(function (t) { return '<span class="tag plain">' + esc(t) + '</span>'; }).join('') + '</div>' +
      '<div class="topic-actions">' +
      '<button class="btn ghost" data-action="swap-topic">换一题</button>' +
      '<button class="btn" data-action="start-daily">就练这题</button>' +
      '</div></div>';
  }

  async function viewHome() {
    var home = await loadHome();
    var topic = home.daily_topic || MOCK.topics[0];
    state.homeTopicId = topic.id;
    state.homeTopic = topic;
    var modules = null; // 八卡由 PRAC_MODULES 正本驱动（home.modules 接口字段保留兼容）
    void modules;
    // 审查 S1：/v1/home 不再下发场景全量（scene_counts 计数代替），demo 场景池走 loadScenes
    var scenes = asArray(home.scenes);
    var sceneTotal = 0;
    if (home.scene_counts) {
      Object.keys(home.scene_counts).forEach(function (k) { sceneTotal += home.scene_counts[k]; });
    }
    var banner = home.member_banner || {};
    var streak = Number(home.streak) || 0;
    var freeLeft = banner.free_remaining == null ? 1 : banner.free_remaining;

    setTop({
      title: '九言表达训练',
      sub: greeting() + '，今天也开口说说',
      right: '<span class="streak-pill">连续 <b>' + esc(streak) + '</b> 天</span>'
    });

    var html = '<div class="fade-in">';

    html += '<section class="hero">' +
      '<div class="row between"><p class="eyebrow">每日练习</p><span class="streak-pill">已坚持 ' + esc(streak) + ' 天</span></div>' +
      '<h1>' + esc(greeting()) + '，用一分钟把想法说完整</h1>' +
      '<p class="hero-sub">录音、重录、试听全部免费；提交 AI 点评才消耗次数。</p>' +
      '<div class="hero-stats">' +
      '<div class="hero-stat"><b>' + esc(streak) + '</b><span>连续打卡</span></div>' +
      '<div class="hero-stat"><b>' + esc(freeLeft) + '</b><span>免费点评</span></div>' +
      '</div></section>';

    html += '<div class="section-head"><h2>今日推荐练习</h2><span class="tiny">约 10 分钟</span></div>';
    html += renderDailyTopic(topic);

    html += '<div class="section-head"><h2>开口练习</h2><span class="tiny">八种练法 · 选一个开始</span></div>';
    html += '<div class="module-grid eight">' + renderPracCards() + '</div>';

    html += '<div class="section-head"><h2>场景模拟</h2><a href="#/scenes">全部场景 ›</a></div>';
    html += '<p class="tiny mt6">六类实战场景共 ' + esc(sceneTotal || 30) + ' 个，对方先开口，你来接话；点上方“职场沟通”等卡片可直达对应类别。</p>';

    html += '<div class="banner mt14">' +
      '<span class="banner-ico">' + (banner.is_member ? '会' : '免') + '</span>' +
      '<div class="grow"><h3>' + (banner.is_member ? '会员权益生效中' : '解锁每天 10 次 AI 点评') + '</h3>' +
      '<p>' + esc(banner.text || '年卡 ¥59 · 双年卡 ¥99 · 兑换码即刻生效') + '</p></div>' +
      '<a class="btn small" href="#/me">去兑换</a></div>';

    html += '<details class="disclosure"><summary>功能清单对照表（模块 · 小程序页面 · 后台入口）</summary>' +
      '<div class="disclosure-body" style="white-space:normal">' +
      '<p class="tiny">本页为 H5 演示站，页面名对应 miniprogram/ 下的真实页面；后台入口对应 /admin/ 后台的侧栏模块。</p>' +
      '<table class="checklist"><thead><tr><th style="width:31%">学员模块</th><th style="width:40%">小程序页面</th><th style="width:29%">后台入口</th></tr></thead><tbody>' +
      FEATURE_ROWS.map(function (r) {
        return '<tr><td>' + esc(r[0]) + '</td><td><code>' + esc(r[1]) + '</code></td><td>' + esc(r[2]) + '</td></tr>';
      }).join('') +
      '</tbody></table></div></details>';

    html += '<p class="footer-note">H5 演示站 · 零构建 vanilla JS · 数据优先来自 /v1，接口不可用时使用内置演示数据' +
      (state.online ? '' : '<br><span class="demo-badge">演示模式</span>') + '</p>';
    html += '</div>';

    return { html: html };
  }

  /* ============================================================
   * 7. 页面：话题 / 准备 / 录音 / 试听 / 报告
   * ============================================================ */

  // 八模块入口页（2026-12-03 批次C）：retell=复述题 / opinion=话题题 / 六场景类=该类场景
  async function viewPractice(params) {
    var mod = PRAC_MODULES.filter(function (m) { return m.id === params[1]; })[0];
    if (!mod) { location.replace('#/home'); return { html: '' }; }
    setTop({ title: mod.name, sub: mod.line1 + '，' + mod.line2, back: '#/home' });
    var html = '<div class="fade-in">';

    if (mod.type === 'scene') {
      var scenes = await loadScenes();
      var pool = scenes.length ? scenes : (state.scenes && state.scenes.length ? state.scenes : MOCK.scenes);
      var list = pool.filter(function (sc) { return sc.category === mod.cat; });
      html += '<p class="tiny mt6">' + esc(mod.cat) + ' · ' + list.length + ' 个场景；AI 扮演对方先开口，你口头回应。也可直接抽一题开练。</p>';
      html += '<button class="btn block mt10" data-action="random-scene" data-cat="' + esc(mod.cat) + '">随机练一题</button>';
      html += list.map(function (sc) {
        var tips = asArray(sc.tips);
        return '<div class="card scene-item mt14">' +
          '<div class="row between"><h3>' + esc(sc.title) + '</h3><span class="tag plain">' + esc(mod.cat) + '</span></div>' +
          '<p class="scene-desc">' + esc(sc.description) + '</p>' +
          (sc.opener ? '<div class="opener"><b>对方说</b>' + esc(sc.opener) + '</div>' : '') +
          (tips.length ? '<div class="tip-chips">' + tips.map(function (t) { return '<span class="tag">' + esc(t) + '</span>'; }).join('') + '</div>' : '') +
          '<button class="btn ghost block mt10" data-action="start-scene" data-id="' + esc(sc.id) + '" data-title="' + esc(sc.title) + '">进入这个场景</button>' +
          '</div>';
      }).join('');
      html += '</div>';
      return { html: html };
    }

    // retell / opinion：题目卡列表 + 随机一题
    var items = mod.type === 'story' ? await loadStories() : await loadTopics();
    html += '<p class="tiny mt6">' + (mod.type === 'story'
      ? '读一遍材料，用自己的话复述核心内容；建议说 60–90 秒。'
      : '就一个话题亮出你的观点并说清理由；建议说 60–90 秒。') + '</p>';
    html += '<button class="btn block mt10" data-action="random-prac" data-type="' + esc(mod.type) + '">随机练一题</button>';
    html += items.map(function (it, i) {
      var bodyTxt = mod.type === 'story' ? (asArray(it.questions)[0] || '用自己的话复述全文') : it.body;
      return '<div class="card mt14">' +
        '<div class="row between"><p class="eyebrow">第 ' + esc(i + 1) + ' 题</p>' +
        '<span class="tag orange">' + (mod.type === 'story' ? esc(it.level || '复述') : '约 1–3 分钟') + '</span></div>' +
        '<h3 class="mt6">' + esc(it.title) + '</h3>' +
        '<p class="scene-desc mt6">' + esc(String(bodyTxt).slice(0, 120)) + '</p>' +
        '<button class="btn ghost block mt10" data-action="start-prac" data-type="' + esc(mod.type) + '" data-id="' + esc(it.id) + '">开始练</button>' +
        '</div>';
    }).join('');
    html += '</div>';
    return { html: html };
  }

  async function viewTopic(params) {
    var topic = await loadTopic(params[1]);
    state.homeTopicId = topic.id;
    var tags = asArray(topic.tags);
    setTop({ title: '话题详情', sub: '第 1 步 / 4 · 读题', back: '#/home' });

    var html = '<div class="fade-in">' +
      '<div class="card">' +
      '<div class="chips">' + tags.map(function (t) { return '<span class="tag">' + esc(t) + '</span>'; }).join('') +
      '<span class="tag orange">建议 60–180 秒</span></div>' +
      '<h1 class="mt10">' + esc(topic.title) + '</h1>' +
      '<p class="topic-full-body mt10">' + esc(topic.body) + '</p>' +
      '</div>' +
      '<div class="hint-box"><b>开口前提醒：</b>5–10 秒内开口，卡住时换角度 / 举例 / 说感受 / 追问 / 总结，别退出。</div>' +
      (topic.hint ? '<details class="disclosure mt14"><summary>展开方向提示</summary><div class="disclosure-body">' + esc(topic.hint) + '</div></details>' : '') +
      '<button class="btn block mt14" data-action="start-topic" data-id="' + esc(topic.id) + '">开始准备（30 秒）</button>' +
      '<p class="footer-note">录音与重录免费，提交点评时才消耗 1 次额度。</p>' +
      '</div>';
    return { html: html };
  }

  async function viewPrep() {
    if (!practice) {
      practice = {
        module: 'topic', refId: 1, title: MOCK.topics[0].title, body: MOCK.topics[0].body,
        hint: MOCK.topics[0].hint, prepNotes: MOCK.topics[0].hint, roundId: null,
        duration: 0, demoRecord: false, audioUrl: null, blob: null, transcript: '', demo: !state.online
      };
    }
    var meta = MODULE_META[practice.module] || MODULE_META.topic;
    setTop({ title: '准备一下', sub: '第 2 步 / 4 · ' + meta.label, back: '#/home' });

    var notes = practice.prepNotes || practice.hint || '先在心里过一遍结构：先说什么，再举哪个例子，最后怎么收住。';
    var html = '<div class="fade-in">' +
      '<div class="card">' +
      '<p class="eyebrow">' + esc(meta.label) + '</p>' +
      '<h2 class="mt6">' + esc(practice.title) + '</h2>' +
      '<div class="countdown-wrap"><div class="countdown" id="countdown">30<small>s</small></div>' +
      '<p class="tiny mt6">倒计时结束会自动进入录音页，也可以直接跳过</p></div>' +
      '<details class="disclosure" open><summary>方向提示</summary><div class="disclosure-body">' + esc(notes) + '</div></details>' +
      '</div>' +
      '<div class="row mt14">' +
      '<button class="btn ghost grow" data-action="start-record">直接开始录音</button>' +
      '<button class="btn grow" data-action="start-record">准备好了</button>' +
      '</div>' +
      '<p class="footer-note">最低 60 秒才算有效；上限 3 分钟。</p>' +
      '</div>';

    return {
      html: html,
      mount: function () {
        var left = 30;
        var el = $('#countdown');
        every(function () {
          left -= 1;
          if (!el || !document.body.contains(el)) return;
          if (left <= 0) {
            clearTimers();
            el.innerHTML = '0<small>s</small>';
            showToast('准备时间到，开始录音');
            navigate('#/record');
            return;
          }
          el.innerHTML = left + '<small>s</small>';
        }, 1000);
      }
    };
  }

  function viewRecord() {
    if (!practice) return viewPrep();
    var meta = MODULE_META[practice.module] || MODULE_META.topic;
    setTop({ title: '录音表达', sub: '第 3 步 / 4 · ' + meta.label, back: '#/prep' });
    var bars = '';
    for (var i = 0; i < 22; i++) bars += '<i></i>';
    var html = '<div class="fade-in">' +
      '<div class="card record-card">' +
      '<p class="eyebrow">' + esc(meta.label) + '</p>' +
      '<h2 class="mt6">' + esc(practice.title) + '</h2>' +
      '<div class="record-timer" id="recTimer">0:00</div>' +
      '<p class="record-sub">最低 60 秒 · 上限 3:00</p>' +
      '<div class="wave" id="wave">' + bars + '</div>' +
      '<div class="record-actions">' +
      '<button class="mic-btn" id="micBtn" type="button" data-action="toggle-record">开始录音</button>' +
      '<p class="tiny" id="recHint">点击麦克风开始，浏览器会请求麦克风权限</p>' +
      '</div>' +
      '<div class="record-note" id="modeNote" hidden></div>' +
      '</div>' +
      '<div class="row mt14"><button class="btn ghost grow" data-action="abandon-record">放弃本轮</button></div>' +
      '<p class="footer-note">录音只保存在本机浏览器内；H5 演示站不上传音频，提交点评时走演示报告。</p>' +
      '</div>';
    return {
      html: html,
      mount: function () {
        setRecordUI();
      }
    };
  }

  function viewListen() {
    if (!practice) return viewHome();
    var meta = MODULE_META[practice.module] || MODULE_META.topic;
    setTop({ title: '试听与提交', sub: '第 4 步 / 4 · ' + meta.label, back: '#/record' });
    var player = practice.audioUrl
      ? '<audio controls src="' + esc(practice.audioUrl) + '"></audio>'
      : '<div class="grow"><div class="tiny">演示音频（模拟 68 秒）</div>' +
        '<div class="progress mt6"><i style="width:100%"></i></div></div>';
    var html = '<div class="fade-in">' +
      '<div class="card">' +
      '<div class="row between"><p class="eyebrow">本轮录音</p>' +
      '<span class="tag">' + esc(fmtClock(practice.duration)) + '</span></div>' +
      '<div class="audio-box mt10">' +
      '<span class="ab-ico">▶</span>' + player + '</div>' +
      '<details class="disclosure mt14" open><summary>转写文本</summary>' +
      '<div class="disclosure-body">' +
      (practice.demoRecord
        ? '<div class="transcript">' + esc(SIM_TRANSCRIPT) + '</div>' +
          '<p class="tiny mt6">演示模式：文本为模拟数据。小程序端由微信同声传译插件实时生成。</p>'
        : '<textarea id="transcript-edit" class="transcript-edit" rows="4" placeholder="留空＝提交后自动语音转写（推荐）。如果自动转写不准，也可以在这里手动补写你说的内容。"></textarea>' +
          '<p class="tiny mt6">提交后由服务端自动把录音转成文字再交给 AI 点评；不填也可以。</p>') +
      '</div></details>' +
      '</div>' +
      (practice.demoRecord ? '<div class="row mt10"><span class="demo-badge">演示模式</span><span class="tiny">本轮音频/转写为模拟数据</span></div>' : '') +
      '<button class="btn block mt14" data-action="submit-review">提交 AI 点评</button>' +
      '<button class="btn ghost block mt10" data-action="retry-record">重录一遍</button>' +
      '<p class="footer-note">提交会消耗 1 次点评额度；录音、重录、试听都不扣次数。</p>' +
      '</div>';
    return { html: html };
  }

  function renderRadar(dims) {
    if (!dims || dims.length < 3) return '';
    var n = dims.length;
    var size = 250, cx = size / 2, cy = size / 2 + 4, r = 78;
    var pt = function (i, rr) {
      var a = (Math.PI * 2 * i) / n - Math.PI / 2;
      return (cx + rr * Math.cos(a)).toFixed(1) + ',' + (cy + rr * Math.sin(a)).toFixed(1);
    };
    var svg = '';
    [1, 2, 3].forEach(function (k) {
      var pts = [];
      for (var i = 0; i < n; i++) pts.push(pt(i, (r * k) / 3));
      svg += '<polygon class="rd-grid" points="' + pts.join(' ') + '"/>';
    });
    for (var i = 0; i < n; i++) {
      var xy = pt(i, r).split(',');
      svg += '<line class="rd-axis" x1="' + cx + '" y1="' + cy + '" x2="' + xy[0] + '" y2="' + xy[1] + '"/>';
    }
    var vals = [];
    for (var i = 0; i < n; i++) {
      var sc = Math.max(4, Math.min(100, Number(dims[i].score) || 0));
      vals.push(pt(i, (r * sc) / 100));
    }
    svg += '<polygon class="rd-area" points="' + vals.join(' ') + '"/>';
    dims.forEach(function (d, i) {
      var a = (Math.PI * 2 * i) / n - Math.PI / 2;
      var lx = cx + (r + 20) * Math.cos(a);
      var ly = cy + (r + 17) * Math.sin(a);
      var anchor = Math.abs(Math.cos(a)) < 0.35 ? 'middle' : (Math.cos(a) > 0 ? 'start' : 'end');
      svg += '<text class="rd-label" x="' + lx.toFixed(1) + '" y="' + ly.toFixed(1) + '" text-anchor="' + anchor + '">' +
        esc((d.label || d.key) + ' ' + Math.round(Number(d.score) || 0)) + '</text>';
    });
    var padX = 40, padY = 12; // 留出标签外扩空间，窄屏不裁切（配合 .radar-wrap svg 缩放）
    return '<div class="radar-wrap"><svg viewBox="-' + padX + ' -' + padY + ' ' + (size + padX * 2) + ' ' + (size + padY * 2) + '" role="img" aria-label="五维雷达">' + svg + '</svg></div>';
  }

  function renderDimRows(dims) {
    return dims.map(function (d) {
      var score = Math.max(0, Math.min(100, Number(d.score) || 0));
      return '<div class="dim-row">' +
        '<span class="dim-label">' + esc(d.label || d.key) + '</span>' +
        '<span class="dim-bar"><i style="width:' + score + '%"></i></span>' +
        '<span class="dim-score">' + score + '</span>' +
        '</div>';
    }).join('');
  }

  async function viewReport(params) {
    var id = params[1];
    var entry = null;
    if (/^\d+$/.test(id)) {
      if (state.report && String(state.report.roundId) === String(id)) {
        entry = state.report;
      } else {
        await ensureSession();
        if (state.online) {
          try {
            var data = await api('/v1/practice/rounds/' + id);
            if (data && data.report) entry = { data: data.report, demo: false, roundId: data.report.round_id || id };
          } catch (err) { /* fall through */ }
        }
      }
      if (!entry) {
        var mockIdx = (Number(id) % MOCK.reports.length + MOCK.reports.length) % MOCK.reports.length;
        entry = { data: MOCK.reports[mockIdx], demo: true, roundId: null };
      }
    } else if (state.report && state.report.demoId === id) {
      entry = state.report;
    } else {
      var n = parseInt(id.replace(/^demo-/, ''), 10);
      var idx = isNaN(n) ? 0 : Math.max(0, Math.min(MOCK.reports.length - 1, n - 1));
      entry = { data: MOCK.reports[idx], demo: true, roundId: null, demoId: 'demo-' + (idx + 1) };
    }

    var report = entry.data || {};
    var dims = Array.isArray(report.dims) ? report.dims : [];
    var total = Math.max(0, Math.min(100, Number(report.total) || 0));
    var demo = !!entry.demo;
    var roundLabel = entry.roundId ? '第 ' + esc(entry.roundId) + ' 轮' : '演示报告';

    setTop({
      title: 'AI 点评报告',
      sub: roundLabel,
      back: '#/home',
      right: demo ? '<span class="demo-badge">演示模式</span>' : ''
    });

    var html = '<div class="fade-in">' +
      '<div class="card">' +
      '<div class="report-head">' +
      '<div class="score-ring" style="--p:' + total + '"><span class="sr-inner"><span class="sr-num">' + total + '</span><span class="sr-unit">总分</span></span></div>' +
      '<div class="grow"><p class="eyebrow">本轮徽章</p>' +
      '<div class="badge-text">' + esc(report.badge || '勇敢开口了') + '</div>' +
      '<p class="ai-note mt6">内容由 AI 生成，仅供参考</p>' +
      '<p class="tiny mt6">' + (practice ? esc(practice.title) + ' · ' + esc(fmtClock(practice.duration)) : '演示数据') + '</p>' +
      '</div></div>' +
      (demo ? '<div class="row mt10"><span class="demo-badge">演示模式</span><span class="tiny">未连接后端或点评未完成，以下为样例报告</span></div>' : '') +
      '<hr class="divider">' +
      '<p class="eyebrow">五维雷达</p>' +
      renderRadar(dims) +
      '<div class="dim-list mt6">' + renderDimRows(dims) + '</div>' +
      '</div>' +

      '<div class="card feedback"><h3>这次做得好</h3><p>' + esc(report.praise || '') + '</p></div>' +
      '<div class="card feedback orange"><h3>最重要的一个改进</h3><p>' + esc(report.improvement || '') + '</p></div>' +
      (report.quote ? '<div class="quote-block">' + esc(report.quote) + '</div>' : '') +
      '<div class="card"><h3>下一轮提示</h3><p class="small mt6">' + esc(report.next_tip || '') + '</p></div>' +

      '<details class="disclosure"><summary>参考答案（不是标准答案）</summary>' +
      '<div class="disclosure-body">' + esc(report.ref_answer || '') + '</div></details>' +

      '<div class="report-actions mt14">' +
      '<button class="btn" data-action="practice-again">按建议再练一次</button>' +
      '<button class="btn accent" data-action="checkin">完成打卡</button>' +
      '<a class="btn ghost" href="#/home">回到首页</a>' +
      '</div>' +
      '<p class="footer-note">报告结论只基于本轮转写文本与话题内容，不代表对你的整体评价。</p>' +
      '</div>';
    return { html: html };
  }

  /* ============================================================
   * 8. 页面：故事 / 结构 / 场景
   * ============================================================ */

  function segmented(active) {
    return '<div class="segmented">' +
      '<a href="#/stories" class="' + (active === 'stories' ? 'active' : '') + '">复述总结</a>' +
      '<a href="#/scenes" class="' + (active === 'scenes' ? 'active' : '') + '">场景模拟</a>' +
      '</div>';
  }

  async function viewStories() {
    var stories = await loadStories();
    setTop({ title: '训练 · 复述总结', sub: '读故事 → 准备 → 用自己的话讲一遍' });
    var html = '<div class="fade-in">' + segmented('stories') +
      '<p class="tiny mt10">读完故事先别急，用 30 秒想清楚：主角、转折、结局各一句话。</p>';
    html += stories.map(function (st) {
      var paras = asArray(st.content);
      var questions = asArray(st.questions);
      return '<div class="card story-item mt14">' +
        '<div class="story-top"><span class="tag">' + esc(st.level || '入门') + '</span>' +
        '<span class="tiny">约 ' + esc(st.read_seconds || 120) + ' 秒读完</span></div>' +
        '<h2 class="mt6">' + esc(st.title) + '</h2>' +
        '<div class="story-body">' + paras.map(function (p) { return '<p>' + esc(p) + '</p>'; }).join('') + '</div>' +
        (questions.length ? '<details class="disclosure mt10"><summary>引导讲述关键点（' + questions.length + '）</summary><div class="disclosure-body" style="white-space:normal"><ul class="q-list">' +
          questions.map(function (q) { return '<li>' + esc(q) + '</li>'; }).join('') + '</ul></div></details>' : '') +
        '<button class="btn block mt10" data-action="start-story" data-id="' + esc(st.id) + '" data-title="' + esc(st.title) + '">读完了，开始准备</button>' +
        '</div>';
    }).join('');
    html += '<p class="footer-note">复述总结与话题练习共用一套录音和点评链路。</p></div>';
    return { html: html };
  }

  async function viewScenes() {
    var scenes = await loadScenes();
    setTop({ title: '场景模拟', sub: scenes.length + ' 个实战场景，对方先开口' });
    var html = '<div class="fade-in"><p class="tiny mt10">每个场景都有开场白和提示要点，把它当成一次真实的对话回应。</p>';

    var groups = {};
    var order = [];
    scenes.forEach(function (sc) {
      var c = sc.category || '综合场景';
      if (!groups[c]) {
        groups[c] = [];
        order.push(c);
      }
      groups[c].push(sc);
    });
    var catEmoji = {};
    (SCENE_CATS).forEach(function (c) { catEmoji[c.name] = c.emoji; });

    order.forEach(function (c) {
      html += '<div class="section-head"><h2>' + esc((catEmoji[c] || '') + ' ' + c) + '</h2><span class="tiny">' + groups[c].length + ' 个场景</span></div>';
      html += groups[c].map(function (sc) {
        var tips = asArray(sc.tips);
        return '<div class="card scene-item mt14">' +
          '<div class="row between"><h3>' + esc(sc.title) + '</h3><span class="tag plain">' + esc(c) + '</span></div>' +
          '<p class="scene-desc">' + esc(sc.description) + '</p>' +
          (sc.opener ? '<div class="opener"><b>对方说</b>' + esc(sc.opener) + '</div>' : '') +
          (tips.length ? '<div class="tip-chips">' + tips.map(function (t) { return '<span class="tag">' + esc(t) + '</span>'; }).join('') + '</div>' : '') +
          '<button class="btn ghost block mt10" data-action="start-scene" data-id="' + esc(sc.id) + '" data-title="' + esc(sc.title) + '">进入这个场景</button>' +
          '</div>';
      }).join('');
    });
    html += '<p class="footer-note">场景练习同样按 60 秒起录，建议讲满 90 秒。</p></div>';
    return { html: html };
  }

  /* ============================================================
   * 9. 页面：成长 / 我的
   * ============================================================ */

  function renderCalendar(calendar) {
    var headers = ['一', '二', '三', '四', '五', '六', '日'];
    var first = calendar.length ? new Date(calendar[0].date + 'T00:00:00') : new Date();
    var lead = (first.getDay() + 6) % 7;
    var cells = '';
    for (var i = 0; i < lead; i++) cells += '<div class="cal-cell blank"></div>';
    cells += calendar.map(function (day) {
      var cls = 'cal-cell';
      if (day.checked) cls += ' checked';
      else if (day.in_plan) cls += ' inplan';
      if (day.is_today) cls += ' today';
      if (day.future) cls += ' future';
      return '<div class="' + cls + '">' + esc(String(day.date).slice(-2).replace(/^0/, '')) + '</div>';
    }).join('');
    return '<div class="cal-head">' + headers.map(function (h) { return '<span>' + h + '</span>'; }).join('') + '</div>' +
      '<div class="cal">' + cells + '</div>' +
      '<div class="cal-legend"><span><i style="background:var(--primary)"></i>已打卡</span>' +
      '<span><i style="background:var(--card);border:1px dashed var(--border-strong)"></i>计划内未练</span>' +
      '<span><i style="background:var(--track)"></i>未开始</span>' +
      '<span><i style="background:var(--card);box-shadow:0 0 0 2px var(--accent)"></i>今天</span></div>';
  }

  var POSTER_BADGES = [
    { key: 'persistence', name: '坚持打卡', need: 'checkin' },
    { key: 'progress', name: '表达进步', need: 'score' },
    { key: 'brave', name: '勇敢开口', need: 'rounds' }
  ];

  var encourageIdx = 0;
  var ENCOURAGE = [
    '今天开口的一分钟，比昨天多了一点底气。',
    '表达不是天赋，是一次次说完整练出来的。',
    '先把话说清楚，再把话说漂亮。',
    '卡住的时候，换一个角度继续讲就好。',
    '你不需要完美，只需要比上一轮更具体。'
  ];

  async function viewGrowth() {
    var summary = await loadGrowth();
    var home = await loadHome();
    var plan = home.plan || { started: false, day: 0, total_days: 21 };
    setTop({ title: '成长', sub: '趋势、记录与打卡日历都在这里' });
    var streak = Number(summary.streak) || 0;
    var totalRounds = Number(summary.total_rounds) || 0;
    var avg = Number(summary.avg_score) || 0;

    var html = '<div class="fade-in">';

    // 21 天计划行
    var totalDays = Number(plan.total_days) || 21;
    html += '<div class="card plan-row mt14">' +
      '<span class="tiny"><b>🗓️ 21 天表达计划</b> · ' + (plan.started ? '第 ' + esc(plan.day) + ' / ' + esc(totalDays) + ' 天' : '还没开始') + '</span>' +
      '<button class="btn small ' + (plan.started ? 'ghost' : '') + '" data-action="start-plan">' + (plan.started ? '继续' : '开始计划') + '</button>' +
      '</div>';

    html += '<div class="hero mt10"><div class="row between"><p class="eyebrow">连续坚持</p><span class="streak-pill">' + esc(streak) + ' 天</span></div>' +
      '<h1>' + esc(streak > 0 ? '已经坚持 ' + streak + ' 天，别断在今天' : '今天开口，就算开始') + '</h1>' +
      '<p class="hero-sub">打卡日历只记录「完成点评」的练习。</p></div>';

    html += '<div class="metric-grid mt14">' +
      '<div class="metric"><b>' + esc(streak) + '</b><span>连续天数</span></div>' +
      '<div class="metric"><b>' + esc(totalRounds) + '</b><span>练习轮次</span></div>' +
      '<div class="metric"><b>' + esc(avg) + '</b><span>平均分</span></div>' +
      '</div>';

    // 近 7 天趋势 + 练习记录
    var history = [];
    var demoHistory = false;
    if (state.online) {
      try {
        var h = await api('/v1/growth/history', { timeout: 4000 });
        if (h && Array.isArray(h.history)) history = h.history;
      } catch (err) { /* fall through */ }
    }
    if (!history.length && !state.online) {
      demoHistory = true;
      var scores = [76, null, 68, 74, null, 82, 71];
      for (var i = 6; i >= 0; i--) {
        var d = new Date();
        d.setDate(d.getDate() - i);
        var key = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
        if (scores[6 - i] != null) {
          history.push({ id: 'demo-' + i, module: 'topic', title: '演示 · 随机话题', total: scores[6 - i], date: key });
        }
      }
    }

    // 趋势：每天取最高分
    var byDate = {};
    history.forEach(function (r) {
      var d = r.date || (r.created_at || '').slice(0, 10);
      if (!d) return;
      if (byDate[d] == null || r.total > byDate[d]) byDate[d] = r.total;
    });
    var trendRows = '';
    for (var i = 6; i >= 0; i--) {
      var d = new Date();
      d.setDate(d.getDate() - i);
      var key = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
      var label = String(d.getMonth() + 1).padStart(2, '0') + '/' + String(d.getDate()).padStart(2, '0');
      var score = byDate[key];
      trendRows += '<div class="dim-row"><span class="dim-label">' + esc(label) + '</span>' +
        '<span class="dim-bar"><i style="width:' + (score == null ? 0 : score) + '%"></i></span>' +
        '<span class="dim-score">' + (score == null ? '·' : score) + '</span></div>';
    }
    html += '<div class="section-head"><h2>近 7 天得分趋势</h2>' + (demoHistory ? '<span class="demo-badge">演示模式</span>' : '<span class="tiny">每天一次，看得见的进步</span>') + '</div>';
    html += '<div class="card"><div class="dim-list">' + trendRows + '</div>' +
      '<p class="tiny mt6">分数取当天最高一轮，空白表示当天没练。</p></div>';

    // 练习记录（最新在前，最多 8 条）
    var MODULE_LABELS = { topic: '随机话题', story: '复述总结', scene: '场景模拟' };
    var rows = history.slice(0, 8);
    html += '<div class="section-head"><h2>练习记录</h2><span class="tiny">' + esc(rows.length) + ' 条</span></div>';
    if (rows.length) {
      html += '<div class="card">' + rows.map(function (r) {
        var d = r.date || (r.created_at || '').slice(0, 10);
        return '<div class="hist-item"><div class="grow"><h4>' + esc(r.title || MODULE_LABELS[r.module] || '练习') + '</h4>' +
          '<p class="tiny">' + esc(MODULE_LABELS[r.module] || r.module || '练习') + (d ? ' · ' + esc(d) : '') + '</p></div>' +
          '<span class="hist-score">' + esc(Number(r.total) || 0) + '</span></div>';
      }).join('') + '</div>';
    } else {
      html += '<div class="card"><p class="tiny">还没有练习记录，完成第一轮就出现在这里。</p></div>';
    }

    // 打卡日历
    html += '<div class="section-head"><h2>打卡日历</h2><span class="tiny">完成 ' + esc(totalRounds) + ' 轮</span></div>';
    html += '<div class="card"><div class="mt10">' + renderCalendar(Array.isArray(summary.calendar) ? summary.calendar : []) + '</div></div>';

    html += '<p class="footer-note">H5 演示站不生成图片海报；小程序端为精简版，海报页已随减法下线。</p>';
    html += '</div>';
    return { html: html };
  }

  async function viewMe() {
    await ensureSession();
    var user = state.user || { nickname: '演示学员', is_demo: true, free_used: 0 };
    var quota = { free_remaining: 1, member_today_left: 0, is_member: false, member_until: '' };
    if (state.online) {
      try {
        var q = await api('/v1/quota', { timeout: 4000 });
        if (q && typeof q === 'object') quota = Object.assign(quota, q);
      } catch (err) { /* 演示 */ }
    }
    setTop({ title: '我的', sub: state.online ? '已连接演示后端' : '本地演示模式' });

    var html = '<div class="fade-in">' +
      '<div class="card"><div class="profile">' +
      '<span class="avatar">' + esc((user.nickname || '演示学员').slice(0, 1)) + '</span>' +
      '<div class="grow"><h2>' + esc(user.nickname || '演示学员') + '</h2>' +
      '<p class="tiny mt6">' + (state.online ? 'dev-login 演示账号' : '未登录 · 使用内置演示数据') + '</p></div>' +
      (state.online ? '<span class="tag">在线</span>' : '<span class="demo-badge">演示模式</span>') +
      '</div>' +
      '<hr class="divider">' +
      '<div class="kv"><span class="k">设备标识</span><span class="v">' + esc(deviceId()) + '</span></div>' +
      '<div class="kv"><span class="k">会员状态</span><span class="v">' + (quota.is_member ? '会员至 ' + esc(quota.member_until || '—') : '未开通') + '</span></div>' +
      '<div class="kv"><span class="k">免费点评剩余</span><span class="v">' + esc(quota.free_remaining == null ? 1 : quota.free_remaining) + ' 次</span></div>' +
      '<div class="kv"><span class="k">今日会员剩余</span><span class="v">' + esc(quota.member_today_left == null ? 0 : quota.member_today_left) + ' 次</span></div>' +
      '</div>';

    html += '<div class="card"><h3>兑换会员</h3>' +
      '<p class="tiny mt6">会员每天 10 次 AI 点评。年卡会员兑换码由商家后台批量生成。</p>' +
      '<form id="redeemForm">' +
      '<label class="field"><span>兑换码</span>' +
      '<div class="input-group"><input class="input" name="code" autocomplete="off" placeholder="输入后台生成的兑换码" maxlength="32">' +
      '<button class="btn" type="submit">兑换</button></div></label>' +
      '</form>' +
      '<p class="tiny mt6">在线时提交到真实兑换接口；演示模式下只做本地提示。</p></div>';

    html += '<div class="card menu-list">' +
      '<a class="menu-item" href="#/growth"><span class="mi-ico">📈</span><span class="grow">我的成长与打卡</span><span class="mi-arrow">›</span></a>' +
      '<label class="menu-item" for="themeToggle"><span class="mi-ico">◐</span><span class="grow">深色模式</span>' +
      '<span class="switch"><input type="checkbox" id="themeToggle"' + (currentTheme() === 'dark' ? ' checked' : '') + ' aria-label="切换深色模式"><i></i></span></label>' +
      '<a class="menu-item" href="/admin/" target="_blank" rel="noopener"><span class="mi-ico">🖥️</span><span class="grow">打开商家后台</span><span class="mi-arrow">›</span></a>' +
      '<a class="menu-item" href="#/home"><span class="mi-ico">🏠</span><span class="grow">回到首页</span><span class="mi-arrow">›</span></a>' +
      '</div>';

    html += '<div class="card"><h3>演示说明</h3>' +
      '<p class="tiny mt6">数据优先来自同源 /v1 接口（dev-login 演示账号）。后端未启动、未开启 ALLOW_DEV_LOGIN 或请求失败时，自动回落到内置演示数据，页面会显示「演示模式」徽标。</p>' +
      '<p class="tiny mt6">录音使用浏览器 MediaRecorder；环境不支持麦克风时切换为模拟录音倒计时。</p>' +
      '<button class="btn ghost block mt10" data-action="reset-session">清除本地登录状态</button></div>';

    html += '<p class="footer-note">九言表达训练 · H5 演示站 v1 · 零构建 vanilla JS</p></div>';

    return {
      html: html,
      mount: function () {
        var theme = $('#themeToggle');
        if (theme) {
          theme.addEventListener('change', function () {
            applyTheme(theme.checked ? 'dark' : 'light');
          });
        }
        var form = $('#redeemForm');
        if (!form) return;
        form.addEventListener('submit', async function (ev) {
          ev.preventDefault();
          var input = form.querySelector('input[name="code"]');
          var code = input ? input.value.trim() : '';
          if (!code) { showToast('请输入兑换码'); return; }
          if (!state.online) {
            showToast('演示模式：兑换码「' + code + '」已受理（不会真实生效）');
            return;
          }
          try {
            var res = await api('/v1/member/redeem', { method: 'POST', body: { code: code }, timeout: 8000 });
            showToast('兑换成功，会员有效期至 ' + (res && res.member_until ? res.member_until : '—'));
            if (input) input.value = '';
            state.cache.home = null;
            navigate('#/me');
          } catch (err) {
            showToast((err && err.message) || '兑换失败');
          }
        });
      }
    };
  }

  /* ============================================================
   * 10. 交互动作
   * ============================================================ */

  var ACTIONS = {
    reload: function () { render(); },

    'swap-topic': async function () {
      var topic = null;
      var failed = false;
      if (state.online) {
        try {
          var data = await api('/v1/topics/random?exclude=' + encodeURIComponent(state.homeTopicId || ''));
          if (data && data.topic) topic = data.topic;
        } catch (err) { failed = true; }
      }
      if (!topic) {
        var pool = MOCK.topics.filter(function (t) { return t.id !== state.homeTopicId; });
        topic = pool[Math.floor(Math.random() * pool.length)] || MOCK.topics[0];
        if (failed) showToast('接口不可用，已切换到内置演示话题');
      }
      state.homeTopicId = topic.id;
      state.homeTopic = topic;
      var box = $('#dailyTopic');
      if (box) {
        var wrap = document.createElement('div');
        wrap.innerHTML = renderDailyTopic(topic);
        var fresh = wrap.firstChild;
        box.replaceWith(fresh);
      }
    },

    'start-daily': function () {
      var topic = state.homeTopic || MOCK.topics.filter(function (t) { return t.id === state.homeTopicId; })[0] || MOCK.topics[0];
      startPractice('topic', topic.id, topic.title, {
        body: topic.body, hint: topic.hint, prepNotes: topic.hint || topic.body
      });
    },

    'start-topic': async function (el) {
      var id = el.getAttribute('data-id');
      var topic = await loadTopic(id);
      startPractice('topic', topic.id, topic.title, {
        body: topic.body, hint: topic.hint, prepNotes: topic.hint
      });
    },

    'start-module': function (el) {
      var module = el.getAttribute('data-module');
      if (module === 'story') { navigate('#/practice/retell'); return; }
      if (module === 'scene') { navigate('#/scenes'); return; }
      navigate('#/topic/' + (state.homeTopicId || 1));
    },

    // 八模块列表页：随机抽题（2026-12-03 批次C）
    'random-prac': function (el) {
      var type = el.getAttribute('data-type');
      var items = type === 'story' ? (state.stories && state.stories.length ? state.stories : MOCK.stories)
                                   : (state.topics && state.topics.length ? state.topics : MOCK.topics);
      if (!items || !items.length) { showToast('题库还没有题目'); return; }
      var it = items[Math.floor(Math.random() * items.length)];
      if (type === 'story') {
        var notes = asArray(it.questions).map(function (q, i) { return (i + 1) + '. ' + q; }).join('\n');
        startPractice('story', it.id, it.title, { prepNotes: notes || '先复述事实：谁、在哪、发生了什么、结果如何，再说你最有感触的一处。' });
      } else {
        startPractice('topic', it.id, it.title, { body: it.body, hint: it.hint, prepNotes: it.hint });
      }
    },

    'random-scene': function (el) {
      var cat = el.getAttribute('data-cat');
      var pool = (state.scenes && state.scenes.length ? state.scenes : MOCK.scenes).filter(function (s) { return s.category === cat; });
      if (!pool.length) pool = (state.scenes && state.scenes.length ? state.scenes : MOCK.scenes);
      if (!pool.length) { showToast('场景库还没有题目'); return; }
      var sc = pool[Math.floor(Math.random() * pool.length)];
      var notes = '对方说：' + (sc.opener || '') + '\n\n提示要点：\n' + asArray(sc.tips).map(function (t) { return '· ' + t; }).join('\n');
      startPractice('scene', sc.id, sc.title, { prepNotes: notes });
    },

    // 八模块列表页「开始练」：同 start-story / start-topic 语义
    'start-prac': function (el) {
      var type = el.getAttribute('data-type');
      var id = el.getAttribute('data-id');
      if (type === 'story') {
        var story = (state.stories && state.stories.length ? state.stories : MOCK.stories).filter(function (s) { return String(s.id) === String(id); })[0];
        if (!story) { showToast('题目不存在'); return; }
        ACTIONS['start-story']({ getAttribute: function (k) { return k === 'data-id' ? String(story.id) : String(story.title || ''); } });
      } else {
        ACTIONS['start-topic']({ getAttribute: function () { return String(id); } });
      }
    },

    'start-story': function (el) {
      var id = el.getAttribute('data-id');
      var title = el.getAttribute('data-title');
      var story = (state.stories.length ? state.stories : MOCK.stories).filter(function (s) { return String(s.id) === String(id); })[0];
      var notes = story ? asArray(story.questions).map(function (q, i) { return (i + 1) + '. ' + q; }).join('\n') : '';
      startPractice('story', Number(id) || 1, title || '复述总结', {
        prepNotes: notes || '先复述事实：谁、在哪、发生了什么、结果如何，再说你最有感触的一处。'
      });
    },

    'start-scene': function (el) {
      var id = el.getAttribute('data-id');
      var title = el.getAttribute('data-title');
      var scene = (state.scenes.length ? state.scenes : MOCK.scenes).filter(function (s) { return String(s.id) === String(id); })[0];
      var notes = scene ? ('对方说：' + (scene.opener || '') + '\n\n提示要点：\n' + asArray(scene.tips).map(function (t) { return '· ' + t; }).join('\n')) : '';
      startPractice('scene', Number(id) || 1, title || '场景模拟', { prepNotes: notes });
    },

    'start-record': function () {
      navigate('#/record');
    },

    'toggle-record': function () {
      if (rec.active) stopRecording();
      else startRecording();
    },

    'abandon-record': function () {
      var roundId = practice && practice.roundId;
      if (roundId != null && state.online) {
        api('/v1/practice/rounds/' + roundId + '/abandon', { method: 'POST', body: {} }).catch(function () {});
      }
      stopRecordingSilently();
      practice = null;
      showToast('已放弃本轮，录音不计入练习');
      navigate('#/home');
    },

    'finish-record': function () {
      stopRecording();
    },

    'retry-record': function () {
      if (!practice) { navigate('#/home'); return; }
      practice.roundId = null;
      practice.blob = null;
      if (practice.audioUrl) URL.revokeObjectURL(practice.audioUrl);
      practice.audioUrl = null;
      practice.duration = 0;
      practice.transcript = '';
      navigate('#/record');
    },

    'submit-review': function (el) {
      submitReview(el);
    },

    'practice-again': function () {
      if (practice) {
        practice.roundId = null;
        practice.blob = null;
        if (practice.audioUrl) URL.revokeObjectURL(practice.audioUrl);
        practice.audioUrl = null;
        practice.duration = 0;
        practice.transcript = '';
        navigate('#/prep');
      } else {
        var topic = MOCK.topics[0];
        startPractice('topic', topic.id, topic.title, {
          body: topic.body, hint: topic.hint, prepNotes: topic.hint
        });
      }
    },

    checkin: async function (el) {
      var roundId = (practice && practice.roundId) || state.lastRoundId;
      if (roundId != null && state.online) {
        el.disabled = true;
        try {
          var data = await api('/v1/practice/rounds/' + roundId + '/checkin', { method: 'POST', body: {} });
          showToast((data && data.already ? '今天已经打过卡了：' : '打卡成功！') + '连续 ' + ((data && data.streak) || 1) + ' 天');
          navigate('#/growth');
          return;
        } catch (err) {
          showToast((err && err.message) || '打卡失败，已按演示处理');
        } finally {
          el.disabled = false;
        }
      }
      showToast('演示模式：已记录今日打卡（第 4 天）');
    },

    'start-plan': async function (el) {
      if (state.online) {
        try {
          await api('/v1/growth/plan/start', { method: 'POST', body: {} });
          showToast('21 天计划已开始');
          state.cache.home = null;
        } catch (err) {
          showToast('演示模式：计划已开始（未同步后端）');
        }
      } else {
        showToast('演示模式：计划已开始（第 1 天）');
      }
      state.cache.home = null;
      el.textContent = '继续';
      el.classList.add('ghost');
    },

    'next-encouragement': function () {
      encourageIdx = (encourageIdx + 1) % ENCOURAGE.length;
      var el = $('#encourage');
      if (el) el.textContent = ENCOURAGE[encourageIdx];
    },

    'reset-session': function () {
      saveToken('');
      state.sessionChecked = false;
      state.online = false;
      state.user = null;
      state.cache = {};
      showToast('已清除本地登录状态');
      render();
    }
  };

  document.addEventListener('click', function (ev) {
    var el = ev.target.closest ? ev.target.closest('[data-action]') : null;
    if (!el) return;
    var name = el.getAttribute('data-action');
    var fn = ACTIONS[name];
    if (!fn) return;
    ev.preventDefault();
    fn(el, ev);
  });

  function cleanupView() {
    clearTimers();
    stopRecordingSilently();
  }

  window.addEventListener('hashchange', render);

  window.addEventListener('beforeunload', function () {
    stopRecordingSilently();
  });

  /* ============================================================
   * 11. 启动
   * ============================================================ */

  loadToken();
  if (!location.hash) location.hash = '#/home';
  render();
})();
