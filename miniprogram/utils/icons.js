/**
 * utils/icons.js · 首页线性图标（data URI 内联 SVG，零外部资源）
 * 来源：ChatGPT 精修 demo（jiuyan-expressions · 2026-12-07 拍板 1:1 复刻首页）。
 * 规则：viewBox 24×24、线性、fill none、圆角端点——卡片图标 stroke #286451 / width 1.8（demo .app-tile-head）。
 * 禁止表情图标；本文件仅首页引用，其他页面不走此件。
 */

function svg(paths, stroke, width) {
  var raw = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" ' +
    'stroke="' + (stroke || '#286451') + '" stroke-width="' + (width || 1.8) + '" ' +
    'stroke-linecap="round" stroke-linejoin="round">' + paths + '</svg>'
  // 小程序 image src 用 data URI（encodeURIComponent 形式，兼容无 btoa 环境）
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(raw)
}

// 模块/场景 8 图标（demo 逐字映射：retell/opinion/interview/work/public/chat/business/conflict）
var ICONS = {
  // 复述总结 = 打开的书（demo retell）
  book: svg('<path d="M12 5Q7 2 3 4v15q5-2 9 1 4-3 9-1V4q-4-2-9 1v15"/>'),
  // 随机话题 = 双对话气泡（demo opinion）
  'chat-pen': svg('<path d="M3 4h15v10H9l-4 4v-4H3zM7 8h7M7 11h5M20 8h2v10h-5l-3 3v-3"/>'),
  // 求职面试 = 公文包（demo interview）
  briefcase: svg('<rect x="3" y="7" width="18" height="14" rx="2"/><path d="M8 7V4h8v3M3 12h18"/>'),
  // 职场沟通 = 双人群组（demo work）
  'people-chat': svg('<circle cx="7" cy="8" r="2.5"/><circle cx="17" cy="6" r="2.5"/><path d="M2 19v-2a5 5 0 0110 0v2M12 14a5 5 0 019 3v2M10 5l3-2"/>'),
  // 公开表达 = 麦克风（demo public）
  mic: svg('<rect x="12" y="2" width="7" height="10" rx="3.5" transform="rotate(40 15 7)"/><path d="M12 12L4 21l-2-2 8-9"/>'),
  // 日常聊天 = 双对话框（demo chat）
  'chat-double': svg('<path d="M2 3h13v10H8l-4 4v-4H2zM6 7h5M10 16h5l4 4v-4h3V7h-4"/>'),
  // 商务对接 = 双人对接（demo business）
  handshake: svg('<circle cx="7" cy="7" r="3"/><circle cx="17" cy="7" r="3"/><path d="M2 19v-2a5 5 0 0110 0v2M13 15a5 5 0 019 4"/>'),
  // 冲突处理 = 盾与星（demo conflict）
  shield: svg('<path d="M12 2l8 4v6c0 5-4 8-8 10-4-2-8-5-8-10V6zM12 7l1.5 3 3.5.5-2.5 2.5.5 3.5-3-1.5-3 1.5.5-3.5L7 10.5l3.5-.5z"/>'),

  // 换一题 = 刷新（demo REFRESH；次钮内 currentColor→字色 #245848）
  refresh: svg('<path d="M20 4v5h-5M4 20v-5h5M4.5 10a8 8 0 0 1 13-4L20 9M4 15l2.5 3a8 8 0 0 0 13-4"/>', '#245848'),
  // 就它了 = 麦克风（demo MICROPHONE；主钮内 currentColor→白色）
  'mic-solid': svg('<rect x="9" y="3" width="6" height="12" rx="3"/><path d="M5 11v1a7 7 0 0 0 14 0v-1m-7 8v3m-3 0h6"/>', '#FFFFFF', 1.7),

  // 备用（历史保留，当前首页未引用）
  'calendar-check': svg('<rect x="3" y="4.8" width="18" height="16" rx="2.4"/><path d="M8 2.8v4M16 2.8v4M3 10h18"/><path d="M9 15.4l2.2 2.2 3.8-4"/>'),
  check: svg('<path d="M4.6 12.6l4.6 4.6L19.4 7"/>'),
  home: svg('<path d="M4 11.4L12 4.4l8 7"/><path d="M6.2 10v9.6h11.6V10"/><path d="M10 19.6v-4.8h4v4.8"/>'),
  chart: svg('<path d="M3.6 20h16.8"/><path d="M7.4 20v-6.4M12 20V8.8M16.6 20v-9.2"/>'),
  user: svg('<circle cx="12" cy="8" r="3.6"/><path d="M5 20.2c0-3.6 3.1-5.8 7-5.8s7 2.2 7 5.8"/>')
}

module.exports = { ICONS: ICONS, svg: svg }
