/**
 * utils/ref.js · 内容归一化 + 按模块拉取练习素材
 * 把服务端不同模块的字段统一成一个 practice snapshot，页面只认 snapshot。
 */
const api = require('./api')
const session = require('./session')

function parseJsonArray(value) {
  if (!value) return []
  if (Object.prototype.toString.call(value) === '[object Array]') return value
  try {
    const arr = JSON.parse(value)
    return Object.prototype.toString.call(arr) === '[object Array]' ? arr : []
  } catch (e) {
    return []
  }
}

function normalizeTags(tags) {
  // 去重：tag 列表用 *this 当 wx:key，重复项会触发重复 key 告警
  const uniq = (arr) => arr.filter((t, i) => arr.indexOf(t) === i)
  const arr = parseJsonArray(tags)
  if (arr.length) return uniq(arr.map((t) => String(t))).slice(0, 4)
  if (typeof tags === 'string' && tags.trim()) {
    return uniq(
      tags
        .split(/[,，\s]+/)
        .filter((t) => !!t)
    ).slice(0, 4)
  }
  return []
}

function normalizeTopic(data, module) {
  return {
    module: module || 'topic',
    refId: data.id,
    title: data.title || '',
    // 后台可分别录入 title / body：准备页与录音页显示的是 body，缺省才回退 title
    body: data.body || data.title || '',
    tags: normalizeTags(data.tags),
    hint: data.hint || '',
    refAnswer: data.ref_answer || data.refAnswer || '',
    questions: [],
    level: data.level || '初级'
  }
}

function normalizeStory(data) {
  const paragraphs = parseJsonArray(data.content)
  return {
    module: 'story',
    refId: data.id,
    title: data.title || '',
    body: data.title || '',
    paragraphs: paragraphs,
    questions: parseJsonArray(data.questions),
    hint: '',
    refAnswer: data.ref_answer || '',
    level: data.level || '入门',
    readSeconds: data.read_seconds || 120,
    // 小类目名称（2026-12-10 对齐审计：复述准备页任务卡 tag，demo 逐字如「团队协作」）
    category: data.category || ''
  }
}

function normalizeScene(data) {
  return {
    module: 'scene',
    refId: data.id,
    title: data.title || '',
    body: data.description || '',
    opener: data.opener || '',
    tips: parseJsonArray(data.tips),
    hint: '',
    refAnswer: data.ref_answer || '',
    questions: [],
    level: '',
    // 大类透传：prep 页「换一题」按同大类抽（PRD 2.4 第 X / 总题数也按它归池）
    category: data.category || '',
    // 小类目名称（scene_job 库）：列表行展示用，题库筛选仍用 categoryId（龙哥 PR#2 v0.2.18 重接）
    subCategory: data.sub_category || ''
  }
}

function normalize(module, data) {
  if (!data) return null
  if (module === 'story') return normalizeStory(data)
  if (module === 'scene') return normalizeScene(data)
  return normalizeTopic(data, module)
}

/**
 * 按模块 + id 取素材（带内存缓存），失败抛错由页面处理。
 * @returns {Promise<object>} snapshot
 */
function loadRef(module, refId) {
  const id = Number(refId)
  const key = module + ':' + id
  const cached = session.getCachedRef(key)
  if (cached) return Promise.resolve(cached)

  if (module === 'story') {
    return api.story(id).then((data) => {
      const snap = normalize('story', data)
      if (snap) session.cacheRef(key, snap)
      return snap
    })
  }
  if (module === 'scene') {
    return api.scenes().then((list) => {
      let found = null
      for (let i = 0; i < list.length; i++) {
        if (Number(list[i].id) === id) {
          found = list[i]
          break
        }
      }
      const snap = normalize('scene', found)
      if (snap) session.cacheRef(key, snap)
      return snap
    })
  }
  return api.topic(id).then((data) => {
    const snap = normalize(module, data)
    if (snap) session.cacheRef(key, snap)
    return snap
  })
}

module.exports = {
  normalize: normalize,
  loadRef: loadRef,
  parseJsonArray: parseJsonArray,
  normalizeTags: normalizeTags
}
