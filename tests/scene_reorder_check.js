const BASE = 'http://127.0.0.1:8060';
const CAT = '求职面试';

async function login() {
  const r = await fetch(BASE + '/admin/api/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}'
  }).then(x => x.json());
  return r.token;
}

async function list(token) {
  const r = await fetch(BASE + '/admin/api/scenes?category=' + encodeURIComponent(CAT), {
    headers: { 'X-Admin-Token': token }
  }).then(x => x.json());
  return r.items || [];
}

async function reorder(token, ids) {
  const r = await fetch(BASE + '/admin/api/scenes/reorder', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Admin-Token': token },
    body: JSON.stringify({ category: CAT, ids })
  });
  return { status: r.status, body: await r.json() };
}

(async () => {
  const token = await login();
  const before = await list(token);
  const originalIds = before.map(x => x.id);
  console.log('原顺序:', originalIds.join(','));

  // 交换前两条
  const swapped = originalIds.slice();
  [swapped[0], swapped[1]] = [swapped[1], swapped[0]];
  const res = await reorder(token, swapped);
  console.log('reorder 响应:', res.status, JSON.stringify(res.body));
  const after = await list(token);
  const afterIds = after.map(x => x.id);
  console.log('交换后顺序:', afterIds.join(','));
  console.log('交换生效:', afterIds.join(',') === swapped.join(',') ? '✅' : '❌');
  console.log('sort 连续:', after.every((x, i) => x.sort === i) ? '✅' : '❌ ' + after.map(x => x.sort).join(','));

  // 恢复原顺序
  await reorder(token, originalIds);
  const restored = (await list(token)).map(x => x.id);
  console.log('恢复原顺序:', restored.join(',') === originalIds.join(',') ? '✅' : '❌ ' + restored.join(','));

  // 归属校验：拿别的板块的 id 混进来应被拒
  const other = await fetch(BASE + '/admin/api/scenes?category=' + encodeURIComponent('职场沟通'), {
    headers: { 'X-Admin-Token': token }
  }).then(x => x.json());
  const otherId = (other.items || [])[0] && (other.items || [])[0].id;
  if (otherId) {
    const bad = await reorder(token, [otherId, ...originalIds.filter(id => id !== otherId)]);
    console.log('跨板块校验:', bad.status === 400 ? '✅ 拒绝(' + bad.body.error + ')' : '❌ 未拒绝 status=' + bad.status);
  }

  // 小程序接口顺序核对（公开接口）
  const mp = await fetch(BASE + '/v1/scenes').then(x => x.json());
  const mpList = mp.scenes || mp.data || [];
  const mpJob = mpList.filter(x => x.category === CAT).map(x => x.id);
  console.log('小程序端顺序:', mpJob.join(','));
  console.log('与后台一致:', mpJob.join(',') === originalIds.join(',') ? '✅' : '（含缓存/启用状态差异，后台顺序=' + originalIds.join(',') + '）');

  await browserlessDone();
})().catch(e => { console.error('FAIL', e); process.exit(1); });

async function browserlessDone() { /* no-op */ }
