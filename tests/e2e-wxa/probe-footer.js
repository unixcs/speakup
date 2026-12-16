// 页脚对齐探针：意见反馈(button) vs 关于九言(view) 真机高度不一致取证（2026-12-16）
// 穿透 shadow DOM / iframe 找 .foot-links 两行，逐子元素导出：
//   ① 盒矩形 getBoundingClientRect  ② 计算样式（display/minHeight/lineHeight/fontSize/padding/boxSizing）
//   ③ 字形 Range 矩形（文本实际渲染位置）  ④ ::after 伪元素  ⑤ 全样式表含 button 的规则原文（抓 UA 注入规则完整属性清单）
// 疑似根因：style:v2 的 UA 规则 button:not([size=mini]) 特异性 (0,1,1) 压过 .foot-link (0,1,0)，
// 若该规则携带 font-size/line-height/height 等属性，按钮文字盒会撑高——v0.2.42 的 184px 幽灵宽度同源。
const { chromium } = require('playwright');

const BASE = process.env.E2E_BASE || 'http://localhost:3212';

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } }); // iPhone 比例，与真机对比口径一致
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e).slice(0, 150)));
  await page.goto(`${BASE}/?path=pages/me/me`, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForTimeout(4500); // 等基础库渲染 + onShow→load→夹具应答→apply

  const collect = () => {
    // --- ① 全样式表扫描：所有含 button 的规则原文（定位 UA 注入规则） ---
    const buttonRules = [];
    try {
      const scan = (rules, sheetIdx) => {
        for (const r of rules) {
          if (r.cssRules) { scan(r.cssRules, sheetIdx); continue; }
          const sel = r.selectorText || '';
          if (/button/i.test(sel)) {
            buttonRules.push({ sheet: sheetIdx, css: r.cssText.slice(0, 500) });
          }
        }
      };
      for (let i = 0; i < document.styleSheets.length; i++) {
        let rs = null;
        try { rs = document.styleSheets[i].cssRules; } catch (e) { continue; }
        if (rs) scan(rs, i);
        if (buttonRules.length > 80) break;
      }
    } catch (e) {}

    // --- ② 页脚两行逐子元素取证 ---
    const out = [];
    const dump = (root) => {
      root.querySelectorAll('.foot-links').forEach((row) => {
        const rr = row.getBoundingClientRect();
        const kids = [...row.children].map((el) => {
          const cs = el.ownerDocument.defaultView.getComputedStyle(el);
          const r = el.getBoundingClientRect();
          let glyphs = null;
          try {
            const range = el.ownerDocument.createRange();
            range.selectNodeContents(el);
            glyphs = [...range.getClientRects()].map((g) => ({
              t: +g.top.toFixed(1), b: +g.bottom.toFixed(1), h: +g.height.toFixed(1),
            }));
          } catch (e) { glyphs = 'range-fail:' + e.message.slice(0, 40); }
          const after = el.ownerDocument.defaultView.getComputedStyle(el, '::after');
          return {
            tag: el.tagName, cls: (el.className || '').toString(),
            rect: { t: +r.top.toFixed(1), b: +r.bottom.toFixed(1), h: +r.height.toFixed(1), w: +r.width.toFixed(1) },
            cs: {
              display: cs.display, minH: cs.minHeight, h: cs.height,
              lh: cs.lineHeight, fs: cs.fontSize, fw: cs.fontWeight,
              pt: cs.paddingTop, pb: cs.paddingBottom, pl: cs.paddingLeft, pr: cs.paddingRight,
              box: cs.boxSizing, va: cs.verticalAlign, mar: cs.margin, of: cs.overflow,
            },
            afterBorder: after ? after.borderTopWidth + ' ' + after.borderTopStyle : '?',
            glyphs,
          };
        });
        out.push({ row: { t: +rr.top.toFixed(1), h: +rr.height.toFixed(1) }, kids });
      });
      root.querySelectorAll('*').forEach((el) => { if (el.shadowRoot) dump(el.shadowRoot); });
    };
    dump(document);
    return { buttonRules, rows: out, sheets: document.styleSheets.length };
  };

  let data = null;
  for (const f of page.frames()) {
    try {
      const r = await f.evaluate(collect);
      if (r && r.rows.length) { data = r; break; }
    } catch (e) { /* 跨域帧忽略 */ }
  }

  console.log('PROBE_FOOTER_BEGIN');
  if (data) {
    console.log('sheets=' + data.sheets + ' buttonRules=' + data.buttonRules.length);
    console.log('--- button 规则原文（含 UA 注入） ---');
    for (const r of data.buttonRules) console.log('[sheet ' + r.sheet + '] ' + r.css);
    console.log('--- 页脚两行实测 ---');
    console.log(JSON.stringify(data.rows, null, 1));
  } else {
    console.log('NO_FOOTER_FOUND（页脚未渲染或穿透失败）');
  }
  console.log('PROBE_FOOTER_END');
  if (errors.length) console.log('PAGEERRORS: ' + errors.join(' | '));
  await browser.close();
  process.exit(0);
})();
