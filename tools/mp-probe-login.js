/**
 * mp-probe-login.js · 在 appservice 内逐步探测登录链路
 *
 * 1) wx.login 是否能拿到 code
 * 2) 用该 code 直接 wx.request 打 dell /v1/auth/wx-login，看 statusCode / errMsg / body
 * 用法：node tools/mp-probe-login.js
 */
const automator = require('miniprogram-automator');

(async () => {
  const mini = await automator.connect({ wsEndpoint: 'ws://localhost:9421' });
  const step1 = await mini.evaluate(() => new Promise((resolve) => {
    wx.login({
      success: (res) => resolve({ ok: true, hasCode: Boolean(res.code), codeLen: (res.code || '').length }),
      fail: (e) => resolve({ ok: false, errMsg: e && e.errMsg })
    });
  }));
  console.log('wx.login =>', JSON.stringify(step1));

  const step2 = await mini.evaluate(() => new Promise((resolve) => {
    wx.login({
      success: (res) => {
        if (!res.code) { resolve({ stage: 'no-code' }); return; }
        wx.request({
          url: 'http://DELL-TAILSCALE-IP:8090/v1/auth/wx-login',
          method: 'POST',
          data: { code: res.code },
          header: { 'Content-Type': 'application/json' },
          timeout: 15000,
          success: (r) => resolve({ stage: 'request-ok', status: r.statusCode, body: r.data }),
          fail: (e) => resolve({ stage: 'request-fail', errMsg: e && e.errMsg })
        });
      },
      fail: (e) => resolve({ stage: 'login-fail', errMsg: e && e.errMsg })
    });
  }));
  console.log('wx-login =>', JSON.stringify(step2));
  await mini.disconnect();
})().catch((e) => {
  console.error(e && e.stack ? e.stack : e);
  process.exit(1);
});
