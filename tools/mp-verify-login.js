/**
 * mp-verify-login.js · 模拟器登录链路验收
 *
 * 前置：开发者工具已打开九言项目且自动化端口 9421 开启（cli auto --project ... --auto-port 9421）。
 * 动作：清 su_token → reLaunch 首页 → 等 8s → 断言 token 落地 + 首页真实渲染（非 loading/failed）。
 * 用法：node tools/mp-verify-login.js
 */
const automator = require('miniprogram-automator');

(async () => {
  const mini = await automator.connect({ wsEndpoint: 'ws://localhost:9421' });
  await mini.callWxMethod('removeStorageSync', 'su_token');
  let page = await mini.reLaunch('/pages/home/home');
  await page.waitFor(8000);
  page = await mini.currentPage();
  const token = await mini.callWxMethod('getStorageSync', 'su_token');
  const data = await page.data();
  const verdict = {
    path: page.path,
    hasToken: Boolean(token),
    tokenPrefix: String(token || '').slice(0, 10),
    loading: data.loading,
    failed: data.failed,
    dailyTopic: data.dailyTopic ? (data.dailyTopic.title || data.dailyTopic.id) : null,
    sceneCats: Array.isArray(data.sceneCats) ? data.sceneCats.length : null
  };
  console.log(JSON.stringify(verdict, null, 2));
  await mini.disconnect();
  const ok = verdict.hasToken && !verdict.loading && !verdict.failed && verdict.dailyTopic;
  process.exit(ok ? 0 : 2);
})().catch((e) => {
  console.error(e && e.stack ? e.stack : e);
  process.exit(1);
});
