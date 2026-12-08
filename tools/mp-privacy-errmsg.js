/**
 * mp-privacy-errmsg.js · 拿 authorize/requirePrivacyAuthorize 的原始 errMsg
 * 判别表：
 *   "not declared in the privacy agreement" → 后台隐私指引未勾「麦克风」→ 去后台补勾
 *   "auth deny" / "authorize:fail auth deny"           → 用户拒过 → 去设置打开
 *   "privacy permission is not authorized"  → 隐私协议未同意
 */
const automator = require('miniprogram-automator');

(async () => {
  const mini = await automator.connect({ wsEndpoint: 'ws://localhost:9421' });

  const r1 = await mini.evaluate(() => new Promise((resolve) => {
    wx.authorize({ scope: 'scope.record',
      success: (r) => resolve('SUCCESS ' + JSON.stringify(r)),
      fail: (e) => resolve('FAIL ' + (e && e.errMsg)) });
  }));
  console.log('[authorize scope.record] =>', r1);

  const r2 = await mini.evaluate(() => new Promise((resolve) => {
    if (!wx.requirePrivacyAuthorize) return resolve('NO requirePrivacyAuthorize API');
    wx.requirePrivacyAuthorize({
      success: () => resolve('SUCCESS'),
      fail: (e) => resolve('FAIL ' + (e && e.errMsg)) });
  }));
  console.log('[requirePrivacyAuthorize] =>', r2);

  const r3 = await mini.evaluate(() => new Promise((resolve) => {
    const rm = wx.getRecorderManager();
    rm.onError((e) => resolve('ON_ERROR ' + (e && e.errMsg)));
    rm.start({ duration: 2000, format: 'mp3' });
    setTimeout(() => resolve('NO_CALLBACK_5S'), 5000);
  }));
  console.log('[recorder.start raw] =>', r3);

  await mini.disconnect();
  console.log('done');
})().catch((e) => { console.error('CONNECT FAIL:', e.message); process.exit(1); });
