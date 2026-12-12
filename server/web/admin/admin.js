/* 九言表达训练 · 商家后台 SPA（vanilla JS，零构建、零外部依赖） */
(function () {
  'use strict';

  /* ============================================================
   * 0. 挂载前缀（主人需求 3，隐藏路径）
   * 从当前脚本地址推导：admin.js 挂在 /admin-xxx/ 下时，
   * 所有 API 请求自动跟随该前缀，后端改 ADMIN_PATH 前端零改动。
   * hash 路由（#/categories）不发给服务器，不受影响。
   * ============================================================ */
  var ADMIN_BASE = (function () {
    try {
      if (document.currentScript && document.currentScript.src) {
        var u = new URL(document.currentScript.src);
        var dir = u.pathname.replace(/\/[^/]*$/, ''); // 去掉文件名得目录，如 /admin-xxx
        return dir || '';
      }
    } catch (e) { /* 本地 file:// 调试时回退 */ }
    return '/admin';
  })();

  /* ============================================================
   * 1. 状态与工具
   * ============================================================ */

  var TOKEN_KEY = 'speakup_admin_token';

  var state = {
    token: '',
    view: '',
    seq: 0,
    lists: {},
    codes: [],
    generated: null,
    users: { limit: 50, offset: 0, q: '' },
      audit: { flag: 'none' },
    rounds: { limit: 50, userId: '' }
  };

  function esc(value) {
    if (value === null || value === undefined) return '';
    return String(value).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function $(sel, root) { return (root || document).querySelector(sel); }

  function truncate(text, n) {
    var s = String(text === null || text === undefined ? '' : text).replace(/\s+/g, ' ').trim();
    if (s.length <= n) return s;
    return s.slice(0, n) + '…';
  }

  function pad2(n) { return (n < 10 ? '0' : '') + n; }

  function fmtTime(value) {
    if (!value) return '—';
    var d = new Date(value);
    if (isNaN(d.getTime())) return String(value);
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) +
      ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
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

  function prettyJSON(raw) {
    if (raw === undefined || raw === null || raw === '') return '';
    if (typeof raw === 'string') {
      try { return JSON.stringify(JSON.parse(raw), null, 2); } catch (err) { return raw; }
    }
    try { return JSON.stringify(raw, null, 2); } catch (err) { return String(raw); }
  }

  function tagsHTML(raw) {
    var tags = asArray(raw);
    if (!tags.length) return '<span class="muted">—</span>';
    return tags.map(function (t) { return '<span class="pill green">' + esc(t) + '</span>'; }).join(' ');
  }

  function showToast(message, isError) {
    var el = $('#toast');
    if (!el) return;
    el.textContent = message;
    el.classList.toggle('err', !!isError);
    el.classList.add('show');
    clearTimeout(showToast._t);
    showToast._t = setTimeout(function () { el.classList.remove('show'); }, 3000);
  }

  function loadingHTML(text) {
    return '<div class="loading"><span class="spinner"></span><span>' + esc(text || '加载中…') + '</span></div>';
  }

  function errorHTML(message) {
    return '<div class="error-box"><b>加载失败</b>' + esc(message || '未知错误') +
      '<div style="margin-top:10px"><button class="btn sm" data-action="reload-view">重试</button></div></div>';
  }

  function saveToken(token) {
    state.token = token || '';
    try {
      if (token) localStorage.setItem(TOKEN_KEY, token);
      else localStorage.removeItem(TOKEN_KEY);
    } catch (err) { /* ignore */ }
  }

  function loadToken() {
    try { state.token = localStorage.getItem(TOKEN_KEY) || ''; } catch (err) { state.token = ''; }
  }

  async function api(path, options, legacyBody) {
    // 2026-12-10 隐藏路径改造（龙哥需求）：调用方历史上都写死 '/admin/api/...'，
    // ADMIN_BASE 是部署目录（如 '/admin-9x2k'）。后端 adminMux 经 StripPrefix(prefix)
    // 挂的是相对 '/api/...'——这里统一剥掉 '/admin' 前缀再拼，两套口径都兼容：
    // '/admin/api/stats' -> '/admin-9x2k/api/stats'；'/api/stats' 原样拼。
    if (path && path.indexOf('/admin/api') === 0) path = path.slice('/admin'.length);
    // 兼容两种调用形式：api(path, { method, body }) 与 api(path, 'PUT', body)。
    // 2026-12-08 修复：此前 3 处三参调用（每日精选保存/抽检标注/轮次标注）实际
    // 被当成 options='PUT' 发成了无 body 的 GET，写入操作静默失效。
    if (typeof options === 'string') options = { method: options, body: legacyBody };
    options = options || {};
    var headers = { 'Accept': 'application/json' };
    if (state.token) headers['X-Admin-Token'] = state.token;
    var body = options.body;
    if (body !== undefined && !(body instanceof FormData)) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(body);
    }
    var controller = new AbortController();
    var timeoutId = setTimeout(function () { controller.abort(); }, 30000); // 审查 B7：后端挂起时别永久停在加载中
    var res;
    try {
      res = await fetch(ADMIN_BASE + path, {
        method: options.method || 'GET',
        headers: headers,
        body: body,
        credentials: 'same-origin',
        signal: controller.signal
      });
    } catch (fetchErr) {
      clearTimeout(timeoutId);
      throw new Error(fetchErr.name === 'AbortError' ? '请求超时（30 秒），请重试' : '网络错误，请检查连接');
    }
    clearTimeout(timeoutId);
    var text = await res.text();
    var data = null;
    try { data = text ? JSON.parse(text) : null; } catch (err) { data = null; }

    if (res.status === 401) {
      // 401 分语义（审查 S1）：只有会话真失效（admin_unauthorized / 老格式无 code）
      // 才清 token 跳登录；业务 401（如改密码时旧密码错 bad_password）原样抛给
      // 调用方展示，否则输错旧密码也会被强制登出+提示词误导。
      var code401 = data && data.error && data.error.code ? data.error.code : '';
      if (code401 === 'admin_unauthorized' || code401 === '') {
        saveToken('');
        renderLogin('登录已失效，请重新输入后台密码');
        var authErr = new Error('登录已失效');
        authErr.status = 401;
        authErr.code = code401;
        throw authErr;
      }
      var bizMsg = data && data.error && data.error.message ? data.error.message : '操作失败（401）';
      var bizErr = new Error(bizMsg);
      bizErr.status = 401;
      bizErr.code = code401;
      throw bizErr;
    }
    if (!res.ok) {
      var msg = data && data.error && data.error.message ? data.error.message : '请求失败（' + res.status + '）';
      var e = new Error(msg);
      e.status = res.status;
      e.code = data && data.error ? data.error.code : '';
      throw e;
    }
    return data;
  }

  /* ============================================================
   * 2. 资源定义（通用 CRUD）
   * ============================================================ */

  var RESOURCES = {
    topics: {
      name: '随机话题',
      api: '/admin/api/topics',
      listKey: 'topics',
      desc: '每日推荐按日期从启用的话题里轮换，随机话题从启用题库中抽取。',
      columns: [
        {
          label: '标题',
          render: function (it) {
            return '<b>' + esc(it.title) + '</b>';
          }
        },
        // 随机话题：标签带颜色（note 存 [{color}]），与今日推荐同一套徽章样式
        { label: '标签', render: function (it) { return poolBadgesHTML(it.tags, it.note) || '<span class="muted">—</span>'; } },
        {
          label: '方向提示',
          cls: 'nowrap',
          render: function (it) {
            var ls = String(it.hint || '').split(/\r?\n/).map(function (x) { return x.trim(); }).filter(Boolean);
            if (!ls.length) return '<span class="muted">—</span>';
            return '<span class="muted">' + esc(truncate(ls[0], 26)) + '</span>' +
              (ls.length > 1 ? ' <em class="qt-hint">共 ' + ls.length + ' 条</em>' : '');
          }
        },
        { label: '排序', cls: 'nowrap', render: function (it) { return esc(it.sort || 0); } },
        { label: '创建时间', cls: 'nowrap muted', render: function (it) { return esc(fmtTime(it.created_at)); } }
      ],
      fields: [
        { name: 'title', label: '标题', type: 'text', required: true, full: true, placeholder: '例如：最近一次让你改变想法的对话' },
        { name: 'tags', label: '标签', type: 'text', full: true, placeholder: '逗号分隔，例如：自我认知, 叙事', hint: '最多 5 个（PRD §9）：逗号分隔，超过会被拒绝' },
        { name: 'hint', label: '方向提示', type: 'textarea', rows: 3, full: true, placeholder: '准备页可展开的提示' },
        { name: 'ref_answer', label: '参考答案', type: 'textarea', rows: 5, full: true, placeholder: '示范稿，报告页「参考答案」展示' },
        { name: 'sort', label: '排序', type: 'number', default: 0, hint: '数字小的排前面' },
        { name: 'enabled', label: '启用', type: 'checkbox', default: 1 }
      ]
    },
    stories: {
      name: '复述总结',
      api: '/admin/api/stories',
      listKey: 'stories',
      desc: '复述总结素材：正文为段落 JSON 数组，引导讲述关键点与参考答案供准备页与报告页使用。',
      columns: [
        {
          label: '标题',
          render: function (it) { return '<b>' + esc(it.title) + '</b>'; }
        },
        { label: '小类目', cls: 'nowrap', render: function (it) {
          return it.category
            ? '<span class="tag-badge" style="background:#C3DCF2">' + esc(it.category) + '</span>'
            : '<span class="muted">未归类</span>';
        } },
        {
          label: '引导讲述关键点数量',
          cls: 'nowrap',
          render: function (it) { return esc(asArray(it.questions).length); }
        },
        { label: '创建时间', cls: 'nowrap muted', render: function (it) { return esc(fmtTime(it.created_at)); } }
      ],
      fields: [
        { name: 'title', label: '标题', type: 'text', required: true, placeholder: '例如：最后一班公交车' },
        { name: 'category_id', label: '小类目 ID', type: 'number', default: 0, hint: '未归类不能上架：填「小类目」页里的故事库类目 ID，ID 为 0 时无法启用' },
        { name: 'level', label: '分级', type: 'select', options: ['入门', '进阶', '高级'], default: '入门' },
        { name: 'read_seconds', label: '阅读秒数', type: 'number', default: 120 },
        { name: 'content', label: '正文（JSON 字符串数组）', type: 'json', rows: 8, required: true, full: true, placeholder: '["第一段", "第二段"]' },
        { name: 'questions', label: '引导讲述关键点（JSON 字符串数组）', type: 'json', rows: 4, full: true, placeholder: '["关键点一", "关键点二"]' },
        { name: 'ref_answer', label: '参考答案', type: 'textarea', rows: 4, full: true },
        { name: 'sort', label: '排序', type: 'number', default: 0 },
        { name: 'enabled', label: '启用', type: 'checkbox', default: 1 }
      ]
    },
    scenes: {
      name: '场景',
      api: '/admin/api/scenes',
      listKey: 'scenes',
      desc: '场景模拟：场景描述 + 所属大类 + 开场白 + 提示要点，学员进入后复用录音与点评链路。',
      columns: [
        {
          label: '场景',
          render: function (it) {
            return '<b>' + esc(it.title) + '</b><div class="cell-sub">' + esc(truncate(it.description, 66)) + '</div>';
          }
        },
        { label: '大类', cls: 'nowrap', render: function (it) { return '<span class="muted">' + esc(it.category || '—') + '</span>'; } },
        { label: '小类目', cls: 'nowrap', render: function (it) { return '<span class="muted">' + (it.sub_category_id ? '#' + esc(it.sub_category_id) : '—') + '</span>'; } },
        { label: '开场白', render: function (it) { return '<span class="muted">' + esc(truncate(it.opener, 30) || '—') + '</span>'; } },
        { label: '要点数', cls: 'nowrap', render: function (it) { return esc(asArray(it.tips).length); } },
        { label: '排序', cls: 'nowrap', render: function (it) { return esc(it.sort || 0); } },
        { label: '创建时间', cls: 'nowrap muted', render: function (it) { return esc(fmtTime(it.created_at)); } }
      ],
      fields: [
        { name: 'title', label: '标题', type: 'text', required: true, full: true, placeholder: '例如：向上汇报进展' },
        { name: 'category', label: '所属大类（需与「场景大类」名称一致）', type: 'text', full: true, placeholder: '例如：职场沟通' },
        { name: 'sub_category_id', label: '所属小类目 ID（0=不挂）', type: 'number', default: 0, hint: '选填；大类下已划分小类目时必填，且必须是该大类下的二级小类目 ID（ID 见「小类目」页层级列）' },
        { name: 'description', label: '场景描述', type: 'textarea', rows: 3, required: true, full: true },
        { name: 'opener', label: '开场白', type: 'textarea', rows: 2, full: true, placeholder: '对方说的第一句话' },
        { name: 'tips', label: '提示要点（JSON 字符串数组）', type: 'json', rows: 4, full: true, placeholder: '["先回应对方", "给具体数字"]' },
        { name: 'sort', label: '排序', type: 'number', default: 0 },
        { name: 'enabled', label: '启用', type: 'checkbox', default: 1 }
      ]
    },
    daily_pool: {
      name: '今日推荐',
      api: '/admin/api/daily-pool',
      listKey: 'items',
      desc: '今日推荐板块专属题池（PRD §9）：首页今日推荐/换一道题只从池内抽，不与随机话题串题；出池即生效。删除直接物理删除（池是配置不是内容）。',
      columns: [
        {
          label: '题目',
          render: function (it) {
            var badges = poolBadgesHTML(it.tags, it.note);
            return '<b>' + esc(truncate(it.title, 40) || '已失效 #' + it.ref_id) + '</b>' + badges;
          }
        },
        {
          label: '状态',
          cls: 'nowrap',
          render: function (it) {
            return it.enabled === 0 || it.enabled === '0'
              ? '<span class="muted">题目已下架（抽题时自动跳过）</span>'
              : '<span class="muted">在池</span>';
          }
        },
        { label: '入池时间', cls: 'nowrap muted', render: function (it) { return esc(fmtTime(it.created_at)); } }
      ],
      fields: [
        { name: 'module', label: '内容库', type: 'select', options: ['topic', 'story', 'scene'], default: 'topic', hint: '题目所在库' },
        { name: 'ref_id', label: '题目 ID', type: 'number', required: true, hint: '内容页列表里的 ID；必须是已上架题目，重复入池会被拒绝' }
      ]
    },
    scene_categories: {
      name: '场景大类',
      api: '/admin/api/scene-categories',
      listKey: 'scene_categories',
      desc: '首页场景宫格的六大类：名称 + emoji + 痛点文案（展示在宫格卡上），在库里可直接改。',
      columns: [
        {
          label: '大类',
          render: function (it) {
            return '<b>' + esc((it.emoji || '') + ' ' + it.name) + '</b><div class="cell-sub">' + esc(truncate(it.description, 60)) + '</div>';
          }
        },
        { label: '排序', cls: 'nowrap', render: function (it) { return esc(it.sort || 0); } },
        { label: '启用', cls: 'nowrap', render: function (it) { return esc(it.enabled === 0 ? 0 : (it.enabled || 1)); } },
        { label: '创建时间', cls: 'nowrap muted', render: function (it) { return esc(fmtTime(it.created_at)); } }
      ],
      fields: [
        { name: 'name', label: '大类名称', type: 'text', required: true, placeholder: '例如：职场沟通' },
        { name: 'emoji', label: 'emoji 图标', type: 'text', placeholder: '例如：🏢' },
        { name: 'description', label: '宫格卡痛点文案', type: 'textarea', rows: 2, required: true, full: true, placeholder: '例如：领导问「进展怎么样」，怎么一句话说到重点？' },
        { name: 'sort', label: '排序', type: 'number', default: 0 },
        { name: 'enabled', label: '启用', type: 'checkbox', default: 1 }
      ]
    },
    categories: {
      name: '小类目',
      api: '/admin/api/categories',
      listKey: 'categories',
      desc: '各库小类目统一管理（话题 / 故事 / 场景 / 六个场景板块共用）：每库最多 10 个；空类目只在后台可见；删除含题类目需先迁移题目。',
      columns: [
        {
          label: '小类目',
          render: function (it) {
            return '<b>' + esc((it.emoji || '') + ' ' + it.name) + '</b><div class="cell-sub">ID ' + esc(it.id) + ' · ' + esc(truncate(it.description, 50) || '—') + '</div>';
          }
        },
        {
          label: '所属库',
          cls: 'nowrap',
          render: function (it) {
            var names = { topic: '话题', story: '故事', scene: '场景', scene_job: '场景板块共用' };
            return '<span class="muted">' + esc(names[it.module] || it.module || '—') + '</span>';
          }
        },
        {
          label: '层级',
          cls: 'nowrap',
          render: function (it) {
            var pv = it.parent_id || 0;
            return pv > 0
              ? '<span class="muted">二级 · 父#' + esc(pv) + '</span>'
              : '<span class="muted">库级' + (it.module === 'scene' ? '（大类）' : '') + '</span>';
          }
        },
        { label: '排序', cls: 'nowrap', render: function (it) { return esc(it.sort || 0); } },
        { label: '启用', cls: 'nowrap', render: function (it) { return esc(it.enabled === 0 ? 0 : (it.enabled || 1)); } },
        { label: '创建时间', cls: 'nowrap muted', render: function (it) { return esc(fmtTime(it.created_at)); } }
      ],
      fields: [
        { name: 'module', label: '所属库', type: 'select', options: ['topic', 'story', 'scene', 'scene_job'], default: 'topic', hint: 'topic=话题库，story=故事库，scene=场景库，scene_job=六个场景板块共用小类目；创建后不可变更' },
        { name: 'name', label: '类目名称', type: 'text', required: true, placeholder: '例如：职场沟通' },
        { name: 'parent_id', label: '父级类目 ID（0=库级）', type: 'number', default: 0, hint: '两级封顶：填某库级类目 ID 则为二级小类目（场景库六大类内的小类目用这个）；填 0 则是库级类目' },
        { name: 'emoji', label: 'emoji 图标', type: 'text', placeholder: '例如：🏢' },
        { name: 'description', label: '类目描述', type: 'textarea', rows: 2, full: true, placeholder: '类目用途说明（后台备注用）' },
        { name: 'sort', label: '排序', type: 'number', default: 0 },
        { name: 'enabled', label: '启用', type: 'checkbox', default: 1 }
      ]
    },
    templates: {
      name: '模板',
      api: '/admin/api/templates',
      listKey: 'templates',
      desc: '结构表达模板：学员端只取第一个启用的模板，用于「观点 → 原因 → 例子 → 总结」教学。',
      columns: [
        { label: '名称', render: function (it) { return '<b>' + esc(it.name) + '</b>'; } },
        { label: '公式', render: function (it) { return '<span class="pill green">' + esc(it.formula) + '</span>'; } },
        {
          label: '步骤',
          render: function (it) {
            var steps = asArray(it.steps);
            return esc(steps.length ? steps.map(function (s) { return s.no + '. ' + s.title; }).join(' · ') : '—');
          }
        }
      ],
      fields: [
        { name: 'name', label: '模板名称', type: 'text', required: true, full: true, placeholder: '例如：四步表达法' },
        { name: 'formula', label: '表达公式', type: 'text', required: true, full: true, placeholder: '观点 → 原因 → 例子 → 总结' },
        {
          name: 'steps', label: '步骤（JSON 数组，元素含 no/title/body/demo）', type: 'json', rows: 10, full: true, required: true,
          placeholder: '[{"no":1,"title":"先给观点","body":"…","demo":"…"}]'
        },
        { name: 'enabled', label: '启用', type: 'checkbox', default: 1 }
      ]
    }
  };

  // 菜单结构（2026-12-10 后台需求 1）：九大板块连续排列 + 板块下方「练习报告设置」入口。
  // 三项沿用原模块改名（今日推荐=推荐题池 / 复述总结=故事 / 随机话题=话题），
  // 六个场景板块共用 scenes 模块按 category 过滤（sceneGroup 工厂），数据零迁移。
  var NAV = [
    { key: 'dashboard', label: '看板', ico: '板', title: '数据看板', crumb: '概览 / 今日指标与账本对账' },
    { key: 'gate', label: '审核与门禁', ico: '闸', title: '审核与门禁', crumb: '运营 / 上线开关与激活门禁' },
    { key: 'daily_pool', label: '今日推荐', ico: '荐', title: '今日推荐题池', crumb: '九大板块 / 今日推荐', count: 'daily_pool' },
    { key: 'stories', label: '复述总结', ico: '述', title: '复述总结素材', crumb: '九大板块 / 复述总结', count: 'stories' },
    { key: 'topics', label: '随机话题', ico: '话', title: '随机话题题库', crumb: '九大板块 / 随机话题', count: 'topics' },
    { key: 'scene_job', label: '求职面试', ico: '职', title: '求职面试场景', crumb: '九大板块 / 求职面试', count: 'scene_job', group: 'scene' },
    { key: 'scene_work', label: '职场沟通', ico: '通', title: '职场沟通场景', crumb: '九大板块 / 职场沟通', count: 'scene_work', group: 'scene' },
    { key: 'scene_public', label: '公开表达', ico: '台', title: '公开表达场景', crumb: '九大板块 / 公开表达', count: 'scene_public', group: 'scene' },
    { key: 'scene_daily', label: '日常聊天', ico: '聊', title: '日常聊天场景', crumb: '九大板块 / 日常聊天', count: 'scene_daily', group: 'scene' },
    { key: 'scene_biz', label: '商务对接', ico: '商', title: '商务对接场景', crumb: '九大板块 / 商务对接', count: 'scene_biz', group: 'scene' },
    { key: 'scene_conflict', label: '冲突处理', ico: '冲', title: '冲突处理场景', crumb: '九大板块 / 冲突处理', count: 'scene_conflict', group: 'scene' },
    { key: 'report_settings', label: '练习报告设置', ico: '报', title: '练习报告设置', crumb: '九大板块 / 练习报告设置' },
    { key: 'audit', label: '抽检台', ico: '检', title: 'AI 点评抽检台', crumb: '质量 / AI 点评巡检' },
    { key: 'codes', label: '兑换码', ico: '码', title: '兑换码', crumb: '运营 / 会员兑换码' },
    { key: 'users', label: '用户', ico: '用', title: '用户', crumb: '数据 / 用户列表' },
    { key: 'rounds', label: '练习记录', ico: '记', title: '练习记录', crumb: '数据 / 轮次与转写' }
  ];

  // 六大场景板块的 category 归属（需求 2：原「场景」及题目按类目迁移到六板块，数据零迁移）
  var SCENE_GROUPS = [
    { key: 'scene_job', category: '求职面试' },
    { key: 'scene_work', category: '职场沟通' },
    { key: 'scene_public', category: '公开表达' },
    { key: 'scene_daily', category: '日常聊天' },
    { key: 'scene_biz', category: '商务对接' },
    { key: 'scene_conflict', category: '冲突处理' }
  ];

  // 六个场景板块「面试官问」字段按板块改名（2026-12-12）；求职面试保留原名
  var OPENER_LABELS = {
    scene_job: '面试官问',
    scene_work: '对方问',
    scene_daily: '对方问',
    scene_public: '现场要求',
    scene_biz: '合作方问',
    scene_conflict: '对方说'
  };
  function openerLabel() { return OPENER_LABELS[state.view] || '面试官问'; }
  var OPENER_HINTS = {
    scene_job: '对话中会怎么问', scene_work: '对方会怎么问', scene_daily: '对方会怎么问',
    scene_public: '现场给出的任务或要求', scene_biz: '合作方提出的问题', scene_conflict: '对方说了什么'
  };
  function openerHint() { return OPENER_HINTS[state.view] || '对话中会怎么问'; }
  var OPENER_PLACEHOLDERS = {
    scene_job: '例如：对方会怎样提出这个问题？', scene_work: '例如：对方会怎样提出这个问题？',
    scene_daily: '例如：对方会怎样提出这个问题？', scene_public: '例如：请现场说明你的方案思路。',
    scene_biz: '例如：合作方会提出什么问题？', scene_conflict: '例如：对方当时说了什么？'
  };
  function openerPlaceholder() { return OPENER_PLACEHOLDERS[state.view] || '例如：对方会怎样提出这个问题？'; }
  // 识别时新旧名称都认，历史粘贴文本不会失效
  var OPENER_NAMES = '面试官问|面试官提问|对方问|现场要求|合作方问|对方说|提问';

  // 左侧导航排序（2026-12-12）：管理员可直接拖动菜单调整顺序，结果保存在本机浏览器
  var NAV_ORDER_KEY = 'speakup_nav_order_v1';
  var NAV_DEFAULT_ORDER = NAV.map(function (n) { return n.key; });
  function saveNavOrder() {
    try {
      localStorage.setItem(NAV_ORDER_KEY, JSON.stringify(NAV.map(function (n) { return n.key; })));
    } catch (err) { /* 隐私模式下 localStorage 不可用时忽略 */ }
  }
  function applyNavOrder() {
    var saved = null;
    try { saved = JSON.parse(localStorage.getItem(NAV_ORDER_KEY) || 'null'); } catch (err) { saved = null; }
    if (!saved || !saved.length) return;
    var map = {};
    NAV.forEach(function (n) { map[n.key] = n; });
    var ordered = [];
    saved.forEach(function (k) { if (map[k] && ordered.indexOf(map[k]) < 0) ordered.push(map[k]); });
    NAV.forEach(function (n) { if (ordered.indexOf(n) < 0) ordered.push(n); });
    NAV = ordered;
  }
  // 只重排侧栏 DOM，不重建内容区（避免丢失当前页面状态与题数角标）
  function reorderNavDOM(order) {
    var side = document.getElementById('sideNav');
    if (!side) return;
    var foot = side.querySelector('.sidebar-foot');
    var map = {};
    Array.prototype.forEach.call(side.querySelectorAll('.nav-item[data-nav]'), function (el) {
      map[el.getAttribute('data-nav')] = el;
    });
    order.forEach(function (k) { if (map[k]) side.insertBefore(map[k], foot); });
  }
  function resetNavOrder() {
    var map = {};
    NAV.forEach(function (n) { map[n.key] = n; });
    NAV = NAV_DEFAULT_ORDER.map(function (k) { return map[k]; });
    saveNavOrder();
    reorderNavDOM(NAV_DEFAULT_ORDER);
    showToast('菜单顺序已恢复默认');
  }
  applyNavOrder();

  function navByKey(key) {
    return NAV.filter(function (n) { return n.key === key; })[0] || NAV[0];
  }

  /* ============================================================
   * 3. 登录
   * ============================================================ */

  function renderLogin(message) {
    state.token = '';
    state.view = '';
    closeModal(); // 审查 B8：401 若发生在弹层打开时，先清掉残层，别叠在登录页上
    var app = $('#app');
    app.innerHTML =
      '<div class="login-wrap">' +
      '<aside class="login-side">' +
      '<div class="brand-mark"><span class="brand-logo">九</span>九言表达训练</div>' +
      '<div>' +
      '<h1>商家后台<br>内容、额度与数据一处管</h1>' +
      '<p class="lead">话题 / 故事 / 场景 / 结构模板的增删改查，会员兑换码批量生成，以及用户与练习记录的查看与对账。</p>' +
      '<ul class="login-points">' +
      '<li><b>1</b><span>内容 CRUD 与启用开关，删除为软下架（enabled=0），数据可恢复</span></li>' +
      '<li><b>2</b><span>兑换码批量生成，会员天数、批次号可追踪</span></li>' +
      '<li><b>3</b><span>看板展示今日指标，并比对缓存额度与账本求和</span></li>' +
      '</ul>' +
      '</div>' +
      '<p class="side-foot">SpeakUp Admin · 单机单写 · 密码初始来自 env ADMIN_PASSWORD；改密后以 settings 哈希为准（破窗需保留 env）</p>' +
      '</aside>' +
      '<main class="login-main">' +
      '<div class="login-card">' +
      '<h2>后台登录</h2>' +
      '<p class="sub">请输入管理员密码。登录成功后 token 保存在本机 localStorage，请求携带 X-Admin-Token。</p>' +
      (message ? '<div class="error-box" style="margin-bottom:14px">' + esc(message) + '</div>' : '') +
      '<form id="loginForm" autocomplete="off">' +
      '<label class="field"><span>管理员密码</span>' +
      '<input class="input" type="password" name="password" id="loginPassword" placeholder="ADMIN_PASSWORD" required autofocus></label>' +
      '<button class="btn primary" type="submit" style="width:100%;padding:11px" id="loginBtn">登录后台</button>' +
      '</form>' +
      '<p class="sub" style="margin-top:18px;font-size:11.5px">演示环境密码由后端 ADMIN_PASSWORD 配置；' +
      '<a href="/" target="_blank" rel="noopener">打开 H5 演示站 ›</a></p>' +
      '</div>' +
      '</main>' +
      '</div>';

    // 免密模式探测：后端开启 ADMIN_NO_PASSWORD 时隐藏密码框，点击即登录
    (async function detectLoginMode() {
      try {
        var res = await fetch(ADMIN_BASE + '/api/login-mode', { headers: { 'Accept': 'application/json' } });
        var mode = res.ok ? await res.json() : null;
        if (mode && mode.no_password) {
          var pwdField = $('#loginPassword');
          var pwdLabel = pwdField ? pwdField.closest('.field') : null;
          if (pwdLabel) pwdLabel.style.display = 'none';
          if (pwdField) { pwdField.required = false; pwdField.value = 'no-password-mode'; }
          var sub = $('.login-card .sub');
          if (sub) sub.textContent = '演示环境已开启免密登录，点击下方按钮即可进入后台。';
          var btn0 = $('#loginBtn');
          if (btn0) btn0.textContent = '点击进入后台';
        }
      } catch (e) { /* 探测失败则维持密码登录，不影响正常流程 */ }
    })();

    var form = $('#loginForm');
    form.addEventListener('submit', async function (ev) {
      ev.preventDefault();
      var input = $('#loginPassword');
      var btn = $('#loginBtn');
      var password = input ? input.value : '';
      if (!password) { showToast('请输入密码', true); return; }
      btn.disabled = true;
      btn.textContent = '登录中…';
      try {
        var res = await fetch(ADMIN_BASE + '/api/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
          body: JSON.stringify({ password: password })
        });
        var text = await res.text();
        var data = null;
        try { data = text ? JSON.parse(text) : null; } catch (err) { data = null; }
        if (!res.ok || !data || !data.token) {
          var msg = data && data.error && data.error.message ? data.error.message : '登录失败，请检查密码';
          throw new Error(msg);
        }
        saveToken(data.token);
        showToast('登录成功');
        if (location.hash.indexOf('#/') !== 0) location.hash = '#/dashboard';
        else route();
      } catch (err) {
        showToast(err.message || '登录失败', true);
        var box = $('.login-card .error-box');
        if (!box) {
          box = document.createElement('div');
          box.className = 'error-box';
          box.style.marginBottom = '14px';
          form.parentNode.insertBefore(box, form);
        }
        box.textContent = err.message || '登录失败';
        if (input) input.select();
      } finally {
        btn.disabled = false;
        btn.textContent = '登录后台';
      }
    });
  }

  /* ============================================================
   * 4. 框架与路由
   * ============================================================ */

  function renderShell(viewKey) {
    var nav = navByKey(viewKey);
    // 需求 1：每个板块显示对应题目数量（counts 接口异步取，先渲染后补）
    var items = NAV.map(function (n) {
      var badge = n.count ? '<span class="nav-count" data-count="' + esc(n.count) + '"></span>' : '';
      return '<button type="button" class="nav-item' + (n.key === viewKey ? ' active' : '') + '" data-nav="' + esc(n.key) + '" draggable="true" title="按住拖动可调整菜单顺序">' +
        '<span class="nav-ico">' + esc(n.ico) + '</span><span>' + esc(n.label) + '</span>' +
        '<span class="nav-grip" aria-hidden="true">⠿</span>' + badge + '</button>';
    }).join('');

    $('#app').innerHTML =
      '<div class="shell">' +
      '<button type="button" class="nav-toggle" data-action="toggle-nav" aria-label="展开菜单">☰ 菜单</button>' +
      '<aside class="sidebar" id="sideNav">' +
      '<div class="brand"><span class="brand-logo">九</span><div><b>九言表达训练</b><small>SPEAKUP ADMIN</small></div></div>' +
      '<div class="nav-label">内容与运营 <span class="nav-drag-tip">拖动菜单可排序</span></div>' +
      '<div class="nav-tools"><button type="button" class="nav-reset" data-action="nav-reset">↺ 恢复默认顺序</button></div>' +
      items +
      '<div class="sidebar-foot">' +
      '<a href="/" target="_blank" rel="noopener">↗ 打开 H5 演示站</a>' +
      '<a href="#/dashboard">↻ 回到看板</a>' +
      '</div>' +
      '</aside>' +
      '<section class="main">' +
      '<header class="topbar">' +
      '<div class="crumb-path">' + esc(nav.crumb) + '</div>' +
      '<span class="spacer"></span>' +
      '<button class="btn sm" data-action="reload-view">刷新</button>' +
      '<button class="btn sm danger" data-action="logout">退出登录</button>' +
      '</header>' +
      '<div class="content" id="content">' + loadingHTML('加载中…') + '</div>' +
      '</section>' +
      '</div>';
  }

  // 需求 1：板块题数角标——登录后拉一次 counts，菜单渲染后异步补数字
  async function loadNavCounts() {
    try {
      var c = await api('/admin/api/counts');
      state.counts = c;
      Array.prototype.forEach.call(document.querySelectorAll('.nav-count'), function (el) {
        var key = el.getAttribute('data-count') || '';
        var n = null;
        if (c.scenes_by_category) {
          for (var i = 0; i < SCENE_GROUPS.length; i++) {
            if (SCENE_GROUPS[i].key === key) n = c.scenes_by_category[SCENE_GROUPS[i].category] || 0;
          }
        }
        if (n == null) n = c[key];
        if (n != null) el.textContent = n;
      });
    } catch (err) { /* 角标失败不打扰主流程 */ }
  }

  function route() {
    if (!state.token) {
      renderLogin();
      return;
    }
    var raw = location.hash.replace(/^#\/?/, '');
    var key = (raw.split('/')[0] || 'dashboard').split('?')[0];
    var known = NAV.filter(function (n) { return n.key === key; })[0];
    if (!known) {
      location.hash = '#/dashboard';
      return;
    }
    state.view = key;
    // 换栏目（或新开页面）后筛选按钮回到「全部题目」
    state.listFilter = { status: 'all', cat: '' };
    renderShell(key);
    loadView(key);
    // 需求 1：菜单题数角标（renderShell 重建 DOM 后补数字）
    loadNavCounts();
  }

  async function loadView(key) {
    var seq = ++state.seq;
    var content = $('#content');
    if (!content) return;
    try {
      var out = await VIEWS[key]();
      if (seq !== state.seq) return;
      var el = $('#content');
      if (!el) return;
      el.innerHTML = out.html;
      if (out.mount) out.mount();
      wireView(key);
    } catch (err) {
      if (seq !== state.seq) return;
      var box = $('#content');
      if (!box) return;
      box.innerHTML = errorHTML(err && err.message ? err.message : '');
    }
  }

  function reloadView() {
    if (!state.view) return Promise.resolve();
    var content = $('#content');
    if (content) content.innerHTML = loadingHTML('刷新中…');
    return loadView(state.view); // 2026-12-12u：返回 promise，便于删题后精确等待列表刷新
  }

  /* ============================================================
   * 4.5 练习报告设置（需求 5：九大板块下方入口）
   * 五个报告区块展示开关，写 settings 表即时生效（无需发版）；
   * 关闭的区块服务端直接不下发，小程序报告页按字段缺省隐藏。
   * ============================================================ */

  var REPORT_TOGGLE_DEFS = [
    { key: 'report_show_praise', label: '「做得好」鼓励区', desc: '报告页顶部绿色鼓励卡片（点评亮点总结）' },
    { key: 'report_show_improvement', label: '「改进建议」区', desc: '针对性提升建议正文' },
    { key: 'report_show_quote', label: '「你的原话」摘录', desc: 'AI 从录音转写里摘出的原句引用' },
    { key: 'report_show_next_tip', label: '「下次怎么练」提示', desc: '报告页底部的下轮练习建议' },
    { key: 'report_show_ref_answer', label: '「参考答案」区', desc: '题库示范稿/参考回答（含场景 ref_note 说明）' }
  ];

  async function viewReportSettings() {
    var data = await api('/admin/api/settings');
    var toggles = REPORT_TOGGLE_DEFS.map(function (t) {
      var on = data ? data[t.key] !== false : true;
      return '<div class="card"><div class="card-head"><h3>' + esc(t.label) + '</h3><span class="spacer"></span>' +
        '<label class="field-inline"><input type="checkbox" data-report-toggle="' + esc(t.key) + '"' + (on ? ' checked' : '') + '> 展示</label></div>' +
        '<div class="card-body"><span class="muted">' + esc(t.desc) + '</span></div></div>';
    }).join('');

    var html = '<div class="fade-in">' +
      '<div class="page-head"><div><h1>练习报告设置</h1><p>控制学员练习报告页各区块的展示；关闭后服务端不再下发对应字段，保存即时生效（学员下次拉报告即按新开关渲染）。</p></div>' +
      '<span class="spacer"></span><button class="btn" data-action="reload-view">刷新</button></div>' +
      '<div class="grid-2">' + toggles + '</div>' +
      '<div class="card"><div class="card-body">' +
      '<button class="btn primary" id="reportSettingsSave">保存设置</button> ' +
      '<span class="muted" style="font-size:11.5px">评分五维度（观点逻辑/内容有效/语言精准/即时反应/语言流畅）与总分构成固定，不在此开关范围内。</span>' +
      '</div></div></div>';
    return { html: html };
  }

  function wireReportSettings() {
    var btn = $('#reportSettingsSave');
    if (!btn) return;
    btn.addEventListener('click', async function () {
      var body = {};
      Array.prototype.forEach.call(document.querySelectorAll('[data-report-toggle]'), function (el) {
        body[el.getAttribute('data-report-toggle')] = el.checked;
      });
      btn.disabled = true;
      btn.textContent = '保存中…';
      try {
        await api('/admin/api/settings', { method: 'PUT', body: body });
        showToast('练习报告设置已保存，即时生效');
      } catch (err) {
        showToast(err.message || '保存失败', true);
      } finally {
        btn.disabled = false;
        btn.textContent = '保存设置';
      }
    });
  }

  /* ============================================================
   * 5. 看板
   * ============================================================ */

  var FIELD_LABEL = { free_used: '免费已用', member_used_today: '会员今日已用' };

  async function viewDashboard() {
    var settled = await Promise.allSettled([
      api('/admin/api/stats'),
      api('/admin/api/reconcile'),
      api('/admin/api/quota-stats'),
      api('/admin/api/settings')
    ]);
    var stats = settled[0].status === 'fulfilled' ? settled[0].value : null;
    var statsErr = settled[0].status === 'rejected' ? settled[0].reason : null;
    var reconcile = settled[1].status === 'fulfilled' ? settled[1].value : null;
    var reconcileErr = settled[1].status === 'rejected' ? settled[1].reason : null;
    var quotaStats = settled[2].status === 'fulfilled' ? settled[2].value : null;
    var quotaErr = settled[2].status === 'rejected' ? settled[2].reason : null;
    var gateSettings = settled[3].status === 'fulfilled' ? settled[3].value : null;

    var rate = stats ? Math.round((Number(stats.review_ok_rate) || 0) * 1000) / 10 : 0;
    var html = '<div class="fade-in">';

    html += '<div class="page-head"><div><h1>数据看板</h1>' +
      '<p>统计口径排除 is_demo=1 的演示用户；成功率为今日 reviewed /（reviewed + failed）。</p></div>' +
      '<span class="spacer"></span>' +
      '<button class="btn" data-action="reload-view">刷新数据</button></div>';

    // 快速过审（D3）：看板首页大按钮，与「审核与门禁」页同源开关。
    if (gateSettings) {
      var reviewOnDash = !!gateSettings.review_mode;
      GATE_STATE.loaded = gateSettings;
      html += '<div class="card gate-hero' + (reviewOnDash ? ' gate-hero-on' : '') + '">' +
        '<div class="card-body gate-hero-row">' +
        '<div><div class="gate-hero-title">' + (reviewOnDash ? '审核模式进行中' : '快速过审') + '</div>' +
        '<div class="gate-hero-sub">' + (reviewOnDash
          ? '门禁已对全员放行。过审后请立刻关闭。'
          : '提审前打开，门禁对全员放行；过审后关闭。') + '</div></div>' +
        '<span class="spacer"></span>' +
        '<button class="btn ' + (reviewOnDash ? '' : 'primary') + ' gate-hero-btn" data-action="toggle-review-mode">' +
        (reviewOnDash ? '关闭审核模式' : '开启审核模式') + '</button>' +
        '</div></div>';
    }

    if (statsErr) {
      html += errorHTML(statsErr.message);
    } else {
      html += '<div class="stat-grid">' +
        '<div class="stat"><div class="s-label">今日新增用户</div><div class="s-value">' + esc(stats.today_new_users || 0) + '</div>' +
        '<div class="s-foot">不含演示账号</div></div>' +
        '<div class="stat"><div class="s-label">今日练习轮次</div><div class="s-value">' + esc(stats.today_rounds || 0) + '</div>' +
        '<div class="s-foot">录音创建即计入</div></div>' +
        '<div class="stat orange"><div class="s-label">点评成功率</div><div class="s-value">' + esc(rate) + '<small>%</small></div>' +
        '<div class="s-foot">成功 ' + esc(stats.reviewed_today || 0) + ' · 失败 ' + esc(stats.failed_today || 0) + '</div></div>' +
        '<div class="stat"><div class="s-label">近 7 天活跃用户</div><div class="s-value">' + esc(stats.active_users || 0) + '</div>' +
        '<div class="s-foot">有练习记录的去重用户</div></div>' +
        '</div>';
    }

    html += '<div class="dash-grid">';
    html += '<div class="card"><div class="card-head"><h3>账本对账（缓存 vs quota_ledger）</h3>' +
      '<span class="spacer"></span><span class="pill gray">只读自检</span></div><div class="card-body">';

    if (reconcileErr) {
      html += errorHTML(reconcileErr.message);
    } else if (!reconcile) {
      html += '<div class="empty">暂无对账结果</div>';
    } else {
      var mismatches = Array.isArray(reconcile.mismatches) ? reconcile.mismatches : [];
      if (reconcile.ok || mismatches.length === 0) {
        html += '<div class="reconcile-ok"><b>✓</b><div><b style="font-size:13px">账本一致</b>' +
          '<p>已核对 ' + esc(reconcile.checked || 0) + ' 个用户，users 缓存列与账本求和完全一致。</p></div></div>';
      } else {
        html += '<div class="reconcile-bad"><b>!</b><div><b style="font-size:13px">发现 ' + mismatches.length + ' 处不一致</b>' +
          '<p>共核对 ' + esc(reconcile.checked || 0) + ' 个用户。缓存列可由账本重建，请优先排查未走账本的写入路径。</p></div></div>';
      }
      if (mismatches.length) {
        html += '<div class="table-wrap" style="margin-top:12px"><table class="data">' +
          '<thead><tr><th>用户 ID</th><th>字段</th><th>缓存值</th><th>账本求和</th><th>差值</th></tr></thead><tbody>' +
          mismatches.map(function (m) {
            var diff = (Number(m.ledger) || 0) - (Number(m.cache) || 0);
            return '<tr><td class="mono">' + esc(m.user_id) + '</td>' +
              '<td>' + esc(FIELD_LABEL[m.field] || m.field) + '</td>' +
              '<td class="mono">' + esc(m.cache) + '</td>' +
              '<td class="mono">' + esc(m.ledger) + '</td>' +
              '<td class="mono" style="color:var(--danger)">' + esc(diff > 0 ? '+' + diff : diff) + '</td></tr>';
          }).join('') +
          '</tbody></table></div>';
      }
    }
    html += '</div></div>';

    // 额度与兑换看板（P0-3）：今日动账 / 码库 / 会员与免费余量 / 高频消耗预警
    html += '<div class="card"><div class="card-head"><h3>额度与兑换看板</h3>' +
      '<span class="spacer"></span><span class="pill gray">quota_ledger 唯一真相</span></div><div class="card-body">';
    if (quotaErr) {
      html += errorHTML(quotaErr.message);
    } else if (!quotaStats) {
      html += '<div class="empty">暂无额度统计</div>';
    } else {
      var td = quotaStats.today || {};
      var cd = quotaStats.codes || {};
      var ud = quotaStats.users || {};
      var heavy = Array.isArray(quotaStats.heavy_users) ? quotaStats.heavy_users : [];
      var redeems = Array.isArray(quotaStats.recent_redeems) ? quotaStats.recent_redeems : [];
      html += '<div class="stat-grid" style="grid-template-columns:repeat(4,1fr)">' +
        '<div class="stat"><div class="s-label">今日动账（净消耗）</div><div class="s-value">' + esc(td.net_consume || 0) + '</div>' +
        '<div class="s-foot">扣 ' + esc(td.charges || 0) + ' · 退 ' + esc(td.refunds || 0) + ' · 赠 ' + esc(td.grants || 0) + '</div></div>' +
        '<div class="stat"><div class="s-label">码库状态</div><div class="s-value">' + esc(cd.unused || 0) + '</div>' +
        '<div class="s-foot">未用 ' + esc(cd.unused || 0) + ' · 已用 ' + esc(cd.used || 0) + ' · 作废 ' + esc(cd.void || 0) + '</div></div>' +
        '<div class="stat"><div class="s-label">在期会员</div><div class="s-value">' + esc(ud.active_members || 0) + '</div>' +
        '<div class="s-foot">免费用户 ' + esc(ud.free_users || 0) + ' · 免费余量合计 ' + esc(ud.free_remaining_total || 0) + '</div></div>' +
        '<div class="stat' + (heavy.length ? ' orange' : '') + '"><div class="s-label">今日高频消耗</div><div class="s-value">' + esc(heavy.length) + '</div>' +
        '<div class="s-foot">今日轮次 ≥5 的用户数</div></div>' +
        '</div>';
      if (heavy.length) {
        html += '<div class="kv-inline" style="margin-top:10px">' + heavy.map(function (h) {
          return '<span>用户 <b class="mono">' + esc(h.user_id) + '</b>' + (h.nickname ? '(' + esc(h.nickname) + ')' : '') +
            ' 今日 <b>' + esc(h.today_rounds) + '</b> 轮</span>';
        }).join('') + '</div>';
      }
      if (redeems.length) {
        html += '<div style="margin-top:12px"><h4 style="margin:0 0 8px;font-size:12.5px;color:var(--text-sub)">最近核销</h4>' +
          '<div class="table-wrap"><table class="data"><thead><tr><th>兑换码</th><th>天数</th><th>用户</th><th>核销时间</th></tr></thead><tbody>' +
          redeems.map(function (r0) {
            return '<tr><td class="mono">' + esc(r0.code) + '</td><td class="mono">' + (String(r0.days) === '0' ? '<span class="pill green">永久</span>' : esc(r0.days) + '天') + '</td>' +
              '<td class="mono">' + esc(r0.used_by || '—') + '</td><td class="nowrap muted">' + esc(fmtTime(r0.used_at)) + '</td></tr>';
          }).join('') + '</tbody></table></div></div>';
      }
    }
    html += '</div></div>';

    html += '<div class="card"><div class="card-head"><h3>运营快捷入口</h3></div><div class="card-body">' +
      '<div class="toolbar">' +
      '<a class="btn" href="#/audit">AI 点评抽检台</a>' +
      '<a class="btn" href="#/topics">管理话题题库</a>' +
      '<a class="btn" href="#/stories">管理故事素材</a>' +
      '<a class="btn" href="#/codes">生成兑换码</a>' +
      '<a class="btn" href="#/rounds">查看练习记录</a>' +
      '</div>' +
      '<p class="muted" style="margin:12px 0 0;font-size:12px">额度真相在 quota_ledger；users.free_used / member_used_today 是可重建缓存。</p>' +
      '</div></div>';

    html += '</div></div>';
    return { html: html };
  }

  /* ============================================================
   * 5.5 审核与门禁（批次D 2026-12-08：settings 三键运行时开关）
   * ============================================================ */

  var GATE_STATE = { loaded: null };

  async function viewGate() {
    var data = await api('/admin/api/settings');
    GATE_STATE.loaded = data;
    var trial = Number(data.free_trial_total) || 0;
    var html = '<div class="fade-in">';

    html += '<div class="page-head"><div><h1>审核与门禁</h1>' +
      '<p>四个开关即时生效（无需发版）：客户端启动时拉取 /v1/gate；免费试用次数走账本实时核算。</p></div>' +
      '<span class="spacer"></span>' +
      '<button class="btn" data-action="reload-view">刷新</button></div>';

    // 快速过审大按钮（D3）：提审前开、过审后关。
    var reviewOn = !!data.review_mode;
    html += '<div class="card gate-hero' + (reviewOn ? ' gate-hero-on' : '') + '">' +
      '<div class="card-body gate-hero-row">' +
      '<div><div class="gate-hero-title">' + (reviewOn ? '审核模式进行中' : '快速过审') + '</div>' +
      '<div class="gate-hero-sub">' + (reviewOn
        ? '门禁已对全员放行（审核同学可见完整体验）。过审后请立刻关闭，恢复激活门禁。'
        : '提审微信审核前打开：门禁对全员放行，避免审核同学被「未激活」挡住。过审后关闭即可。') + '</div></div>' +
      '<span class="spacer"></span>' +
      '<button class="btn ' + (reviewOn ? '' : 'primary') + ' gate-hero-btn" data-action="toggle-review-mode">' +
      (reviewOn ? '关闭审核模式' : '开启审核模式') + '</button>' +
      '</div></div>';

    html += '<div class="dash-grid">';

    // 三开关 + 试用次数表单
    html += '<div class="card"><div class="card-head"><h3>运行时开关</h3>' +
      '<span class="spacer"></span><span class="pill gray">settings 表 · 即时生效</span></div><div class="card-body">' +

      '<div class="gate-row"><div><b>激活门禁</b>' +
      '<p class="muted">开启后，未激活且试用余量为 0 的用户访问题目内容接口返回 403 gate_locked，题干不下发（防抓包抄题）。/v1/gate、/v1/quota、兑换入口不受限。</p></div>' +
      '<label class="switch"><input type="checkbox" id="gateEnabledSw"' + (data.gate_enabled ? ' checked' : '') + '><span class="track"></span></label></div>' +

      '<div class="gate-row"><div><b>快速过审（review_mode）</b>' +
      '<p class="muted">开启时门禁对全员放行。与上方大按钮联动，同一个开关。</p></div>' +
      '<label class="switch"><input type="checkbox" id="reviewModeSw"' + (data.review_mode ? ' checked' : '') + '><span class="track"></span></label></div>' +

      '<div class="gate-row"><div><b>会员入口显示（member_ui_visible）</b>' +
      '<p class="muted">任务A 审核联动：关闭后，小程序首页/成长/我的页的会员徽章、激活会员按钮、免费试用提示等付费相关 UI 自动隐藏（服务端放行逻辑不变）；开启后恢复显示。快速过审开启时也会自动隐藏。</p></div>' +
      '<label class="switch"><input type="checkbox" id="memberUiSw"' + (data.member_ui_visible !== false ? ' checked' : '') + '><span class="track"></span></label></div>' +

      '<div class="gate-row"><div><b>免费试用次数</b>' +
      '<p class="muted">每位用户一次性赠送的 AI 点评次数（0 = 不赠送，上限 99）。修改只影响之后注册的用户；已消耗记录以 quota_ledger 为准。</p></div>' +
      '<div class="gate-trial"><input type="number" id="freeTrialTotal" class="input" min="0" max="99" step="1" value="' + esc(trial) + '">' +
      '<button class="btn sm" data-action="save-trial">保存</button></div></div>' +

      '</div></div>';

    // 操作说明卡
    html += '<div class="card"><div class="card-head"><h3>上线流程备忘</h3></div><div class="card-body">' +
      '<ol class="gate-steps">' +
      '<li>提审前：开启「快速过审」，门禁全员放行；如需隐藏会员/付费入口，可同时关闭「会员入口显示」（或依赖快速过审自动隐藏）。</li>' +
      '<li>过审后：关闭「快速过审」；如需正式运营付费墙，再开启「激活门禁」并配置免费试用次数。</li>' +
      '<li>开关改动即时生效，客户端下次请求即感知，无需重新发版。</li>' +
      '</ol>' +
      '<p class="muted" style="margin-top:10px;font-size:12px">账本 quota_ledger 是配额唯一真相；users 缓存列可用「看板 → 账本对账」核查。</p>' +
      '</div></div>';

    // 账号与安全（主人需求 3）：后台改密码；改成功后全部会话吊销，需用新密码重登
    html += '<div class="card"><div class="card-head"><h3>账号与安全</h3>' +
      '<span class="muted">修改后所有登录会话立即失效，需重新登录</span></div><div class="card-body">' +
      '<form id="pwForm" autocomplete="off" style="max-width:420px;display:flex;flex-direction:column;gap:10px">' +
      '<input class="input" type="password" id="pwOld" placeholder="当前密码" required>' +
      '<input class="input" type="password" id="pwNew" placeholder="新密码（10–64 位）" minlength="10" maxlength="64" required>' +
      '<input class="input" type="password" id="pwNew2" placeholder="确认新密码" minlength="10" maxlength="64" required>' +
      '<button class="btn primary" type="submit" id="pwBtn">修改密码</button>' +
      '</form></div></div>';

    html += '</div></div>';
    return {
      html: html,
      mount: function () {
        var gateSw = $('#gateEnabledSw');
        if (gateSw) gateSw.addEventListener('change', onGateSwitch);
        var reviewSw = $('#reviewModeSw');
        if (reviewSw) reviewSw.addEventListener('change', onReviewSwitch);
        var memberUiSw = $('#memberUiSw');
        if (memberUiSw) memberUiSw.addEventListener('change', onMemberUiSwitch);

        var pwForm = $('#pwForm');
        if (pwForm) pwForm.addEventListener('submit', onChangePassword);
      }
    };
  }

  // 后台改密码提交（主人需求 3）：服务端改完吊销全部 token（含当前），
  // 前端立即清 token 渲染登录页，避免后续每个请求都 401 重定向。
  async function onChangePassword(ev) {
    ev.preventDefault();
    var old = $('#pwOld').value, next = $('#pwNew').value, again = $('#pwNew2').value;
    if (next !== again) { showToast('两次输入的新密码不一致', true); return; }
    var btn = $('#pwBtn');
    btn.disabled = true;
    btn.textContent = '提交中…';
    try {
      await api('/admin/api/password', { method: 'PUT', body: { old_password: old, new_password: next } });
      saveToken('');
      renderLogin('密码已修改，请用新密码重新登录');
    } catch (err) {
      showToast(err.message || '修改失败', true);
    } finally {
      btn.disabled = false;
      btn.textContent = '修改密码';
    }
  }

  async function patchSettings(payload, okMsg) {
    try {
      var data = await api('/admin/api/settings', { method: 'PUT', body: payload });
      GATE_STATE.loaded = data;
      showToast(okMsg);
      reloadView();
    } catch (err) {
      showToast(err.message || '保存失败', true);
      reloadView();
    }
  }

  function onGateSwitch(ev) {
    var next = ev.target.checked;
    if (!next) {
      var really = confirmDialog({
        title: '关闭激活门禁',
        message: '关闭后所有用户（含未激活）都能访问全部题目内容。确定关闭？',
        confirmText: '关闭门禁'
      }).then(function (ok) {
        if (ok) patchSettings({ gate_enabled: false }, '激活门禁已关闭');
        else reloadView();
      });
      void really;
      return;
    }
    patchSettings({ gate_enabled: true }, '激活门禁已开启');
  }

  function onReviewSwitch(ev) {
    patchSettings({ review_mode: ev.target.checked },
      ev.target.checked ? '审核模式已开启（门禁全员放行）' : '审核模式已关闭');
  }

  function onMemberUiSwitch(ev) {
    patchSettings({ member_ui_visible: ev.target.checked },
      ev.target.checked ? '会员入口已恢复显示' : '会员入口已隐藏（小程序付费相关 UI 不再露出）');
  }

  async function saveTrialTotal() {
    var input = $('#freeTrialTotal');
    if (!input) return;
    var n = parseInt(input.value, 10);
    if (isNaN(n) || n < 0 || n > 99) {
      showToast('免费试用次数需在 0–99 之间（0=不赠送）', true);
      return;
    }
    await patchSettings({ free_trial_total: n }, '免费试用次数已保存：' + n);
  }

  /* ============================================================
   * 6. 通用 CRUD
   * ============================================================ */

  function enabledOf(item) {
    return Number(item.enabled) !== 0;
  }

  // 后台列表接口对部分列使用 COALESCE(...) 但未声明别名，JSON 键会变成
  // "COALESCE(enabled,1)" 这类形式；这里统一还原成裸列名，便于表单与开关使用。
  function normalizeItem(raw) {
    var out = {};
    Object.keys(raw || {}).forEach(function (key) {
      var m = key.match(/^COALESCE\(\s*([A-Za-z_]+)/);
      if (m) out[m[1]] = raw[key];
      else out[key] = raw[key];
    });
    return out;
  }

  // ============ 今日推荐 · 批量上传 Excel ============
  var BATCH_COLORS = ['#BFE3D0', '#C3DCF2', '#F5E3A9', '#F4CCC2', '#D9CDEC', '#F4CBA4'];
  var batchRows = []; // 当前解析出的待上架行
  var lastAutotagText = ''; // 自动识别：保存用户粘贴的原文，供「返回修改」回填
  var recognizeMode = false; // 当前预览是否来自「自动识别」（区别于 Excel 批量上传）

  // 2026-12-12s：识别结果「要素完整性」检查。以各板块识别预览表格展示的列为准：
  // 求职面试/六场景 = 标题/场景描述/开场白/提示要点/参考回应/小类目；
  // 复述总结 = 标题/正文/引导关键点/小类目；随机话题/今日推荐 = 标题/标签。
  // 返回缺失要素名称数组，空数组表示该行要素齐全、可上架。
  function missingFieldsOf(row) {
    row = row || {};
    var miss = [];
    if (!String(row.title || '').trim()) miss.push('标题');
    if (isStoryView()) {
      var isJob = isSceneJobView();
      if (!String(row.body || row.content || '').trim()) miss.push(isJob ? '场景描述' : '正文');
      if (isJob && !String(row.opener || '').trim()) miss.push(openerLabel());
      if (!(row.questions || []).some(function (q) { return String(q || '').trim(); })) {
        miss.push(isJob ? '提示要点' : '引导讲述关键点');
      }
      if (isJob && !String(row.ref_answer || '').trim()) miss.push('参考回应');
      if (!String(row.category || '').trim()) miss.push('小类目');
    } else {
      // 随机话题 / 今日推荐：标题 + 标签
      var tags = row.tags;
      var hasTag = Array.isArray(tags)
        ? tags.some(function (t) { return String(t || '').trim(); })
        : String(tags || '').split(/[,，、\/;；\s]+/).some(function (t) { return String(t || '').trim(); });
      if (!hasTag) miss.push('标签');
    }
    return miss;
  }

  // 生成并下载 Excel 模板（含表头 + 2 行示例 + 填写说明 sheet）
  function downloadBatchTemplate() {
    if (typeof XLSX === 'undefined') { showToast('Excel 组件未加载，请刷新页面重试', true); return; }
    var wb = XLSX.utils.book_new();
    var head = ['题目标题', '标签1', '标签2', '标签3'];
    var demo1 = ['压力最大的时候，你会怎么给自己减压？', '情绪', '观点', ''];
    var demo2 = ['说说一部你看了不止一遍的电影', '兴趣', '故事', ''];
    var wsData = XLSX.utils.aoa_to_sheet([head, demo1, demo2]);
    wsData['!cols'] = [{ wch: 48 }, { wch: 14 }, { wch: 14 }, { wch: 14 }];
    XLSX.utils.book_append_sheet(wb, wsData, '题目');
    var guide = [
      ['今日推荐 · 批量上传填写说明'],
      [''],
      ['1. 在「题目」工作表逐行填写，一行 = 一道题；第 1 行是表头，不要删除或修改。'],
      ['2. 「题目标题」必填；标签至少填 1 个、最多 3 个（对应 标签1/2/3）。'],
      ['3. 标签颜色由管理员在上传后的预览里自行选择，Excel 里不需要填颜色。'],
      ['4. 单次最多 500 行；标题为空的行会自动跳过。'],
      ['5. 填好后保存为 .xlsx / .xls / .csv 均可，回到页面点「选择文件」→「解析预览」→「确认批量上架」。'],
      [''],
      ['示例：'],
      ['题目标题', '标签1', '标签2', '标签3'],
      ['压力最大的时候，你会怎么给自己减压？', '情绪', '观点', '']
    ];
    var wsGuide = XLSX.utils.aoa_to_sheet(guide);
    wsGuide['!cols'] = [{ wch: 90 }];
    XLSX.utils.book_append_sheet(wb, wsGuide, '填写说明');
    XLSX.writeFile(wb, '今日推荐批量上传模板.xlsx');
    showToast('模板已下载');
  }

  function openBatchUploadModal() {
    if (typeof XLSX === 'undefined') { showToast('Excel 组件未加载，请刷新页面重试', true); return; }
    batchRows = [];
    var root = $('#modalRoot');
    root.innerHTML = '<div class="overlay" data-overlay><div class="modal recog-input" role="dialog">' +
      '<div class="modal-head"><h3>📥 批量上传 · 今日推荐题目</h3><span class="spacer"></span>' +
      '<button class="close" data-action="close-modal" aria-label="关闭">×</button></div>' +
      '<div class="modal-body">' +
      '<div class="batch-guide">' +
      '<b>填写步骤</b>' +
      '<ol>' +
      '<li>点「下载 Excel 模板」，按模板格式填写（一行一道题）。</li>' +
      '<li>题目标题必填，标签至少 1 个、最多 3 个，颜色上传后再选。</li>' +
      '<li>保存后点下方「选择文件」载入，核对预览，再「确认批量上架」。</li>' +
      '</ol>' +
      '<button class="btn sm" data-action="batch-template">⬇ 下载 Excel 模板</button>' +
      '</div>' +
      '<div class="batch-file-row">' +
      '<input type="file" id="batchFile" accept=".xlsx,.xls,.csv">' +
      '<button class="btn sm primary" data-action="batch-parse">解析预览</button>' +
      '</div>' +
      '<div id="batchPreview" class="batch-preview"><span class="muted">尚未载入文件</span></div>' +
      '</div>' +
      '<div class="modal-foot"><button class="btn" data-action="close-modal">取消</button>' +
      '<button class="btn primary" data-action="batch-confirm" disabled id="batchConfirmBtn">确认批量上架</button></div>' +
      '</div></div>';
    var f = $('#batchFile');
    if (f) f.addEventListener('change', function () {
      var btn = $('#batchConfirmBtn'); if (btn) btn.disabled = true;
      var pv = $('#batchPreview'); if (pv) pv.innerHTML = '<span class="muted">文件已选择，点「解析预览」继续</span>';
    });
  }

  // 解析 Excel/CSV → 预览
  function parseBatchFile() {
    var f = $('#batchFile');
    if (!f || !f.files || !f.files[0]) { showToast('请先选择文件', true); return; }
    var file = f.files[0];
    var reader = new FileReader();
    reader.onload = function (e) {
      try {
        var data = new Uint8Array(e.target.result);
        var wb = XLSX.read(data, { type: 'array' });
        var sheet = wb.Sheets[wb.SheetNames[0]];
        var aoa = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '' });
        batchRows = [];
        for (var i = 1; i < aoa.length; i++) {
          var row = aoa[i];
          var title = String(row[0] || '').trim();
          if (!title) continue; // 跳过空标题行（含表头重复、示例说明行）
          var tagNames = [row[1], row[2], row[3]].map(function (x) { return String(x || '').trim(); }).filter(Boolean).slice(0, 3);
          var colors = tagNames.map(function (_, ci) { return BATCH_COLORS[ci % BATCH_COLORS.length]; });
          batchRows.push({
            title: title,
            tags: tagNames.join(','),
            tag_colors: JSON.stringify(colors.map(function (c) { return { color: c }; }))
          });
        }
        renderBatchPreview();
        var btn = $('#batchConfirmBtn'); if (btn) btn.disabled = batchRows.length === 0;
        if (!batchRows.length) showToast('没读到有效数据行，请检查表格格式', true);
      } catch (err) {
        showToast('解析失败：' + (err.message || '文件格式错误'), true);
      }
    };
    reader.readAsArrayBuffer(file);
  }

  function renderBatchPreview() {
    var pv = $('#batchPreview');
    if (!pv) return;
    if (!batchRows.length) { pv.innerHTML = '<span class="muted">没有可上架的数据</span>'; return; }
    var show = batchRows.slice(0, 20);
    var h = '<div class="batch-count">共解析 <b>' + batchRows.length + '</b> 条有效题目' +
      (batchRows.length > 20 ? '（下面只预览前 20 条）' : '') + '</div>' +
      '<table class="batch-tbl"><thead><tr><th style="width:44px">#</th><th>题目标题</th><th>标签</th></tr></thead><tbody>';
    show.forEach(function (r, i) {
      var badges = String(r.tags || '').split(',').filter(Boolean).map(function (n, ci) {
        return '<span class="tag-badge" style="background:' + BATCH_COLORS[ci % BATCH_COLORS.length] + '">' + esc(n) + '</span>';
      }).join('');
      h += '<tr><td class="muted">' + (i + 1) + '</td><td>' + esc(r.title) + '</td><td><div class="qt-pv-tags">' + badges + '</div></td></tr>';
    });
    h += '</tbody></table>';
    pv.innerHTML = h;
  }

  // 2026-12-12s：识别预览的「缺要素拦截」。仅自动识别路径生效，Excel 批量上传不受影响。
  // 只要有任一题缺要素，就拒绝整批上架，提示用「返回修改」补齐或「移除」删除。
  function blockIncompleteRows() {
    if (!recognizeMode) return false;
    var bad = [];
    batchRows.forEach(function (r, i) {
      var miss = missingFieldsOf(r);
      if (miss.length) bad.push('第 ' + (i + 1) + ' 道（缺' + miss.join('、') + '）');
    });
    if (bad.length) {
      showToast('有 ' + bad.length + ' 道题缺少要素，不能上架：' + bad.slice(0, 3).join('；') +
        (bad.length > 3 ? ' 等' : '') + '。请点「返回修改」补齐，或点「移除」删除后再上架', true);
      return true;
    }
    return false;
  }

  // 确认批量上架
  async function confirmBatchPublish() {
    if (!batchRows.length) { showToast('没有可上架的数据', true); return; }
    if (blockIncompleteRows()) return;
    var btn = $('#batchConfirmBtn');
    if (btn) { btn.disabled = true; btn.textContent = '上架中…'; }
    try {
      var res = await api('/admin/api/daily-pool/batch-publish', {
        method: 'POST', body: { items: batchRows }
      });
      var msg = '批量上架完成：成功 ' + (res.created || 0) + ' / ' + (res.total || batchRows.length) + ' 条';
      if (res.failed && res.failed.length) msg += '，失败 ' + res.failed.length + ' 条';
      showToast(msg);
      closeModal();
      batchRows = [];
      reloadView();
    } catch (err) {
      showToast('批量上架失败：' + (err.message || '未知错误'), true);
      if (btn) { btn.disabled = false; btn.textContent = '确认批量上架'; }
    }
  }

  // ============ 随机话题 · 批量上传 Excel（标题｜标签1-3，无正文/小类目） ============
  function downloadTopicTemplate() {
    if (typeof XLSX === 'undefined') { showToast('Excel 组件未加载，请刷新页面重试', true); return; }
    var wb = XLSX.utils.book_new();
    var head = ['题目标题', '标签1', '标签2', '标签3'];
    var demo1 = ['压力最大的时候，你会怎么给自己减压？', '情绪', '观点', ''];
    var demo2 = ['如果可以掌握一项新技能，你最想学什么？', '成长', '', ''];
    var ws = XLSX.utils.aoa_to_sheet([head, demo1, demo2]);
    ws['!cols'] = [{ wch: 44 }, { wch: 14 }, { wch: 14 }, { wch: 14 }];
    XLSX.utils.book_append_sheet(wb, ws, '题目');
    var guide = [
      ['随机话题 · 批量上传填写说明'],
      [''],
      ['1. 在「题目」工作表逐行填写，一行 = 一道题；第 1 行是表头，不要删除或修改。'],
      ['2. 「题目标题」必填；标签最多 3 个（标签1/2/3），可留空。'],
      ['3. 随机话题不设正文、不设小类目，无需填写这两项。'],
      ['4. 标题为空的行会自动跳过；单次最多 500 行。'],
      ['5. 填好后保存为 .xlsx / .xls / .csv 均可，回到页面点「选择文件」→「解析预览」→「确认批量上架」。']
    ];
    var wsGuide = XLSX.utils.aoa_to_sheet(guide);
    wsGuide['!cols'] = [{ wch: 96 }];
    XLSX.utils.book_append_sheet(wb, wsGuide, '填写说明');
    XLSX.writeFile(wb, '随机话题批量上传模板.xlsx');
    showToast('模板已下载');
  }

  function openTopicBatchModal() {
    if (typeof XLSX === 'undefined') { showToast('Excel 组件未加载，请刷新页面重试', true); return; }
    batchRows = [];
    var root = $('#modalRoot');
    root.innerHTML = '<div class="overlay" data-overlay><div class="modal recog-input" role="dialog">' +
      '<div class="modal-head"><h3>📥 批量上传 · 随机话题</h3><span class="spacer"></span>' +
      '<button class="close" data-action="close-modal" aria-label="关闭">×</button></div>' +
      '<div class="modal-body">' +
      '<div class="batch-guide">' +
      '<b>填写步骤</b>' +
      '<ol>' +
      '<li>点「下载 Excel 模板」，按模板格式填写（一行一道题）。</li>' +
      '<li>题目标题必填，标签最多 3 个；随机话题不需要正文和小类目。</li>' +
      '<li>保存后点下方「选择文件」载入，核对预览，再「确认批量上架」。</li>' +
      '</ol>' +
      '<button class="btn sm" data-action="batch-template">⬇ 下载 Excel 模板</button>' +
      '</div>' +
      '<div class="batch-file-row">' +
      '<input type="file" id="batchFile" accept=".xlsx,.xls,.csv">' +
      '<button class="btn sm primary" data-action="batch-parse">解析预览</button>' +
      '</div>' +
      '<div id="batchPreview" class="batch-preview"><span class="muted">尚未载入文件</span></div>' +
      '</div>' +
      '<div class="modal-foot"><button class="btn" data-action="close-modal">取消</button>' +
      '<button class="btn primary" data-action="batch-confirm" disabled id="batchConfirmBtn">确认批量上架</button></div>' +
      '</div></div>';
    var f = $('#batchFile');
    if (f) f.addEventListener('change', function () {
      var btn = $('#batchConfirmBtn'); if (btn) btn.disabled = true;
      var pv = $('#batchPreview'); if (pv) pv.innerHTML = '<span class="muted">文件已选择，点「解析预览」继续</span>';
    });
  }

  function parseTopicBatchFile() {
    var f = $('#batchFile');
    if (!f || !f.files || !f.files[0]) { showToast('请先选择文件', true); return; }
    var reader = new FileReader();
    reader.onload = function (e) {
      try {
        var wb = XLSX.read(new Uint8Array(e.target.result), { type: 'array' });
        var sheet = wb.Sheets[wb.SheetNames[0]];
        var aoa = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '' });
        // 表头兼容：老模板是「题目标题｜正文｜小类目｜标签1-3」，新模板是「题目标题｜标签1-3」。
        // 随机话题已不设正文与小类目，老模板只取标题和标签列。
        var head = (aoa[0] || []).map(function (x) { return String(x || '').trim(); });
        var bodyCol = head.indexOf('正文');
        var catCol = head.indexOf('小类目');
        var tagCols = [];
        head.forEach(function (h, hi) {
          if (/^标签\s*[1-3]?$/.test(h)) tagCols.push(hi);
        });
        if (!tagCols.length) tagCols = bodyCol >= 0 ? [bodyCol + 2, bodyCol + 3, bodyCol + 4] : [1, 2, 3];
        batchRows = [];
        for (var i = 1; i < aoa.length; i++) {
          var row = aoa[i];
          var title = String(row[0] || '').trim();
          if (!title) continue;
          var names = tagCols.map(function (ci) { return String(row[ci] || '').trim(); })
            .filter(Boolean).slice(0, 3);
          batchRows.push({
            title: title,
            tags: names.join(','),
            tag_colors: JSON.stringify(names.map(function (_, ci) { return { color: BATCH_COLORS[ci % BATCH_COLORS.length] }; }))
          });
        }
        renderTopicBatchPreview();
        var btn = $('#batchConfirmBtn'); if (btn) btn.disabled = batchRows.length === 0;
        if (!batchRows.length) showToast('没读到有效数据行，请检查表格格式', true);
      } catch (err) {
        showToast('解析失败：' + (err.message || '文件格式错误'), true);
      }
    };
    reader.readAsArrayBuffer(f.files[0]);
  }

  function renderTopicBatchPreview() {
    var pv = $('#batchPreview');
    if (!pv) return;
    if (!batchRows.length) { pv.innerHTML = '<span class="muted">没有可上架的数据</span>'; return; }
    var show = batchRows.slice(0, 20);
    var h = '<div class="batch-count">共解析 <b>' + batchRows.length + '</b> 条有效题目' +
      (batchRows.length > 20 ? '（下面只预览前 20 条）' : '') + '</div>' +
      '<table class="batch-tbl"><thead><tr><th style="width:40px">#</th><th>题目标题</th><th style="width:240px">标签</th></tr></thead><tbody>';
    show.forEach(function (r, i) {
      var badges = String(r.tags || '').split(',').filter(Boolean).map(function (n, ci) {
        return '<span class="tag-badge" style="background:' + BATCH_COLORS[ci % BATCH_COLORS.length] + '">' + esc(n) + '</span>';
      }).join('') || '<span class="muted">—</span>';
      h += '<tr><td class="muted">' + (i + 1) + '</td><td>' + esc(r.title) + '</td>' +
        '<td><div class="qt-pv-tags">' + badges + '</div></td></tr>';
    });
    pv.innerHTML = h + '</tbody></table>';
  }

  async function confirmTopicBatchPublish() {
    if (!batchRows.length) { showToast('没有可上架的数据', true); return; }
    if (blockIncompleteRows()) return;
    var rows = batchRows.map(function (r) {
      return {
        title: r.title || '',
        tags: r.tags || '', tag_colors: r.tag_colors || ''
      };
    });
    var btn = $('#batchConfirmBtn');
    if (btn) { btn.disabled = true; btn.textContent = '上架中…'; }
    try {
      var res = await api('/admin/api/topics/batch-publish', { method: 'POST', body: { items: rows } });
      var msg = '批量上架完成：成功 ' + (res.created || 0) + ' / ' + (res.total || rows.length) + ' 条';
      if (res.failed && res.failed.length) msg += '，失败 ' + res.failed.length + ' 条';
      showToast(msg);
      closeModal();
      batchRows = [];
      reloadView();
    } catch (err) {
      showToast('批量上架失败：' + (err.message || '未知错误'), true);
      if (btn) { btn.disabled = false; btn.textContent = '确认批量上架'; }
    }
  }

  async function confirmStoryBatchPublish() {
    if (!batchRows.length) { showToast('没有可上架的数据', true); return; }
    if (blockIncompleteRows()) return;
    var isJob = isSceneJobView();
    var missing = [];
    var rows = batchRows.map(function (r, i) {
      if (!String(r.category || '').trim()) missing.push(i + 1);
      var text = r.body || r.content || '';
      if (isJob) {
        return {
          title: r.title || '', description: String(text || ''),
          questions: (r.questions || []).slice(0, 3),
          opener: r.opener || '', ref_answer: r.ref_answer || '',
          category: String(r.category || '').trim()
        };
      }
      return {
        title: r.title || '',
        content: storyTextToArray(text),
        questions: (r.questions || []).slice(0, 3),
        category: String(r.category || '').trim()
      };
    });
    if (missing.length) {
      showToast('第 ' + missing.slice(0, 5).join(' / ') + ' 行缺少小类目，请补齐后再上架', true);
      return;
    }
    var btn = $('#batchConfirmBtn');
    if (btn) { btn.disabled = true; btn.textContent = '上架中…'; }
    try {
      var batchBody = { items: rows };
      if (isJob) batchBody.board = storyBoardName();
      var res = await api(storyBatchApi(), { method: 'POST', body: batchBody });
      var msg = '批量上架完成：成功 ' + (res.created || 0) + ' / ' + (res.total || rows.length) + ' 条';
      if (res.failed && res.failed.length) msg += '，失败 ' + res.failed.length + ' 条';
      showToast(msg);
      closeModal();
      batchRows = [];
      reloadView();
    } catch (err) {
      showToast('批量上架失败：' + (err.message || '未知错误'), true);
      if (btn) { btn.disabled = false; btn.textContent = '确认上架'; }
    }
  }

  // ============ 今日推荐 · 自动识别题目（粘贴文本 → 最多10道） ============
  // 解析每行「题目 + 标签」：支持多种分隔，容错优先。
  function parseRecognizedTopics(text) {
    var lines = String(text || '').split(/[\r\n]+/);
    var out = [];
    lines.forEach(function (line) {
      if (out.length >= 10) return;
      var s = line.trim();
      if (!s) return;
      // 去行首序号：1. / 1、/ (1) / ① / - 等
      s = s.replace(/^\s*(?:\(?\d+\)?[\.、\)]|[①②③④⑤⑥⑦⑧⑨⑩]|[-—·•])\s*/, '').trim();
      if (!s) return;
      var title = s, tagStr = '';
      // 优先「标签：...」显式标记
      var mTag = s.match(/^(.*?)[\s,，]*标签\s*[:：]\s*(.+)$/);
      if (mTag) {
        title = mTag[1].trim(); tagStr = mTag[2].trim();
      } else {
        // 其次竖线分隔（左边题目，右边标签）
        var pipe = s.split(/\s*[|｜]\s*/);
        if (pipe.length >= 2) {
          title = pipe[0].trim(); tagStr = pipe.slice(1).join(' ').trim();
        } else {
          // 再次括号包裹的标签：题目（标签1、标签2）
          var mBr = s.match(/^(.*?)[（(]([^）)]*)[）)]\s*$/);
          if (mBr && mBr[2].trim()) {
            title = mBr[1].trim(); tagStr = mBr[2].trim();
          } else {
            // 最后：按逗号/顿号切开，从尾部往前取「短片段」作标签（题目标题本身常含逗号）
            var segs = s.split(/[,，、;；]/).map(function (x) { return x.trim(); }).filter(Boolean);
            if (segs.length >= 2) {
              var tagIdx = segs.length;
              while (tagIdx > 0 && (segs.length - tagIdx) < 3) {
                var cand = segs[tagIdx - 1];
                // 标签特征：短、无句末标点；否则视为题目的一部分，停止
                if (cand.length <= 10 && !/[？?！!。；;]$/.test(cand)) tagIdx--;
                else break;
              }
              if (tagIdx < segs.length) {
                title = segs.slice(0, tagIdx).join('，');
                tagStr = segs.slice(tagIdx).join(',');
              } else {
                title = s;
              }
            }
          }
        }
      }
      title = String(title || '').trim().replace(/^题目标题\s*[:：]\s*/, '').trim();
      if (!title) return;
      var names = String(tagStr || '').split(/[,，、\/;；\s]+/).map(function (x) { return x.trim(); }).filter(Boolean).slice(0, 3);
      var colors = names.map(function (_, ci) { return BATCH_COLORS[ci % BATCH_COLORS.length]; });
      out.push({
        title: title, tags: names.join(','),
        tag_colors: JSON.stringify(colors.map(function (c) { return { color: c }; }))
      });
    });
    return out;
  }

  // 渲染「自动识别」预览：点标签换色、移除题目、确认上架
  function renderRecognizePreview() {
    var pv = $('#recognizePreview');
    if (!pv) return;
    if (!batchRows.length) { pv.innerHTML = '<span class="muted">没有可上架的题目</span>'; return; }
    var show = batchRows.slice(0, 10);
    var completeCnt = 0;
    batchRows.forEach(function (r) { if (!missingFieldsOf(r).length) completeCnt++; });
    var incompleteCnt = batchRows.length - completeCnt;
    var h = '<div class="batch-count">已识别 <b>' + show.length + '</b> 道题（最多 10 道），点彩色标签可换颜色' +
      (recognizeMode && incompleteCnt
        ? '；其中 <b class="bad-miss">' + incompleteCnt + '</b> 道缺少要素、不可上架（标红，请返回修改补齐或移除）'
        : '') + '：</div>' +
      '<table class="batch-tbl"><thead><tr><th style="width:44px">#</th><th>题目标题</th><th style="width:260px">标签（点击换色）</th><th style="width:60px">操作</th></tr></thead><tbody>';
    show.forEach(function (r, i) {
      var miss = recognizeMode ? missingFieldsOf(r) : [];
      var cols = [];
      try { cols = JSON.parse(r.tag_colors || '[]'); } catch (e) {}
      var names = String(r.tags || '').split(',').filter(Boolean);
      var badges = names.map(function (n, ci) {
        var c = (cols[ci] && cols[ci].color) || BATCH_COLORS[ci % BATCH_COLORS.length];
        return '<span class="tag-badge auto-badge" data-action="auto-badge-color" data-row="' + i + '" data-ci="' + ci +
          '" title="点击换色" style="background:' + esc(c) + '">' + esc(n) + '</span>';
      }).join('') || '<span class="muted">（无标签）</span>';
      var missTag = miss.length ? '<div class="row-miss">缺：' + esc(miss.join('、')) + '</div>' : '';
      h += '<tr' + (miss.length ? ' class="row-incomplete"' : '') + '><td class="muted">' + (i + 1) + '</td>' +
        '<td>' + esc(r.title) + missTag + '</td>' +
        '<td><div class="qt-pv-tags">' + badges + '</div></td>' +
        '<td><button class="btn sm danger" data-action="auto-row-del" data-row="' + i + '">移除</button></td></tr>';
    });
    h += '</tbody></table>';
    pv.innerHTML = h;
    var btn = $('#batchConfirmBtn');
    if (btn) { btn.disabled = false; btn.textContent = '确认上架 ' + (recognizeMode ? completeCnt : show.length) + ' 道'; }
  }

  // 识别预览渲染分流：复述总结用故事表格，随机话题与今日推荐同为「标题 + 标签」
  function renderNowPreview() {
    if (isStoryView()) renderStoryRecognizePreview();
    else renderRecognizePreview();
  }

  // 2026-12-12v：自动识别「格式严谨化」。
  // 旧逻辑用大一统正则把「正文|场景描述」「引导讲述关键点|提示要点|参考回应」混收，
  // 导致在复述总结板块粘贴求职面试格式时字段错配、面试官问/参考回应被丢弃。
  // 现在按当前板块严格校验字段标签：出现其他板块专属字段即判定格式不符、拒绝识别。
  function normalizeFieldLabel(s) {
    return String(s || '').replace(/\s+/g, '').replace(/[1-9１-９]$/, '');
  }

  // 返回文本中「不属于当前板块」的字段标签数组；空数组表示格式匹配。
  function foreignFieldsOfText(txt) {
    var labels = {};
    var lineRe = /^\s*([\u4e00-\u9fa5A-Za-z][\u4e00-\u9fa5A-Za-z0-9 ]{0,11})\s*[:：]/;
    String(txt || '').split(/\n/).forEach(function (line) {
      // 同时检查普通行与竖线分隔段（标题：A｜正文：B｜…）
      line.split(/[|｜]/).forEach(function (seg) {
        var m = String(seg).match(lineRe);
        if (m) labels[normalizeFieldLabel(m[1])] = true;
      });
    });
    var jobOnly = ['场景描述', '提示要点', '参考回应'].concat(OPENER_NAMES.split('|'));
    var storyOnly = ['正文', '引导讲述关键点', '引导问题', '问题'];
    var tagOnly = ['标签'];
    var storyShared = ['小类目'];
    var foreign = [];
    var isJob = isSceneJobView();
    var isStory = isStoryView();
    Object.keys(labels).forEach(function (lab) {
      if (isJob) {
        // 求职面试/六场景：禁 正文/引导讲述关键点/标签
        if (storyOnly.indexOf(lab) >= 0 || tagOnly.indexOf(lab) >= 0) foreign.push(lab);
      } else if (isStory) {
        // 复述总结：禁 场景描述/面试官问/提示要点/参考回应/标签
        if (jobOnly.indexOf(lab) >= 0 || tagOnly.indexOf(lab) >= 0) foreign.push(lab);
      } else {
        // 随机话题/今日推荐：禁所有 story 字段（含小类目）
        if (jobOnly.indexOf(lab) >= 0 || storyOnly.indexOf(lab) >= 0 || storyShared.indexOf(lab) >= 0) foreign.push(lab);
      }
    });
    return foreign;
  }

  // 生成「格式不符」错误块 HTML，插入输入弹窗顶部；原文保留在 textarea，用户可原地修改。
  function autotagFormatErrorHTML(foreign) {
    var want, sample;
    if (isSceneJobView()) {
      want = '标题 / 场景描述 / ' + openerLabel() + ' / 小类目 / 提示要点 / 参考回应';
      sample = '标题：为什么选择我们公司\n场景描述：交流进行到中段，聊到求职动机。\n' + openerLabel() + '：为什么选择我们公司？\n小类目：职业规划\n提示要点1：岗位匹配度\n参考回应：我从三个方面考虑……';
    } else if (isStoryView()) {
      want = '标题 / 正文 / 小类目 / 引导讲述关键点';
      sample = '标题：最后一班公交车\n正文：深夜末班车，司机等一位迟到乘客…\n小类目：日常沟通\n引导讲述关键点1：这段文字讲了什么？';
    } else {
      want = '题目标题 / 标签';
      sample = '压力最大的时候怎么减压？，情绪、观点\n说说一部看了不止一遍的电影，兴趣、故事';
    }
    var board = isStoryView() ? storyLibName() : (isTopicView() ? '随机话题库' : '今日推荐池');
    return '<div class="format-err-box">' +
      '<b>⚠ 格式不符，已拒绝识别</b>' +
      '<div class="fe-line">检测到字段 <span class="bad-miss">' + esc(foreign.join('、')) + '</span>，' +
      '这些不属于当前「' + esc(board) + '」，识别会造成字段错配或内容丢失。</div>' +
      '<div class="fe-line">本板块正确格式：<b>' + esc(want) + '</b></div>' +
      '<div class="fe-sample">正确示例：\n' + esc(sample) + '</div>' +
      '<div class="fe-line muted">如需识别其他板块的题目，请先切换到对应板块。原文已保留在下方输入框，改好后重新点「识别并预览」。</div>' +
      '</div>';
  }

  // 2026-12-12s：打开「自动识别题目」输入弹窗。prefill 用于「返回修改」回填用户上次粘贴的原文。
  // errHTML：格式不符时插入顶部的错误提示块。
  function openAutotagInput(prefill, errHTML) {
    var root = $('#modalRoot');
    if (!root) return;
    var hint = isStoryView()
      ? '<p class="qt-tip" style="margin:0 0 10px">' + (isSceneJobView() ? '每道题之间空一行' : '每道故事之间空一行') + '；支持「' +
        (isSceneJobView()
          ? '标题：/场景描述：/' + openerLabel() + '：/小类目：/提示要点1：/参考回应：'
          : '标题：/正文：/小类目：/引导讲述关键点1：') +
        '」标签，也支持一行竖线分隔：标题｜' + (isSceneJobView() ? '场景描述' : '正文') +
        '｜小类目｜' + (isSceneJobView() ? '提示要点1｜提示要点2｜提示要点3' : '引导讲述关键点1｜引导讲述关键点2｜引导讲述关键点3') +
        '。<b>一次最多 10 道。</b></p>' +
        (isSceneJobView()
          ? '<p class="qt-foot" style="margin:0 0 10px;line-height:1.8">示例：<br>标题：为什么选择我们公司<br>场景描述：交流进行到中段，聊到求职动机。<br>' + openerLabel() + '：为什么选择我们公司？<br>小类目：职业规划<br>提示要点1：岗位匹配度<br>提示要点2：团队与产品方向<br>参考回应：我从三个方面考虑……<br><br>标题：说说你最大的缺点｜场景描述：…｜小类目：自我介绍｜提示要点1：…｜提示要点2：…</p>'
          : '<p class="qt-foot" style="margin:0 0 10px;line-height:1.8">示例：<br>标题：最后一班公交车<br>正文：深夜末班车，司机等一位迟到乘客…<br>小类目：日常沟通<br>引导讲述关键点1：这段文字讲了什么？<br>引导讲述关键点2：你最想复述哪一处？<br><br>标题：雨夜的门｜正文：…｜小类目：日常沟通｜引导讲述关键点1：…｜引导讲述关键点2：…</p>') +
        '<textarea class="input" id="autotagText" rows="9" placeholder="' + (isSceneJobView()
          ? '标题：为什么选择我们公司&#10;场景描述：交流进行到中段，聊到求职动机。&#10;' + openerLabel() + '：为什么选择我们公司？&#10;小类目：职业规划&#10;提示要点1：岗位匹配度&#10;参考回应：我从三个方面考虑……'
          : '标题：最后一班公交车&#10;正文：深夜末班车，司机等一位迟到乘客…&#10;小类目：日常沟通&#10;引导讲述关键点1：这段文字讲了什么？&#10;引导讲述关键点2：你最想复述哪一处？') + '"></textarea>'
      : '<p class="qt-tip" style="margin:0 0 10px">把复制好的「题目 + 标签」文本粘贴到下方，每行一道题。点「识别」后自动拆成题目和标签，核对无误再确认上架。<b>一次最多识别 10 道。</b></p>' +
        '<p class="qt-foot" style="margin:0 0 10px;line-height:1.8">推荐格式（每行一道）：<br>· 题目标题，标签1、标签2<br>· 题目标题 | 标签1,标签2<br>· 1. 题目标题（标签1/标签2）<br>· 题目标题 标签：标签1 标签2</p>' +
        '<textarea class="input" id="autotagText" rows="8" placeholder="压力最大的时候，你会怎么给自己减压？，情绪、观点&#10;说说一部你看了不止一遍的电影，兴趣、故事"></textarea>' +
        '<p class="qt-foot" style="margin-top:8px">标签间距用逗号/顿号/斜杠/空格均可；每题最多取 3 个标签，颜色在预览里点一下即可更换。</p>';
    root.innerHTML = '<div class="overlay" data-overlay><div class="modal recog-input" role="dialog">' +
      '<div class="modal-head"><h3>⚡ 自动识别题目</h3><span class="spacer"></span>' +
      '<button class="close" data-action="close-modal" aria-label="关闭">×</button></div>' +
      '<div class="modal-body">' + (errHTML || '') + hint + '</div>' +
      '<div class="modal-foot"><button class="btn" data-action="close-modal">取消</button>' +
      '<button class="btn primary" data-action="autotag-run">识别并预览</button></div>' +
      '</div></div>';
    var ta = $('#autotagText');
    if (ta) { if (prefill) ta.value = prefill; ta.focus(); }
  }

  // ============ 随机话题 · 自动识别（标题 + 标签，最多10道） ============
  // 每道题一个段落（空行分隔），支持「标题：/标签：」标签，
  // 也支持一行竖线：标题｜标签1、标签2。随机话题不设正文与小类目。
  function parseRecognizedTopicsFull(text) {
    var raw = String(text || '').replace(/\r\n/g, '\n').trim();
    if (!raw) return [];
    var blocks = raw.split(/\n\s*\n+/).map(function (x) { return x.trim(); }).filter(Boolean);
    var titleHits = (raw.match(/^\s*(?:标题|题目)\s*[:：]/gm) || []).length;
    if (blocks.length === 1 && titleHits > 1) {
      blocks = [];
      var cur = [];
      raw.split('\n').forEach(function (line) {
        if (/^\s*(?:标题|题目)\s*[:：]/.test(line) && cur.length) {
          blocks.push(cur.join('\n').trim());
          cur = [];
        }
        cur.push(line);
      });
      if (cur.length) blocks.push(cur.join('\n').trim());
    }
    var out = [];
    blocks.forEach(function (block) {
      if (out.length >= 10) return;
      var title = '', tagStr = '';
      block.split('\n').forEach(function (rawLine) {
        var line = rawLine.trim();
        if (!line) return;
        var mTitle = line.match(/^(?:标题|题目)\s*[:：]\s*(.*)$/);
        var mTag = line.match(/^标签\s*[:：]\s*(.*)$/);
        if (mTitle) {
          var tv = mTitle[1].trim();
          // 「标题：A｜标签：B」单行竖线写法：标题后面还带标签段
          if (/[|｜]/.test(tv)) {
            var ps = tv.split(/\s*[|｜]\s*/).map(function (x) {
              return x.replace(/^标签\s*[:：]\s*/, '').trim();
            }).filter(Boolean);
            title = ps[0] || '';
            if (ps[1]) tagStr = ps.slice(1).join(',');
            return;
          }
          title = tv; return;
        }
        if (mTag) { tagStr = mTag[1].trim(); return; }
        if (!title && line.indexOf('|') >= 0) {
          var parts = line.split(/\s*[|｜]\s*/).map(function (x) { return x.trim(); }).filter(Boolean);
          title = parts[0] || '';
          tagStr = parts.slice(1).join(',');
          return;
        }
        if (!title) { title = line; return; }
        if (!tagStr) { tagStr = line; return; }
      });
      title = title.replace(/^\s*\d+[\.、\)]\s*/, '').trim();
      if (!title) return;
      var names = String(tagStr || '').split(/[,，、\/;；\s]+/).map(function (x) { return x.trim(); }).filter(Boolean).slice(0, 3);
      out.push({
        title: title,
        tags: names.join(','),
        tag_colors: JSON.stringify(names.map(function (_, ci) { return { color: BATCH_COLORS[ci % BATCH_COLORS.length] }; }))
      });
    });
    return out;
  }

  // ============ 复述总结 / 六个场景板块 · 页内表单（无标签，正文 + 3个引导讲述关键点） ============
  // 求职面试板块完整复用复述总结：同一套表单、草稿、筛选、预览、批量与识别。
  // 2026-12-12：这套管理功能扩展到全部六个场景板块（求职面试/职场沟通/公开表达/
  // 日常聊天/商务对接/冲突处理）。六板块共用 scenes 表按 category 过滤，
  // category=板块名，小类目共用独立库 module='scene_job'。
  function isSceneBoardKey(k) {
    for (var i = 0; i < SCENE_GROUPS.length; i++) if (SCENE_GROUPS[i].key === k) return true;
    return false;
  }
  // 支持题库上下排序的板块：六个场景板块 + 复述总结（各自独立表/接口）
  function canReorder(k) { return k === 'stories' || isSceneBoardKey(k); }
  function sceneBoardOfView(k) {
    for (var i = 0; i < SCENE_GROUPS.length; i++) if (SCENE_GROUPS[i].key === k) return SCENE_GROUPS[i];
    return null;
  }
  function isSceneJobView() { return isSceneBoardKey(state.view); }
  function isStoryView() { return state.view === 'stories' || isSceneJobView(); }
  function storyCatModule() { return isSceneJobView() ? 'scene_job' : 'story'; }
  function storyPublishApi() { return isSceneJobView() ? '/admin/api/scenes/publish' : '/admin/api/stories/publish'; }
  function storyBatchApi() { return isSceneJobView() ? '/admin/api/scenes/batch-publish' : '/admin/api/stories/batch-publish'; }
  function storyLibName() {
    var g = sceneBoardOfView(state.view);
    return g ? g.category + '库' : '复述总结库';
  }
  function storyBoardName() {
    var g = sceneBoardOfView(state.view);
    return g ? g.category : '求职面试';
  }
  // 页内表单/草稿按 view 分库，互不干扰
  function isStoryLikeKey(k) { return k === 'stories' || isSceneBoardKey(k); }

  // 小类目：按当前板块的库缓存已启用类目，供表单下拉、编辑弹窗与管理弹窗共用
  var storyCategories = null;
  var _storyCatModule = '';
  async function ensureStoryCategories(force) {
    var mod = storyCatModule();
    if (storyCategories && !force && _storyCatModule === mod) return storyCategories;
    try {
      var res = await api('/admin/api/categories?module=' + mod);
      var arr = (res && (res.items || res.categories)) || [];
      storyCategories = arr.filter(function (c) { return Number(c.enabled) !== 0; })
        .sort(function (a, b) { return (Number(a.sort) || 0) - (Number(b.sort) || 0) || Number(a.id) - Number(b.id); });
    } catch (e) {
      storyCategories = [];
    }
    _storyCatModule = mod;
    return storyCategories;
  }
  function storyCategoryOptions(selectedId) {
    var list = storyCategories || [];
    var sel = Number(selectedId) || 0;
    var html = '<option value="0">请选择小类目</option>';
    html += list.map(function (c) {
      return '<option value="' + esc(c.id) + '"' + (Number(c.id) === sel ? ' selected' : '') + '>' + esc(c.name) + '</option>';
    }).join('');
    return html;
  }
  function storyCategoryName(id) {
    var n = Number(id) || 0;
    if (!n) return '';
    var hit = (storyCategories || []).filter(function (c) { return Number(c.id) === n; })[0];
    return hit ? hit.name : '';
  }
  // 列表行的小类目名（草稿取 draft_data，上架取 category / category_id）
  function storyCatLabelOf(it) {
    if (!it) return '';
    if (it._isDraft) {
      var d = it.draft_data || {};
      return d.category || storyCategoryName(d.category_id) || '';
    }
    // 求职面试：scenes.category 存的是板块名「求职面试」，不是小类目，小类目只能看 category_id
    if (isSceneJobView()) return storyCategoryName(it.category_id) || '';
    return it.category || storyCategoryName(it.category_id) || '';
  }

  function isTopicView() { return state.view === 'topics'; }

  // 彩色标签色板（今日推荐 / 随机话题共用）
  var TAG_COLOR_PALETTE = [
    { name: '薄荷绿', value: '#BFE3D0' }, { name: '天空蓝', value: '#C3DCF2' },
    { name: '奶油黄', value: '#F5E3A9' }, { name: '蜜桃粉', value: '#F4CCC2' },
    { name: '薰衣草紫', value: '#D9CDEC' }, { name: '珊瑚橙', value: '#F4CBA4' }
  ];
  // 3 行「标签名 + 颜色下拉 + 圆点」，今日推荐与随机话题表单共用
  function tagRowsHTML(savedTags) {
    var html = '';
    for (var ti = 1; ti <= 3; ti++) {
      var dv = savedTags && savedTags[ti - 1] ? savedTags[ti - 1] : null;
      var opts = TAG_COLOR_PALETTE.map(function (c) {
        var sel = dv && dv.color === c.value ? ' selected' : '';
        return '<option value="' + c.value + '"' + sel + '>' + c.name + '</option>';
      }).join('');
      html += '<div class="qt-tag-row">' +
        '<input class="input qt-tag-name" placeholder="标签 ' + ti + '" value="' + esc(dv ? dv.name : '') + '">' +
        '<select class="select qt-tag-color">' + opts + '</select>' +
        '<span class="qt-tag-dot" style="background:' + esc(dv ? dv.color : TAG_COLOR_PALETTE[0].value) + '"></span>' +
        '</div>';
    }
    return html;
  }
  function tagColorJSON(tags) {
    return JSON.stringify((tags || []).map(function (t) { return { color: t.color }; }));
  }

  function draftKeysFor(key) {
    if (key === 'stories') return { list: 'sk_story_drafts', single: 'sk_story_draft' };
    if (key === 'scene_job') return { list: 'sk_scenejob_drafts', single: 'sk_scenejob_draft' };
    if (isSceneBoardKey(key)) return { list: 'sk_scene_' + key + '_drafts', single: 'sk_scene_' + key + '_draft' };
    if (key === 'topics') return { list: 'sk_topic_drafts', single: 'sk_topic_draft' };
    return { list: 'sk_pool_drafts', single: 'sk_pool_draft' };
  }
  function loadQuickDrafts(key) {
    var k = draftKeysFor(key).list;
    try {
      var v = JSON.parse(localStorage.getItem(k) || '[]');
      return Array.isArray(v) ? v : [];
    } catch (e) { return []; }
  }
  function saveQuickDrafts(key, list) {
    try { localStorage.setItem(draftKeysFor(key).list, JSON.stringify(list)); } catch (e) {}
  }
  function loadSingleQuickDraft(key) {
    try { return JSON.parse(localStorage.getItem(draftKeysFor(key).single) || 'null'); }
    catch (e) { return null; }
  }
  function saveSingleQuickDraft(key, draft) {
    try { localStorage.setItem(draftKeysFor(key).single, JSON.stringify(draft)); } catch (e) {}
  }
  function clearSingleQuickDraft(key) {
    try { localStorage.removeItem(draftKeysFor(key).single); } catch (e) {}
  }
  function quickDraftId(prefix) {
    return (prefix || 'draft') + '_' + Date.now() + '_' + Math.floor(Math.random() * 1000);
  }

  function storyTextToArray(text) {
    return String(text || '').split(/\r?\n/).map(function (s) { return s.trim(); }).filter(Boolean);
  }

  // ===== 必填字段统一校验（2026-12-12o）：所有题库板块通用 =====
  // 规则：管理员新增/编辑题目时，表单内每个字段都必须填写，缺一不可保存/上架。
  // 多行字段（提示要点/方向提示/标签/引导讲述关键点）至少填 1 条即可。
  // 返回第一条错误文案；返回 '' 表示全部通过。
  function validateQuickForm(viewKey, d) {
    d = d || {};
    if (!(String(d.title || '').trim())) return '请填写题目标题';
    if (viewKey === 'topics') {
      // 随机话题：标题 + 方向提示（至少 1 行）+ 标签（至少 1 个）
      var hint = d.hint || '';
      var hintHas = Array.isArray(hint) ? hint.some(function (x) { return String(x || '').trim(); }) : String(hint).trim();
      if (!hintHas) return '请至少填写 1 行方向提示';
      if (!(d.tags || []).length) return '请至少填写 1 个标签';
      return '';
    }
    if (viewKey === 'daily_pool') {
      // 今日推荐：标题 + 标签（至少 1 个）
      if (!(d.tags || []).length) return '请至少填写 1 个标签';
      return '';
    }
    // 复述总结 + 六场景（求职面试等）：标题 + 正文 + 关键点（至少 1 条）+ 小类目
    if (!String(d.body || '').trim()) {
      return isSceneBoardKey(viewKey) ? '请填写场景描述' : '请填写正文';
    }
    if (!(d.questions || []).some(function (x) { return String(x || '').trim(); })) {
      return isSceneBoardKey(viewKey) ? '请至少填写 1 条提示要点' : '请至少填写 1 条引导讲述关键点';
    }
    if (!Number(d.category_id)) return '请选择小类目';
    // 六场景额外要求：开场白（对方问）+ 参考回应
    if (isSceneBoardKey(viewKey)) {
      if (!String(d.opener || '').trim()) return '请填写' + openerLabel();
      if (!String(d.ref_answer || '').trim()) return '请填写参考回应';
    }
    return '';
  }

  function collectQuickForm() {
    var key = state.view;
    var title = (($('#qtTitle') || {}).value || '').trim();
    if (isStoryLikeKey(key)) {
      var body = ($('#qtBody') || {}).value || '';
      var questions = [];
      document.querySelectorAll('.st-question').forEach(function (inp) {
        var v = (inp.value || '').trim();
        if (v) questions.push(v);
      });
      var catSel = $('#qtCategory');
      var catId = catSel ? (Number(catSel.value) || 0) : 0;
      var catName = '';
      if (catSel && catSel.selectedIndex >= 0 && catSel.options[catSel.selectedIndex]) {
        catName = catSel.options[catSel.selectedIndex].text || '';
      }
      // 求职面试：正文=场景描述，另加「面试官问」与「参考回应」两块
      var isJobForm = isSceneJobView();
      return {
        title: title, body: body.trim(), questions: questions.slice(0, 3),
        opener: isJobForm ? (($('#qtOpener') || {}).value || '').trim() : '',
        ref_answer: isJobForm ? (($('#qtRef') || {}).value || '').trim() : '',
        category_id: catId, category: catId > 0 ? catName : ''
      };
    }
    var names = document.querySelectorAll('.qt-tag-name');
    var colors = document.querySelectorAll('.qt-tag-color');
    var tags = [];
    for (var qi = 0; qi < names.length; qi++) {
      var nm = (names[qi].value || '').trim();
      if (nm) tags.push({ name: nm, color: colors[qi].value });
    }
    if (key === 'topics') {
      // 随机话题：标题 + 方向提示（3 行）+ 彩标签（已去掉正文与小类目）
      var hintLines = [];
      document.querySelectorAll('.qt-hint-line').forEach(function (inp) {
        var v = (inp.value || '').trim();
        if (v) hintLines.push(v);
      });
      return { title: title, tags: tags, hint: hintLines.slice(0, 3).join('\n') };
    }
    return { title: title, tags: tags };
  }

  function quickFormCardHTML(key) {
    var saved = loadSingleQuickDraft(key);
    var actions =
      '<button class="btn primary" data-action="qt-save">保存草稿</button>' +
      '<button class="btn" data-action="qt-preview">预览已保存版本</button>' +
      '<button class="btn" data-action="qt-publish">上架到网站</button>' +
      '<span class="qt-sep"></span>' +
      '<button class="btn" data-action="qt-autotag">⚡ 自动识别题目</button>' +
      '<button class="btn" data-action="qt-batch">📥 批量上传 Excel</button>';
    var body = '';
    if (isStoryLikeKey(key)) {
      var isJob = isSceneBoardKey(key);
      var qs = saved && Array.isArray(saved.questions) ? saved.questions : [];
      var qLabel = isJob ? '提示要点 ' : '引导讲述关键点 ';
      var qRows = '';
      for (var qi = 0; qi < 3; qi++) {
        qRows += '<div class="st-q-row"><input class="input st-question" placeholder="' + qLabel + (qi + 1) + '" value="' + esc(qs[qi] || '') + '"></div>';
      }
      var titleField =
        '<label class="field"><span>题目标题<i class="req-star">*</i></span>' +
        '<input class="input" id="qtTitle" placeholder="请输入题目标题" value="' + esc(saved ? saved.title : '') + '"></label>';
      var catField =
        '<label class="field"><span>小类目<i class="req-star">*</i></span>' +
        '<span class="qt-cat-row"><select class="select" id="qtCategory">' + storyCategoryOptions(saved ? saved.category_id : 0) + '</select>' +
        '<button class="btn sm" type="button" data-action="story-cat-quick-add" title="新增一个小类目">＋ 新增</button>' +
        '<button class="btn sm" type="button" data-action="story-cat-manage">管理小类目</button></span>' +
        '<div class="hint">删除某道题后，若它的小类目已没有其他题目使用，该小类目会一并停用。</div></label>';
      if (isJob) {
        // 求职面试：场景描述 / 面试官问 一行，提示要点 / 参考回应 一行
        body = titleField +
          '<div class="qt-dual story-dual">' +
          '<div class="qt-dual-col"><div class="field"><span>场景描述<i class="req-star">*</i> <em class="qt-hint">(练习场景与背景)</em></span>' +
          '<textarea class="textarea" id="qtBody" rows="4" placeholder="描述这道题的练习场景，可分段换行">' + esc(saved ? saved.body : '') + '</textarea></div></div>' +
          '<div class="qt-dual-col"><div class="field"><span>' + esc(openerLabel()) + '<i class="req-star">*</i> <em class="qt-hint">(' + esc(openerHint()) + ')</em></span>' +
          '<textarea class="textarea" id="qtOpener" rows="4" placeholder="' + esc(openerPlaceholder()) + '">' + esc(saved ? (saved.opener || '') : '') + '</textarea></div></div>' +
          '</div>' +
          '<div class="qt-dual story-dual">' +
          '<div class="qt-dual-col"><div class="field"><span>提示要点<i class="req-star">*</i> <em class="qt-hint">(最多 3 条，至少填 1 条)</em></span>' + qRows + '</div></div>' +
          '<div class="qt-dual-col"><div class="field"><span>参考回应<i class="req-star">*</i> <em class="qt-hint">(示范回答)</em></span>' +
          '<textarea class="textarea" id="qtRef" rows="5" placeholder="给学员的示范回答，可分段换行">' + esc(saved ? (saved.ref_answer || '') : '') + '</textarea></div></div>' +
          '</div>' + catField +
          '<div class="qt-actions">' + actions + '</div>' +
          '<p class="qt-foot">' + esc(storyBoardName()) + '不设题目标签。带 <i class="req-star">*</i> 的字段全部必填：题目标题、场景描述、' + esc(openerLabel()) + '、提示要点（至少 1 条）、参考回应、小类目，缺一项都无法保存或上架。</p>';
      } else {
        body = titleField +
          '<label class="field"><span>正文<i class="req-star">*</i></span>' +
          '<textarea class="textarea" id="qtBody" rows="4" placeholder="请输入复述素材正文，可分段换行">' + esc(saved ? saved.body : '') + '</textarea></label>' +
          catField +
          '<div class="field"><span>引导讲述关键点<i class="req-star">*</i> <em class="qt-hint">(最多 3 个，至少填 1 个)</em></span>' + qRows + '</div>' +
          '<div class="qt-actions">' + actions + '</div>' +
          '<p class="qt-foot">复述总结不设题目标签。带 <i class="req-star">*</i> 的字段全部必填：题目标题、正文、小类目、引导讲述关键点（至少 1 个），缺一项都无法保存或上架。</p>';
      }
    } else if (key === 'topics') {
      // 随机话题：标题 +「方向提示（左，3 行自定义）+ 彩色标签（右，收窄）」
      var savedHints = [];
      if (saved && saved.hint) savedHints = String(saved.hint).split(/\r?\n/).map(function (x) { return x.trim(); });
      var hintRows = '';
      for (var hi = 0; hi < 3; hi++) {
        hintRows += '<input class="input qt-hint-line" placeholder="方向提示 ' + (hi + 1) + '（至少填 1 行）" value="' + esc(savedHints[hi] || '') + '">';
      }
      body =
        '<label class="field"><span>题目标题<i class="req-star">*</i></span>' +
        '<input class="input" id="qtTitle" placeholder="请输入题目标题" value="' + esc(saved ? saved.title : '') + '"></label>' +
        '<div class="qt-dual">' +
        '<div class="qt-dual-col qt-dual-hint"><div class="field"><span>方向提示<i class="req-star">*</i> <em class="qt-hint">(最多 3 行，至少填 1 行，管理员自定义)</em></span>' +
        '<div class="qt-hint-rows">' + hintRows + '</div></div></div>' +
        '<div class="qt-dual-col qt-dual-tags"><div class="field"><span>题目标签<i class="req-star">*</i> <em class="qt-hint">(最多 3 个，至少填 1 个)</em></span>' +
        tagRowsHTML(saved && saved.tags) + '</div></div>' +
        '</div>' +
        '<div class="qt-actions">' + actions + '</div>' +
        '<p class="qt-foot">随机话题会进入抽题库。带 <i class="req-star">*</i> 的字段全部必填：题目标题、方向提示（至少 1 行）、题目标签（至少 1 个），缺一项都无法保存或上架；不设正文与小类目。</p>';
    } else {
      body =
        '<label class="field"><span>题目标题<i class="req-star">*</i></span>' +
        '<input class="input" id="qtTitle" placeholder="请输入题目标题" value="' + esc(saved ? saved.title : '') + '"></label>' +
        '<div class="field"><span>题目标签<i class="req-star">*</i> <em class="qt-hint">(最多 3 个，至少填 1 个)</em></span>' + tagRowsHTML(saved && saved.tags) + '</div>' +
        '<div class="qt-actions">' + actions + '</div>' +
        '<p class="qt-foot">今日推荐进入专属题池。带 <i class="req-star">*</i> 的字段全部必填：题目标题、题目标签（至少 1 个），缺一项都无法保存或上架。修改已上架题目时，先保存为待更新草稿，预览确认后再发布新版。</p>';
    }
    // 2026-12-12q：仅复述总结 + 六场景（story-like）的「新增题目」卡片压缩 25% 高度，
    // 宽度保持 100%。今日推荐 / 随机话题不受影响。用独立 class 控制。
    var compactCls = isStoryLikeKey(key) ? ' qt-compact' : '';
    return '<div class="card quick-topic-card' + compactCls + '">' +
      '<div class="quick-topic-head"><h3>新增题目</h3></div>' +
      '<div class="quick-topic-body">' + body + '</div></div>';
  }

  function renderQuickPreview(draft) {
    var root = $('#modalRoot');
    var detail = '';
    if (isStoryView()) {
      var isJobPv = isSceneJobView();
      var bodyHTML = storyTextToArray(draft.body).map(function (p) {
        return '<p style="margin:0 0 8px;line-height:1.8">' + esc(p) + '</p>';
      }).join('');
      var qHTML = (draft.questions || []).map(function (q, i) {
        return '<div style="margin-top:6px">' + (i + 1) + '. ' + esc(q) + '</div>';
      }).join('');
      // 预览分区：求职面试四块（场景描述 / 面试官问 / 提示要点 / 参考回应），复述总结两块
      var pvBlock = function (label, html, empty, first) {
        return '<div style="margin-top:' + (first ? '10px' : '14px') + ';' +
          (first ? '' : 'padding-top:12px;border-top:1px solid var(--line-soft)') + '"><b>' + label + '</b>' +
          (html || '<div class="muted">（' + empty + '）</div>') + '</div>';
      };
      detail = '<div class="qt-pv-title">' + esc(draft.title) + '</div>' +
        '<div class="qt-pv-tags">' + (draft.category
          ? '<span class="tag-badge" style="background:#C3DCF2">' + esc(draft.category) + '</span>'
          : '<span class="muted">（未选择小类目）</span>') + '</div>';
      if (isJobPv) {
        detail += pvBlock('场景描述', '<div style="margin-top:6px;font-size:13px;line-height:1.8">' + bodyHTML + '</div>', '无场景描述', true) +
          pvBlock(esc(openerLabel()), draft.opener ? '<div style="margin-top:6px;font-size:13px;line-height:1.8">' + esc(draft.opener) + '</div>' : '', '无' + esc(openerLabel())) +
          pvBlock('提示要点', qHTML, '无提示要点') +
          pvBlock('参考回应', draft.ref_answer ? '<div style="margin-top:6px;font-size:13px;line-height:1.8">' + esc(draft.ref_answer) + '</div>' : '', '无参考回应');
      } else {
        detail += '<div style="margin-top:10px;font-size:13px;line-height:1.8">' + (bodyHTML || '<span class="muted">（无正文）</span>') + '</div>' +
          pvBlock('引导讲述关键点', qHTML, '无引导讲述关键点');
      }
    } else if (isTopicView()) {
      var tPvTags = (draft.tags || []).map(function (t) {
        return '<span class="tag-badge" style="background:' + esc(t.color) + '">' + esc(t.name) + '</span>';
      }).join('');
      var tHints = String(draft.hint || '').split(/\r?\n/).map(function (x) { return x.trim(); }).filter(Boolean);
      detail = '<div class="qt-pv-title">' + esc(draft.title) + '</div>' +
        '<div class="qt-pv-tags">' + (tPvTags || '<span class="muted">（无标签）</span>') + '</div>' +
        '<div style="margin-top:14px;padding-top:12px;border-top:1px solid var(--line-soft)"><b>方向提示</b>' +
        (tHints.length
          ? tHints.map(function (h) { return '<div style="margin-top:6px;line-height:1.7">· ' + esc(h) + '</div>'; }).join('')
          : '<div class="muted">（无方向提示）</div>') + '</div>';
    } else {
      var pvTags = (draft.tags || []).map(function (t) {
        return '<span class="tag-badge" style="background:' + esc(t.color) + '">' + esc(t.name) + '</span>';
      }).join('');
      detail = '<div class="qt-pv-title">' + esc(draft.title) + '</div>' +
        '<div class="qt-pv-tags">' + (pvTags || '<span class="muted">（无标签）</span>') + '</div>';
    }
    root.innerHTML = '<div class="overlay" data-overlay><div class="modal small" role="dialog">' +
      '<div class="modal-head"><h3>预览 · 学员端效果</h3><span class="spacer"></span>' +
      '<button class="close" data-action="close-modal" aria-label="关闭">×</button></div>' +
      '<div class="modal-body">' + detail + '</div>' +
      '<div class="modal-foot"><button class="btn primary" data-action="close-modal">关闭预览</button></div>' +
      '</div></div>';
  }

  // 复述总结 · 自动识别：每道题一个段落（空行分隔），支持「标题/正文/引导讲述关键点1-3」标签或竖线单行。
  function parseRecognizedStories(text) {
    var raw = String(text || '').replace(/\r\n/g, '\n').trim();
    if (!raw) return [];
    var blocks = raw.split(/\n\s*\n+/).map(function (s) { return s.trim(); }).filter(Boolean);
    var titleHits = (raw.match(/^\s*(?:标题|题目)\s*[:：]/gm) || []).length;
    if (blocks.length === 1 && titleHits > 1) {
      blocks = [];
      var cur = [];
      raw.split('\n').forEach(function (line) {
        if (/^\s*(?:标题|题目)\s*[:：]/.test(line) && cur.length) {
          blocks.push(cur.join('\n').trim());
          cur = [];
        }
        cur.push(line);
      });
      if (cur.length) blocks.push(cur.join('\n').trim());
    }
    var out = [];
    blocks.forEach(function (block) {
      if (out.length >= 10) return;
      var title = '', bodyLines = [], questions = [], mode = '', category = '';
      var opener = '', refLines = [];
      block.split('\n').forEach(function (rawLine) {
        var line = rawLine.trim();
        if (!line) return;
        var mTitle = line.match(/^(?:标题|题目)\s*[:：]\s*(.*)$/);
        var mBody = line.match(/^(?:正文|场景描述)\s*[:：]\s*(.*)$/);
        var mCat = line.match(/^小类目\s*[:：]\s*(.*)$/);
        var mQ = line.match(/^(?:引导讲述关键点|提示要点|引导问题|问题)\s*([1-3])?\s*[:：]\s*(.*)$/);
        var mOpener = line.match(new RegExp('^(?:' + OPENER_NAMES + ')\\s*[:：]\\s*(.*)$'));
        var mRef = line.match(/^(?:参考回应|参考回答|参考答案)\s*[:：]\s*(.*)$/);
        if (mTitle) {
          var tv = mTitle[1].trim();
          // 「标题：A｜正文：B｜小类目：C｜引导讲述关键点1：D」单行竖线写法
          if (/[|｜]/.test(tv)) {
            var ps = tv.split(/\s*[|｜]\s*/).map(function (x) {
              return x.replace(new RegExp('^(?:正文|场景描述|小类目|引导讲述关键点[1-3]?|提示要点[1-3]?|引导问题|问题|' + OPENER_NAMES + '|参考回应|参考回答)\\s*[:：]\\s*'), '').trim();
            }).filter(Boolean);
            title = ps[0] || '';
            if (ps[1]) bodyLines = [ps[1]];
            if (ps[2]) category = ps[2];
            questions = ps.slice(3, 6);
            mode = 'q';
            return;
          }
          title = tv; mode = ''; return;
        }
        if (mBody) { mode = 'body'; if (mBody[1].trim()) bodyLines.push(mBody[1].trim()); return; }
        if (mCat) { category = mCat[1].trim(); return; }
        if (mQ) { questions.push(mQ[2].trim()); mode = 'q'; return; }
        if (mOpener) { opener = mOpener[1].trim(); mode = 'opener'; return; }
        if (mRef) { mode = 'ref'; if (mRef[1].trim()) refLines.push(mRef[1].trim()); return; }
        if (!title && line.indexOf('|') >= 0) {
          var parts = line.split(/\s*[|｜]\s*/).map(function (s) { return s.trim(); }).filter(Boolean);
          title = parts[0] || '';
          bodyLines = parts[1] ? [parts[1]] : [];
          if (parts.length >= 5) { category = parts[2] || ''; questions = parts.slice(3, 6); }
          else { questions = parts.slice(2, 5); }
          mode = 'q';
          return;
        }
        if (!title) { title = line; return; }
        if (!bodyLines.length && !questions.length) { bodyLines.push(line); mode = 'body'; return; }
        if (mode === 'body' && !questions.length) { bodyLines.push(line); return; }
        if (mode === 'ref') { refLines.push(line); return; }
        if (mode === 'opener') { opener = (opener ? opener + ' ' : '') + line; return; }
        if (questions.length < 3) questions.push(line);
      });
      title = title.replace(/^\s*\d+[\.、\)]\s*/, '').trim();
      if (!title) return;
      out.push({
        title: title,
        body: bodyLines.join('\n').trim(),
        category: category,
        questions: questions.filter(Boolean).slice(0, 3),
        opener: opener,
        ref_answer: refLines.join('\n').trim()
      });
    });
    return out;
  }

  function storyCategoryOptionsByName(name) {
    var list = storyCategories || [];
    var nm = String(name || '').trim();
    var known = list.filter(function (c) { return String(c.name) === nm; }).length > 0;
    var html = '<option value="0"' + (!nm ? ' selected' : '') + '>未选择</option>';
    if (nm && !known) {
      html += '<option value="__new:' + esc(nm) + '" selected>' + esc(nm) + '（自动新建）</option>';
    }
    html += list.map(function (c) {
      return '<option value="' + esc(c.id) + '"' + (String(c.name) === nm ? ' selected' : '') + '>' + esc(c.name) + '</option>';
    }).join('');
    return html;
  }

  function renderStoryRecognizePreview() {
    var pv = $('#recognizePreview');
    if (!pv) return;
    if (!batchRows.length) { pv.innerHTML = '<span class="muted">没有可上架的题目</span>'; return; }
    var isJob = isSceneJobView();
    var qCol = isJob ? '提示要点' : '引导讲述关键点';
    var bodyCol = isJob ? '场景描述' : '正文';
    var completeCnt = 0;
    batchRows.forEach(function (r) { if (!missingFieldsOf(r).length) completeCnt++; });
    var incompleteCnt = batchRows.length - completeCnt;
    // 求职面试四块内容各自一列（问 / 提示要点 / 参考回应），不再挤在标题下面
    var h = '<div class="batch-count">已识别 <b>' + batchRows.length + '</b> 道题（最多 10 道）' +
      (recognizeMode && incompleteCnt
        ? '；其中 <b class="bad-miss">' + incompleteCnt + '</b> 道缺少要素、不可上架（标红，请返回修改补齐或移除）'
        : '') + '：</div>' +
      '<table class="batch-tbl' + (isJob ? ' batch-job' : '') + '"><thead><tr><th class="col-idx">#</th>' +
      '<th class="col-title">标题</th><th class="col-body">' + bodyCol + '</th>' +
      (isJob ? '<th class="col-ask">' + esc(openerLabel()) + '</th>' : '') +
      '<th class="col-tips">' + qCol + '</th>' +
      (isJob ? '<th class="col-ref">参考回应</th>' : '') +
      '<th class="col-cat">小类目</th><th class="col-act">操作</th></tr></thead><tbody>';
    batchRows.forEach(function (r, i) {
      var miss = recognizeMode ? missingFieldsOf(r) : [];
      var qs = (r.questions || []).map(function (q, qi) { return '<div>' + (qi + 1) + '. ' + esc(q) + '</div>'; }).join('');
      var ref = String(r.ref_answer || '').trim();
      var refCell = ref
        ? '<div class="ref-text">' + esc(truncate(ref, 90)) + '</div>' +
          (ref.length > 90 ? '<div class="cell-sub">共 ' + ref.length + ' 字，上架后完整保存</div>' : '')
        : '<span class="muted">—</span>';
      var missTag = miss.length
        ? '<div class="row-miss">缺：' + esc(miss.join('、')) + '</div>'
        : '';
      h += '<tr' + (miss.length ? ' class="row-incomplete"' : '') + '><td class="muted">' + (i + 1) + '</td>' +
        '<td>' + esc(r.title) + missTag + '</td>' +
        '<td>' + esc(truncate(r.body || '', 80)) + '</td>' +
        (isJob ? '<td>' + (r.opener ? esc(truncate(r.opener, 48)) : '<span class="muted">—</span>') + '</td>' : '') +
        '<td>' + (qs || '<span class="muted">—</span>') + '</td>' +
        (isJob ? '<td>' + refCell + '</td>' : '') +
        '<td><select class="select auto-cat" data-row="' + i + '">' + storyCategoryOptionsByName(r.category) + '</select></td>' +
        '<td><button class="btn sm danger" data-action="auto-row-del" data-row="' + i + '">移除</button></td></tr>';
    });
    h += '</tbody></table>';
    pv.innerHTML = h;
    // 预览里的小类目下拉：改动即写回 batchRows，确认上架时按名称提交（未收录的名称后端自动创建）
    Array.prototype.forEach.call(pv.querySelectorAll('.auto-cat'), function (sel) {
      sel.addEventListener('change', function () {
        var ri = Number(sel.getAttribute('data-row'));
        if (!batchRows[ri]) return;
        var v = sel.value;
        if (v.indexOf('__new:') === 0) batchRows[ri].category = v.slice(6);
        else if (v === '0') batchRows[ri].category = '';
        else batchRows[ri].category = (sel.options[sel.selectedIndex] || {}).text || '';
        renderStoryRecognizePreview(); // 重算缺要素标注：选好小类目后该题即视为完整
      });
    });
    var btn = $('#batchConfirmBtn');
    if (btn) { btn.disabled = false; btn.textContent = '确认上架 ' + (recognizeMode ? completeCnt : batchRows.length) + ' 道'; }
  }

  // 复述总结 / 求职面试 · Excel 模板/解析/预览/上架（同一套列，连线各板块的库与接口）
  function downloadStoryTemplate() {
    if (typeof XLSX === 'undefined') { showToast('Excel 组件未加载，请刷新页面重试', true); return; }
    var isJob = isSceneJobView();
    var wb = XLSX.utils.book_new();
    var head = isJob
      ? ['题目标题', '场景描述', '小类目', '提示要点1', '提示要点2', '提示要点3', openerLabel(), '参考回应']
      : ['题目标题', '正文', '小类目', '引导讲述关键点1', '引导讲述关键点2', '引导讲述关键点3'];
    var demo = isJob
      ? ['为什么选择我们公司', '交流进行到中段，聊到求职动机，前面已聊过你的项目经历。', '职业规划',
        '先讲岗位匹配度', '再讲团队与产品方向', '最后给一个具体例子', '为什么选择我们公司？', '']
      : ['最后一班公交车', '深夜末班车，司机等一位迟到乘客…', '日常沟通', '这段文字讲了什么？', '你最想复述哪一处？', ''];
    var ws = XLSX.utils.aoa_to_sheet([head, demo]);
    ws['!cols'] = isJob
      ? [{ wch: 36 }, { wch: 80 }, { wch: 14 }, { wch: 22 }, { wch: 22 }, { wch: 22 }, { wch: 40 }, { wch: 60 }]
      : [{ wch: 36 }, { wch: 70 }, { wch: 14 }, { wch: 26 }, { wch: 26 }, { wch: 26 }];
    XLSX.utils.book_append_sheet(wb, ws, '题目');
    var catHint = isJob
      ? '自我介绍 / 经历与项目 / 专业能力 / 职业规划 / 薪资与反问'
      : '团队协作 / 社区生活 / 信息判断 / 动手与学习 / 日常沟通';
    var boardName = isJob ? storyBoardName() : '复述总结';
    var guide = [
      [boardName + ' · 批量上传填写说明'],
      [''],
      ['1. 在「题目」工作表逐行填写，一行 = 一道题；第 1 行是表头，不要删除或修改。'],
      isJob
        ? ['2. 「题目标题」「场景描述」「小类目」必填；小类目可填：' + catHint + '，填了系统里没有的名称会自动创建。']
        : ['2. 「题目标题」「正文」「小类目」必填；小类目可填：' + catHint + '，填了系统里没有的名称会自动创建。'],
      isJob
        ? ['3. 「提示要点1/2/3」最多填 3 条，可留空；「' + openerLabel() + '」「参考回应」可留空，建议填写。']
        : ['3. 引导讲述关键点最多填 3 个，对应 引导讲述关键点1/2/3。'],
      ['4. ' + boardName + '板块没有题目标签，不需要填写标签。'],
      isJob
        ? ['5. 单次最多 500 行；标题、场景描述或小类目为空的行会自动跳过。']
        : ['5. 单次最多 500 行；标题、正文或小类目为空的行会自动跳过。'],
      ['6. 保存为 .xlsx / .xls / .csv 均可，回到页面点「选择文件」→「解析预览」→「确认批量上架」。']
    ];
    var wsGuide = XLSX.utils.aoa_to_sheet(guide);
    wsGuide['!cols'] = [{ wch: 96 }];
    XLSX.utils.book_append_sheet(wb, wsGuide, '填写说明');
    XLSX.writeFile(wb, (isJob ? storyBoardName() : '复述总结') + '批量上传模板.xlsx');
    showToast('模板已下载');
  }

  function openStoryBatchModal() {
    if (typeof XLSX === 'undefined') { showToast('Excel 组件未加载，请刷新页面重试', true); return; }
    batchRows = [];
    var root = $('#modalRoot');
    root.innerHTML = '<div class="overlay" data-overlay><div class="modal recog-input" role="dialog">' +
      '<div class="modal-head"><h3>📥 批量上传 · ' + (isSceneJobView() ? storyBoardName() : '复述总结') + '</h3><span class="spacer"></span>' +
      '<button class="close" data-action="close-modal" aria-label="关闭">×</button></div>' +
      '<div class="modal-body">' +
      '<div class="batch-guide"><b>填写步骤</b><ol>' +
      '<li>下载模板，按「' + (isSceneJobView()
        ? '题目标题 / 场景描述 / ' + openerLabel() + ' / 小类目 / 提示要点1-3 / 参考回应'
        : '题目标题 / 正文 / 小类目 / 引导讲述关键点1-3') + '」填写，一行一道题。</li>' +
      '<li>' + (isSceneJobView() ? '题目标题、场景描述、小类目' : '题目标题、正文、小类目') + '都必填；小类目可填：' + (isSceneJobView()
        ? '自我介绍 / 经历与项目 / 专业能力 / 职业规划 / 薪资与反问'
        : '团队协作 / 社区生活 / 信息判断 / 动手与学习 / 日常沟通') + '，系统里没有的名称会自动创建。</li>' +
      '<li>载入文件后核对预览，再点「确认批量上架」。</li>' +
      '</ol><button class="btn sm" data-action="batch-template">⬇ 下载 Excel 模板</button></div>' +
      '<div class="batch-file-row"><input type="file" id="batchFile" accept=".xlsx,.xls,.csv">' +
      '<button class="btn sm primary" data-action="batch-parse">解析预览</button></div>' +
      '<div id="batchPreview" class="batch-preview"><span class="muted">尚未载入文件</span></div>' +
      '</div><div class="modal-foot"><button class="btn" data-action="close-modal">取消</button>' +
      '<button class="btn primary" data-action="batch-confirm" disabled id="batchConfirmBtn">确认批量上架</button></div>' +
      '</div></div>';
  }

  function parseStoryBatchFile() {
    var f = $('#batchFile');
    if (!f || !f.files || !f.files[0]) { showToast('请先选择文件', true); return; }
    var reader = new FileReader();
    reader.onload = function (e) {
      try {
        var wb = XLSX.read(new Uint8Array(e.target.result), { type: 'array' });
        var aoa = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, defval: '' });
        batchRows = [];
        for (var i = 1; i < aoa.length; i++) {
          var row = aoa[i];
          var title = String(row[0] || '').trim();
          var body = String(row[1] || '').trim();
          if (!title || !body) continue;
          batchRows.push({
            title: title, body: body,
            category: String(row[2] || '').trim(),
            questions: [row[3], row[4], row[5]].map(function (x) { return String(x || '').trim(); }).filter(Boolean).slice(0, 3),
            opener: String(row[6] || '').trim(),
            ref_answer: String(row[7] || '').trim()
          });
        }
        renderStoryBatchPreview();
        var btn = $('#batchConfirmBtn'); if (btn) btn.disabled = batchRows.length === 0;
        if (!batchRows.length) showToast('没读到有效数据行，请检查表格格式', true);
      } catch (err) {
        showToast('解析失败：' + (err.message || '文件格式错误'), true);
      }
    };
    reader.readAsArrayBuffer(f.files[0]);
  }

  function renderStoryBatchPreview() {
    var pv = $('#batchPreview');
    if (!pv) return;
    if (!batchRows.length) { pv.innerHTML = '<span class="muted">没有可上架的数据</span>'; return; }
    var show = batchRows.slice(0, 20);
    var h = '<div class="batch-count">共解析 <b>' + batchRows.length + '</b> 条' +
      (batchRows.length > 20 ? '（下面只预览前 20 条）' : '') + '</div>' +
      '<table class="batch-tbl"><thead><tr><th style="width:44px">#</th><th>题目标题</th><th>' +
      (isSceneJobView() ? '场景描述' : '正文') + '</th><th style="width:110px">小类目</th><th style="width:220px">' +
      (isSceneJobView() ? '提示要点' : '引导讲述关键点') + '</th></tr></thead><tbody>';
    show.forEach(function (r, i) {
      var qs = (r.questions || []).map(function (q, qi) { return '<div>' + (qi + 1) + '. ' + esc(q) + '</div>'; }).join('');
      h += '<tr><td class="muted">' + (i + 1) + '</td><td>' + esc(r.title) +
        (isSceneJobView() && r.opener ? '<div class="cell-sub">问：' + esc(truncate(r.opener, 40)) + '</div>' : '') + '</td>' +
        '<td>' + esc(truncate(r.body || '', 80)) + '</td>' +
        '<td>' + (r.category
          ? '<span class="tag-badge" style="background:#C3DCF2">' + esc(r.category) + '</span>'
          : '<span style="color:var(--danger)">未填小类目</span>') + '</td>' +
        '<td>' + (qs || '<span class="muted">—</span>') + '</td></tr>';
    });
    h += '</tbody></table>';
    pv.innerHTML = h;
  }

  // 小类目管理弹窗用独立层，避免从「编辑弹窗」点进来时把已填的正文/关键点冲掉
  function catModalRoot() {
    var node = document.getElementById('catModalRoot');
    if (!node) {
      node = document.createElement('div');
      node.id = 'catModalRoot';
      document.body.appendChild(node);
    }
    return node;
  }
  function closeCatModal() {
    var node = document.getElementById('catModalRoot');
    if (node) node.innerHTML = '';
  }

  // 复述总结 · 小类目管理弹窗：新增（置顶醒目）+ 改名（所有题目自动跟随）+ 删除（有题时拒绝）
  function openStoryCategoryModal(focusAdd) {
    var root = catModalRoot();
    root.innerHTML = '<div class="overlay" data-overlay><div class="modal" role="dialog" style="max-width:660px">' +
      '<div class="modal-head"><h3>管理小类目</h3><span class="spacer"></span>' +
      '<button class="close" data-action="close-cat-modal" aria-label="关闭">×</button></div>' +
      '<div class="modal-body">' +
      '<div class="cat-add-box">' +
      '<div class="cat-add-label">新增小类目</div>' +
      '<div class="cat-add-row"><input class="input" id="catNewName" placeholder="输入名称后点「添加」，例如：时间管理">' +
      '<button class="btn primary" data-action="story-cat-add">添加</button></div>' +
      '<p class="qt-foot" style="margin:6px 0 0">回车即可添加；同名已存在时会直接启用并选中。</p>' +
      '</div>' +
      '<div class="cat-list-head">现有小类目 <em class="qt-hint">可改名或删除</em></div>' +
      '<div id="catManageList" class="cat-list"><span class="muted">加载中…</span></div>' +
      '</div><div class="modal-foot"><button class="btn primary" data-action="close-cat-modal">完成</button></div>' +
      '</div></div>';
    refreshStoryCategoryModal();
    var inp = $('#catNewName');
    if (inp) {
      if (focusAdd) inp.focus();
      inp.addEventListener('keydown', function (ev) {
        if (ev.key === 'Enter') { ev.preventDefault(); addStoryCategory(); }
      });
    }
  }

  async function refreshStoryCategoryModal() {
    var box = $('#catManageList');
    if (!box) return;
    try {
      var res = await api('/admin/api/categories?module=' + storyCatModule());
      var list = (res && (res.items || res.categories)) || [];
      list.sort(function (a, b) {
        return (Number(a.sort) || 0) - (Number(b.sort) || 0) || Number(a.id) - Number(b.id);
      });
      if (!list.length) {
        box.innerHTML = '<div class="muted" style="padding:8px 0">还没有小类目，先添加一个。</div>';
        return;
      }
      box.innerHTML = list.map(function (c) {
        var off = Number(c.enabled) === 0;
        return '<div class="cat-row' + (off ? ' is-off' : '') + '">' +
          '<input class="input cat-name" value="' + esc(c.name) + '" data-id="' + esc(c.id) + '">' +
          '<span class="cat-id muted">#' + esc(c.id) + (off ? ' · 已停用' : '') + '</span>' +
          '<button class="btn sm" data-action="story-cat-rename" data-id="' + esc(c.id) + '">保存名称</button>' +
          '<button class="btn sm danger" data-action="story-cat-del" data-id="' + esc(c.id) + '">删除</button>' +
          '</div>';
      }).join('');
    } catch (e) {
      box.innerHTML = '<div class="muted">加载失败，请关闭重试。</div>';
    }
  }

  // 新增小类目：不存在则建，存在则启用；完成后刷新下拉并自动选中
  async function addStoryCategory() {
    var nInput = $('#catNewName');
    var nv = nInput ? (nInput.value || '').trim() : '';
    if (!nv) { showToast('请输入小类目名称', true); return; }
    try {
      var catMod = storyCatModule();
      var all = await api('/admin/api/categories?module=' + catMod);
      var list = (all && (all.items || all.categories)) || [];
      var same = list.filter(function (c) { return String(c.name) === nv; })[0];
      var newId = 0;
      if (same) {
        await api('/admin/api/categories/' + same.id, { method: 'PUT', body: { name: nv, enabled: 1 } });
        newId = Number(same.id) || 0;
        showToast('该小类目已存在，已启用并选中');
      } else {
        var created = await api('/admin/api/categories', {
          method: 'POST',
          body: { module: catMod, name: nv, sort: list.length + 1, enabled: 1 }
        });
        newId = Number((created && created.id) || ((created && created.item) || {}).id) || 0;
        showToast('已添加小类目：' + nv);
      }
      if (nInput) nInput.value = '';
      await refreshStoryCategorySelects(newId);
      refreshStoryCategoryModal();
      var inp = $('#catNewName');
      if (inp) inp.focus();
    } catch (err) {
      showToast(err.message || '添加失败', true);
    }
  }

  // 刷新表单里的小类目下拉（新增/改名/删除后调用），newId 有值时自动选中
  async function refreshStoryCategorySelects(newId) {
    var qtSel = $('#qtCategory');
    var edSel = $('#stEditCategory');
    var keepQt = newId || Number((qtSel || {}).value) || 0;
    var keepEd = newId || Number((edSel || {}).value) || 0;
    await ensureStoryCategories(true);
    if (qtSel) {
      qtSel.innerHTML = storyCategoryOptions(keepQt);
      if (keepQt) qtSel.value = String(keepQt);
    }
    if (edSel) {
      edSel.innerHTML = storyCategoryOptions(keepEd);
      if (keepEd) edSel.value = String(keepEd);
    }
  }

  // 复述总结 · 编辑弹窗：标题 + 正文 + 小类目 + 3行引导讲述关键点（无标签）
  function openStoryEditForm(item) {
    var isJob = isSceneJobView();
    // 求职面试落 scenes 表：正文在 description、引导讲述关键点在 tips
    var content = isJob ? String(item.description || '') : asArray(item.content).join('\n');
    var questions = asArray(isJob ? item.tips : item.questions);
    var qLabel = isJob ? '提示要点 ' : '引导讲述关键点 ';
    var qRows = '';
    for (var qi = 0; qi < 3; qi++) {
      qRows += '<div class="st-q-row"><input class="input st-question" placeholder="' + qLabel + (qi + 1) + '" value="' + esc(questions[qi] || '') + '"></div>';
    }
    var editCatField =
      '<label class="field"><span>小类目<i class="req-star">*</i></span>' +
      '<span class="qt-cat-row"><select class="select" id="stEditCategory">' + storyCategoryOptions(item.category_id) + '</select>' +
      '<button class="btn sm" type="button" data-action="story-cat-quick-add" title="新增一个小类目">＋ 新增</button>' +
      '<button class="btn sm" type="button" data-action="story-cat-manage">管理小类目</button></span></label>';
    // 求职面试：场景描述 / 面试官问 / 提示要点 / 参考回应 四块，两行双栏
    var fieldsHTML = isJob
      ? '<div class="qt-dual story-dual">' +
        '<div class="qt-dual-col"><div class="field"><span>场景描述<i class="req-star">*</i> <em class="qt-hint">(练习场景与背景)</em></span>' +
        '<textarea class="textarea" id="stEditBody" rows="4">' + esc(content) + '</textarea></div></div>' +
        '<div class="qt-dual-col"><div class="field"><span>' + esc(openerLabel()) + '<i class="req-star">*</i> <em class="qt-hint">(' + esc(openerHint()) + ')</em></span>' +
        '<textarea class="textarea" id="stEditOpener" rows="4">' + esc(item.opener || '') + '</textarea></div></div>' +
        '</div>' +
        '<div class="qt-dual story-dual">' +
        '<div class="qt-dual-col"><div class="field"><span>提示要点<i class="req-star">*</i> <em class="qt-hint">(最多 3 条，至少填 1 条)</em></span>' + qRows + '</div></div>' +
        '<div class="qt-dual-col"><div class="field"><span>参考回应<i class="req-star">*</i> <em class="qt-hint">(示范回答)</em></span>' +
        '<textarea class="textarea" id="stEditRef" rows="5">' + esc(item.ref_answer || '') + '</textarea></div></div>' +
        '</div>' + editCatField
      : '<label class="field"><span>正文<i class="req-star">*</i></span><textarea class="textarea" id="stEditBody" rows="5">' + esc(content) + '</textarea></label>' +
        editCatField +
        '<div class="field"><span>引导讲述关键点<i class="req-star">*</i> <em class="qt-hint">(最多 3 个，至少填 1 个)</em></span>' + qRows + '</div>';
    var root = $('#modalRoot');
    root.innerHTML = '<div class="overlay" data-overlay><div class="modal" role="dialog">' +
      '<div class="modal-head"><h3>' + (isSceneJobView() ? '编辑' + storyBoardName() : '编辑复述总结') + '</h3><span class="spacer"></span>' +
      '<button class="close" data-action="close-modal" aria-label="关闭">×</button></div>' +
      '<form id="storyEditForm"><div class="modal-body"><div class="form-error" id="storyEditError" hidden></div>' +
      '<label class="field"><span>题目标题<i class="req-star">*</i></span><input class="input" id="stEditTitle" value="' + esc(item.title || '') + '"></label>' +
      fieldsHTML +
      '</div><div class="modal-foot">' +
      '<button class="btn ghost" type="button" data-action="close-modal">取消</button>' +
      '<button class="btn primary" type="submit" id="stEditSave">保存修改</button></div></form></div></div>';
    var form = $('#storyEditForm');
    var errBox = $('#storyEditError');
    form.addEventListener('submit', async function (ev) {
      ev.preventDefault();
      var title = (($('#stEditTitle') || {}).value || '').trim();
      var body = (($('#stEditBody') || {}).value || '').trim();
      var catId = Number(($('#stEditCategory') || {}).value) || 0;
      var qs = [];
      document.querySelectorAll('#storyEditForm .st-question').forEach(function (inp) {
        var v = (inp.value || '').trim();
        if (v) qs.push(v);
      });
      var opener = (($('#stEditOpener') || {}).value || '').trim();
      var refAnswer = (($('#stEditRef') || {}).value || '').trim();
      var editErr = validateQuickForm(state.view, {
        title: title, body: body, questions: qs, category_id: catId,
        opener: opener, ref_answer: refAnswer
      });
      if (editErr) { errBox.hidden = false; errBox.textContent = editErr; return; }
      var btn = $('#stEditSave');
      btn.disabled = true; btn.textContent = '保存中…';
      try {
        var putBody;
        if (isSceneJobView()) {
          putBody = {
            id: item.id, title: title, description: body, tips: qs.slice(0, 3),
            opener: opener, ref_answer: refAnswer,
            category_id: catId, category: storyCategoryName(catId), board: storyBoardName()
          };
        } else {
          putBody = {
            id: item.id, title: title, content: storyTextToArray(body),
            questions: qs.slice(0, 3), category_id: catId, category: storyCategoryName(catId)
          };
        }
        await api(storyPublishApi(), { method: 'PUT', body: putBody });
        showToast('已保存：' + title);
        closeModal();
        reloadView();
      } catch (err) {
        errBox.hidden = false; errBox.textContent = err.message || '保存失败';
        showToast(err.message || '保存失败', true);
      } finally {
        btn.disabled = false; btn.textContent = '保存修改';
      }
    });
    var first = $('#stEditTitle'); if (first) first.focus();
  }

  // 随机话题「编辑」弹窗：标题 + 正文 + 小类目 + 3 个带颜色标签（与页内新增表单同一套字段）
  // 编辑弹窗的方向提示三行：回填已有 hint（换行文本，最多 3 行）
  function editHintRows(item) {
    var lines = String((item && item.hint) || '').split(/\r?\n/).map(function (x) { return x.trim(); });
    var html = '';
    for (var i = 0; i < 3; i++) {
      html += '<input class="input qt-hint-line" placeholder="方向提示 ' + (i + 1) + '（至少填 1 行）" value="' + esc(lines[i] || '') + '">';
    }
    return html;
  }

  function openTopicEditForm(item) {
    var tags = String(item.tags || '').split(',').map(function (x) { return x.trim(); }).filter(Boolean).slice(0, 3);
    var colors = [];
    try { var arr = JSON.parse(item.note || '[]'); if (Array.isArray(arr)) colors = arr; } catch (e) {}
    var tagRows = '';
    for (var ti = 0; ti < 3; ti++) {
      var nm = tags[ti] || '';
      var cval = (colors[ti] && colors[ti].color) || TAG_COLOR_PALETTE[ti % TAG_COLOR_PALETTE.length].value;
      var opts = TAG_COLOR_PALETTE.map(function (c) {
        return '<option value="' + c.value + '"' + (c.value === cval ? ' selected' : '') + '>' + c.name + '</option>';
      }).join('');
      tagRows += '<div class="qt-tag-row">' +
        '<input class="input qt-tag-name" placeholder="标签 ' + (ti + 1) + '" value="' + esc(nm) + '">' +
        '<select class="select qt-tag-color">' + opts + '</select>' +
        '<span class="qt-tag-dot" style="background:' + esc(cval) + '"></span>' +
        '</div>';
    }
    var root = $('#modalRoot');
    root.innerHTML = '<div class="overlay" data-overlay><div class="modal" role="dialog">' +
      '<div class="modal-head"><h3>编辑随机话题</h3><span class="spacer"></span>' +
      '<button class="close" type="button" data-action="close-modal" aria-label="关闭">×</button></div>' +
      '<div class="modal-body" id="topicEditForm"><div class="form-error" id="tpEditError" hidden></div>' +
      '<label class="field"><span>题目标题<i class="req-star">*</i></span>' +
      '<input class="input" id="tpEditTitle" value="' + esc(item.title || '') + '"></label>' +
      '<div class="qt-dual">' +
      '<div class="qt-dual-col qt-dual-hint"><div class="field"><span>方向提示<i class="req-star">*</i> <em class="qt-hint">(最多 3 行，至少填 1 行，管理员自定义)</em></span>' +
      '<div class="qt-hint-rows">' + editHintRows(item) + '</div></div></div>' +
      '<div class="qt-dual-col qt-dual-tags"><div class="field"><span>题目标签<i class="req-star">*</i> <em class="qt-hint">(最多 3 个，至少填 1 个)</em></span>' + tagRows + '</div></div>' +
      '</div>' +
      '</div>' +
      '<div class="modal-foot"><button class="btn ghost" type="button" data-action="close-modal">取消</button>' +
      '<button class="btn primary" type="button" id="tpEditSave">保存修改</button></div>' +
      '</div></div>';
    var save = $('#tpEditSave');
    if (!save) return;
    save.addEventListener('click', function () {
      var errBox = $('#tpEditError');
      var title = (($('#tpEditTitle') || {}).value || '').trim();
      var names = document.querySelectorAll('#topicEditForm .qt-tag-name');
      var colorEls = document.querySelectorAll('#topicEditForm .qt-tag-color');
      var tlist = [];
      for (var i = 0; i < names.length; i++) {
        var nm = (names[i].value || '').trim();
        if (nm) tlist.push({ name: nm, color: colorEls[i].value });
      }
      var hintLines = [];
      document.querySelectorAll('#topicEditForm .qt-hint-line').forEach(function (inp) {
        var v = (inp.value || '').trim();
        if (v) hintLines.push(v);
      });
      var tpErr = validateQuickForm('topics', { title: title, hint: hintLines, tags: tlist });
      if (tpErr) { errBox.hidden = false; errBox.textContent = tpErr; return; }
      save.disabled = true; save.textContent = '保存中…';
      api('/admin/api/topics/publish', {
        method: 'PUT',
        body: {
          id: item.id, title: title, hint: hintLines.slice(0, 3).join('\n'),
          tags: tlist.map(function (t) { return t.name; }).join(','),
          tag_colors: tagColorJSON(tlist)
        }
      }).then(function () {
        showToast('已保存：' + title);
        closeModal();
        reloadView();
      }).catch(function (err) {
        errBox.hidden = false; errBox.textContent = err.message || '保存失败';
        showToast(err.message || '保存失败', true);
        save.disabled = false; save.textContent = '保存修改';
      });
    });
    var first = $('#tpEditTitle'); if (first) first.focus();
  }

  // 今日推荐题目下方彩色标签徽章：tags 为逗号分隔文本，note 为颜色 JSON（[{color:'#xxx'}...]）
  // 老数据无颜色时按默认色板顺序兜底，保证每个题目标签都有颜色。
  var POOL_BADGE_COLORS = ['#BFE3D0', '#C3DCF2', '#F5E3A9', '#F6D2C4', '#E2D4F0', '#F2D9C0'];
  function poolBadgesHTML(tags, note) {
    var names = String(tags || '').split(',').map(function (s) { return s.trim(); }).filter(Boolean);
    if (!names.length) return '';
    var colors = [];
    try { var arr = JSON.parse(note || '[]'); if (Array.isArray(arr)) colors = arr; } catch (e) {}
    return '<div class="qt-pv-tags" style="margin-top:5px">' + names.map(function (n, i) {
      var c = (colors[i] && colors[i].color) || POOL_BADGE_COLORS[i % POOL_BADGE_COLORS.length];
      return '<span class="tag-badge" style="background:' + esc(c) + '">' + esc(n) + '</span>';
    }).join('') + '</div>';
  }

  // 草稿行的「方向提示」单元格：首行 + 共 N 条
  function draftHintCell(hint) {
    var ls = String(hint || '').split(/\r?\n/).map(function (x) { return x.trim(); }).filter(Boolean);
    if (!ls.length) return '<td class="muted">—</td>';
    return '<td class="nowrap muted">' + esc(truncate(ls[0], 26)) +
      (ls.length > 1 ? ' <em class="qt-hint">共 ' + ls.length + ' 条</em>' : '') + '</td>';
  }

  function sceneRowHTML(cfg, key, it) {
    // 今日推荐 / 复述总结草稿行：未上架，操作列提供「上架 / 编辑 / 删除草稿」
    if (it._isDraft) {
      var d = it.draft_data || {};
      var draftCells;
      var filterText = [it.title, d.body, (d.questions || []).join(' '), (d.tags || []).map(function (t) { return t.name; }).join(' ')]
        .filter(Boolean).join(' ').toLowerCase();
      if (key === 'topics') {
        // 随机话题草稿行：标题、标签、方向提示、排序、创建时间（对齐 topics.columns 5 列，无正文/小类目）
        var tBadges = (d.tags || []).map(function (t) {
          return '<span class="tag-badge" style="background:' + esc(t.color) + '">' + esc(t.name) + '</span>';
        }).join('');
        draftCells = [
          '<td><b>' + esc(truncate(it.title || '', 40)) + '</b></td>',
          '<td>' + (tBadges ? '<div class="qt-pv-tags">' + tBadges + '</div>' : '<span class="muted">—</span>') + '</td>',
          draftHintCell(d.hint),
          '<td class="nowrap muted">—</td>',
          '<td class="nowrap muted">—</td>'
        ].join('');
      } else if (key === 'stories' || isSceneBoardKey(key)) {
        var qs = d.questions || [];
        var dCat = d.category || storyCategoryName(d.category_id);
        draftCells = [
          '<td><b>' + esc(truncate(it.title || '', 40)) + '</b></td>',
          '<td class="nowrap">' + (dCat
            ? '<span class="tag-badge" style="background:#C3DCF2">' + esc(dCat) + '</span>'
            : '<span class="muted">未归类</span>') + '</td>',
          // 六个场景板块草稿行同步补「开场白」列，与正式行对齐；复述总结不加，避免列数错位
          (isSceneBoardKey(key)
            ? '<td class="nowrap"><span class="muted">' + (d.opener ? esc(truncate(d.opener, 40)) : '—') + '</span></td>'
            : ''),
          '<td class="nowrap muted">' + esc(qs.filter(Boolean).length) + '</td>',
          '<td class="nowrap muted">—</td>'
        ].join('');
      } else {
        var badges = (d.tags || []).map(function (t) {
          return '<span class="tag-badge" style="background:' + esc(t.color) + '">' + esc(t.name) + '</span>';
        }).join('');
        draftCells =
          '<td><b>' + esc(truncate(it.title || '', 40)) + '</b>' +
          (badges ? '<div class="qt-pv-tags" style="margin-top:5px">' + badges + '</div>' : '') + '</td>' +
          '<td class="nowrap"><span class="pill blue">草稿 · 未上架</span></td>' +
          '<td class="nowrap muted">—</td>';
      }
      var rowAttrs = (key === 'stories' || isSceneBoardKey(key) || key === 'daily_pool' || key === 'topics')
        ? ' data-status="draft" data-cat="' + esc(isStoryLikeKey(key) ? storyCatLabelOf(it) : '') + '"'
        : '';
      return '<tr data-row data-filter="' + esc(filterText) + '"' + rowAttrs + '>' +
        '<td class="mono nowrap muted">草稿</td>' + draftCells +
        '<td class="nowrap"><span class="pill blue">草稿 · 未上架</span></td>' +
        '<td class="actions"><div class="cell-actions">' +
        '<button class="btn sm primary" data-action="draft-pub" data-id="' + esc(it.id) + '">上架</button>' +
        '<button class="btn sm" data-action="draft-fill" data-id="' + esc(it.id) + '">编辑</button>' +
        '<button class="btn sm danger" data-action="draft-del" data-id="' + esc(it.id) + '">删除</button>' +
        '</div></td></tr>';
    }
    var enabled = enabledOf(it);
    var cells = cfg.columns.map(function (c) {
      return '<td' + (c.cls ? ' class="' + c.cls + '"' : '') + '>' + c.render(it) + '</td>';
    }).join('');
    var filter = [it.id, it.title, it.name, it.body, it.description, it.hint, it.opener, it.category].filter(Boolean).join(' ');
    var hasDraft = !!(it.draft_json && String(it.draft_json).trim());
    var stAttrs = (key === 'stories' || isSceneBoardKey(key) || key === 'daily_pool' || key === 'topics')
      ? ' data-status="pub" data-cat="' + esc(isStoryLikeKey(key) ? storyCatLabelOf(it) : '') + '"'
      : '';
    return '<tr data-row data-filter="' + esc(filter.toLowerCase()) + '"' + stAttrs + '>' +
      '<td class="mono nowrap">' + esc(it.id) + '</td>' + cells +
      '<td class="nowrap"><label class="switch">' +
      '<input type="checkbox" data-action="toggle-enabled" data-key="' + esc(key) + '" data-id="' + esc(it.id) + '"' + (enabled ? ' checked' : '') + '>' +
      '<span class="track"></span><span class="sw-label">' + (enabled ? '启用' : '已下架') + '</span></label>' +
      (hasDraft ? '<div class="pill blue" style="margin-top:4px">有草稿</div>' : '') + '</td>' +
      '<td class="actions"><div class="cell-actions">' +
      (canReorder(key)
        ? '<button class="btn sm" data-action="scene-move" data-key="' + esc(key) + '" data-id="' + esc(it.id) + '" data-dir="-1" title="上移一位">↑</button>' +
          '<button class="btn sm" data-action="scene-move" data-key="' + esc(key) + '" data-id="' + esc(it.id) + '" data-dir="1" title="下移一位">↓</button>'
        : '') +
      '<button class="btn sm" data-action="edit-item" data-key="' + esc(key) + '" data-id="' + esc(it.id) + '">编辑</button>' +
      '<button class="btn sm" data-action="copy-item" data-key="' + esc(key) + '" data-id="' + esc(it.id) + '">复制</button>' +
      (hasDraft ? '<button class="btn sm primary" data-action="draft-view" data-key="' + esc(key) + '" data-id="' + esc(it.id) + '">草稿</button>' : '') +
      (enabled ? '<button class="btn sm danger" data-action="delete-item" data-key="' + esc(key) + '" data-id="' + esc(it.id) + '">下架</button>' : '') +
      '</div></td></tr>';
  }

  // 题库顺序（方案 A）：取当前板块真实题目（排除本地草稿）的 id 顺序，交换相邻两项后提交 reorder。
  // 列表已按 sort,id 展示，提交整段顺序让后端重排 sort，与小程序 /v1/scenes 顺序对齐。
  // 成功后只在 DOM 内就地交换两行（不整页刷新），页面滚动位置保持不动。
  async function moveSceneItem(key, id, dir) {
    if (moveSceneItem._busy) return;
    var items = state.lists[key] || [];
    var ids = items.filter(function (x) { return !x._isDraft && x.id; }).map(function (x) { return x.id; });
    var pos = -1;
    for (var i = 0; i < ids.length; i++) { if (String(ids[i]) === String(id)) { pos = i; break; } }
    var target = pos + dir;
    if (pos < 0 || target < 0 || target >= ids.length) {
      showToast(dir < 0 ? '已经是第一条' : '已经是最后一条', true);
      return;
    }
    var a = ids[pos], b = ids[target];
    var nextIds = ids.slice();
    var tmp = nextIds[pos]; nextIds[pos] = nextIds[target]; nextIds[target] = tmp;
    moveSceneItem._busy = true;
    try {
      if (key === 'stories') {
        // 复述总结：独立 stories 表，无 category 概念
        await api('/admin/api/stories/reorder', { method: 'POST', body: { ids: nextIds } });
      } else {
        var board = sceneBoardOfView(key);
        await api('/admin/api/scenes/reorder', {
          method: 'POST',
          body: { category: board ? board.category : storyBoardName(), ids: nextIds }
        });
      }
      // 同步内存顺序：交换 items 中这两条真实题目的位置（草稿仍在顶部，不动）
      var itemPos = -1, itemTarget = -1;
      for (var m = 0; m < items.length; m++) {
        if (items[m]._isDraft || !items[m].id) continue;
        if (String(items[m].id) === String(a)) itemPos = m;
        if (String(items[m].id) === String(b)) itemTarget = m;
      }
      var movedTitle = itemPos >= 0 ? String(items[itemPos].title || '') : '';
      if (itemPos >= 0 && itemTarget >= 0) {
        var swapped = items[itemPos]; items[itemPos] = items[itemTarget]; items[itemTarget] = swapped;
      }
      // DOM 就地交换两行：找到带 data-id 的排序按钮所在行
      var tbody = document.getElementById('resourceBody');
      var rowA = null, rowB = null;
      if (tbody) {
        var movers = tbody.querySelectorAll('[data-action="scene-move"]');
        for (var j = 0; j < movers.length; j++) {
          var mid = String(movers[j].getAttribute('data-id'));
          var row = movers[j].closest ? movers[j].closest('tr') : movers[j].parentNode.parentNode.parentNode.parentNode;
          if (mid === String(a)) rowA = row;
          if (mid === String(b)) rowB = row;
        }
        if (rowA && rowB && rowA !== rowB && rowA.parentNode === rowB.parentNode) {
          if (dir < 0) tbody.insertBefore(rowA, rowB);   // 上移：A 插到 B 前
          else tbody.insertBefore(rowB, rowA);           // 下移：B 插到 A 前（即 A 到 B 后）
          [rowA, rowB].forEach(function (r) {
            r.classList.remove('row-moved');
            void r.offsetWidth;                          // 触发重排，重启高亮动画
            r.classList.add('row-moved');
            setTimeout(function () { r.classList.remove('row-moved'); }, 1300);
          });
        }
      }
      showToast((dir < 0 ? '已上移：' : '已下移：') + truncate(movedTitle, 16) + ' · 小程序约 1 分钟后生效');
    } catch (err) {
      showToast(err.message || '排序失败', true);
    } finally {
      moveSceneItem._busy = false;
    }
  }

  function resourceRows(key, items) {
    var cfg = resourceCfg(key);
    // 场景管理按 6 大类分组渲染（首页宫格同序），其余资源保持平铺。
    if (key === 'scenes') {
      var cats = [];
      var byCat = {};
      items.forEach(function (it) {
        var c = it.category || '未分组';
        if (!byCat[c]) { byCat[c] = []; cats.push(c); }
        byCat[c].push(it);
      });
      return cats.map(function (c) {
        var group = byCat[c];
        var head = '<tr class="group-row"><td colspan="99">' + esc(c) +
          '<span class="muted"> · ' + group.length + ' 个场景 · 启用 ' + group.filter(enabledOf).length + '</span></td></tr>';
        return head + group.map(function (it) { return sceneRowHTML(cfg, key, it); }).join('');
      }).join('');
    }
    return items.map(function (it) {
      return sceneRowHTML(cfg, key, it);
    }).join('');
  }

  // 复述总结 / 求职面试 共用的列表列：标题 / 小类目 / 开场白 / 引导讲述关键点数量 / 创建时间
  // 2026-12-12：六个场景板块列表新增「开场白」列，展示 opener（对方会问的内容）；复述总结走 RESOURCES.stories.columns，不受影响。
  function storyLikeColumns() {
    return [
      { label: '标题', render: function (it) { return '<b>' + esc(it.title) + '</b>'; } },
      {
        label: '小类目', cls: 'nowrap', render: function (it) {
          // 求职面试的 it.category 是板块名，小类目只能从 category_id 反查
          var nm = isSceneJobView()
            ? (storyCategoryName(it.category_id) || '')
            : (it.category || storyCategoryName(it.category_id) || '');
          return nm
            ? '<span class="tag-badge" style="background:#C3DCF2">' + esc(nm) + '</span>'
            : '<span class="muted">未归类</span>';
        }
      },
      {
        label: '开场白', render: function (it) {
          return it.opener
            ? '<span class="muted">' + esc(truncate(it.opener, 40)) + '</span>'
            : '<span class="muted">—</span>';
        }
      },
      {
        label: isSceneJobView() ? '提示要点数量' : '引导讲述关键点数量', cls: 'nowrap',
        render: function (it) { return esc(asArray(it.questions || it.tips).length); }
      },
      { label: '创建时间', cls: 'nowrap muted', render: function (it) { return esc(fmtTime(it.created_at)); } }
    ];
  }

  // 需求 1/2：六板块视图配置 = scenes 配置的板块化副本（name/描述/大类锁定）。
  // category 字段 readonly 固定为板块名，保存时随表单提交，板块间数据互不串。
  var _sceneGroupCfg = {};
  function resourceCfg(key) {
    if (_sceneGroupCfg[key]) return _sceneGroupCfg[key];
    for (var i = 0; i < SCENE_GROUPS.length; i++) {
      var g = SCENE_GROUPS[i];
      if (g.key !== key) continue;
      var base = RESOURCES.scenes;
      var cfg = {};
      for (var k in base) cfg[k] = base[k];
      cfg.name = g.category;
      cfg.desc = g.category + '板块（原「场景」按类目拆分）：场景描述 + 开场白 + 提示要点，本板块题目独立管理、与其他板块互不混用。';
      cfg.fields = base.fields.map(function (f) {
        if (f.name === 'category') {
          return Object.assign({}, f, {
            label: '所属板块',
            hint: '六板块视图下固定为本板块，不可改动（换板块请复制题目到对应板块新建）'
          });
        }
        return f;
      });
      cfg.fixedCategory = g.category;
      // 六个场景板块统一口径（2026-12-12）：页内表单/筛选/批量/识别与求职面试一致
      if (g.key) {
        cfg.columns = storyLikeColumns();
        cfg.desc = g.category + '板块：标题 + 场景描述 + ' + openerLabel() + ' + 小类目 + 3 条提示要点 + 参考回应，与求职面试同一套草稿/预览/上架/批量流程。';
      }
      _sceneGroupCfg[key] = cfg;
      return cfg;
    }
    return RESOURCES[key];
  }

  async function viewResource(key) {
    var cfg = resourceCfg(key);
    // 需求 1/2（2026-12-10）：六板块=scenes 表按 category 的过滤视图（数据零迁移）。
    // 列表服务端过滤 + 新建/编辑时大类锁定为板块名，板块间数据互不串。
    var group = null;
    for (var gi = 0; gi < SCENE_GROUPS.length; gi++) {
      if (SCENE_GROUPS[gi].key === key) group = SCENE_GROUPS[gi];
    }
    if (group) cfg = resourceCfg(key);
    // 复述总结 / 求职面试：先拉取各自小类目，表单下拉才能一次渲染到位（随机话题不设小类目）
    if (key === 'stories' || isSceneBoardKey(key)) await ensureStoryCategories();
    var data = await api(group ? cfg.api + '?category=' + encodeURIComponent(group.category) : cfg.api);
    var items = [];
    if (data) {
      if (Array.isArray(data.items)) items = data.items;
      else if (Array.isArray(data[cfg.listKey])) items = data[cfg.listKey];
    }
    items = items.map(normalizeItem);
    if (group) {
      // 双保险：后端已过滤，前端再按 category 兜底一次，防串板块
      items = items.filter(function (it) { return (it.category || '') === group.category; });
    }
    // 今日推荐 / 复述总结 / 求职面试 / 随机话题：把本地草稿合并到列表顶部显示（草稿带 _isDraft 标记，未真正上架）
    if (key === 'daily_pool' || key === 'stories' || isSceneBoardKey(key) || key === 'topics') {
      var drafts = loadQuickDrafts(key);
      var draftItems = drafts.map(function (d) {
        return {
          id: d.id, title: d.title,
          tags: (d.tags || []).map(function (t) { return t.name; }).join(','),
          body: d.body || '', hint: d.hint || '', questions: d.questions || [],
          draft_data: d, enabled: 0, _isDraft: true, created_at: d.created_at
        };
      });
      items = draftItems.concat(items);
    }
    state.lists[key] = items;

    var enabledCount = items.filter(enabledOf).length;
    var head = '<th style="width:52px">ID</th>' +
      cfg.columns.map(function (c) { return '<th' + (c.cls === 'nowrap' ? ' class="nowrap"' : '') + '>' + esc(c.label) + '</th>'; }).join('') +
      '<th style="width:110px" class="nowrap">状态</th><th style="width:210px" class="actions">操作</th>';

    var quickView = key === 'daily_pool' || key === 'stories' || isSceneBoardKey(key) || key === 'topics';
    var html = '<div class="fade-in">' +
      '<div class="page-head"><div><h1>' + esc(cfg.name) + '管理</h1>' +
      (quickView ? '' : '<p>' + esc(cfg.desc) + '</p>') + '</div>' +
      '<span class="spacer"></span>' +
      (quickView
        ? ''
        : '<button class="btn" data-action="reload-view">刷新</button>' +
          '<button class="btn primary" data-action="new-item" data-key="' + esc(key) + '">＋ 新建' + esc(cfg.name) + '</button>') +
      '</div>';

    // 今日推荐 / 复述总结：页内嵌「新增题目」表单，字段按板块区分（复述总结无标签，含正文 + 3行引导讲述关键点）
    if (quickView) html += quickFormCardHTML(key);

    // 今日推荐 / 复述总结 / 随机话题：顶部「全部 / 已入池(已上架) / 草稿」做成筛选按钮，
    // 复述总结再加小类目按钮（随机话题已去掉小类目）
    var listFilterBar = '';
    if (key === 'daily_pool' || key === 'stories' || isSceneBoardKey(key) || key === 'topics') {
      var pubCount = items.filter(function (x) { return !x._isDraft; }).length;
      var draftCount = items.filter(function (x) { return !!x._isDraft; }).length;
      var isStory = key === 'stories' || isSceneBoardKey(key);
      var isTopic = key === 'topics';
      // 随机话题已去掉小类目：只有复述总结 / 求职面试才出小类目按钮
      var hasCat = isStory;
      var catBtns = '';
      if (hasCat) {
        var catSrc = storyCategories;
        var catOrder = [];
        (catSrc || []).forEach(function (c) {
          if (c.name && catOrder.indexOf(c.name) < 0) catOrder.push(c.name);
        });
        items.forEach(function (x) {
          var nm = storyCatLabelOf(x);
          if (nm && catOrder.indexOf(nm) < 0) catOrder.push(nm);
        });
        catBtns = '<span class="fdivider"></span>' + catOrder.map(function (nm) {
          return '<button class="fbtn" type="button" data-action="list-filter" data-kind="cat" data-value="' + esc(nm) + '">' +
            esc(nm) + ' <b data-cat-count="' + esc(nm) + '">0</b></button>';
        }).join('');
      }
      var statusBtns =
        '<button class="fbtn" type="button" data-action="list-filter" data-kind="status" data-value="pub">' +
          (isStory || isTopic ? '已上架' : '已入池') + ' <b>' + esc(pubCount) + '</b></button>' +
        '<button class="fbtn" type="button" data-action="list-filter" data-kind="status" data-value="draft">草稿 <b>' + esc(draftCount) + '</b></button>';
      listFilterBar = '<div class="filter-bar">' +
        '<button class="fbtn on" type="button" data-action="list-filter" data-kind="status" data-value="all">' +
          (hasCat || isTopic ? '全部题目' : '全部') + ' <b>' + esc(items.length) + '</b></button>' +
        // 小类目紧随「全部题目」，已上架/草稿排在最后；今日推荐只有三个按钮
        (hasCat
          ? catBtns + '<span class="fdivider"></span>' + statusBtns
          : '<span class="fdivider"></span>' + statusBtns) +
        '</div>';
    }

    html += '<div class="card"><div class="card-head">' +
      (listFilterBar
        ? listFilterBar
        : '<h3>' + (key === 'daily_pool'
          ? '已入池 ' + esc(items.filter(function (x) { return !x._isDraft; }).length) + ' 条 · 草稿 ' + esc(items.filter(function (x) { return !!x._isDraft; }).length) + ' 条'
          : '共 ' + esc(items.length) + ' 条 · 启用 ' + esc(enabledCount) + ' 条') + '</h3>') +
      '<span class="spacer"></span>' +
      // 一键检测重复标题（2026-12-12）：所有题库板块通用，含上架+草稿
      '<button class="btn sm" type="button" data-action="detect-dups" title="检测本板块标题重复">' +
        '🔍 一键检测重复</button>' +
      '<div class="search"><input class="input" id="listSearch" placeholder="' +
        (key === 'topics' ? '搜索标题 / 标签' : '搜索标题 / 正文') + '" autocomplete="off"></div>' +
      '</div>';

    if (!items.length) {
      html += '<div class="empty"><b>还没有内容</b>' +
        (key === 'daily_pool' ? '在上方「新增题目」填写标题和标签，保存草稿后上架。'
          : key === 'stories' ? '在上方「新增题目」填写标题、正文、小类目和引导讲述关键点，保存草稿后上架。'
          : isSceneBoardKey(key) ? '在上方「新增题目」填写标题、场景描述、' + openerLabel() + '、小类目和提示要点，保存草稿后上架。'
          : key === 'topics' ? '在上方「新增题目」填写标题和标签，保存草稿后上架。'
          : '点击右上角「新建' + esc(cfg.name) + '」添加第一条。') +
        '</div>';
    } else {
      html += '<div class="table-wrap"><table class="data"><thead><tr>' + head + '</tr></thead>' +
        '<tbody id="resourceBody">' + resourceRows(key, items) + '</tbody></table></div>' +
        '<div class="filter-empty" id="filterEmpty" hidden>当前筛选下没有题目，点「<b>全部题目</b>」看全部。</div>';
    }
    html += '</div>';

    html += '<p class="muted" style="font-size:11.5px;margin:12px 2px 0">「下架」= 软删除（enabled=0），不会物理删除；下架后学员端接口不再返回该条内容，可通过启用开关恢复。</p>';
    html += '</div>';
    return { html: html };
  }

  function fieldHTML(field, value) {
    var id = 'f_' + field.name;
    var required = field.required ? ' <span style="color:var(--danger)">*</span>' : '';
    var input = '';
    if (field.type === 'textarea' || field.type === 'json') {
      input = '<textarea class="textarea' + (field.type === 'json' ? ' mono' : '') + '" id="' + id + '" name="' + esc(field.name) + '" rows="' + (field.rows || 3) + '" placeholder="' + esc(field.placeholder || '') + '">' +
        esc(value === null || value === undefined ? '' : value) + '</textarea>';
    } else if (field.type === 'select') {
      input = '<select class="select" id="' + id + '" name="' + esc(field.name) + '">' +
        (field.options || []).map(function (opt) {
          return '<option value="' + esc(opt) + '"' + (String(value) === String(opt) ? ' selected' : '') + '>' + esc(opt) + '</option>';
        }).join('') + '</select>';
    } else if (field.type === 'checkbox') {
      input = '<span class="switch"><input type="checkbox" id="' + id + '" name="' + esc(field.name) + '"' +
        (Number(value) !== 0 ? ' checked' : '') + '><span class="track"></span>' +
        '<span class="sw-label">保存后对学员端生效</span></span>';
    } else if (field.type === 'number') {
      input = '<input class="input" type="number" id="' + id + '" name="' + esc(field.name) + '" value="' + esc(value === null || value === undefined ? '' : value) + '" step="1">';
    } else {
      input = '<input class="input" type="text" id="' + id + '" name="' + esc(field.name) + '" value="' + esc(value === null || value === undefined ? '' : value) + '" placeholder="' + esc(field.placeholder || '') + '">';
    }
    return '<label class="field' + (field.full ? ' full' : '') + '" for="' + id + '"><span>' + esc(field.label) + required + '</span>' +
      input + (field.hint ? '<div class="hint">' + esc(field.hint) + '</div>' : '') + '</label>';
  }

  function openResourceForm(key, item) {
    var cfg = resourceCfg(key);
    var isEdit = !!item;
    var fields = cfg.fields.map(function (f) {
      var value = f.default !== undefined ? f.default : '';
      if (item) {
        if (f.type === 'json') value = prettyJSON(item[f.name]);
        else if (f.name === 'enabled') value = enabledOf(item) ? 1 : 0;
        else value = item[f.name] === null || item[f.name] === undefined ? '' : item[f.name];
      } else if (cfg.fixedCategory && f.name === 'category') {
        // 需求 2：板块内新建的题目默认归属本板块
        value = cfg.fixedCategory;
      }
      var html = fieldHTML(f, value);
      // 需求 2/4：六板块下所属板块锁定（readonly），题目归属固定本板块
      if (cfg.fixedCategory && f.name === 'category') {
        html = html.replace('<input', '<input readonly title="六板块视图下固定为本板块"');
      }
      return html;
    }).join('');

    var root = $('#modalRoot');
    root.innerHTML = '<div class="overlay" data-overlay>' +
      '<div class="modal" role="dialog" aria-modal="true">' +
      '<div class="modal-head"><h3>' + (isEdit ? '编辑' : '新建') + esc(cfg.name) + '</h3><span class="spacer"></span>' +
      '<button class="close" type="button" data-action="close-modal" aria-label="关闭">×</button></div>' +
      '<form id="resourceForm">' +
      '<div class="modal-body"><div class="form-error" id="formError" hidden></div>' +
      '<div class="form-grid">' + fields + '</div></div>' +
      '<div class="modal-foot">' +
      '<button class="btn ghost" type="button" data-action="close-modal">取消</button>' +
      '<button class="btn primary" type="submit">' + (isEdit ? '保存修改' : '创建') + '</button>' +
      '</div></form></div></div>';

    var form = $('#resourceForm');
    form.addEventListener('submit', async function (ev) {
      ev.preventDefault();
      var errBox = $('#formError');
      var submit = form.querySelector('button[type="submit"]');
      function fail(msg) {
        if (errBox) { errBox.hidden = false; errBox.textContent = msg; }
        showToast(msg, true);
      }
      var payload;
      try {
        payload = collectForm(form, cfg);
      } catch (err) {
        fail(err.message);
        return;
      }
      submit.disabled = true;
      submit.textContent = '保存中…';
      try {
        if (isEdit) {
          // 审查 A4：已有草稿时先确认——保存会把 draft_json 整块替换，
          // 静默覆盖会让之前写的其它字段（标题/正文…）无声丢失
          if (item.draft_json && String(item.draft_json).trim()) {
            var overwrite = await confirmDialog({
              title: '将覆盖已有草稿',
              message: '这条内容已有一份待发布草稿。继续保存会用本次填写的内容整块替换它（未填写的字段恢复默认值）。确定继续吗？',
              confirmText: '覆盖草稿'
            });
            if (!overwrite) return;
          }
          var saved = await api(cfg.api + '/' + encodeURIComponent(item.id), { method: 'PUT', body: payload });
          if (saved && saved.draft_saved) {
            showToast('已存为草稿：学员端仍看旧版，请在列表点「草稿」预览并发布', true);
          } else {
            showToast('已保存：' + (payload.title || payload.name || item.id));
          }
        } else {
          await api(cfg.api, { method: 'POST', body: payload });
          showToast('已创建：' + (payload.title || payload.name || cfg.name));
        }
        closeModal();
        reloadView();
      } catch (err) {
        fail(err.message || '保存失败');
      } finally {
        submit.disabled = false;
        submit.textContent = isEdit ? '保存修改' : '创建';
      }
    });

    var first = form.querySelector('input[name="title"], input[name="name"]');
    if (first) first.focus();
  }

  // ===== 今日推荐草稿（存 localStorage 数组，保存后在列表显示，可单条上架）=====
  function loadPoolDrafts() {
    try {
      var v = JSON.parse(localStorage.getItem('sk_pool_drafts') || '[]');
      return Array.isArray(v) ? v : [];
    } catch (e) { return []; }
  }
  function savePoolDrafts(list) {
    try { localStorage.setItem('sk_pool_drafts', JSON.stringify(list)); } catch (e) {}
  }
  function poolDraftId() { return 'draft_' + Date.now() + '_' + Math.floor(Math.random() * 1000); }

  // 今日推荐「编辑」弹窗：用图2样式（题目标题 + 最多3个带颜色标签）替换通用表单
  function openPoolEditForm(item) {
    var TAG_COLORS = [
      { name: '薄荷绿', value: '#BFE3D0' }, { name: '天空蓝', value: '#C3DCF2' },
      { name: '奶油黄', value: '#F5E3A9' }, { name: '蜜桃粉', value: '#F4CCC2' },
      { name: '薰衣草紫', value: '#D9CDEC' }, { name: '珊瑚橙', value: '#F4CBA4' }
    ];
    var title = item.title || '';
    // 标签从 topics 列表按 ref_id 取（item.tags 已由后端 daily-pool GET 补齐）
    var tagText = item.tags || '';
    var savedColors = [];
    try { savedColors = JSON.parse(item.note || '[]'); } catch (e) { savedColors = []; }
    var names = tagText.split(',').map(function (s) { return s.trim(); }).filter(Boolean).slice(0, 3);

    var tagRows = '';
    for (var ti = 0; ti < 3; ti++) {
      var name = names[ti] || '';
      var cval = savedColors[ti] && savedColors[ti].color ? savedColors[ti].color : TAG_COLORS[0].value;
      var opts = TAG_COLORS.map(function (c) {
        return '<option value="' + c.value + '"' + (c.value === cval ? ' selected' : '') + '>' + c.name + '</option>';
      }).join('');
      tagRows += '<div class="qt-tag-row">' +
        '<input class="input qt-tag-name" placeholder="标签 ' + (ti + 1) + '" value="' + esc(name) + '">' +
        '<select class="select qt-tag-color">' + opts + '</select>' +
        '<span class="qt-tag-dot" style="background:' + esc(cval) + '"></span>' +
        '</div>';
    }

    var root = $('#modalRoot');
    root.innerHTML = '<div class="overlay" data-overlay>' +
      '<div class="modal" role="dialog" aria-modal="true">' +
      '<div class="modal-head"><h3>编辑今日推荐</h3><span class="spacer"></span>' +
      '<button class="close" type="button" data-action="close-modal" aria-label="关闭">×</button></div>' +
      '<form id="poolEditForm">' +
      '<div class="modal-body"><div class="form-error" id="poolEditError" hidden></div>' +
      '<label class="field"><span>题目标题<i class="req-star">*</i></span>' +
      '<input class="input" id="poolEditTitle" placeholder="请输入题目标题" value="' + esc(title) + '"></label>' +
      '<div class="field"><span>题目标签<i class="req-star">*</i> <em class="qt-hint">(最多 3 个，至少填 1 个)</em></span>' +
      tagRows + '</div></div>' +
      '<div class="modal-foot">' +
      '<button class="btn ghost" type="button" data-action="close-modal">取消</button>' +
      '<button class="btn primary" type="submit" id="poolEditSave">保存修改</button>' +
      '</div></form></div></div>';

    var form = $('#poolEditForm');
    var errBox = $('#poolEditError');
    form.addEventListener('submit', async function (ev) {
      ev.preventDefault();
      var t = ($('#poolEditTitle') || {}).value || '';
      t = t.trim();
      var names2 = [];
      var colors2 = [];
      document.querySelectorAll('#poolEditForm .qt-tag-name').forEach(function (inp) {
        var v = (inp.value || '').trim();
        if (v) names2.push(v);
      });
      document.querySelectorAll('#poolEditForm .qt-tag-color').forEach(function (sel) {
        colors2.push({ color: sel.value });
      });
      var poolErr = validateQuickForm('daily_pool', { title: t, tags: names2 });
      if (poolErr) { errBox.hidden = false; errBox.textContent = poolErr; return; }
      var save = $('#poolEditSave');
      save.disabled = true;
      save.textContent = '保存中…';
      try {
        await api('/admin/api/daily-pool/publish', {
          method: 'PUT',
          body: {
            pool_id: item.id, title: t, body: t,
            tags: names2.join(','), tag_colors: JSON.stringify(colors2)
          }
        });
        showToast('已保存：' + t);
        closeModal();
        reloadView();
      } catch (err) {
        errBox.hidden = false;
        errBox.textContent = err.message || '保存失败';
        showToast(err.message || '保存失败', true);
      } finally {
        save.disabled = false;
        save.textContent = '保存修改';
      }
    });
    var first = $('#poolEditTitle');
    if (first) first.focus();
  }

  function collectForm(form, cfg) {
    var payload = {};
    cfg.fields.forEach(function (f) {
      var el = form.elements[f.name];
      if (!el) return;
      if (f.type === 'checkbox') {
        payload[f.name] = el.checked ? 1 : 0;
        return;
      }
      var raw = (el.value || '').trim();
      if (f.required && !raw) throw new Error(f.label + ' 不能为空');
      if (f.type === 'json') {
        if (!raw) { payload[f.name] = []; return; }
        var parsed;
        try {
          parsed = JSON.parse(raw);
        } catch (err) {
          throw new Error(f.label + ' 不是合法 JSON：' + err.message);
        }
        if (!Array.isArray(parsed)) throw new Error(f.label + ' 必须是 JSON 数组');
        payload[f.name] = parsed;
        return;
      }
      if (f.type === 'number') {
        payload[f.name] = Number(raw) || 0;
        return;
      }
      payload[f.name] = raw;
    });
    return payload;
  }

  function closeModal() {
    var root = $('#modalRoot');
    if (root) root.innerHTML = '';
  }

  // 一键检测重复标题（2026-12-12）：扫描当前板块全部题目（含草稿），
  // 归一化标题后分组，列出出现 2 次及以上的重复组。只读检测，不改数据。
  function showDuplicateModal() {
    var key = state.view;
    var items = state.lists[key] || [];
    var normalize = function (t) {
      return String(t || '')
        .replace(/\u3000/g, ' ')                 // 全角空格转半角
        .replace(/\s+/g, ' ')                    // 连续空白压成一个
        .trim()
        .toLowerCase();
    };
    var groups = {};
    var order = [];
    var checkedCnt = 0;
    items.forEach(function (it) {
      // 2026-12-12u：已下架的正式题目视为已处理，不再计入重复检测。
      // 这样删除（下架）后重新检测，该题即从重复组消失，界面只显示剩余未处理的重复。
      if (!it._isDraft && !enabledOf(it)) return;
      checkedCnt++;
      var n = normalize(it.title);
      if (!n) return;                            // 空标题不参与
      if (!groups[n]) { groups[n] = { title: String(it.title || '').trim(), rows: [] }; order.push(n); }
      groups[n].rows.push(it);
    });
    var dups = order.map(function (n) { return groups[n]; }).filter(function (g) { return g.rows.length >= 2; });

    var root = $('#modalRoot');
    if (!dups.length) {
      root.innerHTML = '<div class="overlay" data-overlay><div class="modal small" role="dialog">' +
        '<div class="modal-head"><h3>🔍 重复标题检测</h3><span class="spacer"></span>' +
        '<button class="close" data-action="close-modal" aria-label="关闭">×</button></div>' +
        '<div class="modal-body"><p class="confirm-text">✅ 未发现重复标题<br>' +
        '<span class="muted" style="font-size:12px">已检测 ' + esc(checkedCnt) + ' 条题目（含草稿，不含已下架），标题均不重复。</span></p></div>' +
        '<div class="modal-foot"><button class="btn primary" data-action="close-modal">知道了</button></div>' +
        '</div></div>';
      return;
    }

    var dupCount = dups.reduce(function (s, g) { return s + g.rows.length; }, 0);
    var rowsHTML = dups.map(function (g, idx) {
      var detail = g.rows.map(function (r) {
        var status = r._isDraft
          ? '<span class="pill orange">草稿</span>'
          : (enabledOf(r) ? '<span class="pill green">已上架</span>' : '<span class="pill gray">已下架</span>');
        var cat = r._isDraft ? '' : storyCatLabelOf(r);
        // 2026-12-12r：每条重复记录可直接「编辑 / 删除」，所有板块通用
        var rid = String(r.id || '');
        return '<tr><td class="mono">' + esc(r.id || '草稿') + '</td>' +
          '<td>' + esc(truncate(g.title, 46)) + '</td>' +
          '<td class="nowrap">' + status + '</td>' +
          '<td class="nowrap">' + (cat ? esc(cat) : '<span class="muted">—</span>') + '</td>' +
          '<td class="nowrap dup-ops">' +
          '<button class="btn sm" data-action="dup-edit" data-key="' + esc(key) + '" data-rid="' + esc(rid) + '" data-draft="' + (r._isDraft ? '1' : '0') + '">编辑</button>' +
          '<button class="btn sm danger" data-action="dup-delete" data-key="' + esc(key) + '" data-rid="' + esc(rid) + '" data-draft="' + (r._isDraft ? '1' : '0') + '">删除</button>' +
          '</td></tr>';
      }).join('');
      return '<div class="dup-group">' +
        '<div class="dup-group-head">#' + (idx + 1) + ' 「' + esc(truncate(g.title, 40)) + '」' +
        '<span class="pill red">' + esc(g.rows.length) + ' 条重复</span></div>' +
        '<table class="data dup-tbl"><thead><tr><th>ID</th><th>标题</th><th>状态</th><th>小类目</th><th>操作</th></tr></thead>' +
        '<tbody>' + detail + '</tbody></table></div>';
    }).join('');

    root.innerHTML = '<div class="overlay" data-overlay><div class="modal recog" role="dialog">' +
      '<div class="modal-head"><h3>🔍 重复标题检测结果</h3><span class="spacer"></span>' +
      '<button class="close" data-action="close-modal" aria-label="关闭">×</button></div>' +
      '<div class="modal-body">' +
      '<p class="qt-foot" style="margin:0 0 10px">检测到 <b>' + esc(dups.length) + '</b> 组重复标题，涉及 <b>' + esc(dupCount) + '</b> 条题目。标题忽略空格与大小写差异后判定重复；已下架题目不计入。每条可直接「编辑」或「删除」，删除后界面会自动刷新剩余重复。</p>' +
      rowsHTML +
      '</div>' +
      '<div class="modal-foot"><button class="btn primary" data-action="close-modal">关闭</button></div>' +
      '</div></div>';
  }

  // ===== 重复检测弹窗：单条「编辑 / 删除」（2026-12-12r，所有板块通用） =====
  // 从当前板块列表中按 id 定位原始条目（草稿 id 与正式 id 均可）
  function findDupRow(key, rid, isDraft) {
    return (state.lists[key] || []).filter(function (it) {
      return String(it.id) === String(rid) && (!!it._isDraft === !!isDraft);
    })[0];
  }
  // 编辑：关掉检测结果弹窗，草稿回填页内表单；正式条目打开对应的编辑弹窗
  function dupEditRow(key, rid, isDraft) {
    var row = findDupRow(key, rid, isDraft);
    if (!row) { showToast('记录不存在，请刷新', true); return; }
    closeModal();
    if (isDraft) {
      var d = row.draft_data || row;
      var tInput = $('#qtTitle'); if (tInput) tInput.value = d.title || '';
      if (isStoryView()) {
        var bInput = $('#qtBody'); if (bInput) bInput.value = d.body || '';
        var catSel = $('#qtCategory'); if (catSel && d.category_id) catSel.value = String(d.category_id);
      }
      if (isTopicView()) {
        var hLines = String(d.hint || '').split(/\r?\n/);
        document.querySelectorAll('.qt-hint-line').forEach(function (inp, i) { inp.value = (hLines[i] || '').trim(); });
      }
      var qInputs = document.querySelectorAll('.st-question');
      (d.questions || []).forEach(function (q, i) { if (qInputs[i]) qInputs[i].value = q || ''; });
      var oInput = $('#qtOpener'); if (oInput) oInput.value = d.opener || '';
      var rInput = $('#qtRef'); if (rInput) rInput.value = d.ref_answer || '';
      var nameEls = document.querySelectorAll('.qt-tag-name');
      var colorEls = document.querySelectorAll('.qt-tag-color');
      (d.tags || []).forEach(function (tag, i) {
        if (nameEls[i]) nameEls[i].value = tag.name || '';
        if (colorEls[i]) {
          colorEls[i].value = tag.color || colorEls[i].value;
          var dot = colorEls[i].parentNode.querySelector('.qt-tag-dot');
          if (dot) dot.style.background = colorEls[i].value;
        }
      });
      showToast('已填入上方表单，可修改后再保存或上架');
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }
    if (key === 'daily_pool') openPoolEditForm(row);
    else if (key === 'stories' || isSceneBoardKey(key)) openStoryEditForm(row);
    else if (key === 'topics') openTopicEditForm(row);
    else openResourceForm(key, row);
  }
  // 删除：草稿物理移除本地草稿；正式条目走统一下架/移出池；完成后自动重新检测
  async function dupDeleteRow(key, rid, isDraft) {
    var row = findDupRow(key, rid, isDraft);
    if (!row) { showToast('记录不存在，请刷新', true); return; }
    var label = row.title || row.name || ('#' + rid);
    var isPool = key === 'daily_pool';
    var ok = await confirmDialog({
      title: isDraft ? '删除草稿' : (isPool ? '确认移出题池' : '确认下架'),
      message: isDraft
        ? '确定删除草稿《' + label + '》吗？删除后不可恢复。'
        : (isPool
          ? '确定把《' + label + '》移出今日推荐题池吗？移出后立即生效，池条目会物理删除。'
          : '确定下架《' + label + '》吗？记录保留、enabled 置 0，学员端不再展示，可随时重新启用。'),
      confirmText: isDraft ? '确认删除' : (isPool ? '确认移出' : '确认下架')
    });
    if (!ok) { showDuplicateModal(); return; } // 取消：把检测结果弹窗恢复回来
    try {
      if (isDraft) {
        var drafts = loadQuickDrafts(key).filter(function (x) { return String(x.id) !== String(rid); });
        saveQuickDrafts(key, drafts);
        var single = loadSingleQuickDraft(key);
        if (single && String(single.id) === String(rid)) clearSingleQuickDraft(key);
        showToast('草稿已删除：' + label);
      } else {
        var cfg = resourceCfg(key);
        await api(cfg.api + '/' + encodeURIComponent(rid), { method: 'DELETE' });
        showToast((isPool ? '已移出：' : '已下架：') + label);
      }
      // 2026-12-12u：等列表真正刷新完成后再重新检测，界面只显示剩余重复
      await reloadView();
      showDuplicateModal();
    } catch (err) {
      showToast('操作失败：' + (err.message || '未知错误'), true);
      setTimeout(function () { showDuplicateModal(); }, 200);
    }
  }

  function confirmDialog(options) {
    return new Promise(function (resolve) {
      var root = $('#modalRoot');
      root.innerHTML = '<div class="overlay" data-overlay>' +
        '<div class="modal small" role="dialog" aria-modal="true">' +
        '<div class="modal-head"><h3>' + esc(options.title || '确认操作') + '</h3><span class="spacer"></span>' +
        '<button class="close" type="button" data-confirm="no" aria-label="关闭">×</button></div>' +
        '<div class="modal-body"><p class="confirm-text">' + esc(options.message) + '</p></div>' +
        '<div class="modal-foot">' +
        '<button class="btn ghost" type="button" data-confirm="no">取消</button>' +
        '<button class="btn danger" type="button" data-confirm="yes">' + esc(options.confirmText || '确认') + '</button>' +
        '</div></div></div>';

      function finish(value) {
        document.removeEventListener('keydown', onKey);
        root.innerHTML = '';
        resolve(value);
      }
      function onKey(ev) {
        if (ev.key === 'Escape') finish(false);
      }
      document.addEventListener('keydown', onKey);
      Array.prototype.forEach.call(root.querySelectorAll('[data-confirm]'), function (btn) {
        btn.addEventListener('click', function () {
          finish(btn.getAttribute('data-confirm') === 'yes');
        });
      });
      var overlay = root.querySelector('[data-overlay]');
      if (overlay) {
        overlay.addEventListener('click', function (ev) {
          if (ev.target === overlay) finish(false);
        });
      }
    });
  }

  async function toggleEnabled(input) {
    var key = input.getAttribute('data-key');
    var id = input.getAttribute('data-id');
    var cfg = resourceCfg(key);
    if (!cfg) return;
    var next = input.checked ? 1 : 0;
    // PRD §9：需要预览前台实际呈现再上架——上架动作加一道确认
    if (next === 1) {
      var okUp = await confirmDialog({
        title: '确认上架',
        message: '上架前请确认已预览题目内容与小类目归属。确认上架后学员端立即可见。',
        confirmText: '确认上架'
      });
      if (!okUp) { input.checked = false; return; }
    }
    input.disabled = true;
    try {
      await api(cfg.api + '/' + encodeURIComponent(id), { method: 'PUT', body: { enabled: next } });
      var label = input.parentNode.querySelector('.sw-label');
      if (label) label.textContent = next ? '启用' : '已下架';
      showToast(next ? '已启用' : '已下架（软删除）');
      var item = (state.lists[key] || []).filter(function (it) { return String(it.id) === String(id); })[0];
      if (item) item.enabled = next;
    } catch (err) {
      input.checked = !input.checked;
      showToast(err.message || '操作失败', true);
    } finally {
      input.disabled = false;
    }
  }

  async function deleteItem(key, id) {
    var cfg = resourceCfg(key);
    if (!cfg) return;
    var item = (state.lists[key] || []).filter(function (it) { return String(it.id) === String(id); })[0] || {};
    var label = item.title || item.name || ('#' + id);
    // 文案按资源分流（审查 S2）：推荐题池是物理删除（配置不是内容），别再说「软删除可恢复」
    var isPool = key === 'daily_pool';
    var ok = await confirmDialog({
      title: isPool ? '确认移出题池' : '确认下架',
      message: isPool
        ? '确定把《' + label + '》移出今日推荐题池吗？移出后立即生效（首页今日推荐/换一题不再抽到它），池条目会物理删除。'
        : '确定要下架《' + label + '》吗？这是软删除：记录保留，enabled 置 0，学员端不再展示，可随时在编辑里重新启用。',
      confirmText: isPool ? '确认移出' : '确认下架'
    });
    if (!ok) return;
    try {
      await api(cfg.api + '/' + encodeURIComponent(id), { method: 'DELETE' });
      showToast((isPool ? '已移出：' : '已下架：') + label);
      reloadView();
    } catch (err) {
      showToast(err.message || (isPool ? '移出失败' : '下架失败'), true);
    }
  }

  // 批5 PRD §9：复制题目（副本下架态，改几个字即成新题，方便批量建题）
  var _copying = false;
  async function copyItem(key, id) {
    var cfg = resourceCfg(key);
    if (!cfg) return;
    if (_copying) return; // 审查 B9：飞行中挡重复请求，防双击出两个副本
    _copying = true;
    try {
      var res = await api(cfg.api + '/' + encodeURIComponent(id) + '/copy', { method: 'POST' });
      showToast('已复制为新副本（下架态）#' + (res && res.id ? res.id : ''));
      reloadView();
    } catch (err) {
      showToast(err.message || '复制失败', true);
    } finally {
      _copying = false;
    }
  }

  // 批5 PRD §9：草稿预览弹窗（查看草稿内容 → 发布 / 丢弃）
  function openDraftModal(key, id) {
    var cfg = resourceCfg(key);
    var item = (state.lists[key] || []).filter(function (it) { return String(it.id) === String(id); })[0];
    if (!cfg || !item) return;
    var root = $('#modalRoot');
    var draftText = '';
    try { draftText = prettyJSON(JSON.parse(item.draft_json)); } catch (e) { draftText = item.draft_json; }
    root.innerHTML = '<div class="overlay" data-overlay>' +
      '<div class="modal" role="dialog" aria-modal="true">' +
      '<div class="modal-head"><h3>草稿预览 · #' + esc(id) + ' ' + esc(item.title || item.name || '') + '</h3><span class="spacer"></span>' +
      '<button class="close" type="button" data-action="close-modal" aria-label="关闭">×</button></div>' +
      '<div class="modal-body"><p class="muted" style="margin:0 0 8px">以下是待发布草稿，学员端当前仍看旧版。确认无误后点「发布草稿」生效；不想要就「丢弃」。</p>' +
      '<pre class="textarea mono" style="max-height:50vh;overflow:auto;white-space:pre-wrap">' + esc(draftText) + '</pre></div>' +
      '<div class="modal-foot">' +
      '<button class="btn ghost" type="button" data-action="close-modal">关闭</button>' +
      '<button class="btn danger" type="button" data-action="draft-discard" data-key="' + esc(key) + '" data-id="' + esc(id) + '">丢弃草稿</button>' +
      '<button class="btn primary" type="button" data-action="draft-publish" data-key="' + esc(key) + '" data-id="' + esc(id) + '">发布草稿</button>' +
      '</div></div></div>';
  }

  var _draftActing = false;
  async function draftAction(key, id, actionField) {
    var cfg = resourceCfg(key);
    if (!cfg) return;
    if (_draftActing) return; // 审查 B9：防双击重复发布/丢弃
    _draftActing = true;
    if (actionField === 'discard_draft') {
      var item = (state.lists[key] || []).filter(function (it) { return String(it.id) === String(id); })[0] || {};
      var ok = await confirmDialog({
        title: '确认丢弃',
        message: '丢弃《' + (item.title || item.name || '#' + id) + '》的待发布草稿？丢弃后正式内容不变，草稿不可恢复。',
        confirmText: '确认丢弃'
      });
      if (!ok) return;
    }
    try {
      var body = {};
      body[actionField] = 1;
      var res = await api(cfg.api + '/' + encodeURIComponent(id), { method: 'PUT', body: body });
      if (res && res.published) {
        showToast('草稿已发布，新版对学员端生效');
      } else {
        showToast('草稿已丢弃，正式内容不变');
      }
      closeModal();
      reloadView();
    } catch (err) {
      showToast(err.message || '操作失败', true);
    } finally {
      _draftActing = false;
    }
  }

  function findItem(key, id) {
    return (state.lists[key] || []).filter(function (it) { return String(it.id) === String(id); })[0];
  }

  /* ============================================================
   * 7. 兑换码
   * ============================================================ */

  async function viewCodes() {
    var data = await api('/admin/api/codes?limit=200');
    var codes = data && Array.isArray(data.codes) ? data.codes : [];
    state.codes = codes;

    var html = '<div class="fade-in">' +
      '<div class="page-head"><div><h1>兑换码</h1>' +
      '<p>批量生成会员兑换码。学员在小程序「我的 → 兑换会员」使用，member_until 按自然日累加。</p></div>' +
      '<span class="spacer"></span><button class="btn" data-action="reload-view">刷新</button></div>';

    if (state.generated && state.generated.codes && state.generated.codes.length) {
      html += '<div class="card" style="margin-bottom:14px"><div class="card-head">' +
        '<h3>本次生成 ' + esc(state.generated.codes.length) + ' 个</h3><span class="spacer"></span>' +
        '<button class="btn sm" data-action="copy-codes">复制全部</button>' +
        '<button class="btn sm ghost" data-action="clear-generated">收起</button></div>' +
        '<div class="card-body"><div class="code-grid" id="generatedCodes">' +
        state.generated.codes.map(function (c) { return '<span class="code-chip">' + esc(c) + '</span>'; }).join('') +
        '</div><p class="batch-line">批次号：<b>' + esc(state.generated.batch_id || '—') + '</b> · 请及时复制保存</p></div></div>';
    }

    html += '<div class="card" style="margin-bottom:14px"><div class="card-head"><h3>生成兑换码</h3></div><div class="card-body">' +
      // 需求 6（2026-12-10）：会员天数改下拉（365/永久/30/90/180/自定义），选「永久」生成 days=0 码，
      // 选「自定义天数」显示输入框；永久码激活后小程序显示「会员有效期永久」。
      '<form id="codeGenForm" class="generate-bar">' +
      '<label class="field"><span>会员时长</span><select class="input" name="duration" id="codeDuration">' +
      '<option value="365" selected>365天</option>' +
      '<option value="0">永久</option>' +
      '<option value="30">30天</option>' +
      '<option value="90">90天</option>' +
      '<option value="180">180天</option>' +
      '<option value="custom">自定义天数</option>' +
      '</select></label>' +
      '<label class="field" id="codeDaysWrap" hidden><span>天数（1–3650）</span><input class="input" type="number" name="days" min="1" max="3650" value="30"></label>' +
      '<label class="field"><span>生成数量</span><input class="input" type="number" name="count" min="1" max="200" value="10" required></label>' +
      '<label class="field wide"><span>批次号（可选）</span><input class="input" type="text" name="batch_id" maxlength="32" placeholder="留空自动生成"></label>' +
      '<button class="btn primary" type="submit">生成</button>' +
      '<span class="muted" style="font-size:11.5px">单次上限 200 个；选「永久」直接生成永久会员兑换码（激活后显示「会员有效期永久」）</span>' +
      '</form></div></div>';

    html += '<div class="card"><div class="card-head"><h3>兑换码列表</h3>' +
      '<span class="spacer"></span>' +
      '<div class="search"><input class="input" id="codeSearch" placeholder="搜索兑换码 / 批次" autocomplete="off"></div></div>';

    if (!codes.length) {
      html += '<div class="empty"><b>还没有兑换码</b>在上方按天数批量生成。</div>';
    } else {
      html += '<div class="table-wrap"><table class="data"><thead><tr>' +
        '<th>兑换码</th><th>天数</th><th>批次</th><th>状态</th><th>使用人</th><th>使用时间</th><th>创建时间</th>' +
        '</tr></thead><tbody>' +
        codes.map(function (c) {
          var statusMap = { unused: ['未使用', 'green'], used: ['已使用', 'orange'], void: ['已作废', 'gray'] };
          var st = statusMap[c.status] || [c.status || '未知', 'gray'];
          return '<tr data-row data-filter="' + esc((c.code + ' ' + (c.batch_id || '')).toLowerCase()) + '">' +
            '<td class="mono" style="user-select:all">' + esc(c.code) + '</td>' +
            '<td class="nowrap">' + esc(c.days) + ' 天</td>' +
            '<td class="mono">' + esc(c.batch_id || '—') + '</td>' +
            '<td><span class="pill ' + st[1] + '">' + esc(st[0]) + '</span></td>' +
            '<td class="nowrap">' + (c.used_by ? esc(c.used_by) : '<span class="muted">—</span>') + '</td>' +
            '<td class="nowrap muted">' + esc(c.used_at ? fmtTime(c.used_at) : '—') + '</td>' +
            '<td class="nowrap muted">' + esc(fmtTime(c.created_at)) + '</td></tr>';
        }).join('') +
        '</tbody></table></div>';
    }
    html += '</div></div>';
    return { html: html };
  }

  async function onGenerateCodes(ev) {
    ev.preventDefault();
    var form = ev.currentTarget;
    // 需求 6：下拉选「永久」→ days=0（服务端写 member_until 哨兵 9999-12-31）；
    // 选「自定义天数」→ 用隐藏输入框的值
    var dur = form.elements.duration ? String(form.elements.duration.value) : '365';
    var days = dur === 'custom' ? parseInt(form.elements.days.value, 10) : parseInt(dur, 10);
    var count = parseInt(form.elements.count.value, 10);
    var batch = (form.elements.batch_id.value || '').trim();
    if (dur !== '0' && (!days || days < 1 || days > 3650)) { showToast('会员天数需在 1–3650 之间（选「永久」则无需填写）', true); return; }
    if (!count || count < 1 || count > 200) { showToast('生成数量需在 1–200 之间', true); return; }
    var btn = form.querySelector('button[type="submit"]');
    btn.disabled = true;
    btn.textContent = '生成中…';
    try {
      var res = await api('/admin/api/codes/generate', {
        method: 'POST',
        body: { days: days, count: count, batch_id: batch || undefined }
      });
      state.generated = res;
      showToast('已生成 ' + ((res && res.count) || 0) + ' 个兑换码');
      reloadView();
    } catch (err) {
      showToast(err.message || '生成失败', true);
    } finally {
      btn.disabled = false;
      btn.textContent = '生成';
    }
  }

  function copyGeneratedCodes() {
    if (!state.generated || !state.generated.codes) return;
    var text = state.generated.codes.join('\n');
    function fallback() {
      var area = document.createElement('textarea');
      area.value = text;
      area.style.position = 'fixed';
      area.style.opacity = '0';
      document.body.appendChild(area);
      area.select();
      try { document.execCommand('copy'); showToast('已复制 ' + state.generated.codes.length + ' 个兑换码'); }
      catch (err) { showToast('复制失败，请手动选择', true); }
      document.body.removeChild(area);
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () {
        showToast('已复制 ' + state.generated.codes.length + ' 个兑换码');
      }).catch(fallback);
    } else {
      fallback();
    }
  }

  /* ============================================================
   * 8. 用户
   * ============================================================ */

  async function viewUsers() {
    var limit = state.users.limit;
    var offset = state.users.offset;
    var q = state.users.q || '';
    var data = await api('/admin/api/users?limit=' + limit + '&offset=' + offset +
      (q ? '&q=' + encodeURIComponent(q) : ''));
    var users = data && Array.isArray(data.users) ? data.users : [];
    var today = new Date();
    var todayStr = today.getFullYear() + '-' + pad2(today.getMonth() + 1) + '-' + pad2(today.getDate());

    var html = '<div class="fade-in">' +
      '<div class="page-head"><div><h1>用户</h1>' +
      '<p>演示账号 is_demo=1 不计入看板统计。会员状态由 member_until 与今日比较实时计算。</p></div>' +
      '<span class="spacer"></span><button class="btn" data-action="reload-view">刷新</button></div>';

    html += '<div class="card"><div class="card-head">' +
      '<h3>本页 ' + esc(users.length) + ' 个用户' + (q ? ' · 搜索「' + esc(q) + '」' : '') + '</h3><span class="spacer"></span>' +
      '<input class="input" id="userQ" type="text" placeholder="昵称 / 设备号 / openid / 用户ID" value="' + esc(q) + '" style="width:220px">' +
      '<button class="btn sm" data-action="users-search">搜索</button>' +
      '<div class="search"><input class="input" id="listSearch" placeholder="本页过滤" autocomplete="off"></div>' +
      '<select class="select" id="userLimit" style="width:110px">' +
      [20, 50, 100, 200].map(function (n) {
        return '<option value="' + n + '"' + (n === limit ? ' selected' : '') + '>' + n + ' 条/页</option>';
      }).join('') + '</select>' +
      '</div>';

    if (!users.length) {
      html += '<div class="empty"><b>暂无用户</b>用户通过小程序 wx-login 或 H5 dev-login 注册后出现在这里。</div>';
    } else {
      html += '<div class="table-wrap"><table class="data"><thead><tr>' +
        '<th>ID</th><th>昵称 / 标识</th><th>类型</th><th>会员</th><th>免费已用</th><th>今日会员已用</th><th>计划起始</th><th>注册时间</th><th style="width:70px">操作</th>' +
        '</tr></thead><tbody>' +
        users.map(function (u) {
          var name = u.nickname || '未设置昵称';
          var ident = u.device_id || u.openid || '—';
          var isMember = !!u.is_member || (u.member_until && u.member_until >= todayStr);
          return '<tr data-row data-filter="' + esc((name + ' ' + ident + ' ' + u.id).toLowerCase()) + '">' +
            '<td class="mono nowrap">' + esc(u.id) + '</td>' +
            '<td><b>' + esc(name) + '</b><div class="cell-sub mono">' + esc(ident) + '</div></td>' +
            '<td class="nowrap">' + (u.is_demo ? '<span class="pill gray">演示</span>' : '<span class="pill green">真实</span>') + '</td>' +
            '<td class="nowrap">' + (isMember
              ? '<span class="pill orange">会员</span><div class="cell-sub">至 ' + esc(u.member_until || '—') + '</div>'
              : '<span class="pill gray">非会员</span>') + '</td>' +
            '<td class="mono">' + esc(u.free_used || 0) + '</td>' +
            '<td class="mono">' + esc(u.member_used_today || 0) + '<div class="cell-sub">' + esc(u.member_day || '—') + '</div></td>' +
            '<td class="nowrap muted">' + esc(u.plan_start_date || '—') + '</td>' +
            '<td class="nowrap muted">' + esc(fmtTime(u.created_at)) + '</td>' +
            '<td class="actions"><button class="btn sm" data-action="toggle-user-detail" data-id="' + esc(u.id) + '">详情</button></td>' +
            '</tr>' +
            '<tr class="round-detail-row" id="user-detail-' + esc(u.id) + '" style="display:none"><td colspan="9">' +
            '<div class="round-detail"><b class="muted" style="font-size:12px">正在加载用户 ' + esc(u.id) + ' 详情…</b></div></td></tr>';
        }).join('') +
        '</tbody></table></div>';
    }

    html += '<div class="card-body" style="display:flex;align-items:center;gap:10px;border-top:1px solid var(--line-soft)">' +
      '<button class="btn sm" data-action="users-prev"' + (offset <= 0 ? ' disabled' : '') + '>← 上一页</button>' +
      '<button class="btn sm" data-action="users-next"' + (users.length < limit ? ' disabled' : '') + '>下一页 →</button>' +
      '<span class="muted" style="font-size:11.5px">offset ' + esc(offset) + ' · limit ' + esc(limit) + '</span>' +
      '</div>';
    html += '</div></div>';
    return { html: html };
  }

  async function fetchUserDetail(id) {
    try {
      var d = await api('/admin/api/users/' + encodeURIComponent(id));
      var el = document.getElementById('user-detail-' + id);
      if (!el || !d) return;
      var td = el.querySelector('td');
      td.innerHTML = userDetailHTML(d);
    } catch (err) {
      showToast(err.message || '加载详情失败', true);
    }
  }

  function userDetailHTML(d) {
    var u = d.user || {};
    var st = d.stats || {};
    var pills = '<span class="pill ' + (u.is_demo ? 'gray' : 'green') + '">' + (u.is_demo ? '演示' : '真实') + '</span>' +
      (u.is_member ? '<span class="pill orange">会员 · 至 ' + esc(u.member_until || '—') + '</span>' : '<span class="pill gray">非会员</span>');
    var uid = esc(u.id);
    var html = '<div class="round-detail">' +
      '<div><h4>账号' + pills + '</h4>' +
      '<div class="kv-inline">' +
      '<span>openid <b class="mono">' + esc(u.openid || '—') + '</b></span>' +
      '<span>设备 <b class="mono">' + esc(u.device_id || '—') + '</b></span>' +
      '<span>注册 <b>' + esc(fmtTime(u.created_at)) + '</b></span>' +
      '<span>累计练习 <b>' + esc(st.rounds_total || 0) + '</b> 轮</span>' +
      '<span>累计打卡 <b>' + esc(st.checkins_total || 0) + '</b> 天</span>' +
      '<span>免费已用 <b>' + esc(u.free_used || 0) + '</b></span>' +
      '<span>今日会员已用 <b>' + esc(u.member_used_today || 0) + '</b>（' + esc(u.member_day || '—') + '）</span>' +
      '<span>赠送余量 <b>' + esc(u.bonus_remaining || 0) + '</b> 次</span>' +
      '</div></div>' +
      // 订阅与次数管理（2026-12-10）：月卡/年卡快捷、自定义天数、自定义次数、撤销会员
      '<div><h4>订阅与次数管理</h4>' +
      '<div class="sub-manage" data-uid="' + uid + '">' +
      '<div class="sub-row">' +
      '<button class="btn sm" data-action="u-add-days" data-uid="' + uid + '" data-days="31">月卡 +31 天</button>' +
      '<button class="btn sm" data-action="u-add-days" data-uid="' + uid + '" data-days="365">年卡 +365 天</button>' +
      '<input class="input" type="number" min="1" max="3650" placeholder="自定义天数" id="u-days-' + uid + '" style="width:120px">' +
      '<button class="btn sm" data-action="u-add-days-custom" data-uid="' + uid + '">追加会员</button>' +
      '</div>' +
      '<div class="sub-row">' +
      '<input class="input" type="number" min="1" max="9999" placeholder="自定义次数" id="u-quota-' + uid + '" style="width:120px">' +
      '<button class="btn sm" data-action="u-grant-quota" data-uid="' + uid + '">赠送次数</button>' +
      '<span class="muted" style="font-size:12px">赠送次数永久不过期，扣完试用后自动抵扣</span>' +
      '</div>' +
      (u.is_member ? '<div class="sub-row"><button class="btn sm danger" data-action="u-revoke-member" data-uid="' + uid + '">撤销会员</button></div>' : '') +
      '</div></div>' +
      '<div><h4>最近练习（' + esc((d.rounds || []).length) + ' / ' + esc(st.rounds_total || 0) + '）</h4>';
    var rounds = d.rounds || [];
    if (!rounds.length) {
      html += '<div class="muted" style="font-size:12px">还没有练习记录</div>';
    } else {
      html += '<div class="table-wrap"><table class="data"><thead><tr><th>轮</th><th>模块</th><th>话题</th><th>状态</th><th>时长</th><th>时间</th></tr></thead><tbody>' +
        rounds.map(function (r) {
          var stt = STATUS_MAP[r.status] || [r.status || '?', 'gray'];
          return '<tr><td class="mono">#' + esc(r.round_no) + '</td><td>' + esc(MODULE_LABEL[r.module] || r.module || '—') + '</td>' +
            '<td>' + esc(truncate(r.topic_title || '', 24) || '—') + '</td>' +
            '<td class="nowrap"><span class="pill ' + stt[1] + '">' + esc(stt[0]) + '</span></td>' +
            '<td class="mono nowrap">' + esc(r.duration_sec || 0) + 's</td>' +
            '<td class="nowrap muted">' + esc(fmtTime(r.created_at)) + '</td></tr>';
        }).join('') + '</tbody></table></div>';
    }
    html += '</div><div><h4>额度流水（最近 ' + esc((d.ledger || []).length) + ' 条）</h4>';
    var ledger = d.ledger || [];
    if (!ledger.length) {
      html += '<div class="muted" style="font-size:12px">还没有账本记录</div>';
    } else {
      html += '<div class="table-wrap"><table class="data"><thead><tr><th>动作</th><th>桶</th><th>变动</th><th>免费余</th><th>会员余</th><th>时间</th></tr></thead><tbody>' +
        ledger.map(function (l) {
          var reasonColor = l.reason === 'refund' ? 'green' : (l.reason === 'charge' ? 'gray' : 'orange');
          return '<tr><td><span class="pill ' + reasonColor + '">' + esc(l.reason) + '</span></td>' +
            '<td>' + esc(l.bucket) + '</td><td class="mono">' + (l.delta > 0 ? '+' + l.delta : esc(l.delta)) + '</td>' +
            '<td class="mono">' + esc(l.free_left) + '</td><td class="mono">' + esc(l.member_left_today) + '</td>' +
            '<td class="nowrap muted">' + esc(fmtTime(l.created_at)) + '</td></tr>';
        }).join('') + '</tbody></table></div>';
    }
    html += '</div></div>';
    return html;
  }

  /* ============================================================
   * 9. 练习记录
   * ============================================================ */

  var STATUS_MAP = {
    recording: ['录音中', 'gray'],
    recorded: ['待点评', 'blue'],
    reviewing: ['点评中', 'orange'],
    reviewed: ['已完成', 'green'],
    failed: ['失败', 'red'],
    void: ['已作废', 'gray']
  };

  var MODULE_LABEL = { topic: '随机话题', story: '复述总结', structure: '结构表达', scene: '场景模拟' };

  async function viewRounds() {
    var limit = state.rounds.limit;
    var userId = state.rounds.userId;
    var qs = '?limit=' + limit;
    if (userId) qs += '&user_id=' + encodeURIComponent(userId);
    var data = await api('/admin/api/rounds' + qs);
    var rounds = data && Array.isArray(data.rounds) ? data.rounds : [];

    var html = '<div class="fade-in">' +
      '<div class="page-head"><div><h1>练习记录</h1>' +
      '<p>转写文本可在行内展开；报告 / 内容快照以折叠 JSON 展示。审核用户内容一律转义后再渲染。</p></div>' +
      '<span class="spacer"></span><button class="btn" data-action="reload-view">刷新</button></div>';

    html += '<div class="card"><div class="card-head">' +
      '<h3>共 ' + esc(rounds.length) + ' 条</h3><span class="spacer"></span>' +
      '<div class="search"><input class="input" id="listSearch" placeholder="搜索话题 / 转写 / 状态" autocomplete="off"></div>' +
      '<input class="input" id="roundUserFilter" type="number" min="1" placeholder="用户 ID" value="' + esc(userId) + '" style="width:110px">' +
      '<button class="btn sm" data-action="rounds-filter">筛选</button>' +
      '<select class="select" id="roundLimit" style="width:104px">' +
      [20, 50, 100, 200].map(function (n) {
        return '<option value="' + n + '"' + (n === limit ? ' selected' : '') + '>' + n + ' 条/页</option>';
      }).join('') + '</select>' +
      '</div>';

    if (!rounds.length) {
      html += '<div class="empty"><b>暂无练习记录</b>学员在小程序或 H5 演示站录一轮后出现在这里。</div>';
    } else {
      html += '<div class="table-wrap"><table class="data"><thead><tr>' +
        '<th>ID</th><th>用户</th><th>模块 / 话题</th><th>状态</th><th>时长</th><th>轮次</th><th>转写（截断）</th><th>创建时间</th><th>操作</th>' +
        '</tr></thead><tbody>' +
        rounds.map(function (r) {
          var st = STATUS_MAP[r.status] || [r.status || '未知', 'gray'];
          var module = MODULE_LABEL[r.module] || r.module || '—';
          var transcript = r.transcript || '';
          var filter = [r.id, r.user_id, r.topic_title, transcript, r.status, r.module].filter(Boolean).join(' ');
          return '<tr data-row data-filter="' + esc(filter.toLowerCase()) + '">' +
            '<td class="mono nowrap">' + esc(r.id) + '</td>' +
            '<td class="mono nowrap">' + esc(r.user_id) + '</td>' +
            '<td><b>' + esc(r.topic_title || '（无标题）') + '</b><div class="cell-sub">' + esc(module) + ' · ref ' + esc(r.ref_id) + '</div></td>' +
            '<td class="nowrap"><span class="pill ' + st[1] + '">' + esc(st[0]) + '</span>' +
            (r.invalid ? '<div class="cell-sub" style="color:var(--danger)">校验未过</div>' : '') + '</td>' +
            '<td class="nowrap mono">' + esc(r.duration_sec || 0) + 's</td>' +
            '<td class="nowrap mono">#' + esc(r.round_no) + '</td>' +
            '<td><span class="muted">' + esc(truncate(transcript, 46) || '（空）') + '</span></td>' +
            '<td class="nowrap muted">' + esc(fmtTime(r.created_at)) + '</td>' +
            '<td class="actions"><button class="btn sm" data-action="toggle-round" data-id="' + esc(r.id) + '">展开</button></td>' +
            '</tr>' +
            '<tr class="round-detail-row" id="round-detail-' + esc(r.id) + '" style="display:none"><td colspan="9">' +
            roundDetailHTML(r) + '</td></tr>';
        }).join('') +
        '</tbody></table></div>';
    }
    html += '</div></div>';
    return { html: html };
  }

  function roundDetailHTML(r) {
    var transcript = r.transcript || '（无转写文本）';
    var reportLike = r.report ? r.report : r.topic_snapshot;
    var reportLabel = r.report ? '报告 JSON' : '报告 / 内容快照 JSON';
    return '<div class="round-detail">' +
      '<div><h4>转写全文（' + esc((r.transcript || '').length) + ' 字）</h4>' +
      '<div class="round-transcript">' + esc(transcript) + '</div>' +
      '<div class="kv-inline">' +
      '<span>尝试次数 <b>' + esc(r.attempt_count || 0) + '</b></span>' +
      '<span>音频段数 <b>' + esc(r.audio_segments || 0) + '</b></span>' +
      '<span>时长 <b>' + esc(r.duration_sec || 0) + 's</b></span>' +
      (r.error_code ? '<span style="color:var(--danger)">错误码 <b>' + esc(r.error_code) + '</b></span>' : '') +
      (r.refunded ? '<span>额度 <b>已归还</b></span>' : '') +
      (r.retryable ? '<span>可重试 <b>是</b></span>' : '') +
      '<span>更新于 <b>' + esc(fmtTime(r.updated_at)) + '</b></span>' +
      '</div></div>' +
      '<div><h4>原始数据</h4>' +
      '<details class="json-box"><summary>' + esc(reportLabel) + '</summary>' +
      '<pre class="json">' + esc(prettyJSON(reportLike) || '（空）') + '</pre></details>' +
      '</div></div>';
  }

  /* ============================================================
   * 9.5 AI 点评抽检台（P0-2）：巡检 AI 点评质量，标注合格/离谱
   * ============================================================ */

  var DIM_LABEL = {
    logic: '观点逻辑', content: '内容有效', language: '语言精准',
    reaction: '即时反应', fluency: '流畅节奏'
  };

  var FLAG_PILL = { ok: ['合格', 'green'], bad: ['离谱', 'red'], '': ['未标注', 'gray'] };

  async function viewAudit() {
    var flag = state.audit.flag || 'none';
    var data = await api('/admin/api/audit/rounds?limit=30&flag=' + encodeURIComponent(flag));
    var rounds = data && Array.isArray(data.rounds) ? data.rounds : [];

    var html = '<div class="fade-in">' +
      '<div class="page-head"><div><h1>AI 点评抽检台</h1>' +
      '<p>抽查 AI 点评质量：核对五维评分与转写原文是否对得上。标注仅用于运营巡检，不影响学员端。</p></div>' +
      '<span class="spacer"></span><button class="btn" data-action="reload-view">刷新</button></div>';

    html += '<div class="card"><div class="card-head">' +
      '<h3>已点评轮次（最近 30 条）</h3><span class="spacer"></span>' +
      '<select class="select" id="auditFlag" style="width:130px">' +
      [['none', '未标注优先'], ['all', '全部'], ['ok', '已标合格'], ['bad', '已标离谱']].map(function (o) {
        return '<option value="' + o[0] + '"' + (flag === o[0] ? ' selected' : '') + '>' + o[1] + '</option>';
      }).join('') + '</select>' +
      '</div>';

    if (!rounds.length) {
      html += '<div class="empty"><b>暂无待检轮次</b>学员完成一轮 AI 点评后出现在这里（当前筛选：' + esc(flag) + '）。</div>';
    } else {
      html += '<div class="table-wrap"><table class="data"><thead><tr>' +
        '<th>ID</th><th>用户</th><th>模块 / 话题</th><th>总分</th><th>五维</th><th>标注</th><th>时间</th><th>操作</th>' +
        '</tr></thead><tbody>' +
        rounds.map(function (r) {
          var rep = r.report || {};
          var dims = rep.dims || [];
          var dimStr = (Array.isArray(dims) ? dims : []).map(function (d) {
            return (DIM_LABEL[d.key] || d.key) + ' ' + (d.score === undefined || d.score === null ? '—' : d.score);
          }).join(' / ');
          var fp = FLAG_PILL[r.admin_flag || ''] || FLAG_PILL[''];
          var module = MODULE_LABEL[r.module] || r.module || '—';
          return '<tr data-row data-filter="' + esc([r.id, r.user_id, r.topic_title, module].join(' ').toLowerCase()) + '">' +
            '<td class="mono nowrap">' + esc(r.id) + '</td>' +
            '<td class="mono nowrap">' + esc(r.user_id) + '</td>' +
            '<td><b>' + esc(r.topic_title || '（无标题）') + '</b><div class="cell-sub">' + esc(module) + '</div></td>' +
            '<td class="mono nowrap"><b>' + esc(rep.total || 0) + '</b>' + (rep.badge ? '<div class="cell-sub">' + esc(rep.badge) + '</div>' : '') + '</td>' +
            '<td style="font-size:11.5px;color:var(--text-sub)">' + esc(dimStr || '—') + '</td>' +
            '<td class="nowrap"><span class="pill ' + fp[1] + '">' + fp[0] + '</span></td>' +
            '<td class="nowrap muted">' + esc(fmtTime(r.created_at)) + '</td>' +
            '<td class="actions"><button class="btn sm" data-action="toggle-round" data-id="' + esc(r.id) + '">展开</button></td>' +
            '</tr>' +
            '<tr class="round-detail-row" id="round-detail-' + esc(r.id) + '" style="display:none"><td colspan="8">' +
            auditDetailHTML(r) + '</td></tr>';
        }).join('') +
        '</tbody></table></div>';
    }
    html += '</div></div>';
    return { html: html };
  }

  function auditDetailHTML(r) {
    var rep = r.report || {};
    var dims = Array.isArray(rep.dims) ? rep.dims : [];
    var flag = r.admin_flag || '';
    var html = '<div class="round-detail">' +
      '<div><h4>转写全文（' + esc((r.transcript || '').length) + ' 字）</h4>' +
      '<div class="round-transcript">' + esc(r.transcript || '（无转写文本）') + '</div>' +
      '<div class="kv-inline">' +
      '<span>时长 <b>' + esc(r.duration_sec || 0) + 's</b></span>' +
      '<span>模型 <b>' + esc(rep.model || '—') + '</b></span>' +
      '<span>延迟 <b>' + esc(rep.latency_ms || 0) + 'ms</b></span>' +
      '</div></div>' +
      '<div><h4>AI 点评</h4>' +
      '<div class="table-wrap" style="margin-bottom:10px"><table class="data"><thead><tr><th>维度</th><th>评分</th></tr></thead><tbody>' +
      (dims.length ? dims.map(function (d) {
        return '<tr><td>' + esc(DIM_LABEL[d.key] || d.key) + '</td><td class="mono"><b>' + esc(d.score === undefined ? '—' : d.score) + '</b><span class="muted">分</span></td></tr>';
      }).join('') : '<tr><td colspan="2" class="muted">无五维数据</td></tr>') +
      '</tbody></table></div>' +
      (rep.praise ? '<p style="margin:6px 0"><b>好评：</b>' + esc(rep.praise) + '</p>' : '') +
      (rep.improvement ? '<p style="margin:6px 0"><b>改进：</b>' + esc(rep.improvement) + '</p>' : '') +
      (rep.quote ? '<p style="margin:6px 0"><b>原文引用：</b>' + esc(rep.quote) + '</p>' : '') +
      (rep.next_tip ? '<p style="margin:6px 0"><b>下一步：</b>' + esc(rep.next_tip) + '</p>' : '') +
      '<div class="toolbar" style="margin-top:10px">' +
      '<button class="btn sm' + (flag === 'ok' ? ' primary' : '') + '" data-action="audit-flag" data-id="' + esc(r.id) + '" data-flag="ok">✓ 合格</button>' +
      '<button class="btn sm danger' + (flag === 'bad' ? ' primary' : '') + '" data-action="audit-flag" data-id="' + esc(r.id) + '" data-flag="bad">! 离谱</button>' +
      '<button class="btn sm' + (flag === '' ? ' primary' : '') + '" data-action="audit-flag" data-id="' + esc(r.id) + '" data-flag="">清除</button>' +
      '</div>' +
      '<details class="json-box" style="margin-top:10px"><summary>报告 JSON</summary>' +
      '<pre class="json">' + esc(prettyJSON(rep) || '（空）') + '</pre></details>' +
      '</div></div>';
    return html;
  }

  /* ============================================================
   * 9.6 每日精选排期（P0-4）：今日推荐 = 第 9 独立模块
   * ============================================================ */

  var PICK_MODULE_LABEL = { topic: '话题', scene: '场景', story: '故事' };

  async function viewPicks() {
    var data = await api('/admin/api/daily-picks');
    var items = data && Array.isArray(data.items) ? data.items : [];

    var html = '<div class="fade-in">' +
      '<div class="page-head"><div><h1>每日精选排期</h1>' +
      '<p>首页「今日推荐」每天一条：可指定话题 / 场景 / 故事，支持提前排期；当天未配置时回落随机话题。保存会覆盖同日已有排期。</p></div>' +
      '<span class="spacer"></span>' +
      '<button class="btn" data-action="reload-view">刷新</button>' +
      '<button class="btn primary" data-action="pick-new">＋ 新建排期</button></div>';

    html += '<div class="card"><div class="card-head"><h3>共 ' + esc(items.length) + ' 条排期</h3></div>';
    if (!items.length) {
      html += '<div class="empty"><b>还没有排期</b>点右上角「新建排期」，把某条话题 / 场景 / 故事指到某一天。</div>';
    } else {
      var todayStr = (function () { var t = new Date(); return t.getFullYear() + '-' + pad2(t.getMonth() + 1) + '-' + pad2(t.getDate()); })();
      html += '<div class="table-wrap"><table class="data"><thead><tr>' +
        '<th>ID</th><th>日期</th><th>模块</th><th>内容</th><th>备注</th><th>更新时间</th><th>操作</th>' +
        '</tr></thead><tbody>' +
        items.map(function (it) {
          var isToday = it.pick_date === todayStr;
          var isFuture = it.pick_date > todayStr;
          var tag = isToday ? '<span class="pill orange">今天</span>' : (isFuture ? '<span class="pill blue">待生效</span>' : '');
          return '<tr data-row data-filter="' + esc([it.pick_date, it.module, it.title, it.note].join(' ').toLowerCase()) + '">' +
            '<td class="mono nowrap">' + esc(it.id) + '</td>' +
            '<td class="nowrap mono"><b>' + esc(it.pick_date) + '</b> ' + tag + '</td>' +
            '<td class="nowrap">' + esc(PICK_MODULE_LABEL[it.module] || it.module) + '</td>' +
            '<td>' + esc(truncate(it.title || ('#' + it.ref_id), 40) || '—') + '<div class="cell-sub mono">ref ' + esc(it.ref_id) + '</div></td>' +
            '<td>' + esc(it.note || '—') + '</td>' +
            '<td class="nowrap muted">' + esc(fmtTime(it.updated_at)) + '</td>' +
            '<td class="actions"><div class="cell-actions">' +
            '<button class="btn sm" data-action="pick-edit" data-id="' + esc(it.id) + '">改</button>' +
            '<button class="btn sm danger" data-action="pick-delete" data-id="' + esc(it.id) + '">删</button>' +
            '</div></td></tr>';
        }).join('') +
        '</tbody></table></div>';
    }
    html += '</div></div>';
    return { html: html };
  }

  // pickOptions: 按模块拉启用中的内容列表给下拉选择
  async function pickOptions(module) {
    var apiPath = { topic: '/admin/api/topics?limit=500', scene: '/admin/api/scenes?limit=500', story: '/admin/api/stories?limit=500' }[module];
    var data = await api(apiPath);
    var list = data && Array.isArray(data.items) ? data.items : [];
    return list.filter(function (it) { return Number(it.enabled) !== 0; });
  }

  async function openPickForm(item) {
    var isEdit = !!item;
    var root = $('#modalRoot');
    root.innerHTML = '<div class="overlay" data-overlay>' +
      '<div class="modal" role="dialog" aria-modal="true">' +
      '<div class="modal-head"><h3>' + (isEdit ? '编辑' : '新建') + '每日精选</h3><span class="spacer"></span>' +
      '<button class="close" type="button" data-action="close-modal" aria-label="关闭">×</button></div>' +
      '<form id="pickForm">' +
      '<div class="modal-body"><div class="form-error" id="formError" hidden></div>' +
      '<div class="form-grid">' +
      '<label class="field" for="pick_date"><span>生效日期 <span style="color:var(--danger)">*</span></span>' +
      '<input class="input" type="date" id="pick_date" value="' + esc(isEdit ? item.pick_date : '') + '">' +
      '<div class="hint">当天首页「今日推荐」显示这条内容；同日已有排期会被覆盖。</div></label>' +
      '<label class="field" for="pick_module"><span>内容模块 <span style="color:var(--danger)">*</span></span>' +
      '<select class="select" id="pick_module">' +
      [['topic', '话题（自由论述）'], ['scene', '场景（情景对话）'], ['story', '故事（复述总结）']].map(function (o) {
        return '<option value="' + o[0] + '"' + (isEdit && item.module === o[0] ? ' selected' : '') + '>' + o[1] + '</option>';
      }).join('') + '</select></label>' +
      '<label class="field full" for="pick_ref"><span>指定内容 <span style="color:var(--danger)">*</span></span>' +
      '<select class="select" id="pick_ref" style="width:100%"><option value="">加载中…</option></select>' +
      '<div class="hint">只列启用中的内容；切换模块会重新加载列表。</div></label>' +
      '<label class="field full" for="pick_note"><span>运营备注（不下发学员端）</span>' +
      '<input class="input" id="pick_note" value="' + esc(isEdit ? (item.note || '') : '') + '" placeholder="例：配合运营活动的选题"></label>' +
      '</div></div>' +
      '<div class="modal-foot">' +
      '<button class="btn ghost" type="button" data-action="close-modal">取消</button>' +
      '<button class="btn primary" type="submit">' + (isEdit ? '保存修改' : '创建排期') + '</button>' +
      '</div></form></div></div>';

    var form = $('#pickForm');
    var moduleSel = $('#pick_module', form);
    var refSel = $('#pick_ref', form);
    var errBox = $('#formError', form);

    async function loadRefs(module, selected) {
      refSel.innerHTML = '<option value="">加载中…</option>';
      try {
        var list = await pickOptions(module);
        if (!list.length) {
          refSel.innerHTML = '<option value="">（该模块暂无启用内容）</option>';
          return;
        }
        refSel.innerHTML = list.map(function (it) {
          var label = '#' + it.id + ' ' + (it.title || it.name || '');
          return '<option value="' + esc(it.id) + '"' + (String(selected) === String(it.id) ? ' selected' : '') + '>' + esc(truncate(label, 50)) + '</option>';
        }).join('');
      } catch (err) {
        refSel.innerHTML = '<option value="">加载失败：' + esc(err.message || '未知错误') + '</option>';
      }
    }
    moduleSel.addEventListener('change', function () { loadRefs(moduleSel.value); });
    loadRefs(isEdit ? item.module : 'topic', isEdit ? item.ref_id : null);

    form.addEventListener('submit', async function (ev) {
      ev.preventDefault();
      var pickDate = $('#pick_date', form).value;
      var refID = parseInt($('#pick_ref', form).value, 10) || 0;
      function fail(msg) {
        if (errBox) { errBox.hidden = false; errBox.textContent = msg; }
        showToast(msg, true);
      }
      if (!pickDate) return fail('请选择生效日期');
      if (!refID) return fail('请选择指定内容');
      var payload = { pick_date: pickDate, module: moduleSel.value, ref_id: refID, note: $('#pick_note', form).value };
      var submit = form.querySelector('button[type="submit"]');
      submit.disabled = true;
      submit.textContent = '保存中…';
      try {
        if (isEdit) await api('/admin/api/daily-picks/' + encodeURIComponent(item.id), 'PUT', payload);
        else await api('/admin/api/daily-picks', 'POST', payload);
        showToast('已保存：' + pickDate + ' ' + (PICK_MODULE_LABEL[moduleSel.value] || moduleSel.value));
        closeModal();
        reloadView();
      } catch (err) {
        fail(err.message || '保存失败');
        submit.disabled = false;
        submit.textContent = isEdit ? '保存修改' : '创建排期';
      }
    });
  }

  /* ============================================================
   * 10. 视图注册与事件绑定
   * ============================================================ */

  var VIEWS = {
    dashboard: viewDashboard,
    gate: viewGate,
    topics: function () { return viewResource('topics'); },
    stories: function () { return viewResource('stories'); },
    scenes: function () { return viewResource('scenes'); },
    scene_categories: function () { return viewResource('scene_categories'); },
    daily_pool: function () { return viewResource('daily_pool'); },
    categories: function () { return viewResource('categories'); },
    templates: function () { return viewResource('templates'); },
    // 需求 1：六个场景板块（同一 scenes 模块按 category 过滤视图）
    scene_job: function () { return viewResource('scene_job'); },
    scene_work: function () { return viewResource('scene_work'); },
    scene_public: function () { return viewResource('scene_public'); },
    scene_daily: function () { return viewResource('scene_daily'); },
    scene_biz: function () { return viewResource('scene_biz'); },
    scene_conflict: function () { return viewResource('scene_conflict'); },
    // 需求 5：练习报告设置入口
    report_settings: viewReportSettings,
    codes: viewCodes,
    users: viewUsers,
    rounds: viewRounds,
    audit: viewAudit,
    daily_picks: viewPicks
  };

  // 复述总结筛选状态：新开页面 / 切到其他栏目后回来，都回到「全部题目」
  function listFilterState() {
    if (!state.listFilter || typeof state.listFilter !== 'object') {
      state.listFilter = { status: 'all', cat: '' };
    }
    return state.listFilter;
  }

  // 按「状态（全部/已上架/草稿）× 小类目 × 搜索词」过滤列表行，并同步按钮激活态与数量
  function applyListFilter(container) {
    if (!container) return;
    var f = listFilterState();
    var search = container.querySelector('#listSearch');
    var q = search ? String(search.value || '').trim().toLowerCase() : '';
    var rows = container.querySelectorAll('tr[data-row]');
    var shown = 0;
    var catCount = {};
    Array.prototype.forEach.call(rows, function (row) {
      var st = row.getAttribute('data-status') || 'pub';
      var cat = row.getAttribute('data-cat') || '';
      var hay = row.getAttribute('data-filter') || String(row.textContent || '').toLowerCase();
      var statusOK = f.status === 'all' || st === f.status;
      if (statusOK && cat) catCount[cat] = (catCount[cat] || 0) + 1;
      var ok = statusOK && (!f.cat || cat === f.cat) && (!q || hay.indexOf(q) !== -1);
      row.style.display = ok ? '' : 'none';
      if (ok) shown++;
    });
    Array.prototype.forEach.call(container.querySelectorAll('[data-action="list-filter"]'), function (b) {
      var kind = b.getAttribute('data-kind');
      var val = b.getAttribute('data-value');
      var on = kind === 'cat'
        ? (!!f.cat && f.cat === val)
        : (val === 'all' ? (f.status === 'all' && !f.cat) : f.status === val);
      if (on) b.classList.add('on'); else b.classList.remove('on');
    });
    Array.prototype.forEach.call(container.querySelectorAll('[data-cat-count]'), function (b) {
      b.textContent = String(catCount[b.getAttribute('data-cat-count')] || 0);
    });
    var tableWrap = container.querySelector('.table-wrap');
    var empty = container.querySelector('#filterEmpty');
    var filtered = f.status !== 'all' || !!f.cat || !!q;
    if (empty) empty.hidden = !(filtered && shown === 0);
    if (tableWrap) tableWrap.style.display = (filtered && shown === 0) ? 'none' : '';
  }

  function filterRows(container, query) {
    var q = (query || '').trim().toLowerCase();
    if (q) {
      Array.prototype.forEach.call(container.querySelectorAll('.round-detail-row'), function (detail) {
        detail.style.display = 'none';
      });
    }
    var rows = container.querySelectorAll('tr[data-row]');
    Array.prototype.forEach.call(rows, function (row) {
      var hay = row.getAttribute('data-filter') || row.textContent.toLowerCase();
      row.style.display = !q || hay.indexOf(q) !== -1 ? '' : 'none';
    });
  }

  function wireView(key) {
    var content = $('#content');
    if (!content) return;

    var search = $('#listSearch', content);
    if (search) {
      search.addEventListener('input', function () {
        if (key === 'stories' || isSceneBoardKey(key) || key === 'daily_pool' || key === 'topics') applyListFilter(content);
        else filterRows(content, search.value);
      });
    }
    // 今日推荐 / 复述总结：进页面先按「全部」渲染一次（按钮激活态 + 复述总结各小类目数量）
    if (key === 'stories' || isSceneBoardKey(key) || key === 'daily_pool' || key === 'topics') applyListFilter(content);

    if (key === 'report_settings') {
      wireReportSettings();
    }

    if (key === 'codes') {
      var genForm = $('#codeGenForm', content);
      if (genForm) genForm.addEventListener('submit', onGenerateCodes);
      var durSel = $('#codeDuration', content);
      var daysWrap = $('#codeDaysWrap', content);
      if (durSel && daysWrap) {
        durSel.addEventListener('change', function () {
          daysWrap.hidden = durSel.value !== 'custom';
        });
      }
      var codeSearch = $('#codeSearch', content);
      if (codeSearch) {
        codeSearch.addEventListener('input', function () { filterRows(content, codeSearch.value); });
      }
    }

    if (key === 'audit') {
      var auditFlag = $('#auditFlag', content);
      if (auditFlag) {
        auditFlag.addEventListener('change', function () {
          state.audit.flag = auditFlag.value;
          reloadView();
        });
      }
    }

    if (key === 'users') {
      var userQ = $('#userQ', content);
      if (userQ) {
        userQ.addEventListener('keydown', function (ev) {
          if (ev.key === 'Enter') {
            ev.preventDefault();
            state.users.q = userQ.value.trim();
            state.users.offset = 0;
            reloadView();
          }
        });
      }
      var limitSel = $('#userLimit', content);
      if (limitSel) {
        limitSel.addEventListener('change', function () {
          state.users.limit = parseInt(limitSel.value, 10) || 50;
          state.users.offset = 0;
          reloadView();
        });
      }
    }

    if (key === 'rounds') {
      var roundLimit = $('#roundLimit', content);
      if (roundLimit) {
        roundLimit.addEventListener('change', function () {
          state.rounds.limit = parseInt(roundLimit.value, 10) || 50;
          reloadView();
        });
      }
      var userFilter = $('#roundUserFilter', content);
      if (userFilter) {
        userFilter.addEventListener('keydown', function (ev) {
          if (ev.key === 'Enter') {
            ev.preventDefault();
            applyRoundFilter();
          }
        });
      }
    }
  }

  function applyRoundFilter() {
    var input = $('#roundUserFilter');
    var raw = input ? input.value.trim() : '';
    if (raw && !/^\d+$/.test(raw)) {
      showToast('用户 ID 必须是数字', true);
      return;
    }
    state.rounds.userId = raw;
    reloadView();
  }

  // ===== 侧栏拖拽排序：document 级委托，菜单重排后无需重新绑定 =====
  var dragNavKey = '';
  var navDragEndAt = 0;
  function clearNavDropMarks() {
    var side = document.getElementById('sideNav');
    if (!side) return;
    Array.prototype.forEach.call(side.querySelectorAll('.nav-item'), function (el) {
      el.classList.remove('nav-drop-before', 'nav-drop-after');
    });
  }
  document.addEventListener('dragstart', function (ev) {
    var el = ev.target.closest ? ev.target.closest('.nav-item[data-nav]') : null;
    if (!el) return;
    dragNavKey = el.getAttribute('data-nav');
    el.classList.add('nav-dragging');
    if (ev.dataTransfer) {
      ev.dataTransfer.effectAllowed = 'move';
      ev.dataTransfer.setData('text/plain', dragNavKey);
    }
  });
  document.addEventListener('dragover', function (ev) {
    if (!dragNavKey) return;
    var side = document.getElementById('sideNav');
    if (!side || !side.contains(ev.target)) return;
    var over = ev.target.closest ? ev.target.closest('.nav-item[data-nav]') : null;
    clearNavDropMarks();
    if (!over || over.getAttribute('data-nav') === dragNavKey) return;
    ev.preventDefault();
    if (ev.dataTransfer) ev.dataTransfer.dropEffect = 'move';
    var r = over.getBoundingClientRect();
    over.classList.add(ev.clientY < r.top + r.height / 2 ? 'nav-drop-before' : 'nav-drop-after');
  });
  document.addEventListener('drop', function (ev) {
    if (!dragNavKey) return;
    var side = document.getElementById('sideNav');
    var dragged = side ? side.querySelector('.nav-item[data-nav="' + dragNavKey + '"]') : null;
    var over = ev.target.closest ? ev.target.closest('.nav-item[data-nav]') : null;
    if (side && dragged && over && side.contains(over) && over !== dragged) {
      ev.preventDefault();
      var after = over.classList.contains('nav-drop-after');
      side.insertBefore(dragged, after ? over.nextSibling : over);
      var order = Array.prototype.map.call(side.querySelectorAll('.nav-item[data-nav]'), function (el) {
        return el.getAttribute('data-nav');
      });
      var map = {};
      NAV.forEach(function (n) { map[n.key] = n; });
      NAV = order.map(function (k) { return map[k]; });
      saveNavOrder();
      showToast('菜单顺序已调整');
    }
    clearNavDropMarks();
    if (dragged) dragged.classList.remove('nav-dragging');
    dragNavKey = '';
    navDragEndAt = Date.now();
  });
  document.addEventListener('dragend', function (ev) {
    if (ev.target && ev.target.classList) ev.target.classList.remove('nav-dragging');
    clearNavDropMarks();
    dragNavKey = '';
    navDragEndAt = Date.now();
  });

  document.addEventListener('click', function (ev) {
    var navEl = ev.target.closest ? ev.target.closest('[data-nav]') : null;
    if (navEl) {
      if (Date.now() - navDragEndAt < 250) return; // 拖完不当作点击，避免误跳转
      location.hash = '#/' + navEl.getAttribute('data-nav');
      var sideNav = document.getElementById('sideNav');
      if (sideNav) sideNav.classList.remove('open'); // 选页后收起手机抽屉
      return;
    }

    var el = ev.target.closest ? ev.target.closest('[data-action]') : null;
    if (!el) return;
    var action = el.getAttribute('data-action');

    if (action === 'nav-reset') { resetNavOrder(); return; }

    // 手机端导航抽屉（主人需求 2）：窄屏折叠菜单，点按钮开合；选页后自动收起
    if (action === 'toggle-nav') {
      var side = document.getElementById('sideNav');
      if (side) side.classList.toggle('open');
      return;
    }
    if (action === 'reload-view') {
      reloadView();
      return;
    }
    // 一键检测重复标题：所有题库板块通用，只读检测不改数据
    if (action === 'detect-dups') {
      showDuplicateModal();
      return;
    }
    // 重复检测结果里单条编辑 / 删除（所有板块通用）
    if (action === 'dup-edit') {
      dupEditRow(el.getAttribute('data-key'), el.getAttribute('data-rid'), el.getAttribute('data-draft') === '1');
      return;
    }
    if (action === 'dup-delete') {
      dupDeleteRow(el.getAttribute('data-key'), el.getAttribute('data-rid'), el.getAttribute('data-draft') === '1');
      return;
    }
    // 复述总结筛选按钮：全部题目 / 小类目 / 已上架 / 草稿（互斥单选，再点一次取消回全部）
    if (action === 'list-filter') {
      var fKind = el.getAttribute('data-kind');
      var fVal = el.getAttribute('data-value') || 'all';
      var fState = listFilterState();
      if (fKind === 'cat') {
        fState.cat = (fState.cat === fVal ? '' : fVal);
        fState.status = 'all';
      } else {
        fState.cat = '';
        fState.status = fVal;
      }
      applyListFilter($('#content'));
      return;
    }
    if (action === 'logout') {
      confirmDialog({
        title: '退出登录',
        message: '确定退出商家后台吗？本机保存的 token 将被清除。',
        confirmText: '退出登录'
      }).then(function (ok) {
        if (!ok) return;
        saveToken('');
        showToast('已退出登录');
        renderLogin();
      });
      return;
    }
    if (action === 'close-modal') {
      closeModal();
      return;
    }
    if (action === 'close-cat-modal') {
      closeCatModal();
      return;
    }
    if (action === 'new-item') {
      openResourceForm(el.getAttribute('data-key'), null);
      return;
    }
    // ⚡ 自动识别题目：今日推荐=题目+标签；复述总结=标题/正文/引导讲述关键点
    if (action === 'qt-autotag') {
      openAutotagInput('');
      return;
    }
    // 返回修改（2026-12-12s）：从识别预览回到输入界面，回填上次粘贴的原文
    if (action === 'autotag-back') {
      openAutotagInput(lastAutotagText);
      return;
    }
    // 自动识别：解析文本 → 预览
    if (action === 'autotag-run') {
      var txt = ($('#autotagText') || {}).value || '';
      // 2026-12-12v：先做格式严谨校验——跨板块字段标签直接拒绝，避免字段错配/内容丢失。
      var foreign = foreignFieldsOfText(txt);
      if (foreign.length) {
        openAutotagInput(txt, autotagFormatErrorHTML(foreign));
        return;
      }
      var parsed = isStoryView() ? parseRecognizedStories(txt)
        : (isTopicView() ? parseRecognizedTopicsFull(txt) : parseRecognizedTopics(txt));
      if (!parsed.length) { showToast('没识别到有效题目，请检查粘贴内容', true); return; }
      lastAutotagText = txt; // 保存原文，供「返回修改」回填
      recognizeMode = true;  // 标记当前预览来自自动识别
      batchRows = parsed;
      var root = $('#modalRoot');
      root.innerHTML = '<div class="overlay" data-overlay><div class="modal recog" role="dialog">' +
        '<div class="modal-head"><h3>⚡ 自动识别题目 · 预览</h3><span class="spacer"></span>' +
        '<button class="close" data-action="close-modal" aria-label="关闭">×</button></div>' +
        '<div class="modal-body"><div id="recognizePreview" class="batch-preview"></div>' +
        '<p class="qt-foot" style="margin-top:10px">确认后一次性上架到' + (isStoryView() ? storyLibName() : (isTopicView() ? '随机话题库' : '今日推荐池')) + '。</p></div>' +
        '<div class="modal-foot"><button class="btn" data-action="autotag-back">返回修改</button>' +
        '<button class="btn primary" data-action="batch-confirm" id="batchConfirmBtn">确认上架</button></div>' +
        '</div></div>';
      renderNowPreview();
      return;
    }
    // 预览里：点击标签徽章换色（仅今日推荐）
    if (action === 'auto-badge-color') {
      var br = parseInt(el.getAttribute('data-row'), 10);
      var bc = parseInt(el.getAttribute('data-ci'), 10);
      var cols = [];
      try { cols = JSON.parse(batchRows[br].tag_colors || '[]'); } catch (e) {}
      var cur = (cols[bc] && cols[bc].color) || BATCH_COLORS[bc % BATCH_COLORS.length];
      var idx = BATCH_COLORS.indexOf(cur);
      var next = BATCH_COLORS[(idx + 1) % BATCH_COLORS.length];
      cols[bc] = { color: next };
      batchRows[br].tag_colors = JSON.stringify(cols);
      renderNowPreview();
      return;
    }
    // 预览里：移除某道题
    if (action === 'auto-row-del') {
      var dr = parseInt(el.getAttribute('data-row'), 10);
      batchRows.splice(dr, 1);
      renderNowPreview();
      return;
    }
    // 📥 批量上传 Excel
    if (action === 'qt-batch') {
      recognizeMode = false; // Excel 批量上传不走「缺要素拦截」，仅自动识别路径生效
      if (isStoryView()) openStoryBatchModal();
      else if (isTopicView()) openTopicBatchModal();
      else openBatchUploadModal();
      return;
    }
    if (action === 'batch-template') {
      if (isStoryView()) downloadStoryTemplate();
      else if (isTopicView()) downloadTopicTemplate();
      else downloadBatchTemplate();
      return;
    }
    if (action === 'batch-parse') {
      if (isStoryView()) parseStoryBatchFile();
      else if (isTopicView()) parseTopicBatchFile();
      else parseBatchFile();
      return;
    }
    if (action === 'batch-confirm') {
      if (isStoryView()) confirmStoryBatchPublish();
      else if (isTopicView()) confirmTopicBatchPublish();
      else confirmBatchPublish();
      return;
    }
    // 页内嵌「新增题目」表单：草稿 / 预览 / 上架（今日推荐 / 复述总结）
    if (action === 'qt-save' || action === 'qt-publish' || action === 'qt-preview') {
      var viewKey = state.view;
      var draft = collectQuickForm();
      var storyMode = isStoryLikeKey(viewKey);
      var topicMode = viewKey === 'topics';

      if (action === 'qt-save') {
        var reqErrSave = validateQuickForm(viewKey, draft);
        if (reqErrSave) { showToast(reqErrSave, true); return; }
        var drafts = loadQuickDrafts(viewKey);
        var existing = drafts.filter(function (x) { return x.title === draft.title; })[0];
        var payloadDraft = Object.assign({}, draft, { id: existing ? existing.id : quickDraftId('draft'), created_at: new Date().toISOString() });
        if (existing) {
          Object.assign(existing, payloadDraft);
        } else {
          drafts.unshift(payloadDraft);
        }
        saveQuickDrafts(viewKey, drafts);
        saveSingleQuickDraft(viewKey, draft);
        showToast('草稿已保存，已显示在下方列表');
        reloadView();
        return;
      }
      if (action === 'qt-preview') {
        var saved = loadSingleQuickDraft(viewKey);
        if (!saved || !saved.title) { showToast('请先保存草稿', true); return; }
        renderQuickPreview(saved);
        return;
      }
      var reqErrPub = validateQuickForm(viewKey, draft);
      if (reqErrPub) { showToast(reqErrPub, true); return; }
      (async function () {
        try {
          var created;
          if (isSceneJobView()) {
            created = await api('/admin/api/scenes/publish', {
              method: 'POST',
              body: {
                title: draft.title, description: draft.body, tips: draft.questions,
                opener: draft.opener || '', ref_answer: draft.ref_answer || '',
                category_id: draft.category_id, category: draft.category, board: storyBoardName()
              }
            });
          } else if (isStoryView()) {
            created = await api('/admin/api/stories/publish', {
              method: 'POST',
              body: {
                title: draft.title, content: storyTextToArray(draft.body),
                questions: draft.questions, category_id: draft.category_id, category: draft.category
              }
            });
          } else if (isTopicView()) {
            created = await api('/admin/api/topics/publish', {
              method: 'POST',
              body: {
                title: draft.title,
                hint: draft.hint || '',
                tags: draft.tags.map(function (t) { return t.name; }).join(','),
                tag_colors: tagColorJSON(draft.tags)
              }
            });
          } else {
            if (!draft.tags.length) { showToast('请至少填写一个标签', true); return; }
            var payload = {
              title: draft.title, body: draft.title,
              tags: draft.tags.map(function (t) { return t.name; }).join(','),
              hint: '', ref_answer: '',
              tag_colors: JSON.stringify(draft.tags.map(function (t) { return { color: t.color }; }))
            };
            // 今日推荐专属接口：建无小类目题目 + 入池一步完成
            created = await api('/admin/api/daily-pool/publish', { method: 'POST', body: payload });
          }
          if (!created || !created.ok) throw new Error('上架未成功');
          clearSingleQuickDraft(state.view);
          saveQuickDrafts(state.view, loadQuickDrafts(state.view).filter(function (x) { return x.title !== draft.title; }));
          showToast('已上架：' + draft.title);
          reloadView();
        } catch (err) {
          showToast('上架失败：' + (err.message || '未知错误'), true);
        }
      })();
      return;
    }
    // 草稿：上架 / 编辑（回填表单）/ 删除
    if (action === 'draft-pub' || action === 'draft-fill' || action === 'draft-del') {
      var did = el.getAttribute('data-id');
      var key = state.view;
      var drafts = loadQuickDrafts(key);
      var d = drafts.filter(function (x) { return x.id === did; })[0];
      if (!d) { showToast('草稿不存在，请刷新', true); return; }
      if (action === 'draft-del') {
        saveQuickDrafts(key, drafts.filter(function (x) { return x.id !== did; }));
        showToast('草稿已删除');
        reloadView();
        return;
      }
      if (action === 'draft-fill') {
        var tInput = $('#qtTitle');
        if (tInput) tInput.value = d.title || '';
        if (isStoryView()) {
          var bInput = $('#qtBody');
          if (bInput) bInput.value = d.body || '';
          var catSel = $('#qtCategory');
          if (catSel && d.category_id) catSel.value = String(d.category_id);
        }
        if (isTopicView()) {
          var hLines = String(d.hint || '').split(/\r?\n/);
          document.querySelectorAll('.qt-hint-line').forEach(function (inp, i) {
            inp.value = (hLines[i] || '').trim();
          });
        }
        if (!isTopicView()) {
          var qInputs = document.querySelectorAll('.st-question');
          (d.questions || []).forEach(function (q, i) { if (qInputs[i]) qInputs[i].value = q || ''; });
          var nameEls = document.querySelectorAll('.qt-tag-name');
          var colorEls = document.querySelectorAll('.qt-tag-color');
          (d.tags || []).forEach(function (tag, i) {
            if (nameEls[i]) nameEls[i].value = tag.name || '';
            if (colorEls[i]) {
              colorEls[i].value = tag.color || colorEls[i].value;
              var dot = colorEls[i].parentNode.querySelector('.qt-tag-dot');
              if (dot) dot.style.background = colorEls[i].value;
            }
          });
        } else {
          var tNameEls = document.querySelectorAll('.qt-tag-name');
          var tColorEls = document.querySelectorAll('.qt-tag-color');
          (d.tags || []).forEach(function (tag, i) {
            if (tNameEls[i]) tNameEls[i].value = tag.name || '';
            if (tColorEls[i]) {
              tColorEls[i].value = tag.color || tColorEls[i].value;
              var tdot = tColorEls[i].parentNode.querySelector('.qt-tag-dot');
              if (tdot) tdot.style.background = tColorEls[i].value;
            }
          });
        }
        showToast('已填入上方表单，可修改后再上架');
        window.scrollTo({ top: 0, behavior: 'smooth' });
        return;
      }
      // draft-pub：草稿真正上架（必填字段统一校验，覆盖历史遗留的不完整草稿）
      var draftErr = validateQuickForm(key, d);
      if (draftErr) { showToast('草稿缺少必填项：' + draftErr + '，请点「编辑」补上再上架', true); return; }
      (async function () {
        try {
          var body;
          var apiPath = '/admin/api/daily-pool/publish';
          if (isSceneJobView()) {
            apiPath = '/admin/api/scenes/publish';
            body = {
              title: d.title, description: d.body, tips: (d.questions || []).slice(0, 3),
              opener: d.opener || '', ref_answer: d.ref_answer || '',
              category_id: Number(d.category_id) || 0, category: d.category || '', board: storyBoardName()
            };
          } else if (isStoryView()) {
            apiPath = '/admin/api/stories/publish';
            body = {
              title: d.title, content: storyTextToArray(d.body),
              questions: (d.questions || []).slice(0, 3),
              category_id: Number(d.category_id) || 0, category: d.category || ''
            };
          } else if (isTopicView()) {
            apiPath = '/admin/api/topics/publish';
            body = {
              title: d.title, body: d.body,
              tags: (d.tags || []).map(function (t) { return t.name; }).join(','),
              tag_colors: tagColorJSON(d.tags),
              category_id: Number(d.category_id) || 0, category: d.category || ''
            };
          } else {
            body = {
              title: d.title, body: d.title,
              tags: (d.tags || []).map(function (t) { return t.name; }).join(','),
              hint: '', ref_answer: '',
              tag_colors: JSON.stringify((d.tags || []).map(function (t) { return { color: t.color }; }))
            };
          }
          var created = await api(apiPath, { method: 'POST', body: body });
          if (!created || !created.ok) throw new Error('上架未成功');
          saveQuickDrafts(state.view, loadQuickDrafts(state.view).filter(function (x) { return x.id !== did; }));
          showToast('已上架：' + d.title);
          reloadView();
        } catch (err) {
          showToast('上架失败：' + (err.message || '未知错误'), true);
        }
      })();
      return;
    }
    // 复述总结 · 小类目管理（新增 / 改名 / 删除）
    if (action === 'story-cat-quick-add') {
      openStoryCategoryModal(true);
      return;
    }
    if (action === 'story-cat-manage') {
      openStoryCategoryModal(false);
      return;
    }
    if (action === 'story-cat-add') {
      addStoryCategory();
      return;
    }
    if (action === 'story-cat-rename' || action === 'story-cat-del') {
      (async function () {
        try {
          if (action === 'story-cat-rename') {
            var rid = el.getAttribute('data-id');
            var row = el.closest ? el.closest('.cat-row') : null;
            var inp = row ? row.querySelector('.cat-name') : null;
            var nm = inp ? (inp.value || '').trim() : '';
            if (!nm) { showToast('名称不能为空', true); return; }
            await api('/admin/api/categories/' + rid, { method: 'PUT', body: { name: nm } });
            showToast('已改名，相关题目会自动显示新名称');
          } else {
            var did2 = el.getAttribute('data-id');
            if (!window.confirm('确定删除这个小类目？若还有题目在使用，删除会被拒绝。')) return;
            await api('/admin/api/categories/' + did2, { method: 'DELETE' });
            showToast('小类目已删除');
          }
          await refreshStoryCategorySelects(0);
          refreshStoryCategoryModal();
        } catch (err) {
          showToast(err.message || '操作失败', true);
        }
      })();
      return;
    }
    if (action === 'scene-move') {
      moveSceneItem(el.getAttribute('data-key'), el.getAttribute('data-id'), Number(el.getAttribute('data-dir')));
      return;
    }
    if (action === 'edit-item') {
      var key = el.getAttribute('data-key');
      var item = findItem(key, el.getAttribute('data-id'));
      if (!item) { showToast('记录不存在，请刷新', true); return; }
      // 今日推荐 / 随机话题：标题 + 彩色标签；复述总结：标题 + 正文 + 3行引导讲述关键点（无标签）
      if (key === 'daily_pool') openPoolEditForm(item);
      else if (key === 'stories' || isSceneBoardKey(key)) openStoryEditForm(item);
      else if (key === 'topics') openTopicEditForm(item);
      else openResourceForm(key, item);
      return;
    }
    if (action === 'delete-item') {
      deleteItem(el.getAttribute('data-key'), el.getAttribute('data-id'));
      return;
    }
    if (action === 'copy-item') {
      copyItem(el.getAttribute('data-key'), el.getAttribute('data-id'));
      return;
    }
    if (action === 'draft-view') {
      openDraftModal(el.getAttribute('data-key'), el.getAttribute('data-id'));
      return;
    }
    if (action === 'draft-publish') {
      draftAction(el.getAttribute('data-key'), el.getAttribute('data-id'), 'publish_draft');
      return;
    }
    if (action === 'draft-discard') {
      draftAction(el.getAttribute('data-key'), el.getAttribute('data-id'), 'discard_draft');
      return;
    }
    if (action === 'copy-codes') {
      copyGeneratedCodes();
      return;
    }
    if (action === 'clear-generated') {
      state.generated = null;
      reloadView();
      return;
    }
    if (action === 'users-prev') {
      state.users.offset = Math.max(0, state.users.offset - state.users.limit);
      reloadView();
      return;
    }
    if (action === 'users-next') {
      state.users.offset += state.users.limit;
      reloadView();
      return;
    }
    if (action === 'rounds-filter') {
      applyRoundFilter();
      return;
    }
    if (action === 'users-search') {
      var qInput = $('#userQ');
      state.users.q = qInput ? qInput.value.trim() : '';
      state.users.offset = 0;
      reloadView();
      return;
    }
    if (action === 'toggle-user-detail') {
      var uDetail = document.getElementById('user-detail-' + el.getAttribute('data-id'));
      if (!uDetail) return;
      var uOpen = uDetail.style.display !== 'none';
      uDetail.style.display = uOpen ? 'none' : '';
      el.textContent = uOpen ? '详情' : '收起';
      if (!uOpen) fetchUserDetail(el.getAttribute('data-id'));
      return;
    }
    // 订阅与次数管理（2026-12-10）：追加会员天数 / 赠送次数 / 撤销会员
    if (action === 'u-add-days' || action === 'u-add-days-custom' || action === 'u-grant-quota' || action === 'u-revoke-member') {
      var mUid = el.getAttribute('data-uid');
      var body = {};
      if (action === 'u-add-days') body.member_days = parseInt(el.getAttribute('data-days'), 10) || 0;
      if (action === 'u-add-days-custom') {
        var daysInput = document.getElementById('u-days-' + mUid);
        body.member_days = daysInput ? parseInt(daysInput.value, 10) || 0 : 0;
        if (!body.member_days) { showToast('请先填写自定义天数（1–3650）', true); return; }
      }
      if (action === 'u-grant-quota') {
        var quotaInput = document.getElementById('u-quota-' + mUid);
        body.grant_quota = quotaInput ? parseInt(quotaInput.value, 10) || 0 : 0;
        if (!body.grant_quota) { showToast('请先填写赠送次数（1–9999）', true); return; }
      }
      if (action === 'u-revoke-member') {
        if (!window.confirm('确认撤销该用户的会员？（member_until 将清空，操作不可自动恢复）')) return;
        body.member_revoke = true;
      }
      el.disabled = true;
      api('/admin/api/users/' + encodeURIComponent(mUid), 'PATCH', body).then(function (res) {
        var q = (res && res.quota) || {};
        var u = (res && res.user) || {};
        var msg = u.is_member ? '会员已更新（至 ' + (u.member_until || '—') + '）' : '会员已撤销';
        if (body.grant_quota) msg += '；已赠送 ' + body.grant_quota + ' 次（余量 ' + (q.bonus_remaining || 0) + '）';
        showToast(msg);
        fetchUserDetail(mUid);
      }).catch(function (err) {
        showToast(err.message || '操作失败', true);
      }).finally(function () { el.disabled = false; });
      return;
    }
    if (action === 'audit-flag') {
      var flagVal = el.getAttribute('data-flag');
      api('/admin/api/rounds/' + encodeURIComponent(el.getAttribute('data-id')) + '/flag', 'PUT', { flag: flagVal }).then(function () {
        showToast(flagVal === 'ok' ? '已标合格' : (flagVal === 'bad' ? '已标离谱' : '已清除标注'));
        reloadView();
      }).catch(function (err) {
        showToast(err.message || '标注失败', true);
      });
      return;
    }
    if (action === 'pick-new') {
      openPickForm(null);
      return;
    }
    if (action === 'pick-edit') {
      api('/admin/api/daily-picks').then(function (d) {
        var items = d && Array.isArray(d.items) ? d.items : [];
        var it = items.filter(function (x) { return String(x.id) === String(el.getAttribute('data-id')); })[0];
        if (it) openPickForm(it);
        else showToast('排期不存在，请刷新', true);
      });
      return;
    }
    if (action === 'pick-delete') {
      confirmDialog({
        title: '删除排期',
        message: '删除后当天首页今日推荐回落为随机话题。确定删除？',
        confirmText: '删除'
      }).then(function (ok) {
        if (!ok) return;
        api('/admin/api/daily-picks/' + encodeURIComponent(el.getAttribute('data-id')), 'DELETE', {}).then(function () {
          showToast('已删除');
          reloadView();
        }).catch(function (err) {
          showToast(err.message || '删除失败', true);
        });
      });
      return;
    }
    if (action === 'toggle-review-mode') {
      var cur = GATE_STATE.loaded && !!GATE_STATE.loaded.review_mode;
      patchSettings({ review_mode: !cur },
        !cur ? '审核模式已开启（门禁全员放行）' : '审核模式已关闭');
      return;
    }
    if (action === 'save-trial') {
      saveTrialTotal();
      return;
    }
    if (action === 'toggle-round') {
      var detail = document.getElementById('round-detail-' + el.getAttribute('data-id'));
      if (!detail) return;
      var open = detail.style.display !== 'none';
      detail.style.display = open ? 'none' : '';
      el.textContent = open ? '展开' : '收起';
    }
  });

  document.addEventListener('change', function (ev) {
    var input = ev.target;
    // 今日推荐内嵌表单：标签颜色下拉 → 色点实时变色
    if (input && input.classList && input.classList.contains('qt-tag-color')) {
      var dot = input.parentNode.querySelector('.qt-tag-dot');
      if (dot) dot.style.background = input.value;
    }
    if (input && input.getAttribute && input.getAttribute('data-action') === 'toggle-enabled') {
      toggleEnabled(input);
    }
  });

  document.addEventListener('keydown', function (ev) {
    if (ev.key !== 'Escape') return;
    // 先关最上层的小类目弹窗，再考虑主弹窗
    var catRoot = document.getElementById('catModalRoot');
    if (catRoot && catRoot.innerHTML) { closeCatModal(); return; }
    var root = $('#modalRoot');
    if (!root || !root.innerHTML) return;
    if (root.querySelector('[data-confirm]')) return; // 确认框由自身处理
    closeModal();
  });

  document.addEventListener('click', function (ev) {
    if (!ev.target || !ev.target.hasAttribute || !ev.target.hasAttribute('data-overlay')) return;
    // 小类目弹窗是独立层，点遮罩只关它，不要连带关掉下层的编辑弹窗
    var catRoot = document.getElementById('catModalRoot');
    if (catRoot && catRoot.contains(ev.target)) { closeCatModal(); return; }
    closeModal();
  });

  window.addEventListener('hashchange', function () {
    if (!state.token) { renderLogin(); return; }
    route();
  });

  /* ============================================================
   * 11. 启动
   * ============================================================ */

  loadToken();
  if (state.token) {
    if (location.hash.indexOf('#/') !== 0) location.hash = '#/dashboard';
    else route();
  } else {
    renderLogin();
  }
})();
