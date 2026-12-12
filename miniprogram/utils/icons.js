/**
 * utils/icons.js · 首页线性图标（data URI 内联 SVG，零外部资源）
 * 来源：ChatGPT 精修 demo（jiuyan-expressions · 2026-12-07 拍板 1:1 复刻首页）。
 * 规则：viewBox 24×24、线性、fill none、圆角端点——卡片图标 stroke #286451 / width 1.8（demo .app-tile-head）。
 * 禁止表情图标；本文件仅首页引用，其他页面不走此件。
 *
 * 2026-12-11 三主题：描边色不能写死——墨夜底上深绿描边会糊掉。
 * 这里按「角色」定义（默认 / 次按钮 / 主按钮实心），颜色由 utils/theme.js 的 canvas 色表按主题注入。
 */

/** 角色 → theme.canvas 里的色值键 */
var ROLE = {
  base: 'icon',
  alt: 'iconAlt',
  solid: 'iconSolid'
}

function svg(paths, stroke, width) {
  var raw = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" ' +
    'stroke="' + (stroke || '#286451') + '" stroke-width="' + (width || 1.8) + '" ' +
    'stroke-linecap="round" stroke-linejoin="round">' + paths + '</svg>'
  // 小程序 image src 用 data URI（encodeURIComponent 形式，兼容无 btoa 环境）
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(raw)
}

/** 图标定义：只写路径与角色，颜色运行时按主题解析 */
var DEFS = {
  // 模块/场景 8 图标（demo 逐字映射：retell/opinion/interview/work/public/chat/business/conflict）
  book: { p: '<path d="M12 5Q7 2 3 4v15q5-2 9 1 4-3 9-1V4q-4-2-9 1v15"/>', role: 'base' },
  'chat-pen': { p: '<path d="M3 4h15v10H9l-4 4v-4H3zM7 8h7M7 11h5M20 8h2v10h-5l-3 3v-3"/>', role: 'base' },
  briefcase: { p: '<rect x="3" y="7" width="18" height="14" rx="2"/><path d="M8 7V4h8v3M3 12h18"/>', role: 'base' },
  'people-chat': { p: '<circle cx="7" cy="8" r="2.5"/><circle cx="17" cy="6" r="2.5"/><path d="M2 19v-2a5 5 0 0110 0v2M12 14a5 5 0 019 3v2M10 5l3-2"/>', role: 'base' },
  mic: { p: '<rect x="12" y="2" width="7" height="10" rx="3.5" transform="rotate(40 15 7)"/><path d="M12 12L4 21l-2-2 8-9"/>', role: 'base' },
  'chat-double': { p: '<path d="M2 3h13v10H8l-4 4v-4H2zM6 7h5M10 16h5l4 4v-4h3V7h-4"/>', role: 'base' },
  handshake: { p: '<circle cx="7" cy="7" r="3"/><circle cx="17" cy="7" r="3"/><path d="M2 19v-2a5 5 0 0110 0v2M13 15a5 5 0 019 4"/>', role: 'base' },
  shield: { p: '<path d="M12 2l8 4v6c0 5-4 8-8 10-4-2-8-5-8-10V6zM12 7l1.5 3 3.5.5-2.5 2.5.5 3.5-3-1.5-3 1.5.5-3.5L7 10.5l3.5-.5z"/>', role: 'base' },

  // 换一题 = 刷新（demo REFRESH；次钮内 currentColor→字色）
  refresh: { p: '<path d="M20 4v5h-5M4 20v-5h5M4.5 10a8 8 0 0 1 13-4L20 9M4 15l2.5 3a8 8 0 0 0 13-4"/>', role: 'alt' },
  // 就它了 = 麦克风（demo MICROPHONE；主钮内 currentColor→按钮文字色）
  'mic-solid': { p: '<rect x="9" y="3" width="6" height="12" rx="3"/><path d="M5 11v1a7 7 0 0 0 14 0v-1m-7 8v3m-3 0h6"/>', role: 'solid', w: 1.7 },

  // 备用（历史保留，当前首页未引用）
  'calendar-check': { p: '<rect x="3" y="4.8" width="18" height="16" rx="2.4"/><path d="M8 2.8v4M16 2.8v4M3 10h18"/><path d="M9 15.4l2.2 2.2 3.8-4"/>', role: 'base' },
  check: { p: '<path d="M4.6 12.6l4.6 4.6L19.4 7"/>', role: 'base' },
  home: { p: '<path d="M4 11.4L12 4.4l8 7"/><path d="M6.2 10v9.6h11.6V10"/><path d="M10 19.6v-4.8h4v4.8"/>', role: 'base' },
  chart: { p: '<path d="M3.6 20h16.8"/><path d="M7.4 20v-6.4M12 20V8.8M16.6 20v-9.2"/>', role: 'base' },
  user: { p: '<circle cx="12" cy="8" r="3.6"/><path d="M5 20.2c0-3.6 3.1-5.8 7-5.8s7 2.2 7 5.8"/>', role: 'base' }
}

/** 按主题色表生成一份图标 */
function build(colors) {
  var c = colors || {}
  var out = {}
  for (var k in DEFS) {
    if (!Object.prototype.hasOwnProperty.call(DEFS, k)) continue
    var d = DEFS[k]
    var stroke = c[ROLE[d.role]] || c[ROLE.base] || '#286451'
    out[k] = svg(d.p, stroke, d.w)
  }
  return out
}

// 默认（竹青）图标表：保持旧调用方兼容
var ICONS = build(null)

module.exports = {
  ICONS: ICONS,
  svg: svg,
  /** 按主题色表重建图标（theme.canvasColors() 传入） */
  forTheme: function (colors) {
    return build(colors)
  }
}
