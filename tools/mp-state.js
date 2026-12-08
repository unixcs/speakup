const automator = require('miniprogram-automator');

(async () => {
  const mini = await automator.connect({ wsEndpoint: 'ws://localhost:9421' });
  const page = await mini.currentPage();
  const storage = await mini.callWxMethod('getStorageSync', 'su_token');
  console.log(JSON.stringify({
    path: page.path,
    hasToken: Boolean(storage),
    tokenPrefix: String(storage || '').slice(0, 8),
    homeText: await page.data()
  }, null, 2));
  await mini.disconnect();
})().catch((error) => {
  console.error(error && error.stack ? error.stack : error);
  process.exit(1);
});
