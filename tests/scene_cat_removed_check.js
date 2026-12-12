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
  await page.setViewport({ width: 1440, height: 900 });
  const jsErrors = [];
  page.on('pageerror', e => jsErrors.push(String(e)));
  // 模拟老用户：本地残留含 scene_categories 的旧顺序，验证不会复活
  await page.evaluateOnNewDocument(t => {
    try {
      localStorage.setItem('speakup_admin_token', t);
      localStorage.setItem('speakup_nav_order_v1', JSON.stringify([
        'dashboard','scene_categories','stories','scene_job','scene_work','audit'
      ]));
    } catch (e) {}
  }, login.token);

  const fail = [];
  const ok = (name, cond, extra) => {
    console.log((cond ? '✅' : '❌') + ' ' + name + (extra ? ' — ' + extra : ''));
    if (!cond) fail.push(name);
  };

  await page.goto(BASE + '/admin/#/dashboard', { waitUntil: 'networkidle2' });
  await new Promise(r => setTimeout(r, 400));
  const navKeys = await page.$$eval('#sideNav .nav-item[data-nav]', els => els.map(e => e.getAttribute('data-nav')));
  const navLabels = await page.$$eval('#sideNav .nav-item[data-nav]', els => els.map(e => e.textContent.trim().replace(/\s+/g,' ')));
  console.log('当前菜单:', navLabels.join(' | '));
  ok('场景大类菜单已删除', !navKeys.includes('scene_categories'));
  ok('抽检台保留', navKeys.includes('audit'));
  ok('其余核心菜单齐全', ['dashboard','gate','stories','topics','scene_job','scene_work','scene_public','scene_daily','scene_biz','scene_conflict','report_settings','audit','codes','users','rounds'].every(k => navKeys.includes(k)), '共 ' + navKeys.length + ' 项');

  // hash 直达被删页面：路由守卫跳看板，不白屏
  await page.goto(BASE + '/admin/#/scene_categories', { waitUntil: 'networkidle2' });
  await new Promise(r => setTimeout(r, 400));
  const hash = await page.evaluate(() => location.hash);
  const contentLen = await page.$eval('#content', el => el.innerHTML.length);
  ok('旧 hash 直达不白屏（跳看板）', contentLen > 200, 'hash=' + hash + ' contentLen=' + contentLen);

  // 首页宫格正常（依赖 categories 表数据，未删数据）
  const UT = await fetch(BASE + '/v1/auth/dev-login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ device_id: 'scencat-check-01' }) }).then(r => r.json()).then(j => j.token);
  const home = await fetch(BASE + '/v1/home', { headers: { 'Authorization': 'Bearer ' + UT } }).then(r => r.json());
  const cats = (home.scene_categories || []).map(x => x.name);
  ok('小程序首页宫格正常下发', cats.length > 0, '宫格: ' + cats.join('/'));

  // 六板块开场白列 + 排序按钮仍在（以求职面试为例）
  await page.goto(BASE + '/admin/#/scene_job', { waitUntil: 'networkidle2' });
  await new Promise(r => setTimeout(r, 400));
  const job = await page.evaluate(() => {
    const heads = Array.from(document.querySelectorAll('table.data thead th')).map(e => e.textContent.trim());
    return {
      hasOpener: heads.indexOf('开场白') >= 0,
      moveBtns: document.querySelectorAll('#resourceBody [data-action="scene-move"]').length,
      pubRows: document.querySelectorAll('#resourceBody tr[data-status="pub"]').length
    };
  });
  ok('求职面试开场白列仍在', job.hasOpener);
  ok('排序按钮仍在', job.moveBtns === job.pubRows * 2, '按钮=' + job.moveBtns + ' 行=' + job.pubRows);

  ok('0 JS 报错', jsErrors.length === 0, jsErrors.join(' | '));

  await page.goto(BASE + '/admin/#/dashboard', { waitUntil: 'networkidle2' });
  await new Promise(r => setTimeout(r, 400));
  await page.screenshot({ path: 'C:/Users/Administrator/WorkBuddy/2026-12-10-22-15-29/speakup/tests/shots/scene_cat_removed.png', fullPage: true });

  await browser.close();
  console.log('\n=== 结果 ===');
  console.log(fail.length ? '失败项: ' + fail.join(', ') : '全部通过');
  process.exit(fail.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
