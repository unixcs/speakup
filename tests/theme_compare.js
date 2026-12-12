// 候选底色对比：同一页面下替换 --background，出图对比
const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer-core');

const BASE = 'http://127.0.0.1:8060';
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const OUT = path.join(__dirname, 'shots');
const cands = [
  { k: 'A_F1F4F2', bg: '#F1F4F2', muted: '#E8EDEA', border: '#DCE3DF' },
  { k: 'B_ECF1ED', bg: '#ECF1ED', muted: '#E2E9E5', border: '#D7E0DB' },
  { k: 'C_E7EEEA', bg: '#E7EEEA', muted: '#DCE5E0', border: '#D1DBD6' }
];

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
  await page.setViewport({ width: 1280, height: 760 });
  await page.evaluateOnNewDocument((t) => {
    try { localStorage.setItem('speakup_admin_token', t); } catch (e) {}
  }, login.token);
  await page.goto(BASE + '/admin/#/scene_job', { waitUntil: 'networkidle2', timeout: 30000 });
  await page.waitForSelector('#sideNav', { timeout: 15000 });
  await new Promise((r) => setTimeout(r, 600));

  for (const c of cands) {
    await page.evaluate((c) => {
      const r = document.documentElement.style;
      r.setProperty('--background', c.bg);
      r.setProperty('--paper', c.bg);
      r.setProperty('--muted', c.muted);
      r.setProperty('--border', c.border);
      r.setProperty('--line', c.border);
      r.setProperty('--line-soft', c.muted);
      document.querySelector('.topbar').style.background = 'rgba(0,0,0,0)';
    }, c);
    await new Promise((r) => setTimeout(r, 300));
    await page.screenshot({ path: path.join(OUT, 'cand_' + c.k + '.png') });
  }
  await browser.close();
  console.log('done: ' + cands.map((c) => c.k).join(', '));
})().catch((e) => { console.error('FAIL', e.message); process.exit(1); });
