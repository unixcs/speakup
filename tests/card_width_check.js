const puppeteer = require('puppeteer-core');
const BASE = 'http://127.0.0.1:8060';
const sleep = ms => new Promise(r => setTimeout(r, ms));

// 7 个 story-like 板块应压缩到 75%
const NARROW = [
  ['scene_job', '求职面试'], ['scene_work', '职场沟通'], ['scene_public', '公开表达'],
  ['scene_daily', '日常聊天'], ['scene_biz', '商务对接'], ['scene_conflict', '冲突处理'],
  ['stories', '复述总结']
];
// 2 个板块保持 100%
const FULL = [['daily_pool', '今日推荐'], ['topics', '随机话题']];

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
  const measure = async (key) => {
    await page.goto(BASE + '/admin/#/' + key, { waitUntil: 'networkidle2' });
    await sleep(300);
    return page.evaluate(() => {
      const card = document.querySelector('.quick-topic-card');
      if (!card) return null;
      const parent = card.parentElement;
      const cw = card.getBoundingClientRect().width;
      const pw = parent.getBoundingClientRect().width;
      return { cw: Math.round(cw), pw: Math.round(pw), ratio: +(cw / pw).toFixed(3), narrow: card.classList.contains('qt-narrow') };
    });
  };

  for (const [key, name] of NARROW) {
    const m = await measure(key);
    ok(name + ' 卡片带 qt-narrow 类', !!(m && m.narrow));
    ok(name + ' 宽度约 75%', !!(m && m.ratio > 0.72 && m.ratio < 0.78), m ? `卡片${m.cw}px/父${m.pw}px=${m.ratio}` : '无卡片');
  }
  for (const [key, name] of FULL) {
    const m = await measure(key);
    ok(name + ' 保持满宽', !!(m && !m.narrow && m.ratio > 0.97), m ? `卡片${m.cw}px/父${m.pw}px=${m.ratio} narrow=${m.narrow}` : '无卡片');
  }

  ok('0 JS 报错', jsErrors.length === 0, jsErrors.join(' | '));

  // 截图复述总结压缩效果
  await page.goto(BASE + '/admin/#/stories', { waitUntil: 'networkidle2' });
  await sleep(350);
  await page.screenshot({ path: 'C:/Users/Administrator/WorkBuddy/2026-12-10-22-15-29/speakup/tests/shots/card_width_narrow.png', fullPage: false });

  await browser.close();
  console.log('\n=== 结果 ===');
  console.log(fail.length ? '失败项: ' + fail.join(', ') : '全部通过');
  process.exit(fail.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
