const puppeteer = require('puppeteer-core');
const BASE = 'http://127.0.0.1:8060';
const sleep = ms => new Promise(r => setTimeout(r, ms));

const BOARDS = [
  ['scene_job', '求职面试'], ['scene_work', '职场沟通'], ['scene_public', '公开表达'],
  ['scene_daily', '日常聊天'], ['scene_biz', '商务对接'], ['scene_conflict', '冲突处理'],
  ['stories', '复述总结'], ['daily_pool', '今日推荐'], ['topics', '随机话题']
];

// 生成 N 道齐全的 story 题
function storyText(n) {
  const out = [];
  for (let i = 1; i <= n; i++) {
    out.push('标题：题目' + i + '\n场景描述：场景描述内容' + i + '，用于预览高度测试。\n面试官问：你怎么看第' + i + '题？\n小类目：职业规划\n提示要点1：要点' + i + '\n参考回应：参考回应内容' + i + '，这里写一段较长的示范回答，让每行内容更接近真实场景，方便观察预览框的高度表现。');
  }
  return out.join('\n\n');
}
function tagText(n, full) {
  const out = [];
  for (let i = 1; i <= n; i++) {
    out.push('标题：话题题目' + i + (full ? '\n标签：情绪、观点' : ''));
  }
  return out.join('\n\n');
}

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

  async function openPreview(text) {
    await page.evaluate(() => { const b = document.querySelector('[data-action="qt-autotag"]'); if (b) b.click(); });
    await sleep(120);
    await page.evaluate(t => { const ta = document.querySelector('#autotagText'); if (ta) { ta.value = t; ta.dispatchEvent(new Event('input', { bubbles: true })); } }, text);
    await page.evaluate(() => { const b = document.querySelector('[data-action="autotag-run"]'); if (b) b.click(); });
    await sleep(220);
    return page.evaluate(() => {
      const box = document.querySelector('#modalRoot .modal.recog .batch-preview');
      const modal = document.querySelector('#modalRoot .modal.recog');
      if (!box) return { has: false };
      const cs = getComputedStyle(box);
      return {
        has: true,
        clientH: Math.round(box.clientHeight),
        maxH: cs.maxHeight,
        minH: cs.minHeight,
        modalH: modal ? Math.round(modal.getBoundingClientRect().height) : 0,
        modalMaxH: modal ? getComputedStyle(modal).maxHeight : ''
      };
    });
  }
  async function closePreview() {
    await page.evaluate(() => { const b = document.querySelector('#modalRoot [data-action="close-modal"]'); if (b) b.click(); });
    await sleep(80);
  }

  // 1) 求职面试：8 道题撑开，预览框上限应 > 430px（旧值）
  await page.goto(BASE + '/admin/#/scene_job', { waitUntil: 'networkidle2' });
  await sleep(280);
  let r = await openPreview(storyText(8));
  ok('求职面试 预览框高度>430px', r.has && r.clientH > 430, `高度=${r.clientH}px max=${r.maxH} min=${r.minH}`);
  ok('求职面试 最小高度320px生效', r.minH === '320px', `min=${r.minH}`);
  // 截图（内容多、框高）
  await page.screenshot({ path: 'C:/Users/Administrator/WorkBuddy/2026-12-10-22-15-29/speakup/tests/shots/preview_height_tall.png', fullPage: false });
  await closePreview();

  // 2) 9 板块通用：少量题时预览框至少 320px（最小高度），且高度上限一致
  for (const [key, name] of BOARDS) {
    await page.goto(BASE + '/admin/#/' + key, { waitUntil: 'networkidle2' });
    await sleep(260);
    const isStory = ['scene_job','scene_work','scene_public','scene_daily','scene_biz','scene_conflict','stories'].indexOf(key) >= 0;
    const text = isStory ? storyText(1) : (key === 'daily_pool' ? tagText(1, true) : tagText(1, true));
    const rr = await openPreview(text);
    ok(name + ' 预览框>=310px', rr.has && rr.clientH >= 310, `高度=${rr.clientH}px`);
    await closePreview();
  }

  ok('无 JS 报错', jsErrors.length === 0, jsErrors.slice(0, 2).join(' | '));
  await browser.close();
  console.log('\n结果：' + (fail.length ? '失败 ' + fail.length + ' 项 — ' + fail.join(' / ') : '全部通过'));
  process.exit(fail.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
