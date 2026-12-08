/**
 * mp-probe-prod.js · 用模拟器真实 code 预检生产 wx-login
 *
 * code 绑 AppID 不绑域名：devtools wx.login（九言 appid）出的 code 打
 * https://speakup-api.oiob.cn/v1/auth/wx-login，返回 token 即生产链路通。
 * 用法：node tools/mp-probe-prod.js
 */
const automator = require('miniprogram-automator');

(async () => {
  const mini = await automator.connect({ wsEndpoint: 'ws://localhost:9421' });
  const res = await mini.evaluate(() => new Promise((resolve) => {
    wx.login({
      success: (r) => {
        if (!r.code) { resolve({ stage: 'no-code' }); return; }
        wx.request({
          url: 'https://speakup-api.oiob.cn/v1/auth/wx-login',
          method: 'POST',
          data: { code: r.code },
          header: { 'Content-Type': 'application/json' },
          timeout: 15000,
          success: (resp) => resolve({ stage: 'request-ok', status: resp.statusCode, body: resp.data }),
          fail: (e) => resolve({ stage: 'request-fail', errMsg: e && e.errMsg })
        });
      },
      fail: (e) => resolve({ stage: 'login-fail', errMsg: e && e.errMsg })
    });
  }));
  console.log(JSON.stringify(res, null, 2));
  await mini.disconnect();
  const ok = res.stage === 'request-ok' && res.status === 200 && res.body && res.body.token;
  process.exit(ok ? 0 : 2);
})().catch((e) => {
  console.error(e && e.stack ? e.stack : e);
  process.exit(1);
});
