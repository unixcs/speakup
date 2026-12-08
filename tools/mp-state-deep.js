/**
 * mp-state-deep.js · 首页状态深查：25s 长等后 dump 完整 data
 * 判别「请求挂死」vs「apply 已跑但 loading 未关」
 * 用法：node tools/mp-state-deep.js
 */
const automator = require('miniprogram-automator');

(async () => {
  const mini = await automator.connect({ wsEndpoint: 'ws://localhost:9421' });
  const token = await mini.callWxMethod('getStorageSync', 'su_token');
  console.log('token-at-start:', Boolean(token));
  let page = await mini.reLaunch('/pages/home/home');
  await page.waitFor(25000);
  page = await mini.currentPage();
  const data = await page.data();
  console.log(JSON.stringify(data, null, 2).slice(0, 2500));
  await mini.disconnect();
})().catch((e) => {
  console.error(e && e.stack ? e.stack : e);
  process.exit(1);
});
