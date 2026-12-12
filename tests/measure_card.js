const puppeteer = require('puppeteer-core');
const BASE = 'http://127.0.0.1:8060';
const sleep = ms => new Promise(r => setTimeout(r, ms));
(async () => {
  const login = await fetch(BASE + '/admin/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }).then(r => r.json());
  const browser = await puppeteer.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: 'new', args: ['--no-sandbox', '--disable-gpu'] });
  const page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 900 });
  await page.evaluateOnNewDocument(t => { try { localStorage.setItem('speakup_admin_token', t); } catch (e) {} }, login.token);
  for (const key of ['stories', 'scene_job', 'topics', 'daily_pool']) {
    await page.goto(BASE + '/admin/#/' + key, { waitUntil: 'networkidle2' });
    await sleep(300);
    const m = await page.evaluate(() => {
      const card = document.querySelector('.quick-topic-card');
      if (!card) return null;
      const h = el => el ? Math.round(el.getBoundingClientRect().height) : 0;
      const fields = [...card.querySelectorAll('.field')].map(f => h(f));
      return {
        card: h(card), head: h(card.querySelector('.quick-topic-head')), body: h(card.querySelector('.quick-topic-body')),
        fields, textareas: [...card.querySelectorAll('textarea')].map(h),
        inputs: [...card.querySelectorAll('.input')].slice(0, 6).map(h),
        actions: h(card.querySelector('.qt-actions')), foot: h(card.querySelector('.qt-foot'))
      };
    });
    console.log(key, JSON.stringify(m));
  }
  await browser.close();
})().catch(e => { console.error(e); process.exit(1); });
