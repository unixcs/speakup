// 九言 UI 截图脚本：遍历全部页面，逐页 fullPage 截图（dell 本地方案二）
// 用法: node shots.js <theme>   → artifacts/shots/<theme>/*.png
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const THEME = process.argv[2] || 'bamboo';
const BASE = process.env.E2E_BASE || 'http://localhost:3212';
const OUT = path.join(__dirname, 'artifacts', 'shots', THEME);

const PAGES = [
  { name: '01-home', path: 'pages/home/home', q: '' },
  { name: '02-growth', path: 'pages/growth/growth', q: '' },
  { name: '03-me', path: 'pages/me/me', q: '' },
  { name: '04-scenes', path: 'pages/scenes/scenes', q: '' },
  { name: '05-stories', path: 'pages/stories/stories', q: '' },
  { name: '06-topic-detail', path: 'pages/topic-detail/topic-detail', q: '' },
  { name: '07-story-detail', path: 'pages/story-detail/story-detail', q: '&id=201' },
  { name: '08-prep', path: 'pages/prep/prep', q: '&module=topic&ref_id=101' },
  { name: '09-record', path: 'pages/record/record', q: '&module=topic&ref_id=101' },
  { name: '10-report', path: 'pages/report/report', q: '&round_id=901' },
  { name: '11-report-load', path: 'pages/report-load/report-load', q: '&round_id=901' }
];

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch();
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2 // 2x 高清，方便外部模型看清细节
  });
  const page = await context.newPage();

  const collect = async (ctx) => ctx.evaluate(() => {
    const chunks = [document.body ? document.body.innerText : ''];
    const walk = (root) => {
      chunks.push(root.textContent || '');
      root.querySelectorAll('*').forEach(el => { if (el.shadowRoot) walk(el.shadowRoot); });
    };
    walk(document);
    return chunks.join('\n');
  });

  const results = [];
  for (const p of PAGES) {
    const url = `${BASE}/?path=${p.path}${p.q}`;
    try {
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
      await page.waitForTimeout(5000); // 等渲染 + 夹具应答 + 图表 canvas
      const texts = [await collect(page)];
      for (const f of page.frames()) {
        if (f !== page.mainFrame()) { try { texts.push(await collect(f)); } catch (e) { /* 跨域帧忽略 */ } }
      }
      const text = texts.join('\n');
      const shot = path.join(OUT, p.name + '.png');
      await page.screenshot({ path: shot, fullPage: true });
      results.push({ name: p.name, url, textLen: text.length, screenshot: shot });
      console.log(`OK ${p.name} textLen=${text.length}`);
    } catch (e) {
      results.push({ name: p.name, url, error: e.message });
      console.log(`FAIL ${p.name}: ${e.message}`);
    }
  }
  await browser.close();
  fs.writeFileSync(path.join(OUT, '_summary.json'), JSON.stringify(results, null, 2));
  console.log('DONE theme=' + THEME + ' out=' + OUT);
})().catch(e => { console.error('SHOTS ERROR', e.message); process.exit(2); });
