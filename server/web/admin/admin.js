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
    categories: [], // 2026-12-10 后台大改：登录后预取，弹窗下拉（小类目）数据源
    listPage: {},   // 2026-12-10 后台大改：每表服务端分页/筛选状态 {page,pageSize,enabled,q}
    bulkRows: null, // 批量上传预览行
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
          label: '标题 / 正文',
          render: function (it) {
            return '<b>' + esc(it.title) + '</b><div class="cell-sub">' + esc(truncate(it.body, 72)) + '</div>';
          }
        },
        { label: '标签', render: function (it) { return tagsHTML(it.tags); } },
        {
          label: '方向提示',
          render: function (it) { return '<span class="muted">' + esc(truncate(it.hint, 36) || '—') + '</span>'; }
        },
        { label: '排序', cls: 'nowrap', render: function (it) { return esc(it.sort || 0); } },
        { label: '创建时间', cls: 'nowrap muted', render: function (it) { return esc(fmtTime(it.created_at)); } }
      ],
      fields: [
        { name: 'title', label: '标题', type: 'text', required: true, full: true, placeholder: '例如：最近一次让你改变想法的对话' },
        { name: 'body', label: '正文', type: 'textarea', rows: 4, required: true, full: true, placeholder: '给学员看的题目描述' },
        { name: 'category_id', label: '小类目', type: 'select-id', module: 'topic', default: 0, hint: '未归类不能上架；下拉直接选名称，不用再查 ID' },
        { name: 'tags', label: '标签', type: 'text', full: true, placeholder: '逗号分隔，例如：自我认知, 叙事', hint: '最多 5 个（PRD §9）：逗号分隔，超过会被拒绝' },
        { name: 'hint', label: '方向提示', type: 'textarea', rows: 3, full: true, placeholder: '准备页可展开的提示' },
        { name: 'ref_answer', label: '参考答案', type: 'textarea', rows: 5, full: true, placeholder: '示范稿，报告页「参考答案」展示' },
        { name: 'sort', label: '排序', type: 'number', default: 0, hint: '留空或 0 = 自动排到最后' },
        { name: 'enabled', label: '启用', type: 'checkbox', default: 1 }
      ]
    },
    stories: {
      name: '复述总结',
      api: '/admin/api/stories',
      listKey: 'stories',
      desc: '复述总结素材：正文为段落 JSON 数组，引导问题与参考答案供准备页与报告页使用。',
      columns: [
        {
          label: '标题',
          render: function (it) {
            return '<b>' + esc(it.title) + '</b><div class="cell-sub">' + esc(truncate(asArray(it.content).join(' '), 64)) + '</div>';
          }
        },
        { label: '分级', cls: 'nowrap', render: function (it) { return '<span class="pill blue">' + esc(it.level || '入门') + '</span>'; } },
        { label: '阅读秒数', cls: 'nowrap', render: function (it) { return esc(it.read_seconds || 120); } },
        {
          label: '问题数',
          cls: 'nowrap',
          render: function (it) { return esc(asArray(it.questions).length); }
        },
        { label: '创建时间', cls: 'nowrap muted', render: function (it) { return esc(fmtTime(it.created_at)); } }
      ],
      fields: [
        { name: 'title', label: '标题', type: 'text', required: true, placeholder: '例如：最后一班公交车' },
        { name: 'category_id', label: '小类目', type: 'select-id', module: 'story', default: 0, hint: '未归类不能上架；下拉直接选名称，不用再查 ID' },
        { name: 'level', label: '分级', type: 'select', options: ['入门', '进阶', '高级'], default: '入门' },
        { name: 'read_seconds', label: '阅读秒数', type: 'number', default: 120 },
        { name: 'content', label: '正文（JSON 字符串数组）', type: 'json', rows: 8, required: true, full: true, placeholder: '["第一段", "第二段"]' },
        { name: 'questions', label: '引导问题（JSON 字符串数组）', type: 'json', rows: 4, full: true, placeholder: '["问题一", "问题二"]' },
        { name: 'ref_answer', label: '参考答案', type: 'textarea', rows: 4, full: true },
        { name: 'sort', label: '排序', type: 'number', default: 0, hint: '留空或 0 = 自动排到最后' },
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
        { name: 'sub_category_id', label: '所属小类目', type: 'select-id', module: 'scene', default: 0, allowEmpty: true, hint: '选填；大类下已划分小类目时必选（下拉只列二级小类目）。保存后所属大类自动按小类目归属，不会串板块' },
        { name: 'description', label: '场景描述', type: 'textarea', rows: 3, required: true, full: true },
        { name: 'opener', label: '开场白', type: 'textarea', rows: 2, full: true, placeholder: '对方说的第一句话' },
        { name: 'tips', label: '提示要点（每行一条）', type: 'lines', rows: 4, full: true, placeholder: '先回应对方\n给具体数字' },
        { name: 'sort', label: '排序', type: 'number', default: 0, hint: '留空或 0 = 自动排到最后' },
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
            var names = { topic: '话题', story: '故事', scene: '场景' };
            return '<b>' + esc(truncate(it.title, 40) || '已失效 #' + it.ref_id) + '</b><div class="cell-sub">' + esc(names[it.module] || it.module) + ' · ref ' + esc(it.ref_id) + (it.note ? ' · ' + esc(it.note) : '') + '</div>';
          }
        },
        {
          label: '启用',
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
        { name: 'ref_id', label: '选择题目', type: 'picker', required: true, hint: '按标题搜索并点选，不再手填 ID；必须是已上架题目，重复入池会被拒绝' }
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
      desc: '三库（话题/故事/场景）小类目统一管理：每库最多 10 个；空类目只在后台可见；删除含题类目需先迁移题目。',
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
            var names = { topic: '话题', story: '故事', scene: '场景' };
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
        { name: 'module', label: '所属库', type: 'select', options: ['topic', 'story', 'scene'], default: 'topic', hint: 'topic=话题库，story=故事库，scene=场景库；创建后不可变更' },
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
    { key: 'scene_categories', label: '场景大类', ico: '类', title: '场景大类管理', crumb: '内容 / 场景宫格大类' },
    { key: 'categories', label: '小类目', ico: '目', title: '小类目管理', crumb: '内容 / 三库小类目' },
    { key: 'templates', label: '模板', ico: '模', title: '模板管理', crumb: '内容 / 结构表达模板' },
    { key: 'audit', label: '抽检台', ico: '检', title: 'AI 点评抽检台', crumb: '质量 / AI 点评巡检' },
    { key: 'codes', label: '兑换码', ico: '码', title: '兑换码', crumb: '运营 / 会员兑换码' },
    { key: 'daily_picks', label: '每日精选', ico: '选', title: '每日精选排期', crumb: '运营 / 今日推荐排期' },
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

  function navByKey(key) {
    return NAV.filter(function (n) { return n.key === key; })[0] || NAV[0];
  }

  // 2026-12-10 D2：侧栏菜单按职能分组（九大板块独立题库置顶在内容运营组）
  var NAV_GROUPS = [
    { label: '总览', keys: ['dashboard'] },
    { label: '内容运营 · 九大板块', keys: ['daily_pool', 'stories', 'topics', 'scene_job', 'scene_work', 'scene_public', 'scene_daily', 'scene_biz', 'scene_conflict'] },
    { label: '运营工具', keys: ['report_settings', 'gate', 'codes', 'daily_picks'] },
    { label: '分类管理', keys: ['scene_categories', 'categories', 'templates'] },
    { label: '数据与质量', keys: ['users', 'rounds', 'audit'] }
  ];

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
        // 2026-12-10 C1：登录后预取三库小类目（弹窗下拉数据源）
        api('/admin/api/categories').then(function (d) {
          state.categories = (d && (d.categories || d.items)) || [];
        }).catch(function () { /* 静默，弹窗下拉为空时仍有数字输入兜底 */ });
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
    // 2026-12-10 D2：按 NAV_GROUPS 分组渲染
    var byKey = {};
    NAV.forEach(function (n) { byKey[n.key] = n; });
    var items = NAV_GROUPS.map(function (g) {
      return '<div class="nav-label">' + esc(g.label) + '</div>' + g.keys.map(function (k) {
        var n = byKey[k];
        if (!n) return '';
        var badge = n.count ? '<span class="nav-count" data-count="' + esc(n.count) + '"></span>' : '';
        return '<button type="button" class="nav-item' + (n.key === viewKey ? ' active' : '') + '" data-nav="' + esc(n.key) + '">' +
          '<span class="nav-ico">' + esc(n.ico) + '</span><span>' + esc(n.label) + '</span>' + badge + '</button>';
      }).join('');
    }).join('');

    $('#app').innerHTML =
      '<div class="shell">' +
      '<button type="button" class="nav-toggle" data-action="toggle-nav" aria-label="展开菜单">☰ 菜单</button>' +
      '<aside class="sidebar" id="sideNav">' +
      '<div class="brand"><span class="brand-logo">九</span><div><b>九言表达训练</b><small>SPEAKUP ADMIN</small></div></div>' +
      '<div class="nav-label">内容与运营</div>' +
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
    if (!state.view) return;
    var content = $('#content');
    if (content) content.innerHTML = loadingHTML('刷新中…');
    loadView(state.view);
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
      '<a class="btn" href="#/daily_picks">每日精选排期</a>' +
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

      '<div class="gate-row"><div><b>我的页诊断模块（audit_ui）</b>' +
      '<p class="muted">默认关闭：小程序「我的」页隐藏「关于九言 / 账号 ID / 清理缓存」等诊断模块，只留用户身份卡与练习数据。提审前打开让审核员看到完整功能，过审后关掉。<b>隐私说明与意见反馈不受此开关影响，永远可见（合规项藏起来有审核风险）。</b></p></div>' +
      '<label class="switch"><input type="checkbox" id="auditUiSw"' + (data.audit_ui ? ' checked' : '') + '><span class="track"></span></label></div>' +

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
        var auditUiSw = $('#auditUiSw');
        if (auditUiSw) auditUiSw.addEventListener('change', onAuditUiSwitch);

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

  function onAuditUiSwitch(ev) {
    patchSettings({ audit_ui: ev.target.checked },
      ev.target.checked
        ? '我的页诊断模块已显示（提审用）——过审后请记得关掉'
        : '我的页诊断模块已隐藏（干净版 UI）');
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

  // ===== 题库排序：↑↓ 上移/下移（局部 DOM 交换，不重载页面）=====
  // 依赖 reorder 接口（见后端 PR）。只排当前视图可见的题目，下架/其他页不参与。
  async function moveSceneItem(key, id, dir) {
    if (moveSceneItem._busy) return;
    var items = state.lists[key] || [];
    var ids = items.filter(function (x) { return x.id; }).map(function (x) { return x.id; });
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
      var body;
      if (key === 'stories') {
        body = { ids: nextIds };
      } else {
        var group = null;
        for (var gi = 0; gi < SCENE_GROUPS.length; gi++) {
          if (SCENE_GROUPS[gi].key === key) { group = SCENE_GROUPS[gi]; break; }
        }
        body = { category: group ? group.category : '', ids: nextIds };
      }
      await api((key === 'stories' ? '/admin/api/stories/reorder' : '/admin/api/scenes/reorder'), { method: 'POST', body: body });
      var itemPos = -1, itemTarget = -1;
      for (var m = 0; m < items.length; m++) {
        if (!items[m].id) continue;
        if (String(items[m].id) === String(a)) itemPos = m;
        if (String(items[m].id) === String(b)) itemTarget = m;
      }
      var movedTitle = itemPos >= 0 ? String(items[itemPos].title || '') : '';
      if (itemPos >= 0 && itemTarget >= 0) {
        var swapped = items[itemPos]; items[itemPos] = items[itemTarget]; items[itemTarget] = swapped;
      }
      var tbody = document.getElementById('resourceBody');
      var rowA = null, rowB = null;
      if (tbody) {
        var movers = tbody.querySelectorAll('[data-action="move-up"]');
        for (var j = 0; j < movers.length; j++) {
          var mid = String(movers[j].getAttribute('data-id'));
          var row = movers[j].closest ? movers[j].closest('tr') : null;
          if (mid === String(a)) rowA = row;
          if (mid === String(b)) rowB = row;
        }
        if (rowA && rowB && rowA !== rowB && rowA.parentNode === rowB.parentNode) {
          if (dir < 0) tbody.insertBefore(rowA, rowB);
          else tbody.insertBefore(rowB, rowA);
          [rowA, rowB].forEach(function (r) {
            r.classList.remove('row-moved');
            void r.offsetWidth;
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

  function sceneRowHTML(cfg, key, it) {
    var enabled = enabledOf(it);
    var cells = cfg.columns.map(function (c) {
      return '<td' + (c.cls ? ' class="' + c.cls + '"' : '') + '>' + c.render(it) + '</td>';
    }).join('');
    var filter = [it.id, it.title, it.name, it.body, it.description, it.hint, it.opener, it.category].filter(Boolean).join(' ');
    var hasDraft = !!(it.draft_json && String(it.draft_json).trim());
    return '<tr data-row data-filter="' + esc(filter.toLowerCase()) + '">' +
      '<td class="mono nowrap">' + esc(it.id) + '</td>' + cells +
      '<td class="nowrap"><label class="switch">' +
      '<input type="checkbox" data-action="toggle-enabled" data-key="' + esc(key) + '" data-id="' + esc(it.id) + '"' + (enabled ? ' checked' : '') + '>' +
      '<span class="track"></span><span class="sw-label">' + (enabled ? '启用' : '已下架') + '</span></label>' +
      (hasDraft ? '<div class="pill blue" style="margin-top:4px">有草稿</div>' : '') + '</td>' +
      '<td class="actions"><div class="cell-actions">' +
      '<button class="btn sm" data-action="move-up" data-key="' + esc(key) + '" data-id="' + esc(it.id) + '" title="上移">↑</button>' +
      '<button class="btn sm" data-action="move-down" data-key="' + esc(key) + '" data-id="' + esc(it.id) + '" title="下移">↓</button>' +
      '<button class="btn sm" data-action="edit-item" data-key="' + esc(key) + '" data-id="' + esc(it.id) + '">编辑</button>' +
      '<button class="btn sm" data-action="copy-item" data-key="' + esc(key) + '" data-id="' + esc(it.id) + '">复制</button>' +
      (hasDraft ? '<button class="btn sm primary" data-action="draft-view" data-key="' + esc(key) + '" data-id="' + esc(it.id) + '">草稿</button>' : '') +
      (enabled ? '<button class="btn sm danger" data-action="delete-item" data-key="' + esc(key) + '" data-id="' + esc(it.id) + '">下架</button>' : '') +
      '</div></td></tr>';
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
      _sceneGroupCfg[key] = cfg;
      return cfg;
    }
    return RESOURCES[key];
  }

  // 2026-12-10 后台大改：走 adminList 的表启用服务端分页/筛选（scene_categories 等专用小表除外）
  var PAGEABLE = { stories: 1, topics: 1,
    scene_job: 1, scene_work: 1, scene_public: 1, scene_daily: 1, scene_biz: 1, scene_conflict: 1 };

  async function viewResource(key) {
    var cfg = resourceCfg(key);
    // 需求 1/2（2026-12-10）：六板块=scenes 表按 category 的过滤视图（数据零迁移）。
    // 列表服务端过滤 + 新建/编辑时大类锁定为板块名，板块间数据互不串。
    var group = null;
    for (var gi = 0; gi < SCENE_GROUPS.length; gi++) {
      if (SCENE_GROUPS[gi].key === key) group = SCENE_GROUPS[gi];
    }
    if (group) cfg = resourceCfg(key);
    // 2026-12-10 后台大改 C1/C3：服务端分页（50/页）+ 状态筛选（默认只看启用）+ 标题搜索
    var st = state.listPage[key];
    if (!st) st = state.listPage[key] = { page: 1, pageSize: 50, enabled: PAGEABLE[key] ? '1' : '', q: '' };
    var qs = [];
    if (group) qs.push('category=' + encodeURIComponent(group.category));
    if (PAGEABLE[key]) {
      if (st.enabled) qs.push('enabled=' + encodeURIComponent(st.enabled));
      if (st.q) qs.push('q=' + encodeURIComponent(st.q));
      qs.push('page=' + st.page);
      qs.push('page_size=' + st.pageSize);
    }
    var data = await api(cfg.api + (qs.length ? '?' + qs.join('&') : ''));
    var items = [];
    if (data) {
      if (Array.isArray(data.items)) items = data.items;
      else if (Array.isArray(data[cfg.listKey])) items = data[cfg.listKey];
    }
    var total = data && Number(data.total) ? Number(data.total) : items.length;
    items = items.map(normalizeItem);
    if (group) {
      // 双保险：后端已过滤，前端再按 category 兜底一次，防串板块
      items = items.filter(function (it) { return (it.category || '') === group.category; });
    }
    state.lists[key] = items;

    var enabledCount = items.filter(enabledOf).length;
    var head = '<th style="width:52px">ID</th>' +
      cfg.columns.map(function (c) { return '<th' + (c.cls === 'nowrap' ? ' class="nowrap"' : '') + '>' + esc(c.label) + '</th>'; }).join('') +
      '<th style="width:96px">状态</th><th style="width:200px">操作</th>';

    // 2026-12-10 B1：九大板块（topics/stories/scenes 系）提供「批量上传」，独立题库按本库规则批量入题
    var bulkBtn = BULK_TABLE[key]
      ? '<button class="btn" data-action="bulk-import" data-key="' + esc(key) + '">⇪ 批量上传</button>'
      : '';

    var html = '<div class="fade-in">' +
      '<div class="page-head"><div><h1>' + esc(cfg.name) + '管理</h1><p>' + esc(cfg.desc) + '</p></div>' +
      '<span class="spacer"></span>' +
      bulkBtn +
      '<button class="btn" data-action="check-dups" data-key="' + esc(key) + '">🔍 一键检测重复</button>' +
      '<button class="btn" data-action="reload-view">刷新</button>' +
      '<button class="btn primary" data-action="new-item" data-key="' + esc(key) + '">＋ 新建' + esc(cfg.name) + '</button></div>';

    // 筛选行：状态（启用/下架/全部）+ 服务端搜索
    if (PAGEABLE[key]) {
      html += '<div class="list-filter card" style="padding:10px 14px;display:flex;gap:10px;align-items:center;flex-wrap:wrap">' +
        '<label class="muted" style="font-size:12px">状态</label>' +
        '<select class="select" id="listEnabled" style="width:auto">' +
        '<option value="1"' + (st.enabled === '1' ? ' selected' : '') + '>启用中</option>' +
        '<option value="0"' + (st.enabled === '0' ? ' selected' : '') + '>已下架</option>' +
        '<option value=""' + (st.enabled === '' ? ' selected' : '') + '>全部</option>' +
        '</select>' +
        '<span class="spacer"></span>' +
        '<div class="search"><input class="input" id="listSearch" placeholder="按标题搜索，回车或停顿后生效" autocomplete="off" value="' + esc(st.q) + '"></div>' +
        '</div>';
    }

    html += '<div class="card"><div class="card-head">' +
      '<h3>共 ' + esc(total) + ' 条' + (PAGEABLE[key] ? ' · 本页 ' + items.length + ' 条 · 启用 ' + esc(enabledCount) : ' · 启用 ' + esc(enabledCount)) + '</h3>' +
      '<span class="spacer"></span>' +
      (!PAGEABLE[key] ? '<div class="search"><input class="input" id="listSearch" placeholder="本页过滤" autocomplete="off"></div>' : '') +
      '</div>';

    if (!items.length) {
      html += '<div class="empty"><b>' + (st.q || st.enabled === '0' ? '没有匹配的内容' : '还没有内容') + '</b>' +
        (st.q || st.enabled === '0' ? '试试切换状态筛选或清空搜索词。' : '点击右上角「新建' + esc(cfg.name) + '」或「批量上传」添加。') + '</div>';
    } else {
      html += '<div class="table-wrap"><table class="data"><thead><tr>' + head + '</tr></thead>' +
        '<tbody id="resourceBody">' + resourceRows(key, items) + '</tbody></table></div>';
    }
    if (PAGEABLE[key] && total > st.pageSize) {
      var pages = Math.ceil(total / st.pageSize);
      html += '<div class="pager" style="display:flex;gap:8px;align-items:center;padding:10px 14px;border-top:1px solid var(--border)">' +
        '<button class="btn sm" data-page="prev"' + (st.page <= 1 ? ' disabled' : '') + '>‹ 上一页</button>' +
        '<span class="muted" style="font-size:12.5px">第 ' + esc(st.page) + ' / ' + esc(pages) + ' 页</span>' +
        '<button class="btn sm" data-page="next"' + (st.page >= pages ? ' disabled' : '') + '>下一页 ›</button>' +
        '</div>';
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
    if (field.type === 'select-id') {
      // 2026-12-10 C1：小类目从手填数字 ID 改为下拉（选项=categories，module 匹配）
      var opts = field.catOptions || [];
      if (!opts.length) {
        // categories 预取失败兜底：回退数字输入
        input = '<input class="input" type="number" id="' + id + '" name="' + esc(field.name) + '" value="' + esc(value === null || value === undefined ? '' : value) + '" step="1">' +
          '<div class="hint">类目列表加载失败，临时回退数字 ID（刷新页面可恢复下拉）</div>';
      } else {
        input = '<select class="select" id="' + id + '" name="' + esc(field.name) + '">' +
          (field.allowEmpty !== false ? '<option value="0">— 不指定 —</option>' : '') +
          opts.map(function (o) {
            return '<option value="' + esc(o.id) + '"' + (String(value) === String(o.id) ? ' selected' : '') + '>' + esc(o.label) + '</option>';
          }).join('') + '</select>';
      }
    } else if (field.type === 'lines') {
      // 2026-12-10 C4：场景提示要点每行一条（存 JSON 数组，免手写 JSON）
      var linesVal = value;
      if (Array.isArray(linesVal)) linesVal = linesVal.join('\n');
      else if (typeof linesVal === 'string' && linesVal.trim() && linesVal.trim().startsWith('[')) {
        try { linesVal = JSON.parse(linesVal).join('\n'); } catch (e2) { /* 保留原文 */ }
      }
      input = '<textarea class="textarea" id="' + id + '" name="' + esc(field.name) + '" rows="' + (field.rows || 5) + '" placeholder="' + esc(field.placeholder || '每行一条') + '">' + esc(linesVal === null || linesVal === undefined ? '' : linesVal) + '</textarea>';
    } else if (field.type === 'picker') {
      // 2026-12-10 B3：今日推荐入池——搜标题点选，不再手填题目 ID
      var pv = field.pickerValue || {};
      input = '<input class="input" type="hidden" id="' + id + '" name="' + esc(field.name) + '" value="' + esc(pv.id === undefined || pv.id === null ? '' : pv.id) + '">' +
        '<div class="picker" id="' + id + '_picker">' +
        '<input class="input" type="text" id="' + id + '_q" placeholder="输入标题关键词搜索" autocomplete="off" value="' + esc(pv.title || '') + '">' +
        '<div class="picker-list" id="' + id + '_list" hidden></div>' +
        '<div class="hint">按标题搜索三库题目，点选后自动填入；也可先在上方切换内容库缩小范围。</div></div>';
    } else if (field.type === 'textarea' || field.type === 'json') {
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

  // ---------------- 2026-12-10 后台大改 B1：每栏独立批量上传（九大板块，各库规则不同） ----------------
  var BULK_TABLE = { topics: 'topics', stories: 'stories',
    scene_job: 'scenes', scene_work: 'scenes', scene_public: 'scenes',
    scene_daily: 'scenes', scene_biz: 'scenes', scene_conflict: 'scenes' };
  var BULK_RULES = {
    topics: { name: '随机话题', line: '标题 | 标签1,标签2 | 正文（| 方向提示）', cols: ['title', 'tags', 'body', 'hint'], needCat: 'topic', catLabel: '小类目' },
    scenes: { name: '场景', line: '标题 | 场景描述 | 开场白', cols: ['title', 'description', 'opener'], needCat: 'scene', catLabel: '所属板块小类目' },
    stories: { name: '复述总结', block: '每题之间空一行；第一行 = 标题，其余行 = 正文', needCat: 'story', catLabel: '小类目' }
  };

  // ===== 粘贴文本严格格式校验（按板块白名单，防止跨板块字段错配）=====
  // 从文本中提取形如「标题：」「正文：」「标签：」的字段标签并归一化；
  // 与当前板块 BULK_RULES 允许的字段比对，出现外来字段即拒绝解析。
  var FIELD_ALIASES = {
    '标题': 'title', '题目标题': 'title',
    '标签': 'tags', '标签1': 'tags',
    '正文': 'body', '内容': 'body',
    '方向提示': 'hint', '提示': 'hint',
    '场景描述': 'description',
    '开场白': 'opener', '面试官问': 'opener', '对方问': 'opener'
  };
  var FIELD_LABELS = {
    title: '标题', tags: '标签', body: '正文', hint: '方向提示',
    description: '场景描述', opener: '开场白'
  };
  function detectForeignFields(text, table) {
    var rule = BULK_RULES[table];
    if (!rule) return [];
    var allowed = {};
    rule.cols.forEach(function (c) { allowed[c] = true; });
    var labels = {}, seen = {};
    var re = /^\s*([\u4e00-\u9fa5A-Za-z][\u4e00-\u9fa5A-Za-z0-9 ]{0,11})\s*[:：]/;
    String(text || '').split(/\n/).forEach(function (line) {
      line.split(/[|｜]/).forEach(function (seg) {
        var m = String(seg).match(re);
        if (!m) return;
        var raw = m[1].replace(/\s+/g, '').replace(/[1-9１-９]$/, '');
        var field = FIELD_ALIASES[raw];
        if (!field) return;             // 未知标签交给原解析器，不误伤
        if (allowed[field]) return;     // 合法字段
        if (!seen[raw]) { seen[raw] = true; labels[raw] = FIELD_LABELS[field]; }
      });
    });
    return Object.keys(labels).map(function (raw) {
      return { label: raw, standard: labels[raw] };
    });
  }
  function formatErrorHTML(foreign, table) {
    var rule = BULK_RULES[table];
    var want = rule.cols.map(function (c) { return FIELD_LABELS[c] || c; }).join(' / ');
    var sample = (rule.line || rule.block || ('标题 | ' + rule.cols.slice(1).join(' | ')));
    return '<div class="format-err-box">' +
      '<b>⚠ 格式不符，已拒绝识别</b>' +
      '<div class="fe-line">检测到字段 <span class="bad-miss">' +
      esc(foreign.map(function (f) { return f.label; }).join('、')) + '</span>，' +
      '不属于当前「' + esc(rule.name) + '」，识别会造成字段错配或内容丢失。</div>' +
      '<div class="fe-line">本板块正确格式：<b>' + esc(want) + '</b></div>' +
      '<div class="fe-sample">正确示例：\n' + esc(sample) + '</div>' +
      '<div class="fe-line muted">如需识别其他板块的题目，请先切换到对应板块。原文已保留在下方输入框，改好后重新点「解析预览」。</div>' +
      '</div>';
  }

  function bulkParsePaste(table, text) {
    var rows = [];
    if (table === 'stories') {
      // 复述总结：空行分块，首行标题，其余行正文
      var blocks = String(text || '').replace(/\r\n/g, '\n').split(/\n\s*\n/);
      blocks.forEach(function (b) {
        var lines = b.split('\n').map(function (l) { return l.trim(); }).filter(function (l) { return l; });
        if (!lines.length) return;
        var row = { title: lines[0] };
        if (lines.length > 1) row.content = JSON.stringify(lines.slice(1)); // 每行一段
        rows.push(row);
      });
      return rows;
    }
    var rule = BULK_RULES[table];
    var lines = String(text || '').replace(/\r\n/g, '\n').split('\n');
    lines.forEach(function (line) {
      if (!line.trim()) return;
      var parts = line.split('|').map(function (p) { return p.trim(); });
      var row = {};
      rule.cols.forEach(function (col, i) {
        var v = parts[i];
        if (v === undefined) return;
        if (i >= rule.cols.length - 1 && parts.length > rule.cols.length) {
          // 容错：多于模板列数 → 多余列并入末列
          v = parts.slice(i).join(' | ');
        }
        if (v) row[col] = v;
      });
      if (row.title) rows.push(row);
    });
    return rows;
  }

  function bulkCatOptions(module, fixedGroup) {
    // 类目下拉：模块内一级；scenes 且在六板块视图时只列该板块大类及其二级
    return state.categories.filter(function (c) {
      if (c.module !== module) return false;
      if (module === 'scene' && fixedGroup) {
        var groupCat = state.categories.filter(function (x) { return x.module === 'scene' && !x.parent_id && x.name === fixedGroup; })[0];
        if (!groupCat) return c.parent_id === 0;
        return c.id === groupCat.id || c.parent_id === groupCat.id;
      }
      return true;
    }).map(function (c) {
      var label = c.name + ' (#' + c.id + ')';
      if (c.parent_id) {
        var p = state.categories.filter(function (x) { return x.id === c.parent_id; })[0];
        label = (p ? p.name + '·' : '') + c.name + ' (#' + c.id + ')';
      }
      return { id: c.id, label: label };
    });
  }

  function openBulkImport(key) {
    var table = BULK_TABLE[key];
    var rule = BULK_RULES[table];
    if (!rule) return;
    var group = null;
    for (var gi = 0; gi < SCENE_GROUPS.length; gi++) {
      if (SCENE_GROUPS[gi].key === key) group = SCENE_GROUPS[gi];
    }
    var fixedGroup = group ? group.category : '';
    var catOpts = bulkCatOptions(rule.needCat, fixedGroup);
    state.bulkRows = null;
    var root = $('#modalRoot');
    root.innerHTML = '<div class="overlay" data-overlay>' +
      '<div class="modal" role="dialog" aria-modal="true" style="max-width:860px">' +
      '<div class="modal-head"><h3>批量上传 · ' + esc(rule.name) + (fixedGroup ? '（' + esc(fixedGroup) + '）' : '') + '</h3><span class="spacer"></span>' +
      '<button class="close" type="button" data-action="close-modal" aria-label="关闭">×</button></div>' +
      '<div class="modal-body">' +
      '<div class="form-error" id="bulkError" hidden></div>' +
      (fixedGroup ? '<p class="hint" style="margin:0 0 8px">本板块独立题库：上传的题目只会进入「' + esc(fixedGroup) + '」，小类目需属于本板块。</p>' : '') +
      '<div class="field full"><span>' + esc(rule.catLabel) + ' <span style="color:var(--danger)">*</span></span>' +
      '<select class="select" id="bulkCat"><option value="">— 请选择 —</option>' +
      catOpts.map(function (o) { return '<option value="' + esc(o.id) + '">' + esc(o.label) + '</option>'; }).join('') +
      '</select><div class="hint">本批题目统一归属；Excel 里如有「' + esc(rule.catLabel) + '」列且名称能对上，则以行内为准。</div></div>' +
      '<div style="display:flex;gap:8px;margin:10px 0">' +
      '<button class="btn sm' + '" type="button" id="bulkModePaste">粘贴文本</button>' +
      '<button class="btn sm ghost" type="button" id="bulkModeFile">Excel 文件</button>' +
      '</div>' +
      '<div id="bulkPasteWrap">' +
      '<div class="hint" style="margin:0 0 6px">每行一题，竖线分隔：' + esc(rule.line || rule.block) + '</div>' +
      '<textarea class="textarea mono" id="bulkPaste" rows="8" placeholder="' + esc((rule.line || rule.block)) + '"></textarea>' +
      '<button class="btn" type="button" id="bulkParseBtn" style="margin-top:8px">解析预览</button>' +
      '</div>' +
      '<div id="bulkFileWrap" hidden>' +
      '<div class="hint" style="margin:0 0 6px">第一行=列头（标题 / 正文 / 标签 / 提示 / 开场白 / 要点 / 级别 / 朗读秒数 / 追问 / 参考答案 / ' + esc(rule.catLabel) + '），只读第一页。</div>' +
      '<input class="input" type="file" id="bulkFile" accept=".xlsx,.xls">' +
      '<button class="btn" type="button" id="bulkUploadBtn" style="margin-top:8px">上传并预览</button>' +
      '</div>' +
      '<div id="bulkPreview" style="margin-top:12px"></div>' +
      '</div>' +
      '<div class="modal-foot">' +
      '<button class="btn ghost" type="button" data-action="close-modal">取消</button>' +
      '<button class="btn primary" type="button" id="bulkSubmitBtn" disabled>导入所选</button>' +
      '</div></div></div>';

    var modeBtnP = $('#bulkModePaste');
    var modeBtnF = $('#bulkModeFile');
    function setMode(mode) {
      $('#bulkPasteWrap').hidden = mode !== 'paste';
      $('#bulkFileWrap').hidden = mode !== 'file';
      modeBtnP.className = 'btn sm' + (mode === 'paste' ? '' : ' ghost');
      modeBtnF.className = 'btn sm' + (mode === 'file' ? '' : ' ghost');
    }
    modeBtnP.addEventListener('click', function () { setMode('paste'); });
    modeBtnF.addEventListener('click', function () { setMode('file'); });

    function fail(msg) {
      var e = $('#bulkError');
      e.hidden = false;
      e.textContent = msg;
    }

    function renderPreview(rows) {
      state.bulkRows = rows;
      var wrap = $('#bulkPreview');
      if (!rows.length) {
        wrap.innerHTML = '<p class="muted">没有解析出题目（检查分隔符 / 空行）。</p>';
        $('#bulkSubmitBtn').disabled = true;
        return;
      }
      var trs = rows.map(function (r, i) {
        var extra = rule.cols.slice(1).map(function (c) {
          var v = r[c];
          if (table === 'scenes' && c === 'description') v = r.description;
          if (table === 'stories' && c === 'content' && Array.isArray(r.content)) v = r.content.join(' / ');
          return '<td class="muted">' + esc(truncate(String(v === undefined || v === null ? '' : v), 30) || '—') + '</td>';
        }).join('');
        return '<tr data-bulk-i="' + i + '">' +
          '<td><input type="checkbox" class="bulk-check" checked data-i="' + i + '"></td>' +
          '<td><b>' + esc(truncate(r.title, 34)) + '</b></td>' + extra +
          (r.category_text ? '<td class="muted">' + esc(r.category_text) + '</td>' : '') +
          '<td><button class="btn sm ghost" type="button" data-bulk-del="' + i + '">删</button></td></tr>';
      }).join('');
      wrap.innerHTML = '<div class="card-head"><h3>解析出 ' + esc(rows.length) + ' 题（勾选要导入的）</h3></div>' +
        '<div class="table-wrap" style="max-height:260px;overflow:auto"><table class="data"><thead><tr><th style="width:40px"></th><th>标题</th>' +
        rule.cols.slice(1).map(function (c) { return '<th>' + esc(c) + '</th>'; }).join('') +
        (rows.some(function (r) { return r.category_text; }) ? '<th>行内类目</th>' : '') +
        '<th></th></tr></thead><tbody>' + trs + '</tbody></table></div>';
      $('#bulkSubmitBtn').disabled = false;
      wrap.querySelectorAll('button[data-bulk-del]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          rows.splice(Number(btn.getAttribute('data-bulk-del')), 1);
          renderPreview(rows);
        });
      });
    }

    $('#bulkParseBtn').addEventListener('click', function () {
      var text = $('#bulkPaste').value;
      var foreign = detectForeignFields(text, table);
      var oldErr = document.getElementById('bulkFormatErr');
      if (oldErr) oldErr.remove();
      if (foreign.length) {
        var box = document.createElement('div');
        box.id = 'bulkFormatErr';
        box.innerHTML = formatErrorHTML(foreign, table);
        var body = $('#bulkPasteWrap');
        body.insertBefore(box, body.firstChild);
        return;
      }
      try {
        renderPreview(bulkParsePaste(table, text));
      } catch (err) {
        fail('解析失败：' + err.message);
      }
    });
    $('#bulkUploadBtn').addEventListener('click', async function () {
      var f = $('#bulkFile').files[0];
      if (!f) { fail('请先选择 Excel 文件'); return; }
      var fd = new FormData();
      fd.append('file', f);
      fd.append('table', table);
      try {
        var data = await api('/admin/api/import/parse-xlsx', { method: 'POST', body: fd });
        renderPreview(data.rows || []);
        showToast('解析出 ' + (data.count || 0) + ' 行');
      } catch (err) {
        fail(err.message || '解析失败');
      }
    });

    $('#bulkSubmitBtn').addEventListener('click', async function () {
      var catVal = Number($('#bulkCat').value) || 0;
      if (!catVal) { fail('请先选择' + rule.catLabel); return; }
      var rows = (state.bulkRows || []).filter(function (r, i) {
        var cb = document.querySelector('.bulk-check[data-i="' + i + '"]');
        return cb && cb.checked;
      });
      if (!rows.length) { fail('没有勾选任何题目'); return; }
      // 行内 category_text 反查成 category_id（前端先查，查不到回退统一值）
      var module = rule.needCat;
      rows.forEach(function (r) {
        if (r.category_text) {
          var hit = state.categories.filter(function (c) { return c.module === module && c.name === r.category_text; })[0];
          if (hit) { r.category_id = hit.id; delete r.category_text; }
        }
        // scenes 行内要点：若后端已转 tips 则保留；粘贴路径直接透传文本列
      });
      var btn = $('#bulkSubmitBtn');
      btn.disabled = true;
      btn.textContent = '导入中…';
      try {
        var res = await api('/admin/api/import/' + table, { method: 'POST', body: { rows: rows, category_id: catVal } });
        var skip = (res.skipped || []).length;
        showToast('导入成功 ' + (res.inserted || 0) + ' 题' + (skip ? '，跳过重复 ' + skip + ' 题' : '') + (skip ? '（' + (res.skipped || []).map(function (x) { return x.title; }).join('、') + '）' : ''));
        closeModal();
        reloadView();
      } catch (err) {
        fail(err.message || '导入失败');
        btn.disabled = false;
        btn.textContent = '导入所选';
      }
    });
  }

  // 2026-12-10 C1：弹窗小类目下拉选项（module 过滤；六板块锁大类）
  function catOptsFor(module, fixedGroup, subOnly) {
    return state.categories.filter(function (c) {
      if (c.module !== module) return false;
      if (subOnly && !c.parent_id) return false;
      if (module === 'scene' && fixedGroup) {
        var g = state.categories.filter(function (x) { return x.module === 'scene' && !x.parent_id && x.name === fixedGroup; })[0];
        if (!g) return true;
        return c.id === g.id || c.parent_id === g.id;
      }
      return true;
    }).map(function (c) {
      var label = c.name + ' (#' + c.id + ')';
      if (c.parent_id) {
        var p = state.categories.filter(function (x) { return x.id === c.parent_id; })[0];
        label = (p ? p.name + '·' : '') + c.name + ' (#' + c.id + ')';
      }
      return { id: c.id, label: label };
    });
  }

  function openResourceForm(key, item) {
    var cfg = resourceCfg(key);
    var isEdit = !!item;
    var group = null;
    for (var gi = 0; gi < SCENE_GROUPS.length; gi++) {
      if (SCENE_GROUPS[gi].key === key) group = SCENE_GROUPS[gi];
    }
    var fields = cfg.fields.map(function (f) {
      var value = f.default !== undefined ? f.default : '';
      if (item) {
        if (f.type === 'json' || f.type === 'lines') value = item[f.name];
        else if (f.name === 'enabled') value = enabledOf(item) ? 1 : 0;
        else value = item[f.name] === null || item[f.name] === undefined ? '' : item[f.name];
      } else if (cfg.fixedCategory && f.name === 'category') {
        // 需求 2：板块内新建的题目默认归属本板块
        value = cfg.fixedCategory;
      }
      var html;
      if (f.type === 'select-id') {
        // 2026-12-10 C1：小类目下拉——按字段模块过滤 categories（六板块 scenes 只列本板块大类+二级）
        var mod = f.module || (group ? 'scene' : '');
        var subOnly = f.name === 'sub_category_id';
        html = fieldHTML(Object.assign({}, f, { catOptions: catOptsFor(mod, group ? group.category : '', subOnly) }), value);
      } else if (f.type === 'picker') {
        var pv = { id: item ? item[f.name] : '', title: item && item.title ? item.title : '' };
        html = fieldHTML(Object.assign({}, f, { pickerValue: pv }), value);
      } else {
        html = fieldHTML(f, value);
      }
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
      (isEdit ? '' : '<button class="btn" type="submit" data-submit-mode="save-next">保存并新建下一题</button>') +
      '<button class="btn primary" type="submit">' + (isEdit ? '保存修改' : '创建') + '</button>' +
      '</div></form></div></div>';

    var form = $('#resourceForm');
    form.addEventListener('submit', async function (ev) {
      ev.preventDefault();
      var errBox = $('#formError');
      var submit = form.querySelector('button[type="submit"]');
      // 2026-12-10 B2：批量录题常用「保存并新建下一题」——保存成功后清空表单继续录，不关弹窗
      var submitMode = (ev.submitter && ev.submitter.getAttribute('data-submit-mode')) || '';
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
          if (submitMode === 'save-next') {
            reloadView();
            // 清空表单（保留默认值与锁定的板块），焦点回标题，连续录题
            form.reset();
            var firstInput = form.querySelector('input[name="title"], input[name="name"]');
            if (firstInput) firstInput.focus();
            return;
          }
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

    // 2026-12-10 B3：今日推荐 picker——按标题搜索点选，替换手填题目 ID
    var pickerField = cfg.fields.filter(function (f) { return f.type === 'picker'; })[0];
    if (pickerField) {
      var MOD_MAP = { topic: 'topic', story: 'story', scene: 'scene' };
      var qInput = $('#f_' + pickerField.name + '_q');
      var listBox = $('#f_' + pickerField.name + '_list');
      var hiddenInput = form.elements[pickerField.name];
      var modSelect = form.elements['module'];
      var debounceT = null;
      async function pickerSearch(q) {
        var mod = modSelect && MOD_MAP[modSelect.value] ? MOD_MAP[modSelect.value] : '';
        var d = await api('/admin/api/search?q=' + encodeURIComponent(q) + (mod ? '&module=' + mod : ''));
        var list = (d && d.items) || [];
        if (!list.length) {
          listBox.innerHTML = '<div class="picker-empty muted">没有匹配的题目</div>';
          listBox.hidden = false;
          return;
        }
        listBox.innerHTML = list.map(function (h) {
          return '<button type="button" class="picker-item" data-id="' + esc(h.id) + '" data-title="' + esc(h.title) + '">' +
            '<b>' + esc(truncate(h.title, 30)) + '</b><span class="muted">' + esc(h.category || '—') +
            (h.enabled ? '' : ' · 已下架') + ' · #' + esc(h.id) + '</span></button>';
        }).join('');
        listBox.hidden = false;
        listBox.querySelectorAll('.picker-item').forEach(function (btn) {
          btn.addEventListener('click', function () {
            hiddenInput.value = btn.getAttribute('data-id');
            qInput.value = btn.getAttribute('data-title');
            listBox.hidden = true;
          });
        });
      }
      if (qInput && listBox && hiddenInput) {
        qInput.addEventListener('input', function () {
          hiddenInput.value = '';
          clearTimeout(debounceT);
          var q = qInput.value.trim();
          if (!q) { listBox.hidden = true; return; }
          debounceT = setTimeout(function () { pickerSearch(q).catch(function () { listBox.hidden = true; }); }, 300);
        });
        qInput.addEventListener('focus', function () {
          if (qInput.value.trim() && hiddenInput.value === '') listBox.hidden = false;
        });
        // 内容库切换后清空已选，避免跨库引用失效
        if (modSelect) {
          modSelect.addEventListener('change', function () {
            hiddenInput.value = '';
            qInput.value = '';
            listBox.hidden = true;
          });
        }
        document.addEventListener('click', function pickerDoc(ev) {
          if (!ev.target.closest || (!ev.target.closest('#f_' + pickerField.name + '_picker'))) listBox.hidden = true;
        });
      }
    }
    // select-id 的 scenes sub_category_id 在六板块锁定大类时默认为本板块——无需额外逻辑（下拉已过滤）

    var first = form.querySelector('input[name="title"], input[name="name"]');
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
      if (f.type === 'number' || f.type === 'select-id') {
        payload[f.name] = Number(raw) || 0;
        return;
      }
      if (f.type === 'lines') {
        // 每行一条 → JSON 数组（空 → 空数组）
        payload[f.name] = raw ? raw.replace(/\r\n/g, '\n').split('\n').map(function (l) { return l.trim(); }).filter(function (l) { return l; }) : [];
        return;
      }
      payload[f.name] = raw;
    });
    return payload;
  }

  // ===== 一键检测重复标题（只读，不改数据）=====
  function showDuplicateModal(key) {
    var items = state.lists[key] || [];
    var norm = function (t) { return String(t || '').replace(/\u3000/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase(); };
    var groups = {}, order = [], checked = 0;
    items.forEach(function (it) {
      if (!enabledOf(it)) return;
      checked++;
      var n = norm(it.title);
      if (!n) return;
      if (!groups[n]) { groups[n] = { title: String(it.title || '').trim(), rows: [] }; order.push(n); }
      groups[n].rows.push(it);
    });
    var dups = order.map(function (n) { return groups[n]; }).filter(function (g) { return g.rows.length >= 2; });
    var root = $('#modalRoot');
    if (!dups.length) {
      root.innerHTML = '<div class="overlay" data-overlay><div class="modal small" role="dialog">' +
        '<div class="modal-head"><h3>🔍 重复标题检测</h3><span class="spacer"></span>' +
        '<button class="close" data-action="close-modal" aria-label="关闭">×</button></div>' +
        '<div class="modal-body"><p>✅ 未发现重复标题<br><span class="muted" style="font-size:12px">已检测 ' + esc(checked) + ' 条（不含已下架），标题均不重复。</span></p></div>' +
        '<div class="modal-foot"><button class="btn primary" data-action="close-modal">知道了</button></div></div></div>';
      return;
    }
    var total = dups.reduce(function (a, g) { return a + g.rows.length; }, 0);
    var rows = dups.map(function (g, i) {
      var lines = g.rows.map(function (r) {
        return '<tr><td class="mono">' + esc(r.id || '—') + '</td><td>' + esc(truncate(g.title, 46)) + '</td>' +
          '<td class="nowrap"><span class="pill green">已上架</span></td>' +
          '<td class="nowrap"><button class="btn sm danger" data-action="dup-delete" data-key="' + esc(key) + '" data-id="' + esc(r.id) + '">下架</button></td></tr>';
      }).join('');
      return '<div class="dup-group"><div class="dup-group-head">#' + (i + 1) + ' 「' + esc(truncate(g.title, 40)) + '」<span class="pill red">' + g.rows.length + ' 条重复</span></div>' +
        '<table class="data dup-tbl"><thead><tr><th>ID</th><th>标题</th><th>状态</th><th>操作</th></tr></thead><tbody>' + lines + '</tbody></table></div>';
    }).join('');
    root.innerHTML = '<div class="overlay" data-overlay><div class="modal recog" role="dialog">' +
      '<div class="modal-head"><h3>🔍 重复标题检测结果</h3><span class="spacer"></span>' +
      '<button class="close" data-action="close-modal" aria-label="关闭">×</button></div>' +
      '<div class="modal-body"><p style="margin:0 0 10px">检测到 <b>' + dups.length + '</b> 组重复，涉及 <b>' + total + '</b> 条。忽略空格与大小写判定；已下架不计入。点「下架」后自动刷新剩余重复。</p>' + rows + '</div>' +
      '<div class="modal-foot"><button class="btn primary" data-action="close-modal">关闭</button></div></div></div>';
  }

  function closeModal() {
    var root = $('#modalRoot');
    if (root) root.innerHTML = '';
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
    if (search && PAGEABLE[key]) {
      // 2026-12-10 C3：服务端搜索（350ms 防抖），大表不再整页渲染后前端过滤
      var deb = null;
      search.addEventListener('input', function () {
        clearTimeout(deb);
        deb = setTimeout(function () {
          var st = state.listPage[key];
          if (!st) return;
          st.q = search.value.trim();
          st.page = 1;
          reloadView();
        }, 350);
      });
    } else if (search) {
      search.addEventListener('input', function () { filterRows(content, search.value); });
    }
    if (PAGEABLE[key]) {
      var enSel = $('#listEnabled', content);
      if (enSel) {
        enSel.addEventListener('change', function () {
          var st = state.listPage[key];
          if (!st) return;
          st.enabled = enSel.value;
          st.page = 1;
          reloadView();
        });
      }
      var pg = $('.pager', content);
      if (pg) {
        pg.addEventListener('click', function (ev) {
          var btn = ev.target.closest('button[data-page]');
          if (!btn || btn.disabled) return;
          var st = state.listPage[key];
          if (!st) return;
          if (btn.getAttribute('data-page') === 'prev') st.page = Math.max(1, st.page - 1);
          else st.page = st.page + 1;
          reloadView();
        });
      }
    }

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

  document.addEventListener('click', function (ev) {
    var navEl = ev.target.closest ? ev.target.closest('[data-nav]') : null;
    if (navEl) {
      location.hash = '#/' + navEl.getAttribute('data-nav');
      var sideNav = document.getElementById('sideNav');
      if (sideNav) sideNav.classList.remove('open'); // 选页后收起手机抽屉
      return;
    }

    var el = ev.target.closest ? ev.target.closest('[data-action]') : null;
    if (!el) return;
    var action = el.getAttribute('data-action');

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
    if (action === 'new-item') {
      openResourceForm(el.getAttribute('data-key'), null);
      return;
    }
    if (action === 'bulk-import') {
      openBulkImport(el.getAttribute('data-key'));
      return;
    }
    if (action === 'edit-item') {
      var key = el.getAttribute('data-key');
      var item = findItem(key, el.getAttribute('data-id'));
      if (item) openResourceForm(key, item);
      else showToast('记录不存在，请刷新', true);
      return;
    }
    if (action === 'check-dups') {
      showDuplicateModal(el.getAttribute('data-key'));
      return;
    }
    if (action === 'dup-delete') {
      var dk = el.getAttribute('data-key'), di = el.getAttribute('data-id');
      var cfg = resourceCfg(dk);
      var dupItem = (state.lists[dk] || []).filter(function (x) { return String(x.id) === String(di); })[0] || {};
      var dupLabel = dupItem.title || ('#' + di);
      confirmDialog({
        title: '确认下架',
        message: '确定要下架《' + dupLabel + '》吗？下架后学员端不再展示，本弹窗将自动刷新剩余重复。',
        confirmText: '确认下架'
      }).then(function (ok) {
        if (!ok) { showDuplicateModal(dk); return; }
        api(cfg.api + '/' + encodeURIComponent(di), { method: 'DELETE' }).then(function () {
          showToast('已下架：' + dupLabel);
          state.lists[dk] = (state.lists[dk] || []).filter(function (x) { return String(x.id) !== String(di); });
          showDuplicateModal(dk);
        }).catch(function (err) { showToast(err.message || '下架失败', true); });
      });
      return;
    }
    if (action === 'move-up' || action === 'move-down') {
      moveSceneItem(el.getAttribute('data-key'), el.getAttribute('data-id'), action === 'move-up' ? -1 : 1);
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
    if (input && input.getAttribute && input.getAttribute('data-action') === 'toggle-enabled') {
      toggleEnabled(input);
    }
  });

  document.addEventListener('keydown', function (ev) {
    if (ev.key !== 'Escape') return;
    var root = $('#modalRoot');
    if (!root || !root.innerHTML) return;
    if (root.querySelector('[data-confirm]')) return; // 确认框由自身处理
    closeModal();
  });

  document.addEventListener('click', function (ev) {
    if (!ev.target || !ev.target.hasAttribute || !ev.target.hasAttribute('data-overlay')) return;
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
    // 2026-12-10 C1：预取三库小类目（弹窗下拉数据源），失败静默（弹窗仍可用，只是下拉为空提示）
    api('/admin/api/categories').then(function (d) {
      var arr = d && (d.categories || d.items) || [];
      state.categories = arr;
    }).catch(function () { /* 下拉为空时后端接口仍可用 */ });
  } else {
    renderLogin();
  }
})();
