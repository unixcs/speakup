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

  const boards = [
    ['scene_job', '求职面试'], ['scene_work', '职场沟通'], ['scene_public', '公开表达'],
    ['scene_daily', '日常聊天'], ['scene_biz', '商务对接'], ['scene_conflict', '冲突处理']
  ];

  // 1) 对比六个板块「管理小类目」弹窗的类目名
  const catSets = {};
  for (const [key, name] of boards) {
    await page.goto(BASE + '/admin/#/' + key, { waitUntil: 'networkidle2' });
    await new Promise(r => setTimeout(r, 350));
    const sel = await page.$$eval('#qtCategory option', els => els.map(e => e.textContent.trim()).filter(Boolean));
    catSets[name] = sel;
  }
  console.log('=== 六个板块的小类目下拉 ===');
  for (const [name, list] of Object.entries(catSets)) console.log(name.padEnd(6), JSON.stringify(list));

  const jobSet = JSON.stringify(catSets['求职面试']);
  console.log('\n=== 是否与求职面试共用同一份 ===');
  for (const [name, list] of Object.entries(catSets)) {
    console.log(name.padEnd(6), JSON.stringify(list) === jobSet ? '共享(相同)' : '不同');
  }

  // 2) 对比六个板块题库列表的题目数（验证题目是否按板块隔离）
  console.log('\n=== 六个板块题库题目数 ===');
  for (const [key, name] of boards) {
    await page.goto(BASE + '/admin/#/' + key, { waitUntil: 'networkidle2' });
    await new Promise(r => setTimeout(r, 350));
    const titles = await page.$$eval('table.data tbody tr[data-status="pub"]', els =>
      els.map(e => String((e.querySelector('td:nth-child(2)') || {}).textContent || '').trim().slice(0, 18)));
    console.log(name.padEnd(6), '共', titles.length, '题', JSON.stringify(titles.slice(0, 3)));
  }

  await browser.close();
})().catch(e => { console.error('FAIL', e); process.exit(1); });
