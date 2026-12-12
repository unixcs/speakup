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

  const boards = [
    ['stories', '复述总结'], ['scene_job', '求职面试'], ['scene_work', '职场沟通'],
    ['scene_public', '公开表达'], ['scene_daily', '日常聊天'], ['scene_biz', '商务对接'], ['scene_conflict', '冲突处理']
  ];

  // 1) 七个板块排序按钮数量 = 题目数*2
  console.log('=== 七板块排序按钮 ===');
  for (const [key, name] of boards) {
    await page.goto(BASE + '/admin/#/' + key, { waitUntil: 'networkidle2' });
    await new Promise(r => setTimeout(r, 350));
    const btn = await page.$$eval('#resourceBody [data-action="scene-move"]', els => els.length);
    const rows = await page.$$eval('#resourceBody tr[data-status="pub"]', els => els.length);
    console.log(name.padEnd(6), '题目', rows, '按钮', btn, btn === rows * 2 ? '✅' : (rows ? '❌' : '（无题）'));
  }

  // 2) 复述总结：滚动不动 + 下移生效 + toast + 高亮 + 恢复
  await page.goto(BASE + '/admin/#/stories', { waitUntil: 'networkidle2' });
  await new Promise(r => setTimeout(r, 400));
  await page.evaluate(() => window.scrollTo(0, 500));
  await new Promise(r => setTimeout(r, 150));
  const titlesOf = () => page.$$eval('#resourceBody tr[data-status="pub"]', els =>
    els.map(e => String((e.querySelector('td:nth-child(2)') || {}).textContent || '').trim().slice(0, 12)));
  const scrollBefore = await page.evaluate(() => window.scrollY);
  const before = await titlesOf();

  await page.evaluate(() => {
    const b = document.querySelector('#resourceBody tr[data-status="pub"] [data-action="scene-move"][data-dir="1"]');
    if (b) b.click();
  });
  await new Promise(r => setTimeout(r, 300));
  const scrollAfter = await page.evaluate(() => window.scrollY);
  const after = await titlesOf();
  const toast = await page.$eval('#toast', e => ({ text: e.textContent, show: e.classList.contains('show') }));
  const hl = await page.$$eval('#resourceBody tr.row-moved', els => els.length);

  console.log('\n=== 复述总结点击下移 ===');
  console.log('滚动', scrollBefore, '→', scrollAfter, Math.abs(scrollAfter - scrollBefore) <= 2 ? '✅ 不动' : '❌ 跳动');
  console.log('顺序', JSON.stringify(before.slice(0, 3)), '→', JSON.stringify(after.slice(0, 3)), before[0] === after[1] && before[1] === after[0] ? '✅ 交换' : '❌');
  console.log('toast', toast.show ? '显示' : '未显示', JSON.stringify(toast.text));
  console.log('高亮', hl, hl === 2 ? '✅' : '❌');

  // 3) 验证 stories 表 sort 已写（前两条 sort 变了）
  const storySorts = await (await fetch(BASE + '/admin/api/stories', {
    headers: { 'X-Admin-Token': login.token }
  })).json().then(j => (j.items || j.stories || []).slice(0, 3).map(x => x.id + ':' + x.sort));
  console.log('stories 表前3 sort', JSON.stringify(storySorts));

  // 恢复
  await page.evaluate(() => {
    const rows = document.querySelectorAll('#resourceBody tr[data-status="pub"]');
    if (rows[1]) { const b = rows[1].querySelector('[data-action="scene-move"][data-dir="-1"]'); if (b) b.click(); }
  });
  await new Promise(r => setTimeout(r, 300));
  const restored = await titlesOf();
  console.log('恢复原状', JSON.stringify(restored.slice(0, 3)) === JSON.stringify(before.slice(0, 3)) ? '✅' : '❌');

  console.log('\n=== JS 报错 ===', jsErrors.length, jsErrors.length ? JSON.stringify(jsErrors) : '✅ 无');
  await browser.close();
})().catch(e => { console.error('FAIL', e); process.exit(1); });
