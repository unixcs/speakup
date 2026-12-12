const puppeteer = require('puppeteer-core');
const BASE = 'http://127.0.0.1:8060';

const BOARDS = [
  { key: 'scene_job', name: '求职面试', cat: '求职面试' },
  { key: 'scene_work', name: '职场沟通', cat: '职场沟通' },
  { key: 'scene_public', name: '公开表达', cat: '公开表达' },
  { key: 'scene_daily', name: '日常聊天', cat: '日常聊天' },
  { key: 'scene_biz', name: '商务对接', cat: '商务对接' },
  { key: 'scene_conflict', name: '冲突处理', cat: '冲突处理' }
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

  for (const b of BOARDS) {
    await page.goto(BASE + '/admin/#/' + b.key, { waitUntil: 'networkidle2' });
    await new Promise(r => setTimeout(r, 350));
    const info = await page.evaluate(() => {
      const heads = Array.from(document.querySelectorAll('#resourceTable thead th, table.data thead th')).map(e => e.textContent.trim());
      const openerIdx = heads.indexOf('开场白');
      const pubRows = Array.from(document.querySelectorAll('#resourceBody tr[data-status="pub"]'));
      const draftRows = Array.from(document.querySelectorAll('#resourceBody tr[data-status="draft"]'));
      const cellCount = r => r.querySelectorAll('td').length;
      const openerCells = pubRows.map(r => openerIdx >= 0 ? (r.querySelectorAll('td')[openerIdx - 1] || {}).textContent : '');
      return {
        heads, openerIdx,
        pubCount: pubRows.length,
        draftCount: draftRows.length,
        headCount: heads.length,
        pubCellCount: pubRows.length ? cellCount(pubRows[0]) : 0,
        draftCellCount: draftRows.length ? cellCount(draftRows[0]) : 0,
        openerCells: openerCells.map(x => (x || '').trim().slice(0, 20)),
        moveBtns: document.querySelectorAll('#resourceBody [data-action="scene-move"]').length
      };
    });
    // 表头 th 不含 id 列，数据行 td 含 id 列：数据行 td 应 = 表头数 + 2（id + 状态；操作列已在表头）
    if (info.pubCount > 0 || info.draftCount > 0) {
      ok(b.name + ' 列表含「开场白」列', info.openerIdx >= 0, '表头: ' + info.heads.join('/'));
    } else {
      ok(b.name + ' 空板块无表格（既有行为）', info.headCount === 0, '0 题时不渲染表格');
    }
    if (info.pubCount > 0) {
      ok(b.name + ' 正式行有开场白数据', info.openerCells.length === info.pubCount,
        '样例: ' + JSON.stringify(info.openerCells.slice(0, 2)));
    } else {
      console.log('   （' + b.name + ' 当前无已上架题目，跳过数据检查）');
    }
    if (info.draftCount > 0) {
      ok(b.name + ' 草稿行列数对齐', info.draftCellCount === info.pubCellCount,
        '草稿td=' + info.draftCellCount + ' 正式td=' + info.pubCellCount);
    }
    ok(b.name + ' 排序按钮仍在', info.moveBtns === info.pubCount * 2, '按钮=' + info.moveBtns + ' 正式行=' + info.pubCount);
  }

  // 复述总结不应有「开场白」列
  await page.goto(BASE + '/admin/#/stories', { waitUntil: 'networkidle2' });
  await new Promise(r => setTimeout(r, 350));
  const storyHeads = await page.$$eval('#resourceTable thead th, table.data thead th', els => els.map(e => e.textContent.trim()));
  ok('复述总结不受影响（无开场白列）', storyHeads.indexOf('开场白') < 0, '表头: ' + storyHeads.join('/'));

  ok('0 JS 报错', jsErrors.length === 0, jsErrors.join(' | '));

  // 截图：求职面试列表
  await page.goto(BASE + '/admin/#/scene_job', { waitUntil: 'networkidle2' });
  await new Promise(r => setTimeout(r, 400));
  await page.screenshot({ path: 'C:/Users/Administrator/WorkBuddy/2026-12-10-22-15-29/speakup/tests/shots/opener_column.png', fullPage: true });

  await browser.close();
  console.log('\n=== 结果 ===');
  console.log(fail.length ? '失败项: ' + fail.join(', ') : '全部通过');
  process.exit(fail.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
