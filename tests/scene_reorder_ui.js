const puppeteer = require('puppeteer-core');
const BASE = 'http://127.0.0.1:8060';
const KEY = 'scene_job';
const CAT = '求职面试';

async function apiList(token) {
  const r = await fetch(BASE + '/admin/api/scenes?category=' + encodeURIComponent(CAT), {
    headers: { 'X-Admin-Token': token }
  }).then(x => x.json());
  return (r.items || []).map(x => x.id);
}

(async () => {
  const login = await fetch(BASE + '/admin/api/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}'
  }).then(r => r.json());
  const token = login.token;
  const original = await apiList(token);
  console.log('接口原顺序:', original.join(','));

  const browser = await puppeteer.launch({
    executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    headless: 'new', args: ['--no-sandbox', '--disable-gpu']
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 900 });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.evaluateOnNewDocument(t => {
    try { localStorage.setItem('speakup_admin_token', t); } catch (e) {}
  }, token);
  await page.goto(BASE + '/admin/#/' + KEY, { waitUntil: 'networkidle2' });
  await page.waitForSelector('table.data tbody tr', { timeout: 10000 });
  await new Promise(r => setTimeout(r, 400));

  // 页面上第一条真实题目的 id
  const firstId = await page.evaluate(() => {
    const tr = document.querySelector('table.data tbody tr[data-row]:not([data-status="draft"])');
    return tr ? tr.querySelector('[data-action="scene-move"][data-dir="1"]')?.getAttribute('data-id') : null;
  });
  console.log('首条可下移题目 id:', firstId);

  const btnCount = await page.$$eval('[data-action="scene-move"]', els => els.length);
  console.log('排序按钮数量:', btnCount, btnCount >= 2 ? '✅' : '❌');

  // 点第一条的「下移」
  await page.evaluate(() => {
    const tr = document.querySelector('table.data tbody tr[data-row]:not([data-status="draft"])');
    tr.querySelector('[data-action="scene-move"][data-dir="1"]').click();
  });
  await new Promise(r => setTimeout(r, 1200));
  const after = await apiList(token);
  console.log('点击下移后接口顺序:', after.join(','));
  const expect = original.slice();
  [expect[0], expect[1]] = [expect[1], expect[0]];
  console.log('下移生效:', after.join(',') === expect.join(',') ? '✅' : '❌');

  // 页面首两条顺序
  const uiIds = await page.$$eval('table.data tbody tr[data-row]:not([data-status="draft"]) [data-action="edit-item"]',
    els => els.slice(0, 2).map(e => Number(e.getAttribute('data-id'))));
  console.log('页面首两条:', uiIds.join(','), uiIds.join(',') === expect.slice(0, 2).join(',') ? '✅' : '❌');

  // 恢复原顺序（接口）
  await fetch(BASE + '/admin/api/scenes/reorder', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Admin-Token': token },
    body: JSON.stringify({ category: CAT, ids: original })
  });
  const restored = await apiList(token);
  console.log('恢复原顺序:', restored.join(',') === original.join(',') ? '✅' : '❌ ' + restored.join(','));

  console.log('JS 报错:', errors.length ? errors.join(' | ') : '无 ✅');
  await browser.close();
})().catch(e => { console.error('FAIL', e); process.exit(1); });
