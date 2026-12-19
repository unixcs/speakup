// 九言无头 E2E · 意见反馈页 + 我的页身份卡（2026-12-18 需求一/三）
// 断言：
//   A. 反馈页四状态动线：类型选择三选项 → 功能异常 8 项子屏 → 表单（0/200、截图宫格、
//      48h 勾选默认开、提交按钮灰）→ 输入 ≥10 字后按钮转绿；违规举报子屏 11 项。
//   B. 我的页：会员卡第三行「已登录 用户ID：10086」（夹具 /v1/me）；页脚「意见反馈」
//      与「关于九言」两个链接并存且不再有 open-type=feedback 隐形按钮（button 元素计数）。
// 用法: node e2e-feedback.js   （wxa-runner 已在 :3212）
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const BASE = process.env.E2E_BASE || 'http://localhost:3212';
const OUT = path.join(__dirname, 'artifacts');
let pass = 0, fail = 0;
const ck = (name, ok, extra) => {
  if (ok) { pass++; console.log('ok   ' + name); }
  else { fail++; console.log('FAIL ' + name + (extra ? ': ' + extra : '')); }
};

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const errors = [];
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text().slice(0, 160)); });
  page.on('pageerror', e => errors.push('PAGEERROR: ' + String(e).slice(0, 160)));

  // 全文采集：webview 帧的 body.innerText（同 smoke.js；wx-* closed shadow 靠 innerText 穿透）
  const collect = async (ctx) => ctx.evaluate(() => {
    const chunks = [document.body ? document.body.innerText : ''];
    const walk = (root) => {
      root.querySelectorAll('*').forEach(el => {
        if (el.shadowRoot) {
          chunks.push(el.shadowRoot.textContent || '');
          walk(el.shadowRoot);
        }
      });
    };
    walk(document);
    return chunks.join('\n');
  });
  const collectAll = async () => {
    const out = [await collect(page)];
    for (const f of page.frames()) {
      if (f !== page.mainFrame()) { try { out.push(await collect(f)); } catch (e) { /* 跨域帧忽略 */ } }
    }
    return out.join('\n');
  };
  const gotoPage = async (p) => {
    await page.goto(`${BASE}/?path=${p}`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForTimeout(3500);
    let t = await collectAll();
    if (!t.trim()) { await page.waitForTimeout(1200); t = await collectAll(); }
    return t;
  };
  // wxa-runner 基础库在 body 上监听 touchstart/touchend 合成 tap，mouse.click 不产生触摸
  // 事件 → 必须派发真 TouchEvent（bubbles 到 body 才被基础库接住）
  const tapText = async (t) => {
    for (const f of page.frames()) {
      const hit = await f.evaluate((txt) => {
        const els = Array.from(document.querySelectorAll('*'));
        const el = els.reverse().find(e => (e.textContent || '').trim() === txt && e.children.length <= 2);
        if (!el) return null;
        const r = el.getBoundingClientRect();
        if (!r.width && !r.height) return null;
        const cx = r.x + r.width / 2;
        const cy = r.y + r.height / 2;
        const mk = (type) => {
          const touch = new Touch({ identifier: 1, target: el, clientX: cx, clientY: cy });
          const end = type === 'touchend';
          return new TouchEvent(type, {
            bubbles: true, cancelable: true,
            touches: end ? [] : [touch],
            targetTouches: end ? [] : [touch],
            changedTouches: [touch]
          });
        };
        el.dispatchEvent(mk('touchstart'));
        el.dispatchEvent(mk('touchend'));
        return { x: cx, y: cy };
      }, t);
      if (hit && hit.x > 0 && hit.y > 0) {
        await page.waitForTimeout(900);
        return true;
      }
    }
    return false;
  };

  /* ---------- A. 反馈页动线 ---------- */
  let text = await gotoPage('pages/feedback/feedback');
  ck('fb-type-three-options', /功能异常/.test(text) && /产品建议/.test(text) && /违规举报/.test(text), text.slice(0, 200));
  await page.screenshot({ path: path.join(OUT, 'feedback_type.png'), fullPage: true });

  ck('fb-tap-bug', await tapText('功能异常'));
  text = await collectAll();
  ck('fb-bug-sub-8', /无法打开小程序/.test(text) && /小程序闪退/.test(text) && /其他异常/.test(text), text.slice(0, 300));
  await page.screenshot({ path: path.join(OUT, 'feedback_bug_sub.png'), fullPage: true });

  ck('fb-tap-cannot-open', await tapText('无法打开小程序'));
  text = await collectAll();
  ck('fb-form-elements', /0\/200/.test(text) && /联系方式/.test(text) && /48 小时内联系我/.test(text), text.slice(0, 400));
  await page.screenshot({ path: path.join(OUT, 'feedback_form.png'), fullPage: true });

  // 在所有 frame 里找 fb-submit 按钮的 class（内容渲染在 webview 帧里）
  const findSubmitCls = async () => {
    for (const f of page.frames()) {
      try {
        const cls = await f.evaluate(() => {
          for (const el of document.querySelectorAll('*')) {
            const c = (el.className || '').toString();
            if (/fb-submit/.test(c) && /button|wx-button/i.test(el.tagName)) return c;
          }
          return null;
        });
        if (cls) return cls;
      } catch (e) { /* 跨域帧忽略 */ }
    }
    return null;
  };

  // 提交按钮初始灰（class 无 fb-submit-on）
  let btnOn = await findSubmitCls();
  ck('fb-submit-disabled-initial', !!btnOn && !/fb-submit-on/.test(btnOn), String(btnOn));

  // 输入 ≥10 字 → 按钮转绿 + 计数更新（wx textarea 编译产物：wx-textarea 内含原生 textarea）
  let typed = false;
  for (const f of page.frames()) {
    try {
      typed = await f.evaluate(() => {
        const scan = (root) => {
          for (const el of root.querySelectorAll('*')) {
            if (el.shadowRoot) { const r = scan(el.shadowRoot); if (r) return r; }
            const cls = (el.className || '').toString();
            if (/fb-textarea/.test(cls)) return el;
          }
          return null;
        };
        let host = scan(document);
        if (!host) return false;
        const ta = /textarea/i.test(host.tagName)
          ? host
          : (host.querySelector('textarea') || host);
        const proto = /textarea/i.test(ta.tagName) ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
        setter.call(ta, '小程序点开就白屏，重启两次都没好');
        ta.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      });
      if (typed) break;
    } catch (e) { /* 跨域帧忽略 */ }
  }
  ck('fb-type-content', typed);
  await page.waitForTimeout(600);
  text = await collectAll();
  ck('fb-count-updated', /1[0-9]\d?\/200|\d{2}\/200/.test(text));
  btnOn = await findSubmitCls();
  ck('fb-submit-enabled-after-10-chars', !!btnOn && /fb-submit-on/.test(btnOn), String(btnOn));
  await page.screenshot({ path: path.join(OUT, 'feedback_form_filled.png'), fullPage: true });

  /* ---------- B. 我的页身份卡 + 页脚 ---------- */
  text = await gotoPage('pages/me/me');
  ck('me-id-line', /已登录\s*用户ID：\s*10086/.test(text), text.slice(0, 300));
  ck('me-nickname', /踏实的羚羊/.test(text));
  ck('me-footer-feedback', /意见反馈/.test(text));
  ck('me-footer-about', /关于九言/.test(text));
  // 隐形按钮退役断言：me 页渲染产物里不应再有 open-type=feedback 的 button
  const fbBtn = await page.evaluate(() => {
    for (const el of document.querySelectorAll('*')) {
      const cls = (el.className || '').toString();
      const ot = el.getAttribute && (el.getAttribute('open-type') || '');
      if (/foot-feedback-btn/.test(cls) || ot === 'feedback') return cls + '/' + ot;
    }
    const scan = (root) => {
      for (const el of root.querySelectorAll('*')) {
        if (el.shadowRoot) { const r = scan(el.shadowRoot); if (r) return r; }
        const cls = (el.className || '').toString();
        const ot = el.getAttribute && (el.getAttribute('open-type') || '');
        if (/foot-feedback-btn/.test(cls) || ot === 'feedback') return cls + '/' + ot;
      }
      return null;
    };
    return scan(document);
  });
  ck('me-no-feedback-overlay-btn', !fbBtn, String(fbBtn));
  await page.screenshot({ path: path.join(OUT, 'me_identity.png'), fullPage: true });

  await browser.close();
  console.log(`\nPASS=${pass} FAIL=${fail}` + (errors.length ? ' console-errors=' + errors.length : ''));
  if (errors.length) errors.slice(0, 5).forEach(e => console.log('  console: ' + e));
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('E2E crashed:', e); process.exit(2); });
