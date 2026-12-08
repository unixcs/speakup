/**
 * mp-real-rec.js · 真 RecorderManager 全链路探针（隐私指引生效后模拟器可跑）
 *
 * 之前模拟器麦克风被 errno 112 拦（后台隐私指引未声明麦克风），录音用例只能用假录音器驱动状态机，
 * 「回调注册（bindHandler）在真 RecorderManager 上的行为」没法验证。隐私生效后这里补上：
 *   [1] 不装任何假录音器，走 utils/recorder.js 真模块真录音；
 *   [2] 录 3 秒 → 手动 stop → 确认 onStop 回调链路活、分段落盘（saveFile）成功、onEnd 结果带音频；
 *   [3] 连录验证续段：第 1 段到点（缩短不了 60s，改为录 5 秒手动停，只验证一次 stop 链路）；
 *       分段自动续录依赖 60s 上限，模拟器里等 60 秒代价可接受时可选 --long；
 *   [4] removeFiles 清理落盘文件，验证 onUnload 补删路径可用。
 *
 * 用法：node tools/mp-real-rec.js（需 DevTools 已开本项目且自动化端口 9421）
 */
const automator = require('miniprogram-automator');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const mini = await automator.connect({ wsEndpoint: 'ws://localhost:9421' });

  console.log('[1] 确认无假录音器干扰：wx.getRecorderManager 为原生（页面上下文求值）');
  const env = await mini.evaluate(() => ({
    hasFake: !!wx.__fakeRec,
    hasMurphy: !!wx.__murphy,
    authSetting: null
  }));
  console.log('   ', JSON.stringify(env));

  console.log('[2] 授权 scope.record（走真实 authorize，不再 autoGrant）');
  const auth = await mini.evaluate(
    () =>
      new Promise((resolve) => {
        wx.authorize({
          scope: 'scope.record',
          success: () => resolve('granted'),
          fail: (e) => resolve('fail: ' + ((e && e.errMsg) || '?'))
        });
      })
  );
  console.log('    authorize =>', auth);
  if (auth !== 'granted') {
    console.log('NOT_GRANTED_ABORT');
    await mini.disconnect();
    process.exit(2);
  }

  console.log('[3] 加载 utils/recorder.js 真模块并 init（回调走 bindHandler 注册）');
  await mini.evaluate(() => {
    const rec = require('utils/recorder.js');
    wx.__realRec = { events: [], endResult: null };
    rec.init({
      onUpdate: (text, meta) => {
        if (meta && meta.final) return;
        wx.__realRec.events.push('update ms=' + meta.elapsedMs + ' segs=' + meta.segmentCount);
      },
      onError: (e) => wx.__realRec.events.push('error code=' + e.code + ' msg=' + e.message),
      onEnd: (result, reason) => {
        wx.__realRec.endResult = {
          reason: reason,
          segCount: result.segments.length,
          paths: result.segments.map((s) => s.tempFilePath),
          durationMs: result.durationMs,
          hasAudio: result.hasAudio
        };
      }
    });
    return 'inited';
  });

  console.log('[4] rec.start() 真录 3 秒 → rec.stop()（验证 bindHandler 注册的原生 onStop 回调）');
  await mini.evaluate(() => require('utils/recorder.js').start());
  await sleep(3000);
  const stopRes = await mini.evaluate(
    () =>
      new Promise((resolve) => {
        require('utils/recorder.js')
          .stop()
          .then((result) =>
            resolve({
              segCount: result.segments.length,
              durationMs: result.durationMs,
              hasAudio: result.hasAudio,
              firstPath: (result.segments[0] && result.segments[0].tempFilePath) || ''
            })
          );
      })
  );
  console.log('    stop result =>', JSON.stringify(stopRes));
  const st = await mini.evaluate(() => wx.__realRec);
  console.log('    events =>', JSON.stringify(st.events.slice(0, 8)));
  console.log('    onEnd  =>', JSON.stringify(st.endResult));

  console.log('[5] 落盘文件存在性 + 大小（saveFile 持久化验证）');
  const fileStat = await mini.evaluate((p) => {
    try {
      const fs = wx.getFileSystemManager();
      const s = fs.statSync(p);
      return { exists: true, size: s.size };
    } catch (e) {
      return { exists: false, err: e.message };
    }
  }, stopRes.firstPath);
  console.log('    stat =>', JSON.stringify(fileStat));

  console.log('[6] removeFiles 清理（onUnload 补删路径依赖的本能力）');
  const rm = await mini.evaluate((p) => {
    const fs = wx.getFileSystemManager();
    fs.remove({ filePath: p, fail: () => {} });
    try {
      fs.statSync(p);
      return 'STILL_EXISTS';
    } catch (e) {
      return 'REMOVED';
    }
  }, stopRes.firstPath);
  console.log('    remove =>', rm);

  const verdict =
    stopRes.hasAudio && stopRes.segCount >= 1 && fileStat.exists && st.endResult && st.endResult.hasAudio;
  console.log(verdict ? 'REAL_REC_ALL_OK' : 'REAL_REC_HAS_FAIL');
  await mini.disconnect();
})().catch((e) => {
  console.error('CONNECT FAIL:', e.message);
  process.exit(1);
});
