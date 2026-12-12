const puppeteer = require('puppeteer-core');
const BASE = 'http://127.0.0.1:8060';

(async () => {
  const login = await fetch(BASE + '/admin/api/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}'
  }).then(r => r.json());
  const browser = await puppeteer.launch({
    executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    headless: 'new', args: ['--no-sandbox', '--disable-gpu']
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 1360, height: 900 });
  await page.evaluateOnNewDocument(t => {
    try { localStorage.setItem('speakup_admin_token', t); } catch (e) {}
  }, login.token);

  for (const key of ['scene_job', 'scene_work', 'scene_public', 'scene_daily', 'scene_biz', 'scene_conflict']) {
    await page.goto(BASE + '/admin/#/' + key, { waitUntil: 'networkidle2' });
    await new Promise(r => setTimeout(r, 500));
    const cnt = await page.$$eval('[data-action="scene-move"]', els => els.length);
    const rows = await page.$$eval('table.data tbody tr[data-row]:not([data-status="draft"])', els => els.length);
    console.log(key, '题目', rows, '排序按钮', cnt, cnt === rows * 2 ? '✅' : '❌');
    if (key === 'scene_job') {
      await page.screenshot({ path: 'C:/Users/Administrator/WorkBuddy/2026-12-10-22-15-29/speakup/tests/shots/scene_reorder_buttons.png' });
    }
  }
  await browser.close();
})().catch(e => { console.error('FAIL', e); process.exit(1); });
