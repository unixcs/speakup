const puppeteer = require('puppeteer-core');
const BASE = 'http://127.0.0.1:8060';
const sleep = ms => new Promise(r => setTimeout(r, ms));

const STORY_JOB = ['scene_job', 'scene_work', 'scene_public', 'scene_daily', 'scene_biz', 'scene_conflict'];
const ALL = STORY_JOB.concat(['stories', 'daily_pool', 'topics']);

// 求职面试格式的完整文本（触发复述总结板块拦截）
const JOB_TEXT = '标题：你觉得自己有什么优缺点\n场景描述：面试中段，面试官想要了解候选人自我认知\n面试官问：你觉得自己有什么优缺点？\n小类目：职业规划\n提示要点 1：优点贴合岗位、缺点真实不致命\n参考回应：我的优点是学习能力比较强……';
// 复述总结合法格式
const STORY_TEXT = '标题：最后一班公交车\n正文：深夜末班车，司机等一位迟到乘客…\n小类目：日常沟通\n引导讲述关键点1：这段文字讲了什么？';
// 求职面试合法格式（占位符 opener 会用各板块实际标签替换）
function jobValid(opener) {
  return '标题：为什么选择我们公司\n场景描述：交流进行到中段，聊到求职动机。\n' + opener + '：为什么选择我们公司？\n小类目：职业规划\n提示要点1：岗位匹配度\n参考回应：我从三个方面考虑……';
}
// 标签类合法格式
const TAG_TEXT = '标题：压力最大的时候怎么减压\n标签：情绪、观点';

(async () => {
  const login = await fetch(BASE + '/admin/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }).then(r => r.json());
  const browser = await puppeteer.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: 'new', args: ['--no-sandbox', '--disable-gpu'] });
  const page = await browser.newPage();
  await page.setViewport({ width: 1500, height: 950 });
  const jsErrors = [];
  page.on('pageerror', e => jsErrors.push(String(e)));
  await page.evaluateOnNewDocument(t => { try { localStorage.setItem('speakup_admin_token', t); } catch (e) {} }, login.token);
  const fail = [];
  const ok = (name, cond, extra) => { console.log((cond ? '✅' : '❌') + ' ' + name + (extra ? ' — ' + extra : '')); if (!cond) fail.push(name); };

  // 打开输入弹窗 → 填文本 → 点识别 → 返回结果状态
  async function runAutotag(text) {
    await page.evaluate(() => { const b = document.querySelector('[data-action="qt-autotag"]'); if (b) b.click(); });
    await sleep(100);
    await page.evaluate(t => { const ta = document.querySelector('#autotagText'); if (ta) { ta.value = t; ta.dispatchEvent(new Event('input', { bubbles: true })); } }, text);
    await page.evaluate(() => { const b = document.querySelector('[data-action="autotag-run"]'); if (b) b.click(); });
    await sleep(200);
    return page.evaluate(() => {
      const errBox = document.querySelector('#modalRoot .format-err-box');
      const preview = document.querySelector('#modalRoot .modal.recog .batch-preview');
      const inputTa = document.querySelector('#autotagText');
      return {
        blocked: !!errBox,
        errText: errBox ? errBox.textContent : '',
        hasPreview: !!preview,
        retained: inputTa ? inputTa.value : '',
        incompleteRows: preview ? preview.querySelectorAll('tr.row-incomplete').length : 0
      };
    });
  }
  async function closeModal() {
    await page.evaluate(() => { const b = document.querySelector('#modalRoot [data-action="close-modal"]'); if (b) b.click(); });
    await sleep(80);
  }
  async function goto(key) {
    await page.goto(BASE + '/admin/#/' + key, { waitUntil: 'networkidle2' });
    await sleep(260);
  }

  // 1) 复述总结：粘贴求职面试格式 → 拦截 + 错误块列出外来字段
  await goto('stories');
  let r = await runAutotag(JOB_TEXT);
  ok('复述总结 拦截求职面试格式', r.blocked && !r.hasPreview, `blocked=${r.blocked}`);
  ok('错误块列出「场景描述/参考回应」', /场景描述/.test(r.errText) && /参考回应/.test(r.errText) && /面试官问/.test(r.errText));
  ok('错误块给出复述总结正确格式', /正文/.test(r.errText) && /引导讲述关键点/.test(r.errText));
  ok('拦截后原文保留', /你觉得自己有什么优缺点/.test(r.retained));
  // 截图
  await page.screenshot({ path: 'C:/Users/Administrator/WorkBuddy/2026-12-10-22-15-29/speakup/tests/shots/format_strict_block.png', fullPage: false });
  await closeModal();

  // 2) 复述总结：合法格式 → 正常识别进入预览
  await goto('stories');
  r = await runAutotag(STORY_TEXT);
  ok('复述总结 合法格式正常识别', !r.blocked && r.hasPreview, `blocked=${r.blocked}`);

  // 3) 求职面试：粘贴复述总结格式 → 拦截
  await goto('scene_job');
  r = await runAutotag(STORY_TEXT);
  ok('求职面试 拦截复述总结格式', r.blocked && !r.hasPreview, `blocked=${r.blocked}`);
  ok('错误块列出「正文/引导讲述关键点」', /正文/.test(r.errText) && /引导讲述关键点/.test(r.errText));
  await closeModal();

  // 4) 求职面试：合法格式 → 正常识别
  await goto('scene_job');
  r = await runAutotag(jobValid('面试官问'));
  ok('求职面试 合法格式正常识别', !r.blocked && r.hasPreview, `blocked=${r.blocked}`);

  // 5) 标签类板块：粘贴 story 格式 → 拦截
  for (const [key, name] of [['daily_pool', '今日推荐'], ['topics', '随机话题']]) {
    await goto(key);
    r = await runAutotag(STORY_TEXT);
    ok(name + ' 拦截 story 格式', r.blocked && !r.hasPreview, `blocked=${r.blocked}`);
    await closeModal();
    await goto(key);
    r = await runAutotag(TAG_TEXT);
    ok(name + ' 合法格式正常识别', !r.blocked && r.hasPreview, `blocked=${r.blocked}`);
  }

  // 6) 六场景 opener 动态字段：各自合法 opener 不被误拦
  const openers = { scene_job: '面试官问', scene_work: '对方问', scene_public: '现场要求', scene_daily: '对方问', scene_biz: '合作方问', scene_conflict: '对方说' };
  for (const key of STORY_JOB) {
    await goto(key);
    r = await runAutotag(jobValid(openers[key]));
    ok(key + ' 动态opener合法格式通过', !r.blocked && r.hasPreview, `blocked=${r.blocked}`);
  }

  // 7) 缺要素拦截仍生效（求职面试去掉参考回应 → 标红）
  await goto('scene_job');
  const incomplete = '标题：测试缺要素\n场景描述：只有场景描述\n面试官问：问题？\n小类目：职业规划\n提示要点1：要点';
  r = await runAutotag(incomplete);
  ok('缺要素题仍标红拦截', !r.blocked && r.hasPreview && r.incompleteRows >= 1, `incompleteRows=${r.incompleteRows}`);

  ok('0 JS 报错', jsErrors.length === 0, jsErrors.join(' | '));

  console.log('\n===== 失败项 ' + fail.length + ' =====');
  fail.forEach(f => console.log(' - ' + f));
  await browser.close();
  process.exit(fail.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
