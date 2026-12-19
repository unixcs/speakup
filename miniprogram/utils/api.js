/**
 * utils/api.js · 统一网络层
 *
 * - BASE_URL：仅开发工具模拟器连 dell 联调后端（Tailscale）；真机一切形态（预览/体验/审核/正式）
 *   一律线上域名，并在「小程序后台 → 开发设置 → 服务器域名」配置 request / uploadFile 合法域名。
 *   禁止只按 envVersion==='develop' 分支到本地 —— 审核员跑的就是开发版（dianjing 三连驳回根因），
 *   必须同时限定 platform==='devtools'。
 * - token 存 storage（key: su_token），所有受保护接口自动带 Authorization: Bearer <token>。
 * - 错误统一成 { code, message, status }，401 自动重登一次。内容加载与页面自管错误的接口一律
 *   silent（页面有内联失败态 + 重试），请求层不替它们弹 toast——否则断网时一个页面连弹好几个。
 * - finish 接口需要 multipart 多文件（同名字段 audio 重复），wx.uploadFile 只支持单文件，
 *   因此这里手工拼 multipart body（ArrayBuffer）走 wx.request。
 */
// devtools 联调后端地址不入库（Tailscale 内网 IP）：从本地未跟踪的 utils/dev-base-url.js 读，
// 文件不存在则一律走生产域名。仓库里只留模板 dev-base-url.example.js。
let DEV_BASE_URL = ''
try { DEV_BASE_URL = require('./dev-base-url.js').BASE_URL || '' } catch (e) { /* 未配置则忽略 */ }
const BASE_URL = (wx.getAccountInfoSync().miniProgram || {}).envVersion === 'develop' &&
  (wx.getDeviceInfo ? wx.getDeviceInfo() : wx.getSystemInfoSync()).platform === 'devtools' &&
  DEV_BASE_URL
  ? DEV_BASE_URL
  : 'https://speakup-api.oiob.cn' // 生产：yun 阿里云 nginx 443 → 容器 backend；演示备份=dell 隧道 speakup.oiob.cn

const TOKEN_KEY = 'su_token'
const DEVICE_KEY = 'su_device'
const DEFAULT_TIMEOUT = 20000

// 用户可见的错误文案：本地映射优先于服务端原文（见 makeError）。
// 服务端的报错是写给开发和运营看的（「客户端时长与服务端实测不一致」「兑换码不存在」…），
// 不能原样甩给用户；服务端新增错误码时才退回它的 message。
const ERROR_TEXT = {
  network: '网络连接失败，请检查网络后重试',
  timeout: '请求超时，请稍后重试',
  unauthorized: '登录已过期，请重试',
  login_failed: '登录失败，请检查网络后重试',
  wx_disabled: '微信登录暂不可用，请稍后再试',
  wx_login_failed: '微信登录失败，请重试',
  quota_exhausted: 'AI 点评次数已用完',
  round_in_progress: '还有一轮点评正在进行，请稍后查看',
  already_reviewing: '这一轮正在点评中，请稍后查看',
  retry_limit: '这一轮重试次数已用完，请重新录一轮',
  not_reviewable: '这一轮不能再点评，请重新录一轮',
  not_finishable: '这次练习已失效，请重录一次',
  rate_limited: '操作太频繁了，请稍后再试',
  too_short: '录音不足 10 秒，请重新录制',
  // 意见反馈（需求三，2026-12-18）
  bad_type: '请选择反馈类型',
  bad_category: '请选择反馈内容',
  bad_content: '请填写 10 个字以上的问题描述（最多 200 字）',
  bad_contact: '联系方式过长',
  too_many_images: '截图最多 4 张',
  image_too_large: '单张截图不能超过 5MB',
  bad_image_type: '截图仅支持 jpg/png/webp',
  image_not_found: '部分截图已失效，请重新上传',
  empty_transcript: '没有识别到有效内容，请重新录制',
  duration_mismatch: '这段录音无法确认时长，请重新录制',
  audio_required: '没有读到录音文件，请重新录制',
  payload_too_large: '音频过大，请缩短录音后重试',
  internal: '服务暂时不可用，请稍后再试',
  internal_error: '服务暂时不可用，请稍后再试',
  bad_request: '请求有误，请稍后重试',
  bad_id: '内容不存在或已下线',
  round_not_found: '这次练习不存在或已被清理，请重新练一轮',
  not_abandonable: '这次练习已进入点评，不能作废',
  invalid_code: '激活码格式不对，请检查后重试',
  code_used: '这个激活码已经被使用过了',
  code_invalid: '激活码无效或已过期',
  code_expired: '这个激活码已经过期了',
  content_not_found: '内容不存在或已下线',
  invalid_module: '练习类型无效，请回首页重新选择',
  invalid_ref: '内容不存在或已下线',
  not_found: '内容不存在或已下线',
  gate_locked: '请先激活会员，解锁全部练习内容',
  material_violation: '材料含不允许的内容，请修改后重新导入',
  forbidden: '没有访问权限'
}

const ERROR_BY_STATUS = {
  401: 'unauthorized',
  403: 'forbidden',
  404: 'not_found',
  402: 'quota_exhausted',
  413: 'payload_too_large'
}

/* ---------------- token / 设备号 ---------------- */

function getToken() {
  try {
    return wx.getStorageSync(TOKEN_KEY) || ''
  } catch (e) {
    return ''
  }
}

function setToken(token) {
  try {
    wx.setStorageSync(TOKEN_KEY, token || '')
  } catch (e) {
    /* ignore */
  }
}

function clearToken() {
  try {
    wx.removeStorageSync(TOKEN_KEY)
  } catch (e) {
    /* ignore */
  }
}

function getDeviceId() {
  let id = ''
  try {
    id = wx.getStorageSync(DEVICE_KEY) || ''
  } catch (e) {
    id = ''
  }
  if (!id) {
    id = 'mp-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10)
    try {
      wx.setStorageSync(DEVICE_KEY, id)
    } catch (e) {
      /* ignore */
    }
  }
  return id
}

/* ---------------- 错误处理 ---------------- */

function makeError(status, body, fallback) {
  const err = (body && body.error) || {}
  const code = err.code || ERROR_BY_STATUS[status] || fallback || 'unknown'
  // 本地文案优先：用户只看映射表里的话；没登记过的错误码才退回服务端原文
  const message = ERROR_TEXT[code] || err.message || '操作失败，请稍后重试'
  // details 透传（如自选材料审核的 category/excerpt/suggestion）；没有就保持原形
  const out = { code: code, message: message, status: status }
  if (err.details) out.details = err.details
  return out
}

let lastToastMsg = ''
let lastToastAt = 0

function toastError(err) {
  const msg = (err && (ERROR_TEXT[err.code] || err.message)) || '操作失败，请稍后重试'
  // 多个请求同时失败（断网时一个页面打好几个接口）时，同一句话只弹一次
  const now = Date.now()
  if (msg === lastToastMsg && now - lastToastAt < 1500) return
  lastToastMsg = msg
  lastToastAt = now
  wx.showToast({ title: msg, icon: 'none', duration: 2200 })
}

/* ---------------- 基础请求 ---------------- */

function rawRequest(opt) {
  return new Promise((resolve, reject) => {
    const header = Object.assign({}, opt.header || {})
    if (opt.auth !== false) {
      const token = getToken()
      if (token) header.Authorization = 'Bearer ' + token
    }
    wx.request({
      url: BASE_URL + opt.path,
      method: opt.method || 'GET',
      data: opt.data,
      header: header,
      timeout: opt.timeout || DEFAULT_TIMEOUT,
      success: (res) => {
        const body = res.data
        if (res.statusCode >= 200 && res.statusCode < 300) {
          resolve(body)
          return
        }
        reject(makeError(res.statusCode, body, 'http_' + res.statusCode))
      },
      fail: (e) => {
        const isTimeout = e && /timeout/i.test(e.errMsg || '')
        reject({
          code: isTimeout ? 'timeout' : 'network',
          message: isTimeout ? ERROR_TEXT.timeout : ERROR_TEXT.network,
          status: 0
        })
      }
    })
  })
}

function request(opt) {
  return rawRequest(opt).catch((err) => {
    // 401：token 失效 → 清 token 重登一次后重放（只重试一次）。
    // auth:false 的端点（wx-login/dev-login 本身就是登录端点）绝不能再进 login()：
    // 否则 wx-login 返回 401（如 code 无效）会拿到自己所在的 loginPromise 自等死锁。
    if (err && err.status === 401 && !opt._retried && opt.auth !== false) {
      clearToken()
      return login()
        .then(
          // 重放仍走 request()：再 401 / 网络错误都按常规路径处理，不在这里吞掉
          () => request(Object.assign({}, opt, { _retried: true })),
          () => {
            // 重登本身失败（服务不可用 / 网络不通）：提示「登录失败」，别把原始 401 的
            // 「登录已过期」甩给从没登录过的用户
            const loginErr = { code: 'login_failed', message: ERROR_TEXT.login_failed, status: 0 }
            if (!opt.silent) toastError(loginErr)
            throw loginErr
          }
        )
    }
    if (!opt.silent) toastError(err)
    throw err
  })
}

function get(path, data, opt) {
  return request(Object.assign({ path: path, method: 'GET', data: data }, opt || {}))
}

function post(path, data, opt) {
  return request(Object.assign({ path: path, method: 'POST', data: data || {} }, opt || {}))
}

function put(path, data, opt) {
  return request(Object.assign({ path: path, method: 'PUT', data: data || {} }, opt || {}))
}

/* ---------------- 登录 ---------------- */

function wxLogin() {
  return new Promise((resolve, reject) => {
    wx.login({
      success: (res) => {
        if (!res.code) {
          reject({ code: 'wx_login_failed', message: '微信登录失败' })
          return
        }
        post('/v1/auth/wx-login', { code: res.code }, { auth: false, silent: true })
          .then(resolve)
          .catch(reject)
      },
      fail: () => reject({ code: 'wx_login_failed', message: '微信登录失败' })
    })
  })
}

function devLogin() {
  return post('/v1/auth/dev-login', { device_id: getDeviceId() }, { auth: false, silent: true })
}

let loginPromise = null

/**
 * 登录：优先 wx-login（服务端走 code2session）；
 * 未配置 WX_APPID 时服务端返回 503 wx_disabled，自动降级 dev-login（服务端需开 ALLOW_DEV_LOGIN）。
 */
function login() {
  if (loginPromise) return loginPromise
  loginPromise = new Promise((resolve, reject) => {
    wxLogin()
      .then((res) => {
        setToken(res.token)
        invalidate() // 换了登录态，上一份用户数据缓存作废
        resolve(res)
      })
      .catch((err) => {
        // 仅当服务端未配置微信登录（503 wx_disabled）才降级 dev-login；其它失败
        // （code 无效 / 微信侧超时 / 网络不通）直接抛出，别用 dev-login 掩盖真实错误
        // （配了 WX_APPID 时 dev-login 必然 403）。
        // 审查 F-07：dev-login 兜底只允许开发版（体验版/正式版/审核版一律不降级，
        // 防止服务端误配或返回 wx_disabled 时线上用户拿到 dev token）。
        let envVersion = ''
        try {
          envVersion = ((wx.getAccountInfoSync() || {}).miniProgram || {}).envVersion || ''
        } catch (e) { /* 取不到按非开发版处理 */ }
        if (!err || err.code !== 'wx_disabled' || envVersion !== 'develop') {
          reject(err)
          return
        }
        devLogin()
          .then((res) => {
            setToken(res.token)
            invalidate()
            resolve(res)
          })
          .catch((err) => reject(err))
      })
  })
  loginPromise
    .catch(() => {})
    .then(() => {
      loginPromise = null
    })
  return loginPromise
}

function ensureLogin() {
  if (getToken()) {
    return Promise.resolve({ token: getToken() })
  }
  return login()
}

/* ---------------- multipart（多段音频） ---------------- */

function encodeUtf8(str) {
  const s = String(str == null ? '' : str)
  const bytes = []
  for (let i = 0; i < s.length; i++) {
    let c = s.charCodeAt(i)
    if (c < 0x80) {
      bytes.push(c)
    } else if (c < 0x800) {
      bytes.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f))
    } else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
      const c2 = s.charCodeAt(i + 1)
      if (c2 >= 0xdc00 && c2 <= 0xdfff) {
        const cp = 0x10000 + ((c - 0xd800) << 10) + (c2 - 0xdc00)
        bytes.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3f), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f))
        i++
        continue
      }
      bytes.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f))
    } else {
      bytes.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f))
    }
  }
  return new Uint8Array(bytes)
}

function concatChunks(chunks) {
  let total = 0
  for (let i = 0; i < chunks.length; i++) total += chunks[i].length
  const out = new Uint8Array(total)
  let offset = 0
  for (let i = 0; i < chunks.length; i++) {
    out.set(chunks[i], offset)
    offset += chunks[i].length
  }
  return out.buffer
}

/**
 * 组装 multipart/form-data（支持同名字段重复出现，例如多段 audio）。
 */
function buildMultipart(boundary, fields, files) {
  const chunks = []
  const push = (s) => chunks.push(encodeUtf8(s))
  fields.forEach((f) => {
    push('--' + boundary + '\r\n')
    push('Content-Disposition: form-data; name="' + f.name + '"\r\n\r\n')
    push(f.value)
    push('\r\n')
  })
  files.forEach((f) => {
    push('--' + boundary + '\r\n')
    push(
      'Content-Disposition: form-data; name="' + f.name + '"; filename="' + f.filename + '"\r\n'
    )
    push('Content-Type: ' + (f.type || 'application/octet-stream') + '\r\n\r\n')
    chunks.push(f.data)
    push('\r\n')
  })
  push('--' + boundary + '--\r\n')
  return concatChunks(chunks)
}

/**
 * 提交录音：多段 mp3 + 合并文本 + 客户端时长。
 * @param {number} roundId
 * @param {{segments:Array<{tempFilePath:string}>, transcript:string, durationSec:number}} payload
 */
function finishRound(roundId, payload) {
  const fs = wx.getFileSystemManager()
  const files = []
  const segments = payload.segments || []
  for (let i = 0; i < segments.length; i++) {
    const path = segments[i] && segments[i].tempFilePath
    if (!path) continue
    let buffer = null
    try {
      buffer = fs.readFileSync(path)
    } catch (e) {
      buffer = null
    }
    if (!buffer) continue
    // T3.2（2026-12-13）：客户端段是 44B 头 wav（pcm 裸流）；按扩展名给 MIME，
    // 兜底 mp3（老草稿/落盘失败回退 temp 裸流时服务端会明确 422，不会误报时长）
    const isWav = /\.wav$/i.test(path)
    files.push({
      name: 'audio',
      filename: 'segment_' + (i + 1) + (isWav ? '.wav' : '.mp3'),
      type: isWav ? 'audio/wav' : 'audio/mpeg',
      data: new Uint8Array(buffer)
    })
  }
  if (!files.length) {
    const err = { code: 'audio_required', message: ERROR_TEXT.audio_required, status: 0 }
    toastError(err)
    return Promise.reject(err)
  }
  const boundary = '----speakup' + Date.now().toString(16)
  const body = buildMultipart(
    boundary,
    [
      { name: 'transcript', value: payload.transcript || '' },
      { name: 'client_duration_sec', value: String(Math.round(payload.durationSec || 0)) }
    ],
    files
  )
  return request({
    path: '/v1/practice/rounds/' + roundId + '/finish',
    method: 'POST',
    data: body,
    header: { 'content-type': 'multipart/form-data; boundary=' + boundary },
    timeout: 60000,
    silent: true
  })
}

/* ---------------- 接口清单 ---------------- */

function unwrap(res, key) {
  if (res && typeof res === 'object' && res[key] !== undefined) return res[key]
  return res
}

// GET 一律 silent：各页面都有自己的失败态与重试，请求层不替它们弹 toast
const SILENT = { silent: true }

/* ---------------- 在途合并 + 短缓存 ----------------
 * 首页 / 成长 / 我的 每次 onShow 都会刷新，一轮切下来要打 7 个请求（summary 重复 3 次）。
 * - 在途合并：同一个 GET 没回来之前再调，复用同一个 Promise。
 * - 短缓存：ttl 内直接返回上次结果；写操作成功后按前缀失效（见 invalidate）。
 * - 下拉刷新传 { fresh: true }，跳过缓存读（仍合并 in-flight）。
 */
const inflight = {}
const mem = {}
const TTL_CONTENT = 60 * 1000 // 题库内容：缩短为1分钟，使后台调整题目顺序后更快生效
const TTL_USER = 15 * 1000 // 用户数据：额度 / 打卡 / 记录

let gen = 0 // 全局代次：每失效一次 +1。失效之前发出的在途请求，回来的是「写前数据」
const inflightGen = {}

/* ---------------- 批B：内容型公开端点（无鉴权） ----------------
 * app-config：界面文案 override + 启动公告。60s 内存缓存 + inflight 去重，
 * 失败不缓存不提示（文案回落客户端内置默认，公告下次启动再查）。
 * agreements：三份协议全文，协议页打开时实时拉（无缓存）。
 */
let appConfigCache = { at: 0, data: null }
let appConfigInflight = null

function getAppConfig() {
  const now = Date.now()
  if (appConfigCache.data && now - appConfigCache.at < 60 * 1000) {
    return Promise.resolve(appConfigCache.data)
  }
  if (appConfigInflight) return appConfigInflight
  appConfigInflight = rawRequest({ path: '/v1/app-config', auth: false })
    .then(
      (data) => {
        appConfigInflight = null
        appConfigCache = { at: Date.now(), data: data }
        return data
      },
      (err) => {
        appConfigInflight = null
        throw err
      }
    )
  return appConfigInflight
}

function getAgreements() {
  return rawRequest({ path: '/v1/agreements', auth: false })
}

function cachedGet(path, data, ttl, opt) {
  const key = path + '|' + JSON.stringify(data || null)
  const hit = mem[key]
  if (ttl > 0 && !(opt && opt.fresh) && hit && Date.now() - hit.at < ttl) return Promise.resolve(hit.data)
  // 失效之后不再复用旧的在途请求：它拿到的是写操作之前的数据
  if (inflight[key] && inflightGen[key] === gen) return inflight[key]
  const g = gen
  const p = get(path, data, SILENT).then(
    (res) => {
      if (inflight[key] === p) delete inflight[key]
      // 请求期间发生过写操作：这份结果不回写缓存（否则「开始计划」后 15 秒内仍显示没开始）
      if (g === gen && ttl > 0 && res && !res.error) mem[key] = { at: Date.now(), data: res }
      return res
    },
    (err) => {
      if (inflight[key] === p) delete inflight[key]
      throw err
    }
  )
  inflight[key] = p
  inflightGen[key] = g
  return p
}

/** 让缓存失效：写操作成功后调用；prefix 为空时全部失效 */
function invalidate(prefix) {
  const match = (k) => !prefix || k.indexOf(prefix) === 0
  Object.keys(mem).forEach((k) => {
    if (match(k)) delete mem[k]
  })
  Object.keys(inflight).forEach((k) => {
    if (match(k)) delete inflight[k]
  })
  gen += 1
}
// 自动化测试钩子：故障注入用例之间需要清掉上一次的缓存
wx.__suInvalidateCache = invalidate

const after = (prefix) => (res) => {
  invalidate(prefix)
  return res
}

const api = {
  BASE_URL: BASE_URL,
  getToken: getToken,
  setToken: setToken,
  clearToken: clearToken,
  getDeviceId: getDeviceId,
  request: request,
  get: get,
  post: post,
  put: put,
  rawRequest: rawRequest,
  login: login,
  ensureLogin: ensureLogin,
  toastError: toastError,
  unwrap: unwrap,
  invalidate: invalidate,

  health() {
    return get('/healthz', null, { auth: false, silent: true })
  },

  me(opt) {
    return cachedGet('/v1/me', null, TTL_USER, opt).then((res) => unwrap(res, 'user') || res)
  },
  updateMe(nickname) {
    return put('/v1/me', { nickname: nickname })
      .then(after('/v1/me'))
      .then((res) => unwrap(res, 'user') || res)
  },

  // 随机昵称（需求1 01，2026-12-18）：改名弹层「换一个」，服务端词池与注册分配同源
  randomNickname(opt) {
    return get('/v1/nickname/random', null, opt || SILENT).then((res) => unwrap(res, 'nickname') && res)
  },

  // 意见反馈（需求三，2026-12-18）：单图上传 → {key}；提交单体引 key。
  // 传图沿用 finish 的手工 multipart（wx.request + ArrayBuffer）：uploadFile 域名分类
  // 未配置也能跑（request 域名早已配置），与现有产线同构。
  uploadFeedbackImage(filePath) {
    return new Promise((resolve, reject) => {
      const fsm = wx.getFileSystemManager()
      fsm.readFile({
        filePath: filePath,
        success: (readRes) => {
          const extMatch = String(filePath).toLowerCase().match(/\.(jpe?g|png|webp)$/)
          const ext = extMatch ? '.' + extMatch[1] : '.jpg'
          const boundary = '----speakup' + Date.now().toString(16)
          const body = buildMultipart(boundary, [], [
            {
              name: 'image',
              filename: 'feedback' + ext,
              type: ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg',
              data: new Uint8Array(readRes.data)
            }
          ])
          request({
            path: '/v1/feedback/image',
            method: 'POST',
            data: body,
            header: { 'content-type': 'multipart/form-data; boundary=' + boundary },
            timeout: 30000,
            silent: true
          })
            .then((res) => resolve(unwrap(res, 'key') && res))
            .catch(reject)
        },
        fail: () => {
          const err = { code: 'bad_image', message: '截图读取失败，请重试', status: 0 }
          toastError(err)
          reject(err)
        }
      })
    })
  },

  submitFeedback(payload) {
    return post('/v1/feedback', payload, { silent: true })
  },
  logout() {
    return post('/v1/auth/logout', {}, { silent: true }).then(() => {
      invalidate()
      clearToken()
    })
  },

  home(opt) {
    return cachedGet('/v1/home', null, TTL_USER, opt)
  },

  // 批次D：门禁状态（客户端启动/回首页时拉取，按态渲染未激活卡）
  gate(opt) {
    return cachedGet('/v1/gate', null, TTL_USER, opt)
  },

  // 随机抽题永远不走缓存
  randomTopic(excludeId) {
    return get('/v1/topics/random', excludeId ? { exclude: excludeId } : {}, SILENT).then((res) =>
      unwrap(res, 'topic')
    )
  },

  // 换一题（PRD v2 §2）：服务端从专属题池换（排除当前题不紧邻重复），结果保持到再次换题或次日
  swapDaily() {
    return post('/v1/content/daily/swap', {}, SILENT).then((res) => unwrap(res, 'daily'))
  },

  /** 今日推荐预取队列（沉浸式滑动换题）：只读预取下一批候选题，服务端不落库。
   *  滑动时直接用队列里的题上屏（0 等待），滑完再调 commitDaily 落库。
   *  失败不阻断：调用方回落到老路径（swapDaily）。 */
  dailyQueue(n) {
    return get('/v1/content/daily/queue', n ? { n: n } : {}, SILENT).then((res) => {
      const q = (res && res.queue) || []
      return Array.isArray(q) ? q : []
    })
  },

  /** 确认换题：把队列里的这道题落进服务端 user_daily（滑动确认后调）。 */
  commitDaily(daily) {
    const d = daily || {}
    return post('/v1/content/daily/commit', { module: d.module || 'topic', id: d.id }, SILENT).then(
      (res) => (res && res.ok ? true : false)
    )
  },
  /** 龙哥需求 11：上报进入某模块题库的时间（New 提醒基准）。
   *  键口径：topic / story / scene:<大类名>；fire-and-forget，失败不阻断跳转 */
  moduleVisit(module) {
    return post('/v1/modules/visit', { module: module }, SILENT)
  },
  /** 龙哥需求 12：自选材料导入预检——服务端审核词表前置检查，违规返回 422 material_violation
   *  （details = 六类违规命中摘要）；接口不可用时调用方静默放行（finish 时服务端仍兜底） */
  // 预检同时传 title + article（审查 A3：服务端双查标题与正文，只传 article 会放行违规标题）
  materialCheck(title, article) {
    // 预检通过返回 {ok:true}——归一成 true，调用处用严格等值判 happy path（审查修正：
    // 直接透传会让「pass !== true」把预检通过的正路堵死，导入功能整体失效）
    return post('/v1/materials/check', { title: title || '', article: article }, SILENT).then(() => true)
  },
  topic(id, opt) {
    return cachedGet('/v1/topics/' + id, null, TTL_CONTENT, opt).then((res) => unwrap(res, 'topic'))
  },
  stories(opt) {
    return cachedGet('/v1/stories', null, TTL_CONTENT, opt).then((res) => unwrap(res, 'stories') || [])
  },
  story(id, opt) {
    return cachedGet('/v1/stories/' + id, null, TTL_CONTENT, opt).then((res) => unwrap(res, 'story'))
  },
  scenes(opt) {
    return cachedGet('/v1/scenes', null, TTL_CONTENT, opt).then((res) => unwrap(res, 'scenes') || [])
  },
  sceneCategories(opt) {
    return cachedGet('/v1/scene-categories', null, TTL_CONTENT, opt).then(
      (res) => unwrap(res, 'scene_categories') || []
    )
  },
  templateCurrent(opt) {
    return cachedGet('/v1/templates/current', null, TTL_CONTENT, opt).then((res) => unwrap(res, 'template'))
  },

  // 自选材料（PRD §2.2）：refId<=0 时带 title/article（服务端校验 30–800 非空白字符）
  createRound(module, refId, custom, src) {
    const body = { module: module, ref_id: Number(refId) }
    const c = custom || {}
    if (Number(refId) <= 0) {
      body.title = String(c.title || '')
      body.article = String(c.article || '')
    }
    // 来源路由（PRD v2 §10）：今日推荐入口 src=daily，服务端白名单落 rounds.source
    if (src === 'daily') body.source = 'daily'
    return post('/v1/practice/rounds', body, SILENT).then((res) => unwrap(res, 'round'))
  },
  abandonRound(roundId) {
    return post('/v1/practice/rounds/' + roundId + '/abandon', {}, { silent: true })
  },
  finishRound: finishRound,
  reviewRound(roundId) {
    return post('/v1/practice/rounds/' + roundId + '/review', {}, { silent: true, timeout: 30000 }).then(
      after('/v1/')
    )
  },
  // 轮询单个轮次：永远拿最新状态
  getRound(roundId) {
    return get('/v1/practice/rounds/' + roundId, null, { silent: true })
  },
  /**
   * 回听音频（PRD §3 拍板⑥，报告页用）：音频端点要 Authorization 头，
   * InnerAudioContext.src 带不了 token——先 downloadFile 落临时文件再本地播。
   * @param {number} roundId
   * @param {number} n 第几段（1 起）
   * @returns {Promise<string>} 本地临时文件路径
   */
  downloadRoundAudio(roundId, n) {
    const dl = (retried) =>
      new Promise((resolve, reject) => {
        const header = {}
        const token = getToken()
        if (token) header.Authorization = 'Bearer ' + token
        wx.downloadFile({
          url: BASE_URL + '/v1/practice/rounds/' + roundId + '/audio/' + n,
          header: header,
          timeout: 20000,
          success: (res) => {
            if (res.statusCode >= 200 && res.statusCode < 300 && res.tempFilePath) {
              resolve(res.tempFilePath)
              return
            }
            // 审查 F-41：原生 downloadFile 绕开 request() 封装，401 时同样清 token 重登后重试一次
            if (res.statusCode === 401 && !retried) {
              clearToken()
              login().then(
                () => dl(true).then(resolve, reject),
                () =>
                  reject({
                    code: 'login_failed',
                    message: ERROR_TEXT.login_failed,
                    status: 0
                  })
              )
              return
            }
            reject({
              code: 'audio_not_found',
              message: '音频不存在',
              status: res.statusCode
            })
          },
          fail: (e) => {
            const isTimeout = e && /timeout/i.test(e.errMsg || '')
            reject({
              code: isTimeout ? 'timeout' : 'network',
              message: isTimeout ? ERROR_TEXT.timeout : ERROR_TEXT.network,
              status: 0
            })
          }
        })
      })
    return dl(false)
  },
  checkinRound(roundId) {
    return post('/v1/practice/rounds/' + roundId + '/checkin', {}, { silent: true }).then(after('/v1/'))
  },

  quota(opt) {
    return cachedGet('/v1/quota', null, TTL_USER, opt)
  },
  growthSummary(month, opt) {
    return cachedGet('/v1/growth/summary', month ? { month: month } : null, TTL_USER, opt)
  },
  growthHistory(module, opt) {
    return cachedGet('/v1/growth/history', module ? { module: module } : null, TTL_USER, opt)
  },
  // 「已练」= 完成打卡（2026-12-07 龙哥拍板）：返回打卡过的题目 ref_id 集合（日历用）
  growthCheckins(module, opt) {
    return cachedGet('/v1/growth/checkins', module ? { module: module } : null, TTL_USER, opt)
  },
  // 「已练」= 完成点评（需求 15/T3.3 · 2026-12-13）：reviewed 即算，不要求打卡；
  // 题库列表的已练筛选/标记从本接口取数（checkins 继续供日历/成长统计）
  growthPracticed(module, opt) {
    return cachedGet('/v1/growth/practiced', module ? { module: module } : null, TTL_USER, opt)
  },
  // 小类目（PRD v2 §3 批3）：服务端已滤空类目；module ∈ topic/story/scene；
  // 批4 场景库两级化：parent 传大类 ID 拉二级小类目
  categories(module, parent, opt, board) {
    const q = {}
    if (module) q.module = module
    if (parent) q.parent = String(parent)
    if (board) q.board = board
    return cachedGet('/v1/categories', Object.keys(q).length ? q : null, TTL_CONTENT, opt)
  },
  nextEncouragement() {
    return get('/v1/growth/encouragement/next', null, SILENT).then((res) => unwrap(res, 'text') || '')
  },

  redeem(code) {
    // 兑换改会员状态（/v1/me）+ 次数（/v1/quota）：前缀失效一并覆盖
    return post('/v1/member/redeem', { code: code }, { silent: true }).then(after('/v1/'))
  },
  subscription(templateId, accepted) {
    return post(
      '/v1/subscriptions',
      { template_id: templateId, accepted: !!accepted },
      { silent: true }
    )
  },
  // 批B（2026-12-16）：界面文案 override + 启动公告（公开端点，60s 缓存 + inflight 去重）
  getAppConfig,
  // 三份协议全文（公开端点，协议页打开实时拉）
  getAgreements
}

module.exports = api
