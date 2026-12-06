/**
 * 重拍本张 + 找边提示：处理页点「重拍本张」→ 拍照页拍一张 → 回处理页，原页被替换。
 * node _test/retake.mjs
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const CDP = 'http://127.0.0.1:9223';
const PASS = process.env.OSE_PASS || '000000';
const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'shots');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
mkdirSync(OUT, { recursive: true });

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
const wait = async (expr, timeout = 30000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    if (await ev(expr)) return true;
    await sleep(200);
  }
  return false;
};
const shot = async (name) => {
  const { data } = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(`${OUT}\\${name}.png`, Buffer.from(data, 'base64'));
  console.log('shot:', name);
};

await send('Runtime.enable');
await send('Page.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 860, deviceScaleFactor: 1, mobile: false });
await send('Page.addScriptToEvaluateOnNewDocument', {
  source: `(() => {
    const c = document.createElement('canvas');
    c.width = 1920; c.height = 1080;
    const g = c.getContext('2d');
    g.fillStyle = '#4a423a'; g.fillRect(0, 0, 1920, 1080);
    g.fillStyle = '#f7f4ec'; g.fillRect(520, 60, 880, 960);
    g.fillStyle = '#1a1a1a';
    for (let i = 0; i < 22; i += 1) g.fillRect(580, 140 + i * 38, 760 - (i % 3) * 50, 10);
    const stream = c.captureStream(30);
    const devices = navigator.mediaDevices || {};
    devices.getUserMedia = async () => stream;
    Object.defineProperty(navigator, 'mediaDevices', { value: devices, configurable: true });
  })();`,
});

await send('Page.navigate', { url: 'https://127.0.0.1:8443/' });
await sleep(1600);
if ((await ev(`document.querySelector('.view.active')?.id`)) === 'view-login') {
  await ev(`document.getElementById('login-pass').value=${PASS}; document.getElementById('login-form').requestSubmit(); true`);
  await sleep(1500);
}

// 造一本只有 1 页、四角满幅的书（相当于"拍好的原图"）
const ids = await ev(`(async () => {
  const { api } = await import('/src/api.js');
  const { book } = await api.createBook({ name: '重拍测试', aspect: 0.75 });
  const c = document.createElement('canvas');
  c.width = 900; c.height = 1200;
  const g = c.getContext('2d');
  g.fillStyle = '#e8e2d6'; g.fillRect(0, 0, 900, 1200);
  g.fillStyle = '#222'; g.fillRect(120, 160, 660, 20);
  const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.9));
  const { page } = await api.addPage(book.id, blob, { corners: [0, 0, 1, 0, 1, 1, 0, 1] });
  return { bookId: book.id, pid: page.id };
})()`);
console.log('新建 —', JSON.stringify(ids));

const beforeRaw = await ev(`(async () => { const { api } = await import('/src/api.js'); const { book } = await api.book('${ids.bookId}'); return book.pages[0].rawUrl; })()`);

await ev(`location.hash = '#/edit/${ids.bookId}/${ids.pid}'; true`);
await wait(`document.querySelector('.view.active')?.id === 'view-editor'`);
await sleep(2500);
const hint1 = await ev(`(() => { const el = document.getElementById('ed-edge-hint'); return el && !el.hidden ? el.textContent : ''; })()`);
console.log('处理页提示 —', hint1);
await shot('editor-auto-hint');

await ev(`document.getElementById('btn-ed-retake').click(); true`);
await wait(`location.hash.startsWith('#/retake/')`);
await sleep(2500);
const retakeUi = await ev(`(() => ({
  hash: location.hash,
  name: document.getElementById('cap-name').textContent,
  chipsHidden: document.getElementById('mode-chips').hidden,
  filmHidden: document.getElementById('filmstrip').hidden,
  importHidden: document.getElementById('btn-import').hidden,
  done: document.getElementById('btn-done').textContent,
  hint: document.getElementById('cap-hint').textContent,
  box: document.getElementById('guide-canvas').dataset.box || '',
}))()`);
console.log('重拍页 —', JSON.stringify(retakeUi));
await shot('retake-capture');

await ev(`document.getElementById('btn-shutter').click(); true`);
const backToEditor = await wait(`location.hash.startsWith('#/edit/')`, 25000);
await sleep(2500);
const afterRaw = await ev(`(async () => { const { api } = await import('/src/api.js'); const { book } = await api.book('${ids.bookId}'); const p = book.pages[0]; return { raw: p.rawUrl, status: p.status, corners: p.corners, count: book.pages.length }; })()`);
console.log('拍完 —', JSON.stringify({ backToEditor, afterRaw }));

const imgInfo = await ev(`new Promise((resolve) => { const i = new Image(); i.onload = () => resolve({ w: i.naturalWidth, h: i.naturalHeight }); i.onerror = () => resolve(null); i.src = '${afterRaw.raw}'; })`);
console.log('新原图 —', JSON.stringify(imgInfo));
const hint2 = await ev(`(() => { const el = document.getElementById('ed-edge-hint'); return el ? { text: el.textContent, kind: el.dataset.kind, hidden: el.hidden } : null; })()`);
console.log('重拍后提示 —', JSON.stringify(hint2));
await shot('editor-after-retake');

const ok =
  retakeUi.chipsHidden &&
  retakeUi.filmHidden &&
  retakeUi.importHidden &&
  retakeUi.name.includes('重拍') &&
  backToEditor &&
  afterRaw.count === 1 &&
  afterRaw.raw !== beforeRaw &&
  afterRaw.status === 'new' &&
  Math.abs(imgInfo.w / imgInfo.h - 0.75) < 0.03;
console.log(ok ? 'PASS 重拍替换成功' : 'FAIL 见上面');
ws.close();
process.exit(ok ? 0 : 1);