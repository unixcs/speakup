const puppeteer = require('puppeteer-core');
const BASE = 'http://127.0.0.1:8060';

// 各板块：key / 名称 / 空表单点保存时应提示的关键字
const BOARDS = [
  { key: 'scene_job', name: '求职面试', expect: '题目标题' },
  { key: 'scene_work', name: '职场沟通', expect: '题目标题' },
  { key: 'scene_public', name: '公开表达', expect: '题目标题' },
  { key: 'scene_daily', name: '日常聊天', expect: '题目标题' },
  { key: 'scene_biz', name: '商务对接', expect: '题目标题' },
  { key: 'scene_conflict', name: '冲突处理', expect: '题目标题' },
  { key: 'stories', name: '复述总结', expect: '题目标题' },
  { key: 'daily_pool', name: '今日推荐', expect: '题目标题' },
  { key: 'topics', name: '随机话题', expect: '题目标题' }
];

const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const login = await fetch(BASE + '/admin/api/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}'
  }).then(r => r.json());
  const browser = await puppeteer.launch({
    executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    headless: 'new', args: ['--no-sandbox', '--disable-gpu']
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 1000 });
  const jsErrors = [];
  page.on('pageerror', e => jsErrors.push(String(e)));
  await page.evaluateOnNewDocument(t => {
    try { localStorage.setItem('speakup_admin_token', t); } catch (e) {}
  }, login.token);

  const fail = [];
  const ok = (name, cond, extra) => {
    console.log((cond ? '✅' : '❌') + ' ' + name + (extra ? ' — ' + extra : ''));
    if (!cond) fail.push(name);
  };

  // 1) 每个板块新增表单：红星数量 + 空表单拦截（标题优先）
  for (const b of BOARDS) {
    await page.goto(BASE + '/admin/#/' + b.key, { waitUntil: 'networkidle2' });
    await sleep(350);
    const info = await page.evaluate(() => {
      const card = document.querySelector('.quick-topic-card');
      return {
        hasCard: !!card,
        stars: card ? card.querySelectorAll('.req-star').length : 0,
        hasSave: !!(document.querySelector('[data-action="qt-save"]'))
      };
    });
    ok(b.name + ' 新增表单存在', info.hasCard);
    ok(b.name + ' 有必填红星', info.stars >= 2, '红星数=' + info.stars);

    // 清空标题后点「保存草稿」，应被拦截（toast 出现且不含"已保存"）
    await page.evaluate(() => {
      const t = document.querySelector('#qtTitle');
      if (t) t.value = '';
    });
    await page.click('[data-action="qt-save"]');
    await sleep(250);
    const toast = await page.evaluate(() => {
      const el = document.querySelector('#toast');
      return { text: (el && el.textContent || '').trim(), show: el ? el.classList.contains('show') : false };
    });
    ok(b.name + ' 空标题被拦截', toast.show && toast.text.indexOf(b.expect) >= 0 && toast.text.indexOf('已保存') < 0, 'toast=' + toast.text);
  }

  // 2) 求职面试：逐项填写，验证"缺中间字段"也会被拦截（提示要点为空）
  await page.goto(BASE + '/admin/#/scene_job', { waitUntil: 'networkidle2' });
  await sleep(350);
  await page.evaluate(() => {
    document.querySelector('#qtTitle').value = '测试题目标题';
    document.querySelector('#qtBody').value = '这是一段场景描述';
    document.querySelector('#qtOpener').value = '对方会怎么问？';
    document.querySelector('#qtRef').value = '这是参考回应';
    // 提示要点留空
  });
  await page.click('[data-action="qt-save"]');
  await sleep(250);
  const missTip = await page.evaluate(() => (document.querySelector('#toast') || {}).textContent || '');
  ok('求职面试 缺提示要点被拦截', missTip.indexOf('提示要点') >= 0, 'toast=' + missTip.trim());

  // 补上提示要点 + 小类目后应通过
  await page.evaluate(() => {
    document.querySelector('.st-question').value = '提示要点1';
    const sel = document.querySelector('#qtCategory');
    if (sel && sel.options.length > 1) sel.selectedIndex = 1;
  });
  await page.click('[data-action="qt-save"]');
  await sleep(300);
  const saved = await page.evaluate(() => (document.querySelector('#toast') || {}).textContent || '');
  ok('求职面试 填全后可保存', saved.indexOf('已保存') >= 0, 'toast=' + saved.trim());

  // 3) 编辑弹窗红星（求职面试已上架题目，点第一行编辑）
  await page.goto(BASE + '/admin/#/scene_job', { waitUntil: 'networkidle2' });
  await sleep(400);
  const editBtn = await page.$('[data-action="edit-item"]');
  if (editBtn) {
    await page.click('[data-action="edit-item"]');
    await sleep(300);
    const eStars = await page.evaluate(() => document.querySelectorAll('#modalRoot .req-star').length);
    ok('求职面试 编辑弹窗有红星', eStars >= 4, '红星数=' + eStars);
    await page.evaluate(() => {
      const c = document.querySelector('#modalRoot [data-action="close-modal"]');
      if (c) c.click();
    });
    await sleep(150);
  } else {
    console.log('⏭️  未找到编辑按钮，跳过编辑弹窗红星检查');
  }

  ok('0 JS 报错', jsErrors.length === 0, jsErrors.join(' | '));

  // 截图：求职面试新增表单红星
  await page.goto(BASE + '/admin/#/scene_job', { waitUntil: 'networkidle2' });
  await sleep(350);
  await page.screenshot({ path: 'C:/Users/Administrator/WorkBuddy/2026-12-10-22-15-29/speakup/tests/shots/required_fields.png', fullPage: false });

  await browser.close();
  console.log('\n=== 结果 ===');
  console.log(fail.length ? '失败项: ' + fail.join(', ') : '全部通过');
  process.exit(fail.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
