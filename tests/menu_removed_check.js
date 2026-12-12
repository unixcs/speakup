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
  // 模拟老用户：本地残留被删菜单的旧顺序，验证不会复活
  await page.evaluateOnNewDocument(t => {
    try {
      localStorage.setItem('speakup_admin_token', t);
      localStorage.setItem('speakup_nav_order_v1', JSON.stringify([
        'dashboard','categories','templates','daily_picks','gate','stories','audit'
      ]));
    } catch (e) {}
  }, login.token);

  const fail = [];
  const ok = (name, cond, extra) => {
    console.log((cond ? '✅' : '❌') + ' ' + name + (extra ? ' — ' + extra : ''));
    if (!cond) fail.push(name);
  };

  // 1) 菜单：三个消失，抽检台与其余关键菜单保留，旧顺序里被删的 key 不复活
  await page.goto(BASE + '/admin/#/dashboard', { waitUntil: 'networkidle2' });
  await new Promise(r => setTimeout(r, 400));
  const navKeys = await page.$$eval('#sideNav .nav-item[data-nav]', els => els.map(e => e.getAttribute('data-nav')));
  const navLabels = await page.$$eval('#sideNav .nav-item[data-nav]', els => els.map(e => e.textContent.trim().replace(/\s+/g,' ')));
  console.log('当前菜单:', navLabels.join(' | '));
  ok('小类目菜单已删除', !navKeys.includes('categories'));
  ok('模板菜单已删除', !navKeys.includes('templates'));
  ok('每日精选菜单已删除', !navKeys.includes('daily_picks'));
  ok('抽检台菜单保留', navKeys.includes('audit'));
  ok('其余核心菜单齐全', ['dashboard','gate','stories','topics','scene_job','scene_work','scene_public','scene_daily','scene_biz','scene_conflict','report_settings','scene_categories','codes','users','rounds'].every(k => navKeys.includes(k)), '共 ' + navKeys.length + ' 项');

  // 2) 首页运营快捷入口无「每日精选排期」断链
  await page.goto(BASE + '/admin/#/dashboard', { waitUntil: 'networkidle2' });
  await new Promise(r => setTimeout(r, 400));
  const dashHtml = await page.$eval('#content', el => el.innerHTML);
  ok('首页无每日精选断链', !dashHtml.includes('#/daily_picks'));
  ok('首页抽检台入口保留', dashHtml.includes('#/audit'));

  // 3) 三个 hash 直达：不白屏，自动回看板
  for (const [k, name] of [['categories','小类目'],['templates','模板'],['daily_picks','每日精选']]) {
    await page.goto(BASE + '/admin/#/' + k, { waitUntil: 'networkidle2' });
    await new Promise(r => setTimeout(r, 400));
    const hash = await page.evaluate(() => location.hash);
    const contentLen = await page.$eval('#content', el => el.textContent.trim().length);
    ok(name + ' hash 直达回看板且不白屏', hash === '#/dashboard' && contentLen > 50, 'hash=' + hash + ' 内容长度=' + contentLen);
  }

  // 4) 关键交互：题库列表 + 排序按钮 + 小类目弹窗（上架必需功能不能坏）
  await page.goto(BASE + '/admin/#/stories', { waitUntil: 'networkidle2' });
  await new Promise(r => setTimeout(r, 400));
  const storyRows = await page.$$eval('#resourceBody tr[data-status="pub"]', els => els.length);
  const storyMoveBtns = await page.$$eval('#resourceBody [data-action="scene-move"]', els => els.length);
  ok('复述总结题库正常渲染', storyRows > 0, storyRows + ' 题');
  ok('排序按钮仍在', storyMoveBtns === storyRows * 2, storyMoveBtns + ' 个');
  // 小类目管理弹窗（从题库页打开，不依赖被删的菜单）
  const catManageBtn = await page.$('[data-action="story-cat-manage"]');
  if (catManageBtn) {
    await catManageBtn.click();
    await new Promise(r => setTimeout(r, 300));
    const modalText = await page.evaluate(() => {
      const m = document.querySelector('.modal-cat-manage, .modal.cat-manage, #catManageModal');
      return m ? m.textContent.slice(0, 60) : (document.body.textContent.includes('现有小类目') ? '现有小类目' : '');
    });
    ok('上架所需的小类目弹窗仍可用', !!modalText, modalText.slice(0, 30));
    // 关闭弹窗
    await page.keyboard.press('Escape');
  } else {
    ok('上架所需的小类目弹窗仍可用', false, '未找到管理小类目按钮');
  }

  // 5) 六个场景板块都能打开且无报错
  for (const [key, name] of [['scene_job','求职面试'],['scene_work','职场沟通'],['scene_public','公开表达'],['scene_daily','日常聊天'],['scene_biz','商务对接'],['scene_conflict','冲突处理']]) {
    await page.goto(BASE + '/admin/#/' + key, { waitUntil: 'networkidle2' });
    await new Promise(r => setTimeout(r, 250));
    const contentLen = await page.$eval('#content', el => el.textContent.trim().length);
    const hasTable = await page.$('#resourceBody');
    ok(name + ' 页面正常', contentLen > 30 && jsErrors.length === 0, '内容长度=' + contentLen + (hasTable ? ' 有题表' : ' 空板块'));
  }

  ok('全程 0 JS 报错', jsErrors.length === 0, jsErrors.length ? jsErrors.slice(0,3).join(' | ') : '');

  await browser.close();
  console.log('\n=== 结果 ===');
  console.log(fail.length ? '失败 ' + fail.length + ' 项: ' + fail.join(', ') : '全部通过');
  process.exit(fail.length ? 1 : 0);
})();
