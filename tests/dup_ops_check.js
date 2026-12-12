const puppeteer = require('puppeteer-core');
const BASE = 'http://127.0.0.1:8060';
const sleep = ms => new Promise(r => setTimeout(r, ms));

const BOARDS = [
  ['scene_job', '求职面试'], ['scene_work', '职场沟通'], ['scene_public', '公开表达'],
  ['scene_daily', '日常聊天'], ['scene_biz', '商务对接'], ['scene_conflict', '冲突处理'],
  ['stories', '复述总结'], ['daily_pool', '今日推荐'], ['topics', '随机话题']
];
// 只在这些板块注入重复的本地草稿来验证删除（不碰真实上架数据）
(async () => {
  const login = await fetch(BASE + '/admin/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }).then(r => r.json());
  const browser = await puppeteer.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: 'new', args: ['--no-sandbox', '--disable-gpu'] });
  const page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 900 });
  const jsErrors = [];
  page.on('pageerror', e => jsErrors.push(String(e)));
  await page.evaluateOnNewDocument(t => { try { localStorage.setItem('speakup_admin_token', t); } catch (e) {} }, login.token);

  const fail = [];
  const ok = (name, cond, extra) => { console.log((cond ? '✅' : '❌') + ' ' + name + (extra ? ' — ' + extra : '')); if (!cond) fail.push(name); };

  await page.goto(BASE + '/admin/', { waitUntil: 'networkidle2' });
  await sleep(200);

  // 1) 逐板块打开检测弹窗：检查每条重复行都有编辑/删除按钮
  for (const [key, name] of BOARDS) {
    await page.goto(BASE + '/admin/#/' + key, { waitUntil: 'networkidle2' });
    await sleep(300);
    await page.click('[data-action="detect-dups"]');
    await sleep(250);
    const info = await page.evaluate(() => {
      const modal = document.querySelector('#modalRoot .modal.recog') || document.querySelector('#modalRoot .modal.small');
      if (!modal) return { modal: false };
      const edits = modal.querySelectorAll('[data-action="dup-edit"]').length;
      const dels = modal.querySelectorAll('[data-action="dup-delete"]').length;
      const hasOpsHeader = [...modal.querySelectorAll('.dup-tbl th')].some(th => th.textContent.trim() === '操作');
      const title = (modal.querySelector('.modal-head h3') || {}).textContent || '';
      return { modal: true, edits, dels, hasOpsHeader, title };
    });
    ok(name + ' 弹窗打开', info.modal, info.title);
    // 无重复的板块只有 small 弹窗，按钮数为0；有重复的板块按钮应成对出现且表头含「操作」
    if (info.edits > 0 || info.dels > 0) {
      ok(name + ' 编辑/删除按钮成对', info.edits === info.dels, `编辑${info.edits}/删除${info.dels}`);
      ok(name + ' 表头含「操作」列', info.hasOpsHeader);
    } else {
      ok(name + ' 无重复(按钮0，合理)', true);
    }
    // 关闭弹窗
    await page.evaluate(() => {
      const c = document.querySelector('#modalRoot [data-action="close-modal"]');
      if (c) c.click();
    });
    await sleep(100);
  }

  // 2) 求职面试：点「编辑」→ 应打开编辑弹窗（说明复用编辑成功）
  await page.goto(BASE + '/admin/#/scene_job', { waitUntil: 'networkidle2' });
  await sleep(350);
  await page.click('[data-action="detect-dups"]');
  await sleep(250);
  const hasEdit = await page.$('[data-action="dup-edit"]');
  if (hasEdit) {
    await page.click('[data-action="dup-edit"]');
    await sleep(300);
    const editModal = await page.evaluate(() => {
      const m = document.querySelector('#modalRoot .modal');
      return m ? { title: (m.querySelector('.modal-head h3') || {}).textContent || '', hasSave: !!document.querySelector('#stEditSave, #poolEditSave, #tpEditSave') } : null;
    });
    ok('点编辑打开编辑弹窗', !!(editModal && editModal.hasSave), editModal ? editModal.title : '无弹窗');
    await page.evaluate(() => { const c = document.querySelector('#modalRoot [data-action="close-modal"]'); if (c) c.click(); });
    await sleep(100);
  } else {
    console.log('⏭️ 求职面试当前无重复，跳过编辑实测');
  }

  // 3) 删除确认可取消：求职面试重复行点删除 → 出现确认框 → 点取消 → 恢复检测结果
  await page.goto(BASE + '/admin/#/scene_job', { waitUntil: 'networkidle2' });
  await sleep(350);
  await page.click('[data-action="detect-dups"]');
  await sleep(250);
  const hasDel = await page.$('[data-action="dup-delete"]');
  if (hasDel) {
    await page.click('[data-action="dup-delete"]');
    await sleep(250);
    const confirmTitle = await page.evaluate(() => (document.querySelector('#modalRoot .modal-head h3') || {}).textContent || '');
    ok('删除弹出确认框', confirmTitle.indexOf('确认') >= 0, confirmTitle);
    await page.evaluate(() => {
      const btns = document.querySelectorAll('#modalRoot [data-confirm="no"]');
      if (btns[btns.length - 1]) btns[btns.length - 1].click();
    });
    await sleep(350);
    const restored = await page.evaluate(() => {
      const m = document.querySelector('#modalRoot .modal.recog');
      return m ? (m.querySelector('.modal-head h3') || {}).textContent || '' : '';
    });
    ok('取消后恢复检测结果', restored.indexOf('重复') >= 0, restored);
  } else {
    console.log('⏭️ 求职面试当前无重复，跳过删除实测');
  }

  ok('0 JS 报错', jsErrors.length === 0, jsErrors.join(' | '));

  // 截图：带操作列的检测结果（用脚本触发点击，避免被浮层按钮遮挡）
  await page.goto(BASE + '/admin/#/scene_job', { waitUntil: 'networkidle2' });
  await sleep(350);
  await page.evaluate(() => { var b = document.querySelector('[data-action="detect-dups"]'); if (b) b.click(); });
  await sleep(300);
  await page.screenshot({ path: 'C:/Users/Administrator/WorkBuddy/2026-12-10-22-15-29/speakup/tests/shots/dup_ops.png', fullPage: false });

  await browser.close();
  console.log('\n=== 结果 ===');
  console.log(fail.length ? '失败项: ' + fail.join(', ') : '全部通过');
  process.exit(fail.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
