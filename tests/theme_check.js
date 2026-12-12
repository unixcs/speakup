// 换底色后的视觉/样式核对：截图 + 关键元素计算样式
const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer-core');

const BASE = 'http://127.0.0.1:8060';
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const OUT = path.join(__dirname, 'shots');

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const login = await fetch(BASE + '/admin/api/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}'
  }).then((r) => r.json());

  const browser = await puppeteer.launch({
    executablePath: CHROME, headless: 'new',
    args: ['--no-sandbox', '--disable-gpu', '--force-device-scale-factor=1']
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 900 });
  await page.evaluateOnNewDocument((t) => {
    try { localStorage.setItem('speakup_admin_token', t); } catch (e) {}
  }, login.token);

  const targets = [
    ['dashboard', '#/dashboard', 'dashboard.png'],
    ['scene_job', '#/scene_job', 'scene_job.png'],
    ['topics', '#/topics', 'topics.png']
  ];
  const styles = [];
  for (const [name, hash, file] of targets) {
    await page.goto(BASE + '/admin/' + hash, { waitUntil: 'networkidle2', timeout: 30000 });
    await page.waitForSelector('#sideNav', { timeout: 15000 });
    await new Promise((r) => setTimeout(r, 800));
    await page.screenshot({ path: path.join(OUT, file) });
    const s = await page.evaluate(() => {
      const cs = (sel) => {
        const el = document.querySelector(sel);
        if (!el) return null;
        const c = getComputedStyle(el);
        return { bg: c.backgroundColor, color: c.color, border: c.borderColor };
      };
      return {
        body: cs('body'), topbar: cs('.topbar'), card: cs('.card'),
        table: cs('table.data th'), input: cs('.input'),
        root: getComputedStyle(document.documentElement).getPropertyValue('--background').trim()
      };
    });
    styles.push({ name, ...s });
  }
  await browser.close();
  console.log(JSON.stringify(styles, null, 2));
})().catch((e) => { console.error('FAIL', e.message); process.exit(1); });
