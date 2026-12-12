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
  await page.evaluateOnNewDocument(t => { try { localStorage.setItem('speakup_admin_token', t); } catch (e) {} }, login.token);
  await page.goto(BASE + '/admin/#/scene_job', { waitUntil: 'networkidle2' });
  await page.waitForSelector('[data-action="scene-move"]');
  await page.evaluate(() => document.querySelector('table.data').scrollIntoView({ block: 'start' }));
  await new Promise(r => setTimeout(r, 300));
  await page.screenshot({ path: 'C:/Users/Administrator/WorkBuddy/2026-12-10-22-15-29/speakup/tests/shots/scene_reorder_list.png' });
  console.log('saved');
  await browser.close();
})().catch(e => { console.error(e); process.exit(1); });
