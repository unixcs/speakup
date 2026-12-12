// 九言无头 E2E：wxa-runner dev server + Playwright（本地 dell 与 GitHub Actions 双执行位）
// 用法: node smoke.js [页面路径，默认 pages/home/home]
// 断言: 正常态渲染（首页=问候/打卡/今日推荐/模块卡/场景宫格/tabBar）+ console 零报错
// 登录与数据全部由 setup.js 夹具提供，不依赖后端、不接触生产。
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const PAGE = process.argv[2] || 'pages/home/home';
const BASE = process.env.E2E_BASE || 'http://localhost:3212';
const OUT = path.join(__dirname, 'artifacts');
const HOME_TITLE = '如果可以回到十年前，你会对当时的自己说什么';

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } }); // iPhone 比例
  const errors = [];
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text().slice(0, 200)); });
  page.on('pageerror', e => errors.push('PAGEERROR: ' + String(e).slice(0, 200)));

  const url = `${BASE}/?path=${PAGE}`;
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForTimeout(4000); // 等基础库渲染 + onShow→load→夹具应答→apply

  // 小程序页面内容渲染在 shadow DOM（甚至 iframe）里，body.innerText 拿不到——递归穿透收集全文
  const collect = async (ctx) => ctx.evaluate(() => {
    const chunks = [document.body ? document.body.innerText : ''];
    const walk = (root) => {
      chunks.push(root.textContent || '');
      root.querySelectorAll('*').forEach(el => { if (el.shadowRoot) walk(el.shadowRoot); });
    };
    walk(document);
    return chunks.join('\n');
  });
  const texts = [await collect(page)];
  for (const f of page.frames()) {
    if (f !== page.mainFrame()) { try { texts.push(await collect(f)); } catch (e) { /* 跨域帧忽略 */ } }
  }
  const text = texts.join('\n');
  const domCount = await page.evaluate(() => document.querySelectorAll('*').length);
  const shot = path.join(OUT, PAGE.replace(/\//g, '_') + '.png');
  await page.screenshot({ path: shot, fullPage: true });

  const checks = {
    url,
    domCount,
    textLen: text.length,
    hasTitle: text.includes('九言'),
    hasTabbar: /首页|成长|我的/.test(text),
    // 首页正常态专项（夹具数据驱动；v5 UI 已移除问候条，不再断言，避免时区相关 flaky）
    // 2026-12-12：PR#2 重做今日推荐卡（每日精选→今日推荐标签+meta 行+双按钮），旧「左右滑动换题」提示已移除，断言对齐新 UI
    hasDailyTopic: text.includes(HOME_TITLE),
    hasDeckHint: text.includes('今日推荐') && text.includes('准备 30 秒'),
    hasModules: text.includes('复述总结') && text.includes('随机话题'),
    hasScenes: text.includes('求职面试') && text.includes('冲突处理'),
    hasActions: text.includes('就它了') && text.includes('换一道题'),
    consoleErrors: errors.length,
    errorSample: errors.slice(0, 3),
    screenshot: shot
  };
  console.log(JSON.stringify(checks, null, 2));
  await browser.close();

  const homeOk = checks.hasTitle && checks.hasTabbar && checks.hasDailyTopic &&
    checks.hasDeckHint && checks.hasModules && checks.hasScenes && checks.hasActions &&
    checks.consoleErrors === 0;
  console.log(homeOk ? 'SMOKE PASS ✅（首页正常态：夹具数据全渲染、console 零报错）' : 'SMOKE FAIL ❌');
  process.exit(homeOk ? 0 : 1);
})().catch(e => { console.error('SMOKE ERROR ❌', e.message); process.exit(2); });
