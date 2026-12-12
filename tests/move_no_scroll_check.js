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
  const jsErrors = [];
  page.on('pageerror', e => jsErrors.push(String(e)));
  await page.evaluateOnNewDocument(t => {
    try { localStorage.setItem('speakup_admin_token', t); } catch (e) {}
  }, login.token);

  await page.goto(BASE + '/admin/#/scene_job', { waitUntil: 'networkidle2' });
  await new Promise(r => setTimeout(r, 500));

  // 滚到列表中部，记录滚动位置与前三行标题
  await page.evaluate(() => { window.scrollTo(0, 500); });
  await new Promise(r => setTimeout(r, 200));
  const beforeScroll = await page.evaluate(() => window.scrollY);
  const titlesOf = () => page.$$eval('#resourceBody tr[data-status="pub"]', els =>
    els.map(e => String((e.querySelector('td:nth-child(2)') || {}).textContent || '').trim().slice(0, 14)));
  const before = await titlesOf();

  // 点第一行的下移按钮
  await page.evaluate(() => {
    const btn = document.querySelector('#resourceBody tr[data-status="pub"] [data-action="scene-move"][data-dir="1"]');
    if (btn) btn.click();
  });
  await new Promise(r => setTimeout(r, 300));

  const afterScroll = await page.evaluate(() => window.scrollY);
  const after = await titlesOf();
  const toast = await page.$eval('#toast', e => ({ text: e.textContent, show: e.classList.contains('show') }));
  const highlighted = await page.$$eval('#resourceBody tr.row-moved', els => els.length);

  console.log('=== 滚动位置 ===');
  console.log('点击前', beforeScroll, '点击后', afterScroll, Math.abs(afterScroll - beforeScroll) <= 2 ? '✅ 页面不动' : '❌ 页面跳动');
  console.log('=== 题目顺序（前3）===');
  console.log('点击前', JSON.stringify(before.slice(0, 3)));
  console.log('点击后', JSON.stringify(after.slice(0, 3)));
  console.log('第1、2行是否交换', before[0] === after[1] && before[1] === after[0] ? '✅' : '❌');
  console.log('=== UI 提示 ===');
  console.log('toast', toast.show ? '显示' : '未显示', JSON.stringify(toast.text));
  console.log('高亮行数', highlighted, highlighted === 2 ? '✅' : '❌');
  console.log('=== JS 报错 ===', jsErrors.length, jsErrors.length ? JSON.stringify(jsErrors) : '✅ 无');

  // 恢复顺序：点新的第2行的上移按钮（把刚才下移的题移回去）
  await page.evaluate(() => {
    const rows = document.querySelectorAll('#resourceBody tr[data-status="pub"]');
    if (rows[1]) {
      const btn = rows[1].querySelector('[data-action="scene-move"][data-dir="-1"]');
      if (btn) btn.click();
    }
  });
  await new Promise(r => setTimeout(r, 300));
  const restored = await titlesOf();
  console.log('=== 恢复原状 ===', JSON.stringify(restored.slice(0, 3)) === JSON.stringify(before.slice(0, 3)) ? '✅ 已恢复' : '❌ 未恢复 ' + JSON.stringify(restored.slice(0, 3)));

  await browser.close();
})().catch(e => { console.error('FAIL', e); process.exit(1); });
