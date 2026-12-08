/** utils/format.js · 时间/数字格式化 */

function pad2(n) {
  return n < 10 ? '0' + n : String(n)
}

/** 秒 → MM:SS */
function fmtClock(sec) {
  const s = Math.max(0, Math.round(Number(sec) || 0))
  return pad2(Math.floor(s / 60)) + ':' + pad2(s % 60)
}

/** 秒 → 中文时长（1分03秒 / 42秒） */
function fmtCn(sec) {
  const s = Math.max(0, Math.round(Number(sec) || 0))
  if (s < 60) return s + '秒'
  const m = Math.floor(s / 60)
  const rest = s % 60
  return rest ? m + '分' + pad2(rest) + '秒' : m + '分钟'
}

/** 秒 → 分钟数（海报用，向上取整，至少 1） */
function fmtMinutes(sec) {
  const m = Math.ceil((Number(sec) || 0) / 60)
  return m > 0 ? m : 1
}

/** 'YYYY-MM-DD' 或 ISO 时间串 → 'YYYY年M月D日'（会员到期日等） */
function fmtDateCn(value) {
  if (!value) return ''
  const str = String(value).slice(0, 10)
  const parts = str.split('-')
  if (parts.length < 3) return str
  return parts[0] + '年' + Number(parts[1]) + '月' + Number(parts[2]) + '日'
}

function pad(n) {
  return pad2(n)
}

/** 本地日 YYYY-MM-DD */
function todayStr(d) {
  const date = d || new Date()
  return date.getFullYear() + '-' + pad2(date.getMonth() + 1) + '-' + pad2(date.getDate())
}

/** 本地月 YYYY-MM */
function monthStr(d) {
  const date = d || new Date()
  return date.getFullYear() + '-' + pad2(date.getMonth() + 1)
}

/** 'YYYY-MM' → 'YYYY 年 M 月' */
function monthLabel(month) {
  if (!month) return ''
  const parts = String(month).split('-')
  if (parts.length < 2) return month
  return parts[0] + ' 年 ' + Number(parts[1]) + ' 月'
}

/** 'YYYY-MM-DD' → 日（数字） */
function dayNum(dateStr) {
  const parts = String(dateStr || '').split('-')
  return parts.length >= 3 ? Number(parts[2]) : 0
}

/** 'YYYY-MM-DD' → 星期几（0=周日） */
function weekdayOf(dateStr) {
  const parts = String(dateStr || '').split('-')
  if (parts.length < 3) return 0
  return new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2])).getDay()
}

/** 上/下个月 */
function shiftMonth(month, delta) {
  const parts = String(month || '').split('-')
  const y = Number(parts[0]) || new Date().getFullYear()
  const m = Number(parts[1]) || new Date().getMonth() + 1
  const d = new Date(y, m - 1 + delta, 1)
  return d.getFullYear() + '-' + pad2(d.getMonth() + 1)
}

/** 分数展示：0 分显示 '—' */
function scoreText(score) {
  const n = Number(score)
  if (!n) return '—'
  return String(Math.round(n))
}

module.exports = {
  fmtDateCn: fmtDateCn,
  pad2,
  fmtClock,
  fmtCn,
  fmtMinutes,
  todayStr,
  monthStr,
  monthLabel,
  dayNum,
  weekdayOf,
  shiftMonth,
  scoreText
}
