// 求职面试 / 复述总结「自动识别题目」解析函数测试
// 直接从 server/web/admin/admin.js 抽取 parseRecognizedStories，避免与线上实现漂移
const fs = require('fs');
const path = require('path');

const JS = path.join(__dirname, '..', 'server', 'web', 'admin', 'admin.js');
const src = fs.readFileSync(JS, 'utf8');

function extractFn(name) {
  const start = src.indexOf('function ' + name + '(');
  if (start < 0) throw new Error('未找到函数 ' + name);
  let i = src.indexOf('{', start), depth = 0, inStr = null, esc = false;
  for (; i < src.length; i++) {
    const c = src[i];
    if (inStr) {
      if (esc) { esc = false; continue; }
      if (c === '\\') { esc = true; continue; }
      if (c === inStr) inStr = null;
      continue;
    }
    if (c === '"' || c === "'" || c === '`') { inStr = c; continue; }
    if (c === '/' && src[i + 1] === '/') { i = src.indexOf('\n', i); continue; }
    if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth === 0) break; }
  }
  return src.slice(start, i + 1);
}

const fnSrc = extractFn('parseRecognizedStories');
const parse = new Function('return ' + fnSrc)();

const cases = [];

// 1. 标准标签格式（面试官问 + 单行参考回应）
cases.push({
  name: 'A 标准标签格式（参考回应单行）',
  text: [
    '标题：为什么选择我们公司',
    '场景描述：面试进行到中段，面试官问到求职动机，前面已聊过你的项目经历。',
    '面试官问：为什么选择我们公司？',
    '小类目：职业规划',
    '提示要点1：先讲岗位匹配度',
    '提示要点2：再讲团队与产品方向',
    '提示要点3：最后给一个具体例子',
    '参考回应：我从三个方面考虑，第一是岗位匹配，第二是团队方向，第三是成长空间。'
  ].join('\n'),
  expect: 1,
  want: {
    title: '为什么选择我们公司', category: '职业规划', opener: '为什么选择我们公司？',
    questions: ['先讲岗位匹配度', '再讲团队与产品方向', '最后给一个具体例子'],
    body_contains: ['面试进行到中段']
  }
});

// 2. 参考回应多段（中间空行）—— 长答案的常见写法
cases.push({
  name: 'B 参考回应分多段（段落之间有空行）',
  text: [
    '标题：说说你最大的缺点',
    '场景描述：面试官想看你是否有自我认知。',
    '面试官问：说说你最大的缺点？',
    '小类目：自我介绍',
    '提示要点1：挑真实但不致命的缺点',
    '参考回应：我过去在公开表达上比较紧张，开会发言容易准备过度。',
    '',
    '后来我主动承担了两次项目汇报，把发言拆成提纲，情况有明显改善。',
    '',
    '现在我能比较自然地在十几人的场合讲清楚方案。'
  ].join('\n'),
  expect: 1,
  want: { title: '说说你最大的缺点', opener: '说说你最大的缺点？', questions: ['挑真实但不致命的缺点'], ref_contains: ['我过去在公开表达上比较紧张', '后来我主动承担了两次项目汇报', '现在我能比较自然'] }
});

// 3. 竖线单行（含面试官问）
cases.push({
  name: 'C 一行竖线格式（含面试官问）',
  text: '标题：你怎么看待加班｜场景描述：面试尾声，聊到工作强度。｜面试官问：你怎么看待加班？｜小类目：薪资与反问｜提示要点1：先确认岗位节奏｜提示要点2：说明自己的边界',
  expect: 1,
  want: { title: '你怎么看待加班', category: '薪资与反问', opener: '你怎么看待加班？', questions: ['先确认岗位节奏', '说明自己的边界'] }
});

// 4. 竖线单行（完整 8 段，含参考回应）
cases.push({
  name: 'D 一行竖线格式（含参考回应）',
  text: '标题：你的职业规划｜场景描述：面试官关心稳定性。｜小类目：职业规划｜提示要点1：一年内｜提示要点2：三年内｜面试官问：你的职业规划是什么？｜参考回应：短期先把业务吃透。',
  expect: 1,
  want: { title: '你的职业规划', category: '职业规划', opener: '你的职业规划是什么？', questions: ['一年内', '三年内'], ref_answer: '短期先把业务吃透。' }
});

// 5. 无标签纯文本（首行标题 + 后续段落）
cases.push({
  name: 'E 无标签纯文本（首行即标题）',
  text: [
    '为什么选择我们公司',
    '面试进行到中段，面试官问到求职动机。',
    '为什么选择我们公司？'
  ].join('\n'),
  expect: 1
});

// 6. 使用「题目标题：」前缀（照抄 Excel 表头习惯）
cases.push({
  name: 'F 「题目标题：」前缀（照抄 Excel 表头）',
  text: [
    '题目标题：为什么选择我们公司',
    '场景描述：面试中段。',
    '小类目：职业规划'
  ].join('\n'),
  expect: 1,
  want: { title: '为什么选择我们公司', category: '职业规划' }
});

// 7. 两道题连续（中间空行），第二道只有标题+场景+要点
cases.push({
  name: 'G 两道题连续',
  text: [
    '标题：自我介绍',
    '场景描述：开场第一问。',
    '小类目：自我介绍',
    '提示要点1：三十秒版本',
    '',
    '标题：你还有什么问题问我',
    '场景描述：面试收尾。',
    '小类目：薪资与反问',
    '提示要点1：问团队分工'
  ].join('\n'),
  expect: 2
});

// 8. 参考回应里带编号列表（1. 2. 3.）
cases.push({
  name: 'H 参考回应含编号列表',
  text: [
    '标题：你怎么处理冲突',
    '场景描述：行为面试题。',
    '小类目：经历与项目',
    '提示要点1：先讲事实',
    '参考回应：',
    '1. 先私下沟通，了解对方诉求。',
    '2. 把分歧点写成清单，逐条对齐。',
    '3. 最后请上级拍板风险项。'
  ].join('\n'),
  expect: 1,
  want: { title: '你怎么处理冲突', questions: ['先讲事实'], ref_contains: ['1. 先私下沟通', '3. 最后请上级拍板风险项。'] }
});

// 9. 字段顺序错乱（参考回应在提示要点之前）
cases.push({
  name: 'I 字段顺序错乱（参考回应在提示要点前）',
  text: [
    '标题：你为什么离开上一家公司',
    '场景描述：面试官关心离职原因。',
    '参考回应：主要是想找一个更贴近业务的岗位。',
    '小类目：职业规划',
    '提示要点1：讲发展不讲抱怨'
  ].join('\n'),
  expect: 1,
  want: { title: '你为什么离开上一家公司', ref_answer: '主要是想找一个更贴近业务的岗位。', questions: ['讲发展不讲抱怨'] }
});

// 10. 超过 10 道
cases.push({
  name: 'J 12 道题（上限 10）',
  text: Array.from({ length: 12 }, (_, i) => [
    '标题：题目' + (i + 1),
    '场景描述：场景' + (i + 1),
    '小类目：自我介绍'
  ].join('\n')).join('\n\n'),
  expect: 10
});

let pass = 0, fail = 0;
const lines = [];
lines.push('# 求职面试 · 自动识别题目 解析测试');
lines.push('');
lines.push('被测函数：`server/web/admin/admin.js` → `parseRecognizedStories`');
lines.push('测试脚本：`tests/recognize_story_test.js`');
lines.push('');

cases.forEach((c) => {
  let out, err = null;
  try { out = parse(c.text); } catch (e) { err = e.message; out = []; }
  const diffs = [];
  if (!err && out.length !== c.expect) diffs.push('题数 ' + out.length + '，应为 ' + c.expect);
  if (!err && c.want && out[0]) {
    const r = out[0];
    Object.keys(c.want).forEach((k) => {
      const w = c.want[k];
      if (k === 'ref_contains') {
        w.forEach((frag) => { if (String(r.ref_answer || '').indexOf(frag) < 0) diffs.push('参考回应缺少「' + frag + '」'); });
      } else if (k === 'body_contains') {
        w.forEach((frag) => { if (String(r.body || '').indexOf(frag) < 0) diffs.push('场景描述缺少「' + frag + '」'); });
      } else if (k === 'questions') {
        if (JSON.stringify(r.questions || []) !== JSON.stringify(w)) diffs.push('提示要点 ' + JSON.stringify(r.questions) + '，应为 ' + JSON.stringify(w));
      } else if (String(r[k] || '') !== String(w)) {
        diffs.push(k + ' = ' + JSON.stringify(String(r[k] || '')) + '，应为 ' + JSON.stringify(String(w)));
      }
    });
  }
  const ok = !err && diffs.length === 0;
  ok ? pass++ : fail++;
  lines.push('## ' + c.name + ' — ' + (ok ? '✅ 通过' : '❌ 不符'));
  lines.push('');
  lines.push('- 期望题数：' + c.expect + '；实际题数：' + out.length + (err ? '（异常：' + err + '）' : ''));
  if (diffs.length) diffs.forEach((d) => lines.push('- ⚠️ ' + d));
  out.forEach((r, i) => {
    lines.push('- 第 ' + (i + 1) + ' 题：');
    lines.push('  - title: `' + (r.title || '') + '`');
    lines.push('  - 场景描述/正文: `' + (r.body || '').replace(/\n/g, ' ⏎ ') + '`');
    lines.push('  - 小类目: `' + (r.category || '') + '`');
    lines.push('  - 面试官问: `' + (r.opener || '') + '`');
    lines.push('  - 提示要点: ' + JSON.stringify(r.questions));
    lines.push('  - 参考回应: `' + (r.ref_answer || '').replace(/\n/g, ' ⏎ ') + '`');
  });
  lines.push('');
});

lines.push('---');
lines.push('合计：通过 ' + pass + ' / ' + cases.length + '，不符 ' + fail);

const outFile = path.join(__dirname, 'recognize_story_test_result.md');
fs.writeFileSync(outFile, lines.join('\n'), 'utf8');
console.log(lines.join('\n'));
