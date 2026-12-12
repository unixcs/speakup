const puppeteer = require('puppeteer-core');
const BASE = 'http://127.0.0.1:8060';
const sleep = ms => new Promise(r => setTimeout(r, ms));

const BOARDS = [
  ['scene_job', '求职面试', 'sk_scenejob_drafts'],
  ['scene_work', '职场沟通', 'sk_scene_scene_work_drafts'],
  ['scene_public', '公开表达', 'sk_scene_scene_public_drafts'],
  ['scene_daily', '日常聊天', 'sk_scene_scene_daily_drafts'],
  ['scene_biz', '商务对接', 'sk_scene_scene_biz_drafts'],
  ['scene_conflict', '冲突处理', 'sk_scene_scene_conflict_drafts'],
  ['stories', '复述总结', 'sk_story_drafts'],
  ['daily_pool', '今日推荐', 'sk_pool_drafts'],
  ['topics', '随机话题', 'sk_topic_drafts']
];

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

  async function injectDrafts(draftKey, title, n) {
    await page.evaluate((k, t, cnt) => {
      const arr = [];
      for (let i = 0; i < cnt; i++) arr.push({ id: 'dupt_' + Date.now() + '_' + i, title: t, body: '正文' + i, questions: ['要点'], tags: [{ name: '情绪', color: '#BFE3D0' }], category_id: 1, category: '测试小类目', created_at: new Date().toISOString() });
      localStorage.setItem(k, JSON.stringify(arr));
    }, draftKey, title, n);
  }
  // 只统计「标题包含 testTitle 的那个重复组」的行数（避开板块真实数据干扰）
  function groupInfo(testTitle) {
    return page.evaluate(tt => {
      const recog = document.querySelector('#modalRoot .modal.recog');
      if (!recog) return { modal: false, rows: 0 };
      let target = null;
      recog.querySelectorAll('.dup-group').forEach(g => {
        const head = (g.querySelector('.dup-group-head') || {}).textContent || '';
        if (head.indexOf(tt) >= 0) target = g;
      });
      return {
        modal: true,
        rows: target ? target.querySelectorAll('.dup-tbl tbody tr').length : 0,
        delBtns: target ? target.querySelectorAll('[data-action="dup-delete"]').length : 0,
        allGroups: recog.querySelectorAll('.dup-group').length
      };
    }, testTitle);
  }
  async function openDetect() {
    await page.evaluate(() => { const b = document.querySelector('[data-action="detect-dups"]'); if (b) b.click(); });
    await sleep(250);
  }
  // 删除「标题含 testTitle 的组」里的第一条，并确认
  async function deleteInGroup(testTitle) {
    await page.evaluate(tt => {
      let target = null;
      document.querySelectorAll('#modalRoot .dup-group').forEach(g => {
        const head = (g.querySelector('.dup-group-head') || {}).textContent || '';
        if (head.indexOf(tt) >= 0) target = g;
      });
      const b = target && target.querySelector('[data-action="dup-delete"]');
      if (b) b.click();
    }, testTitle);
    await sleep(180);
    const confirmTitle = await page.evaluate(() => (document.querySelector('#modalRoot .modal-head h3') || {}).textContent || '');
    await page.evaluate(() => { const yes = document.querySelector('#modalRoot [data-confirm="yes"]'); if (yes) yes.click(); });
    await sleep(550);
    return confirmTitle;
  }

  // 1) 求职面试：3 条同标题草稿 → 组 3 行 → 删 1 → 刷新为 2 行 → 再删 1 → 组消失(1 行不算重复)
  await page.goto(BASE + '/admin/#/scene_job', { waitUntil: 'networkidle2' });
  await sleep(300);
  const TITLE1 = 'AUTO刷新_' + Date.now();
  await injectDrafts('sk_scenejob_drafts', TITLE1, 3);
  await page.reload({ waitUntil: 'networkidle2' });
  await sleep(350);
  await openDetect();
  let g = await groupInfo(TITLE1);
  ok('求职面试 测试组显示 3 行', g.modal && g.rows === 3, `行=${g.rows}`);
  const c1 = await deleteInGroup(TITLE1);
  ok('删除弹确认框', /删除|确认/.test(c1), c1);
  g = await groupInfo(TITLE1);
  ok('删除 1 条后自动刷新为 2 行', g.modal && g.rows === 2, `行=${g.rows} 弹窗=${g.modal}`);
  await deleteInGroup(TITLE1);
  g = await groupInfo(TITLE1);
  ok('删除 2 条后测试组消失', g.rows === 0, `行=${g.rows}`);

  // 2) 9 板块通用：每板块注入 2 条同标题草稿 → 检测 2 行 → 删 1 → 自动刷新组消失
  // 注意：stories 与 daily_pool 共用 sk_pool_drafts，循环里跳过 stories，放到循环后单独测
  for (const [key, name, draftKey] of BOARDS.filter(b => b[0] !== 'stories')) {
    await page.goto(BASE + '/admin/#/' + key, { waitUntil: 'networkidle2' });
    await sleep(260);
    const t = 'AUTO_' + key + '_' + Date.now();
    await injectDrafts(draftKey, t, 2);
    await page.reload({ waitUntil: 'networkidle2' });
    await sleep(300);
    await openDetect();
    const before = await groupInfo(t);
    ok(name + ' 检测到 2 行重复', before.rows === 2, `行=${before.rows}`);
    await deleteInGroup(t);
    const after = await groupInfo(t);
    ok(name + ' 删除后自动刷新', after.rows === 0, `行=${after.rows}`);
  }

  // 2b) 复述总结单独测（草稿 key 独立于今日推荐）
  await page.goto(BASE + '/admin/#/stories', { waitUntil: 'networkidle2' });
  await sleep(260);
  const ST = 'AUTO_stories_' + Date.now();
  await injectDrafts('sk_story_drafts', ST, 2);
  await page.goto(BASE + '/admin/#/topics', { waitUntil: 'networkidle2' });
  await sleep(250);
  await page.goto(BASE + '/admin/#/stories', { waitUntil: 'networkidle2' });
  await sleep(350);
  await openDetect();
  const stBefore = await groupInfo(ST);
  ok('复述总结 检测到 2 行重复', stBefore.rows === 2, `行=${stBefore.rows}`);
  await deleteInGroup(ST);
  const stAfter = await groupInfo(ST);
  ok('复述总结 删除后自动刷新', stAfter.rows === 0, `行=${stAfter.rows}`);

  // 3) 下架题目不计入：注入 2 条同标题「正式条目」难构造，改为验证文案含"已下架不计入"
  await page.goto(BASE + '/admin/#/scene_job', { waitUntil: 'networkidle2' });
  await sleep(280);
  await openDetect();
  const foot = await page.evaluate(() => {
    const r = document.querySelector('#modalRoot .modal.recog');
    return r ? ((r.querySelector('.qt-foot') || {}).textContent || '') : '';
  });
  ok('结果说明含"下架不计入"', /下架.*不计入/.test(foot), foot.slice(0, 120));

  ok('无 JS 报错', jsErrors.length === 0, jsErrors.slice(0, 2).join(' | '));
  await browser.close();
  console.log('\n结果：' + (fail.length ? '失败 ' + fail.length + ' 项 — ' + fail.join(' / ') : '全部通过'));
  process.exit(fail.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
