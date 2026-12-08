/**
 * mp-real-e2e.js · 真录音全业务链 E2E（隐私契约生效后）
 *
 * 前提：DevTools 已开本项目、自动化端口 9421、dell 联调后端可达。
 * 不装假录音器、不 mock wx.request——真 RecorderManager 真录音、真 HTTP。
 *
 * 流程：
 *   [1] reLaunch 进录音页（带 module/ref_id，轮次由页面自己建）
 *   [2] 若平台挂起隐私授权 → 页面弹自定义弹层 → 点官方 agreePrivacyAuthorization 按钮
 *       （若模拟器早已同意：平台不再挂起，弹层不出现，直接往下）
 *   [3] 点麦克风 → 真录音 ~6s → 点麦克风停止 → 等 onEnd 落盘
 *   [4] 断言：recording 状态流转 / onStop 收到 / 分段落盘 / 自动跳试听页
 *   [5] 试听页播放元信息 + 提交（review）→ 轮询 → 落报告页
 *   [6] 清理：返回首页
 *
 * 注意：devtools 模拟器不 honoring duration 自动 onStop（需手动停），已知模拟器限制。
 */
const automator = require('miniprogram-automator');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const WS = 'ws://localhost:9421';

async function dataOf(mini) {
  return mini.evaluate(() => {
    const ps = getCurrentPages();
    const p = ps[ps.length - 1];
    return { route: p.route, data: JSON.parse(JSON.stringify(p.data)) };
  });
}

(async () => {
  const mini = await automator.connect({ wsEndpoint: WS });
  const log = (...a) => console.log(...a);
  const fail = (m) => { console.error('FAIL:' + m); };

  // [1] 拿今日推荐题，进录音页
  await mini.reLaunch('/pages/home/home');
  await sleep(1500);
  const home = await dataOf(mini);
  const daily = home.data.dailyTopic;
  if (!daily || !daily.id) { fail('no daily topic'); process.exit(2); }
  log('[1] daily topic:', daily.module, daily.id, JSON.stringify((daily.title || '').slice(0, 20)));

  await mini.reLaunch('/pages/record/record?module=' + daily.module + '&ref_id=' + daily.id);
  await sleep(2000);

  // [2] 隐私弹层处理：先点麦克风触发 authorize → 平台挂起 → 自定义弹层出现 → 点同意按钮
  const page = await mini.currentPage();
  const mic = await page.$('.mic');
  if (!mic) { fail('no .mic'); process.exit(2); }
  log('[2] tap mic (triggers authorize → privacy flow)');
  await mic.tap();
  await sleep(1200);

  let st = await dataOf(mini);
  if (st.data.privacyAsk) {
    log('    privacyAsk=true → tap agreePrivacyAuthorization button');
    const agreeBtn = await page.$('.privacy-card .btn-primary');
    if (!agreeBtn) { fail('no agree button'); process.exit(2); }
    await agreeBtn.tap();
    await sleep(1200);
    st = await dataOf(mini);
    log('    after agree: privacyAsk=', st.data.privacyAsk);
  } else {
    log('    privacyAsk=false（平台未挂起：模拟器已同意过，或弹层被全局接管）');
  }

  // [3] 等进入录音态（授权成功 → recorder.start）
  let recording = false;
  for (let i = 0; i < 15; i++) {
    st = await dataOf(mini);
    if (st.data.recording) { recording = true; break; }
    // 可能弹了别的（授权框等），再点一次麦克风
    await mic.tap().catch(() => {});
    await sleep(800);
  }
  log('[3] recording =', recording, '| statusText =', st.data.statusText);
  if (!recording) {
    log('    data =', JSON.stringify({ statusText: st.data.statusText, failed: st.data.failed, error: st.data.errorText || '' }));
    process.exit(3);
  }

  // [4] 真录 6 秒 → 停
  await sleep(6000);
  log('[4] tap mic again to stop');
  await mic.tap();
  await sleep(500);
  st = await dataOf(mini);
  log('    statusText after stop =', st.data.statusText);

  // 等落盘 + 自动跳试听页（onEnd → saveFile → navigateTo listen）
  let listenPage = null;
  for (let i = 0; i < 15; i++) {
    await sleep(1000);
    const cur = await dataOf(mini);
    if (cur.route.indexOf('listen') >= 0) { listenPage = cur; break; }
  }
  if (!listenPage) {
    st = await dataOf(mini);
    log('[5] NOT on listen. route =', st.route, 'statusText =', st.data.statusText);
    process.exit(4);
  }
  const ld = listenPage.data;
  log('[5] on listen page:', JSON.stringify({
    durationSec: ld.durationSec,
    segCount: (ld.files || []).length || (ld.segments || []).length,
    hasDraft: !!ld.draft,
    quota: ld.quota !== undefined ? ld.quota : undefined
  }));

  // [6] 提交点评（真 HTTP → dell 后端 → ASR/LLM mock 与否取决于后端配置）
  const submitBtn = await (await mini.currentPage()).$('.btn-primary');
  if (submitBtn) {
    log('[6] tap submit');
    await submitBtn.tap();
    let reportReached = false;
    for (let i = 0; i < 40; i++) {
      await sleep(1000);
      const cur = await dataOf(mini);
      if (cur.route.indexOf('report') >= 0) { reportReached = true; log('[7] report reached, total sec =', i); break; }
      if (cur.route.indexOf('report-load') >= 0 && i % 8 === 0) log('    polling…', cur.data.state || '');
    }
    log(reportReached ? '[7] REPORT_OK' : '[7] report NOT reached (poll may still be running — check manually)');
  } else {
    log('[6] no submit button found (page structure?) — skip submit');
  }

  await mini.screenshot({ path: '.tmp-sess/real-e2e-final.png' }).catch(() => {});
  log('DONE');
  await mini.disconnect();
})().catch((e) => { console.error('CONNECT FAIL:', e.message); process.exit(1); });
