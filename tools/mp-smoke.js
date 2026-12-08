const automator = require('miniprogram-automator');

(async () => {
  const miniProgram = await automator.connect({ wsEndpoint: 'ws://localhost:9421' });
  const info = await miniProgram.systemInfo();
  console.log(JSON.stringify({ envVersion: info.envVersion, platform: info.platform, SDKVersion: info.SDKVersion }));
  let page = await miniProgram.currentPage();
  console.log('page=' + page.path);
  if (page.path !== 'pages/home/home') {
    page = await miniProgram.reLaunch('/pages/home/home');
  }
  await page.waitFor(5000);
  const current = await miniProgram.currentPage();
  console.log('after=' + current.path);
  await miniProgram.disconnect();
})().catch((error) => {
  console.error(error && error.stack ? error.stack : error);
  process.exit(1);
});
