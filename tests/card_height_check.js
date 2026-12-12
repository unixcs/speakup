const puppeteer = require('puppeteer-core');
const BASE = 'http://127.0.0.1:8060';
const sleep = ms => new Promise(r => setTimeout(r, ms));

// 7 个 story-like 板块：高度压缩约 25%，宽度复原 100%
const NARROW = [
  ['scene_job', '求职面试'], ['scene_work', '职场沟通'], ['scene_public', '公开表达'],
  ['scene_daily', '日常聊天'], ['scene_biz', '商务对接'], ['scene_conflict', '冲突处理'],
  ['stories', '复述总结']
];
const FULL = [['daily_pool', '今日推荐'], ['topics', '随机话题']];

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
  const measure = async (key) => {
    await page.goto(BASE + '/admin/#/' + key, { waitUntil: 'networkidle2' });
    await sleep(300);
    return page.evaluate(() => {
      const card = document.querySelector('.quick-topic-card');
      if (!card) return null;
      const parent = card.parentElement;
      const r = card.getBoundingClientRect();
      return {
        h: Math.round(r.height), w: Math.round(r.width), pw: Math.round(parent.getBoundingClientRect().width),
        compact: card.classList.contains('qt-compact'), stars: card.querySelectorAll('.req-star').length
      };
    });
  };

  for (const [key, name] of NARROW) {
    const m = await measure(key);
    ok(name + ' 带 qt-compact 类', !!(m && m.compact));
    ok(name + ' 宽度复原满宽', !!(m && m.w / m.pw > 0.97), m ? `${m.w}/${m.pw}` : '无卡片');
    ok(name + ' 红星仍在', !!(m && m.stars >= 2), m ? '红星=' + m.stars : '');
  }
  for (const [key, name] of FULL) {
    const m = await measure(key);
    ok(name + ' 不受影响（无 qt-compact）', !!(m && !m.compact && m.w / m.pw > 0.97), m ? `h=${m.h} w=${m.w}/${m.pw} compact=${m.compact}` : '');
  }

  // 复述总结：空标题仍被必填校验拦截
  await page.goto(BASE + '/admin/#/stories', { waitUntil: 'networkidle2' });
  await sleep(300);
  await page.evaluate(() => { const t = document.querySelector('#qtTitle'); if (t) t.value = ''; });
  await page.click('[data-action="qt-save"]');
  await sleep(200);
  const toast = await page.evaluate(() => (document.querySelector('#toast') || {}).textContent || '');
  ok('压缩后 必填校验仍生效', toast.indexOf('题目标题') >= 0, 'toast=' + toast.trim());

  ok('0 JS 报错', jsErrors.length === 0, jsErrors.join(' | '));

  await page.goto(BASE + '/admin/#/scene_job', { waitUntil: 'networkidle2' });
  await sleep(350);
  await page.screenshot({ path: 'C:/Users/Administrator/WorkBuddy/2026-12-10-22-15-29/speakup/tests/shots/card_height_compact.png', fullPage: false });

  await browser.close();
  console.log('\n=== 结果 ===');
  console.log(fail.length ? '失败项: ' + fail.join(', ') : '全部通过');
  process.exit(fail.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
