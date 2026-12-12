const puppeteer = require('puppeteer-core');
const BASE = 'http://127.0.0.1:8060';

const BOARDS = [
  { key: 'stories', name: '复述总结' },
  { key: 'scene_job', name: '求职面试' },
  { key: 'scene_work', name: '职场沟通' },
  { key: 'scene_public', name: '公开表达' },
  { key: 'scene_daily', name: '日常聊天' },
  { key: 'scene_biz', name: '商务对接' },
  { key: 'scene_conflict', name: '冲突处理' },
  { key: 'daily_pool', name: '每日推荐' },
  { key: 'topics', name: '随机话题' }
];

(async () => {
  const login = await fetch(BASE + '/admin/api/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}'
  }).then(r => r.json());
  const browser = await puppeteer.launch({
    executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    headless: 'new', args: ['--no-sandbox', '--disable-gpu']
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 900 });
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

  // 1) 所有题库板块都有「一键检测重复」按钮
  for (const b of BOARDS) {
    await page.goto(BASE + '/admin/#/' + b.key, { waitUntil: 'networkidle2' });
    await new Promise(r => setTimeout(r, 300));
    const btn = await page.$('[data-action="detect-dups"]');
    ok(b.name + ' 有检测按钮', !!btn);
  }

  // 2) 求职面试：已知有 1 组真实重复（如果入职，你打算多久上手工作 x2）
  await page.goto(BASE + '/admin/#/scene_job', { waitUntil: 'networkidle2' });
  await new Promise(r => setTimeout(r, 350));
  await page.click('[data-action="detect-dups"]');
  await new Promise(r => setTimeout(r, 300));
  const dup = await page.evaluate(() => {
    const modal = document.querySelector('#modalRoot .modal');
    if (!modal) return { hasModal: false };
    const groups = modal.querySelectorAll('.dup-group');
    const headText = (modal.querySelector('.modal-body .qt-foot') || {}).textContent || '';
    const detailRows = modal.querySelectorAll('.dup-tbl tbody tr');
    return {
      hasModal: true,
      title: (modal.querySelector('.modal-head h3') || {}).textContent || '',
      groupCount: groups.length,
      groupHead: groups.length ? groups[0].querySelector('.dup-group-head').textContent.trim() : '',
      detailRows: detailRows.length,
      summary: headText.trim().slice(0, 80)
    };
  });
  ok('求职面试 弹出检测结果', dup.hasModal, dup.title);
  ok('识别到重复组', dup.groupCount >= 1, '组数=' + dup.groupCount + ' 摘要=' + dup.summary);
  ok('重复组含 2 条明细', dup.detailRows >= 2, '明细行=' + dup.detailRows + ' 组头=' + dup.groupHead);

  // 关闭弹窗
  await page.click('#modalRoot [data-action="close-modal"]');
  await new Promise(r => setTimeout(r, 200));
  const closed = await page.$('#modalRoot .modal');
  ok('弹窗可关闭', !closed);

  ok('0 JS 报错', jsErrors.length === 0, jsErrors.join(' | '));

  // 截图检测结果
  await page.goto(BASE + '/admin/#/scene_job', { waitUntil: 'networkidle2' });
  await new Promise(r => setTimeout(r, 350));
  await page.click('[data-action="detect-dups"]');
  await new Promise(r => setTimeout(r, 300));
  await page.screenshot({ path: 'C:/Users/Administrator/WorkBuddy/2026-12-10-22-15-29/speakup/tests/shots/detect_dups.png', fullPage: false });

  await browser.close();
  console.log('\n=== 结果 ===');
  console.log(fail.length ? '失败项: ' + fail.join(', ') : '全部通过');
  process.exit(fail.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
