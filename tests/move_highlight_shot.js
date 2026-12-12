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
  await page.setViewport({ width: 1360, height: 760 });
  await page.evaluateOnNewDocument(t => {
    try { localStorage.setItem('speakup_admin_token', t); } catch (e) {}
  }, login.token);
  await page.goto(BASE + '/admin/#/scene_job', { waitUntil: 'networkidle2' });
  await new Promise(r => setTimeout(r, 500));

  await page.evaluate(() => { window.scrollTo(0, 500); });
  await new Promise(r => setTimeout(r, 150));
  await page.evaluate(() => {
    const btn = document.querySelector('#resourceBody tr[data-status="pub"] [data-action="scene-move"][data-dir="1"]');
    if (btn) btn.click();
  });
  await new Promise(r => setTimeout(r, 180));
  await page.screenshot({ path: 'C:/Users/Administrator/WorkBuddy/2026-12-10-22-15-29/speakup/tests/shots/move_highlight.png' });
  console.log('screenshot saved');
  // 恢复
  await new Promise(r => setTimeout(r, 1300));
  await page.evaluate(() => {
    const rows = document.querySelectorAll('#resourceBody tr[data-status="pub"]');
    if (rows[1]) { const b = rows[1].querySelector('[data-action="scene-move"][data-dir="-1"]'); if (b) b.click(); }
  });
  await new Promise(r => setTimeout(r, 300));
  await browser.close();
})().catch(e => { console.error('FAIL', e); process.exit(1); });
