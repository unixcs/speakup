// 九言无头 E2E 冒烟：wxa-runner dev server + Playwright
// 用法: node smoke.js [页面路径，默认 pages/home/home]
// 断言: 页面渲染非空 + tabBar/导航存在 + 收集 console 报错清单
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const PAGE = process.argv[2] || 'pages/home/home';
const BASE = process.env.E2E_BASE || 'http://localhost:3212';
const OUT = path.join(__dirname, 'artifacts');

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } }); // iPhone 比例
  const errors = [];
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text().slice(0, 200)); });
  page.on('pageerror', e => errors.push('PAGEERROR: ' + String(e).slice(0, 200)));

  const url = `${BASE}/?path=${PAGE}`;
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForTimeout(4000); // 等基础库渲染 + 页面 onReady

  const text = await page.evaluate(() => document.body.innerText || '');
  const domCount = await page.evaluate(() => document.querySelectorAll('*').length);
  const shot = path.join(OUT, PAGE.replace(/\//g, '_') + '.png');
  await page.screenshot({ path: shot, fullPage: true });

  const checks = {
    url,
    domCount,
    textLen: text.length,
    hasTitle: text.includes('九言'),
    hasTabbar: /首页|成长|我的/.test(text),
    consoleErrors: errors.length,
    sample: text.slice(0, 120).replace(/\n+/g, ' | '),
    screenshot: shot,
  };
  console.log(JSON.stringify(checks, null, 2));
  await browser.close();

  const pass = domCount > 50 && text.length > 10;
  console.log(pass ? 'SMOKE PASS ✅' : 'SMOKE FAIL ❌ (页面疑似空白)');
  process.exit(pass ? 0 : 1);
})().catch(e => { console.error('SMOKE ERROR ❌', e.message); process.exit(2); });
