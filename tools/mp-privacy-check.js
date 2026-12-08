/**
 * mp-privacy-check.js · 隐私/录音权限链路探针
 * 用法：node tools/mp-privacy-check.js（需 DevTools 已开本项目且自动化端口 9421）
 * 判别：authorize 的具体 errMsg 是「用户拒过」「平台拦截(隐私指引未声明)」还是「已授权」
 */
const automator = require('miniprogram-automator');

(async () => {
  const mini = await automator.connect({ wsEndpoint: 'ws://localhost:9421' });
  console.log('[1] wx.getPrivacySetting:');
  try {
    const p = await mini.callWxMethod('getPrivacySetting');
    console.log('   needAuthorization =', p.needAuthorization);
    console.log('   privacyContractName =', JSON.stringify(p.privacyContractName));
  } catch (e) {
    console.log('   FAIL:', e.message || e);
  }

  console.log('[2] wx.getSetting (scope.record):');
  try {
    const s = await mini.callWxMethod('getSetting');
    console.log('   authSetting =', JSON.stringify(s.authSetting));
  } catch (e) {
    console.log('   FAIL:', e.message || e);
  }

  console.log('[3] wx.authorize({scope:"scope.record"}):');
  try {
    const a = await mini.callWxMethod('authorize', { scope: 'scope.record' });
    console.log('   SUCCESS:', JSON.stringify(a));
  } catch (e) {
    console.log('   FAIL errMsg =', e.message || JSON.stringify(e));
  }

  console.log('[4] RecorderManager.start 试探（1 秒后停）：');
  try {
    await mini.callWxMethod('getRecorderManager'); // 无此法则证明只能 evaluate
  } catch (e) { /* callWxMethod 不支持对象类 API，正常 */ }
  try {
    const r = await mini.evaluate(() => {
      return new Promise((resolve) => {
        const rm = wx.getRecorderManager();
        const timer = setTimeout(() => resolve('TIMEOUT_4S_NO_CALLBACK'), 4000);
        rm.onStart(() => { clearTimeout(timer); rm.stop(); resolve('START_OK'); });
        rm.onError((e) => { clearTimeout(timer); resolve('ON_ERROR: ' + JSON.stringify(e)); });
        rm.start({ duration: 1000, format: 'mp3' });
      });
    });
    console.log('   recorder =', r);
  } catch (e) {
    console.log('   evaluate FAIL:', e.message || e);
  }

  await mini.disconnect();
  console.log('done');
})().catch((e) => { console.error('CONNECT FAIL:', e.message); process.exit(1); });
