const puppeteer = require('puppeteer-core');
const BASE = 'http://127.0.0.1:8060';
const sleep = ms => new Promise(r => setTimeout(r, ms));

const BOARDS = [
  ['scene_job', '求职面试'], ['scene_work', '职场沟通'], ['scene_public', '公开表达'],
  ['scene_daily', '日常聊天'], ['scene_biz', '商务对接'], ['scene_conflict', '冲突处理'],
  ['stories', '复述总结'], ['daily_pool', '今日推荐'], ['topics', '随机话题']
];

// story 板块（求职面试/六场景/复述总结）的识别文本：第 1 道齐全，第 2 道缺参考回应
const STORY_TEXT_COMPLETE =
  '标题：完整的题目\n场景描述：这是一段练习场景描述。\n面试官问：你怎么做？\n小类目：职业规划\n提示要点1：要点一\n参考回应：这是完整的参考回应内容。';
const STORY_TEXT_MISSING =
  '标题：缺要素的题目\n场景描述：这是一段练习场景描述。\n面试官问：你怎么做？\n小类目：职业规划\n提示要点1：要点一';
// 随机话题：按段解析，用「标题：/标签：」格式
const TAG_TEXT_COMPLETE = '标题：压力最大时怎么减压\n标签：情绪、观点';
const TAG_TEXT_MISSING = '标题：说说你看过的一部电影';
// 今日推荐：按行解析，用单行「题目，标签：...」格式
const DAILY_TEXT_COMPLETE = '压力最大时怎么减压，标签：情绪、观点';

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

  await page.goto(BASE + '/admin/', { waitUntil: 'networkidle2' });
  await sleep(200);

  // 录入文本 → 识别 → 返回预览信息
  async function runAutotag(text) {
    await page.evaluate(() => {
      const b = document.querySelector('[data-action="qt-autotag"]');
      if (b) b.click();
    });
    await sleep(150);
    await page.evaluate(t => {
      const ta = document.querySelector('#autotagText');
      if (ta) { ta.value = t; ta.dispatchEvent(new Event('input', { bubbles: true })); }
    }, text);
    await page.evaluate(() => {
      const b = document.querySelector('[data-action="autotag-run"]');
      if (b) b.click();
    });
    await sleep(250);
    return page.evaluate(() => {
      const modal = document.querySelector('#modalRoot .modal.recog');
      const footBtns = modal ? [...modal.querySelectorAll('.modal-foot button')] : [];
      return {
        hasModal: !!modal,
        backBtn: footBtns.some(b => b.textContent.trim() === '返回修改' && b.getAttribute('data-action') === 'autotag-back'),
        cancelBtn: footBtns.some(b => b.textContent.trim() === '取消'),
        incompleteRows: modal ? modal.querySelectorAll('tr.row-incomplete').length : 0,
        missTags: modal ? modal.querySelectorAll('.row-miss').length : 0,
        countText: modal ? ((modal.querySelector('.batch-count') || {}).textContent || '') : '',
        missTexts: modal ? [...modal.querySelectorAll('.row-miss')].map(x => x.textContent || '') : [],
        confirmText: modal ? ((modal.querySelector('#batchConfirmBtn') || {}).textContent || '') : ''
      };
    });
  }

  // 1) 求职面试：齐全题 + 缺参考回应题 → 1 行标红、按钮显示"确认上架 1 道"、无"取消"有"返回修改"
  await page.goto(BASE + '/admin/#/scene_job', { waitUntil: 'networkidle2' });
  await sleep(300);
  let r = await runAutotag(STORY_TEXT_COMPLETE + '\n\n' + STORY_TEXT_MISSING);
  ok('求职面试 识别预览打开', r.hasModal);
  ok('求职面试 底部为「返回修改」', r.backBtn && !r.cancelBtn, `返回修改=${r.backBtn} 取消=${r.cancelBtn}`);
  ok('求职面试 缺要素题标红 1 行', r.incompleteRows === 1, `标红=${r.incompleteRows}`);
  ok('求职面试 显示缺失字段提示', r.missTexts.length === 1 && /参考回应/.test(r.missTexts[0]), r.missTexts.join(' | '));
  ok('求职面试 确认按钮只算完整题', /确认上架\s*1\s*道/.test(r.confirmText), r.confirmText);

  // 2) 缺要素时点确认上架 → 被拦截（toast 报错，弹窗仍在）
  await page.evaluate(() => { const b = document.querySelector('#batchConfirmBtn'); if (b) b.click(); });
  await sleep(250);
  const blocked = await page.evaluate(() => ({
    modalStill: !!document.querySelector('#modalRoot .modal.recog'),
    toast: (document.querySelector('#toast') || document.querySelector('.toast') || {}).textContent || ''
  }));
  ok('缺要素 确认上架被拦截(弹窗仍在)', blocked.modalStill, blocked.toast.slice(0, 80));

  // 3) 返回修改 → 回到输入界面且回填原文
  await page.evaluate(() => { const b = document.querySelector('[data-action="autotag-back"]'); if (b) b.click(); });
  await sleep(200);
  const back = await page.evaluate(() => ({
    inputModal: !!document.querySelector('#modalRoot .modal.recog-input'),
    taText: (document.querySelector('#autotagText') || {}).value || ''
  }));
  ok('返回修改 回到输入界面', back.inputModal);
  ok('返回修改 回填原文', back.taText.indexOf('缺要素的题目') >= 0, `回填长度=${back.taText.length}`);

  // 4) 移除缺要素题 → 剩 1 道完整题 → 确认按钮变 1 道、无标红
  await page.evaluate(() => { const b = document.querySelector('[data-action="autotag-run"]'); if (b) b.click(); });
  await sleep(250);
  await page.evaluate(() => { const b = document.querySelector('tr.row-incomplete [data-action="auto-row-del"]'); if (b) b.click(); });
  await sleep(200);
  const afterDel = await page.evaluate(() => {
    const modal = document.querySelector('#modalRoot .modal.recog');
    return {
      incompleteRows: modal ? modal.querySelectorAll('tr.row-incomplete').length : 0,
      confirmText: modal ? ((modal.querySelector('#batchConfirmBtn') || {}).textContent || '') : ''
    };
  });
  ok('移除缺要素题后无标红', afterDel.incompleteRows === 0, `标红=${afterDel.incompleteRows}`);
  ok('移除后可上架 1 道', /确认上架\s*1\s*道/.test(afterDel.confirmText), afterDel.confirmText);
  // 关闭弹窗，避免影响下一板块
  await page.evaluate(() => { const b = document.querySelector('#modalRoot [data-action="close-modal"]'); if (b) b.click(); });
  await sleep(100);

  // 5) 全部 9 板块通用：齐全文本识别后无标红、按钮为返回修改、完整题可上架
  for (const [key, name] of BOARDS) {
    await page.goto(BASE + '/admin/#/' + key, { waitUntil: 'networkidle2' });
    await sleep(280);
    const isStory = ['scene_job','scene_work','scene_public','scene_daily','scene_biz','scene_conflict','stories'].indexOf(key) >= 0;
    const text = isStory ? STORY_TEXT_COMPLETE : (key === 'daily_pool' ? DAILY_TEXT_COMPLETE : TAG_TEXT_COMPLETE);
    const rr = await runAutotag(text);
    ok(name + ' 预览无标红(齐全)', rr.hasModal && rr.incompleteRows === 0, `标红=${rr.incompleteRows}`);
    ok(name + ' 返回修改按钮', rr.backBtn);
    await page.evaluate(() => { const b = document.querySelector('#modalRoot [data-action="close-modal"]'); if (b) b.click(); });
    await sleep(80);
  }

  // 截图：缺要素标红效果（求职面试）
  await page.goto(BASE + '/admin/#/scene_job', { waitUntil: 'networkidle2' });
  await sleep(280);
  await runAutotag(STORY_TEXT_COMPLETE + '\n\n' + STORY_TEXT_MISSING);
  await page.screenshot({ path: 'C:/Users/Administrator/WorkBuddy/2026-12-10-22-15-29/speakup/tests/shots/autotag_guards.png', fullPage: false });

  ok('无 JS 报错', jsErrors.length === 0, jsErrors.slice(0, 2).join(' | '));

  await browser.close();
  console.log('\n结果：' + (fail.length ? '失败 ' + fail.length + ' 项 — ' + fail.join(' / ') : '全部通过'));
  process.exit(fail.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
