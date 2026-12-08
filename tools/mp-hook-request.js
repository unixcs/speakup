/**
 * mp-hook-request.js · 给 wx.request 打补丁，观察首页发起的真实请求
 * 用法：node tools/mp-hook-request.js
 */
const automator = require('miniprogram-automator');

(async () => {
  const mini = await automator.connect({ wsEndpoint: 'ws://localhost:9421' });
  const logs = [];
  mini.on('console', (msg) => {
    logs.push((msg.type || 'log') + ': ' + (msg.args || []).map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' '));
  });

  const hooked = await mini.evaluate(() => {
    if (wx.__reqHooked) return 'already';
    const orig = wx.request.bind(wx);
    wx.request = function (opt) {
      const t0 = Date.now();
      const tag = (opt.method || 'GET') + ' ' + opt.url;
      console.warn('[hook] fire  ' + tag);
      return orig(Object.assign({}, opt, {
        success: (r) => { console.warn('[hook] ok    ' + tag + ' -> ' + r.statusCode + ' (' + (Date.now() - t0) + 'ms)'); if (opt.success) opt.success(r); },
        fail: (e) => { console.warn('[hook] fail  ' + tag + ' -> ' + ((e && e.errMsg) || '?') + ' (' + (Date.now() - t0) + 'ms)'); if (opt.fail) opt.fail(e); }
      }));
    };
    wx.__reqHooked = true;
    return 'hooked';
  });
  console.log('hook:', hooked);

  await mini.callWxMethod('removeStorageSync', 'su_token');
  let page = await mini.reLaunch('/pages/home/home');
  await page.waitFor(12000);
  page = await mini.currentPage();
  const data = await page.data();
  console.log('--- console ---');
  logs.forEach((l) => console.log(l));
  console.log('--- state ---');
  console.log(JSON.stringify({ loading: data.loading, failed: data.failed, dailyTopic: data.dailyTopic ? data.dailyTopic.title : null, streak: data.streak }));
  await mini.disconnect();
})().catch((e) => {
  console.error(e && e.stack ? e.stack : e);
  process.exit(1);
});
