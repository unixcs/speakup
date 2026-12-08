const automator = require('miniprogram-automator');
(async () => {
  const mini = await automator.connect({ wsEndpoint: 'ws://localhost:9421' });
  const steps = [];
  const login = await mini.callWxMethod('request', {
    url: 'http://DELL-TAILSCALE-IP:8090/v1/auth/wx-login',
    method: 'POST',
    data: { code: 'diagnostic-code' },
    header: { 'content-type': 'application/json' },
    timeout: 10000
  });
  console.log('wx-login', JSON.stringify(login));
  const result = await mini.callWxMethod('request', {
    url: 'http://DELL-TAILSCALE-IP:8090/v1/auth/dev-login',
    method: 'POST',
    data: { device_id: 'automator-diagnostic' },
    header: { 'content-type': 'application/json' },
    timeout: 10000
  });
  console.log('dev-login', JSON.stringify(result));
  await mini.disconnect();
})().catch((error) => { console.error(error && error.message ? error.message : error); process.exit(1); });
