/**
 * 自动找边：打开未调整过的页面，应自动跑一次 AI 找边并落盘；
 * 已经调整过（或本来就裁满幅）的不动。
 * node _test/autoedge.mjs
 */
const CDP = 'http://127.0.0.1:9223';
const PASS = process.env.OSE_PASS || '000000';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const list = await (await fetch(`${CDP}/json/list`)).json();
const target = list.find((t) => t.type === 'page');
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener('open', r));
let seq = 0;
const pending = new Map();
ws.addEventListener('message', (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) {
    pending.get(m.id)(m.result);
    pending.delete(m.id);
  }
});
const send = (method, params = {}) =>
  new Promise((resolve) => {
    const id = ++seq;
    pending.set(id, resolve);
    ws.send(JSON.stringify({ id, method, params }));
  });
const ev = async (expression) =>
  (await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result?.value;
const wait = async (expr, timeout = 25000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    if (await ev(expr)) return true;
    await sleep(200);
  }
  return false;
};

await send('Runtime.enable');
await send('Page.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 860, deviceScaleFactor: 1, mobile: false });
await send('Page.navigate', { url: 'https://127.0.0.1:8443/' });
await sleep(1500);
if ((await ev(`document.querySelector('.view.active')?.id`)) === 'view-login') {
  await ev(`document.getElementById('login-pass').value=${PASS}; document.getElementById('login-form').requestSubmit(); true`);
  await wait(`document.querySelector('.view.active')?.id === 'view-library'`);
}
await sleep(500);

// 造两页：A 有桌面背景（该被裁），B 满幅白页（不该动）
const ids = await ev(`(async () => {
  const { api } = await import('/src/api.js');
  const { book } = await api.createBook({ name: '自动找边测试', aspect: 0.75 });
  const make = (withDesk) => {
    const c = document.createElement('canvas');
    c.width = 1200; c.height = 1600;
    const g = c.getContext('2d');
    g.fillStyle = withDesk ? '#6b5f52' : '#f7f4ec';
    g.fillRect(0, 0, 1200, 1600);
    g.fillStyle = '#f7f4ec';
    if (withDesk) g.fillRect(150, 120, 900, 1360);
    g.fillStyle = '#1c1c1c';
    for (let i = 0; i < 26; i += 1) g.fillRect(220, 220 + i * 46, 700 - (i % 3) * 60, 12);
    return new Promise((r) => c.toBlob(r, 'image/jpeg', 0.9));
  };
  const a = await api.addPage(book.id, await make(true), { corners: [0, 0, 1, 0, 1, 1, 0, 1] });
  const b = await api.addPage(book.id, await make(false), { corners: [0, 0, 1, 0, 1, 1, 0, 1] });
  return { bookId: book.id, a: a.page.id, b: b.page.id };
})()`);
console.log('新建 —', ids.bookId);

const readCorners = async (pid) =>
  ev(`(async () => {
    const { api } = await import('/src/api.js');
    const { book } = await api.book('${ids.bookId}');
    const p = book.pages.find((x) => x.id === '${pid}');
    return p ? { corners: p.corners, status: p.status } : null;
  })()`);
const areaOf = (q) => {
  let s = 0;
  for (let i = 0; i < 4; i += 1) {
    s += q[i * 2] * q[((i + 1) % 4) * 2 + 1] - q[((i + 1) % 4) * 2] * q[i * 2 + 1];
  }
  return Math.abs(s) / 2;
};
const FULL = [0, 0, 1, 0, 1, 1, 0, 1];

// A：有背景 → 打开就该自动收边（等它落盘，别只睡固定时间）
await ev(`location.hash = '#/edit/${ids.bookId}/${ids.a}'; true`);
await wait(`document.querySelector('.view.active')?.id === 'view-editor'`);
const savedInTime = await wait(
  `(async () => { const { api } = await import('/src/api.js'); const { book } = await api.book('${ids.bookId}'); const p = book.pages.find((x) => x.id === '${ids.a}'); if (!p || !p.corners) return false; const f = [0,0,1,0,1,1,0,1]; return p.corners.some((v, i) => Math.abs(v - f[i]) > 0.01); })()`,
  30000,
);
const afterA = await readCorners(ids.a);
console.log('A 打开后 —', JSON.stringify(afterA), '等待命中', savedInTime);
const saved = afterA && afterA.corners && areaOf(afterA.corners) < 0.97;

// 再开一次：已经调过，不该再变
await ev(`location.hash = '#/book/${ids.bookId}'; true`);
await sleep(800);
await ev(`location.hash = '#/edit/${ids.bookId}/${ids.a}'; true`);
await sleep(5000);
const againA = await readCorners(ids.a);
console.log('A 再开 —', JSON.stringify(againA));
const stable = JSON.stringify(againA.corners) === JSON.stringify(afterA.corners);

// B：满幅白页 → 没有页边可找，四角保持满幅
await ev(`location.hash = '#/book/${ids.bookId}'; true`);
await sleep(600);
await ev(`location.hash = '#/edit/${ids.bookId}/${ids.b}'; true`);
await sleep(6000);
const afterB = await readCorners(ids.b);
console.log('B 打开后 —', JSON.stringify(afterB));
const untouched = !afterB.corners || JSON.stringify(afterB.corners) === JSON.stringify(FULL);

// 重置能退回满幅，而且重置后再开不会被自动找边顶回来
await ev(`location.hash = '#/edit/${ids.bookId}/${ids.a}'; true`);
await wait(`document.querySelector('.view.active')?.id === 'view-editor'`);
await sleep(1500);
await ev(`document.getElementById('btn-ed-reset').click(); true`);
await sleep(1500);
const resetA = await readCorners(ids.a);
await ev(`location.hash = '#/book/${ids.bookId}'; true`);
await sleep(700);
await ev(`location.hash = '#/edit/${ids.bookId}/${ids.a}'; true`);
await sleep(3000);
const afterResetReopen = await readCorners(ids.a);
await ev(`location.hash = '#/book/${ids.bookId}'; true`);
await sleep(500);
console.log('重置后 A —', JSON.stringify(resetA));
console.log('重置后再开 A —', JSON.stringify(afterResetReopen));
const resetSticks =
  resetA.corners && resetA.corners.every((v, i) => Math.abs(v - FULL[i]) < 0.002) &&
  afterResetReopen.corners && afterResetReopen.corners.every((v, i) => Math.abs(v - FULL[i]) < 0.002);

const ok = saved && stable && untouched && resetSticks;
console.log(ok ? 'PASS 自动找边：只跑一次、满幅页不动、重置不被顶回来' : 'FAIL 见上面');
ws.close();
process.exit(ok ? 0 : 1);