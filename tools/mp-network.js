const automator = require('miniprogram-automator');
(async () => {
  const mini = await automator.connect({ wsEndpoint: 'ws://localhost:9421' });
  const page = await mini.currentPage();
  await mini.reLaunch('/pages/home/home');
  const loaded = await mini.currentPage();
  await loaded.waitFor(10000);
  console.log(JSON.stringify(await loaded.data(), null, 2));
  await mini.disconnect();
})().catch((e) => { console.error(e); process.exit(1); });
