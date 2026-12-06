/**
 * 验拍照页「视频居中 contain + 框可顶到画面上下边」。
 * node _test/capture-view.mjs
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
    const { resolve } = pending.get(m.id);
    pending.delete(m.id);
    resolve(m.result);
  }
});
const send = (method, params = {}) =>
  new Promise((resolve) => {
    const id = ++seq;
    pending.set(id, { resolve });
    ws.send(JSON.stringify({ id, method, params }));
  });
const ev = async (expression) =>
  (await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result?.value;
const wait = async (expr, timeout = 20000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    if (await ev(expr)) return true;
    await sleep(150);
  }
  return false;
};
const shot = async (name) => {
  const { data } = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(`${OUT}\\${name}.png`, Buffer.from(data, 'base64'));
  console.log('shot:', name);
};
const mouse = async (type, x, y, buttons = 1) =>
  send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons, clickCount: 1, pointerType: 'mouse' });

await send('Runtime.enable');
await send('Page.enable');

// 16:10 桌面窗口，模拟外接高清摄像头（1080p 16:9 帧）
await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 860, deviceScaleFactor: 1, mobile: false });
await send('Page.addScriptToEvaluateOnNewDocument', {
  source: `(() => {
    const c = document.createElement('canvas');
    c.width = 1920; c.height = 1080;
    const g = c.getContext('2d');
    g.fillStyle = '#4a423a'; g.fillRect(0, 0, 1920, 1080);
    // 一本摊开的大书，几乎占满画面高度
    g.fillStyle = '#f7f4ec'; g.fillRect(560, 40, 800, 1000);
    g.fillStyle = '#1a1a1a';
    for (let i = 0; i < 24; i += 1) g.fillRect(610, 110 + i * 38, 700 - (i % 3) * 40, 10);
    const stream = c.captureStream(30);
    const devices = navigator.mediaDevices || {};
    devices.getUserMedia = async () => stream;
    devices.enumerateDevices = async () => [{ kind: 'videoinput', deviceId: 'fake', label: 'fake cam', groupId: 'g' }];
    Object.defineProperty(navigator, 'mediaDevices', { value: devices, configurable: true });
  })();`,
});

await send('Page.navigate', { url: 'https://127.0.0.1:8443/' });
await sleep(1600);
if ((await ev(`document.querySelector('.view.active')?.id`)) === 'view-login') {
  await ev(`document.getElementById('login-pass').value=${PASS}; document.getElementById('login-form').requestSubmit(); true`);
  await wait(`document.querySelector('.view.active')?.id === 'view-library'`);
}
await sleep(600);
const bookId = await ev(
  `(async () => { let el = document.querySelector('.book-card'); if (!el) { await fetch('/api/books', {method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({name:'取景框测试'})}); location.reload(); return null; } el.click(); return location.hash.split('/').pop(); })()`,
);
if (!bookId) {
  await sleep(2500);
}
const bid = bookId || (await ev(`document.querySelector('.book-card') ? (document.querySelector('.book-card').click(), location.hash.split('/').pop()) : null`));
await sleep(1000);

// 清掉上次记住的框，从默认位置开始
await ev(`localStorage.removeItem('ose.guideBox.single'); localStorage.removeItem('ose.guideBox.double'); true`);
await ev(`location.hash = '#/capture/${bid}'; true`);
await wait(`document.querySelector('.view.active')?.id === 'view-capture'`);
await sleep(2600);

const geo = await ev(`(() => {
  const cam = document.getElementById('cam').getBoundingClientRect();
  const chips = document.getElementById('guide-chips').getBoundingClientRect();
  const bottom = document.querySelector('.cap-bottom').getBoundingClientRect();
  const ov = document.getElementById('guide-canvas');
  const box = (ov.dataset.box || '').split(',').map(Number);
  return {
    cam: { x: Math.round(cam.left), y: Math.round(cam.top), w: Math.round(cam.width), h: Math.round(cam.height) },
    chipsBottom: Math.round(chips.bottom),
    bottomTop: Math.round(bottom.top),
    viewport: { w: innerWidth, h: innerHeight },
    box: { x: box[0], y: box[1], w: box[2], h: box[3] },
    camRatio: +(cam.width / cam.height).toFixed(3),
    videoRatio: +(document.getElementById('cam').videoWidth / document.getElementById('cam').videoHeight).toFixed(3),
  };
})()`);
console.log('geo:', JSON.stringify(geo));
await shot('capture-desktop');

// 从框的左上角往外拖，看能不能顶到画面上下边
const startX = geo.box.x;
const startY = geo.box.y;
await mouse('mousePressed', startX, startY);
await mouse('mouseMoved', startX - 300, startY - 400);
await mouse('mouseMoved', startX - 500, startY - 600);
await mouse('mouseReleased', startX - 500, startY - 600, 0);
await sleep(400);

const after = await ev(`(() => {
  const cam = document.getElementById('cam').getBoundingClientRect();
  const box = (document.getElementById('guide-canvas').dataset.box || '').split(',').map(Number);
  return {
    cam: { y: Math.round(cam.top), bottom: Math.round(cam.bottom), h: Math.round(cam.height) },
    box: { x: box[0], y: box[1], w: box[2], h: box[3] },
    gapTop: box[1] - Math.round(cam.top),
    gapBottom: Math.round(cam.bottom) - (box[1] + box[3]),
    coverRatio: +(box[3] / Math.round(cam.height)).toFixed(3),
  };
})()`);
console.log('after drag:', JSON.stringify(after));
await shot('capture-desktop-tall');

// AI 框选要落在画面里的书页上（假画面里页面的位置是固定的）
const ai = await ev(`(async () => {
  document.getElementById('btn-auto-frame').click();
  await new Promise((r) => setTimeout(r, 4000));
  const cam = document.getElementById('cam').getBoundingClientRect();
  const box = (document.getElementById('guide-canvas').dataset.box || '').split(',').map(Number);
  // 假画面：页面在 1920x1080 帧里的 x 560..1360、y 40..1040
  const ex = { x: cam.left + 560 / 1920 * cam.width, y: cam.top + 40 / 1080 * cam.height };
  return { box, pageLeft: Math.round(ex.x), pageTop: Math.round(ex.y), dx: Math.round(box[0] - ex.x), dy: Math.round(box[1] - ex.y) };
})()`);
console.log('ai:', JSON.stringify(ai));

// 快门裁切要跟框一致：切单页、拍一张，看落盘的页图比例
const crop = await ev(`(async () => {
  document.querySelector('#mode-chips .chip[data-mode="single"]').click();
  await new Promise((r) => setTimeout(r, 400));
  const box = (document.getElementById('guide-canvas').dataset.box || '').split(',').map(Number);
  const { api } = await import('/src/api.js');
  const id = location.hash.split('/').pop();
  const before = (await api.book(id)).book.pages.length;
  document.getElementById('btn-shutter').click();
  for (let i = 0; i < 40; i += 1) {
    await new Promise((r) => setTimeout(r, 250));
    if ((await api.book(id)).book.pages.length > before) break;
  }
  const book = (await api.book(id)).book;
  if (book.pages.length <= before) return { err: '没有新页', boxRatio: +(box[2] / box[3]).toFixed(3) };
  const page = book.pages[book.pages.length - 1];
  const img = await new Promise((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = reject;
    el.src = page.rawUrl;
  });
  return {
    boxRatio: +(box[2] / box[3]).toFixed(3),
    pageRatio: +(img.naturalWidth / img.naturalHeight).toFixed(3),
    page: { w: img.naturalWidth, h: img.naturalHeight },
  };
})()`);
console.log('crop:', JSON.stringify(crop));
await shot('capture-single');

// 竖屏手机也看一眼
await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
await sleep(1200);
const phone = await ev(`(() => {
  const cam = document.getElementById('cam').getBoundingClientRect();
  const chips = document.getElementById('guide-chips').getBoundingClientRect();
  const bottom = document.querySelector('.cap-bottom').getBoundingClientRect();
  const box = (document.getElementById('guide-canvas').dataset.box || '').split(',').map(Number);
  return {
    cam: { x: Math.round(cam.left), y: Math.round(cam.top), w: Math.round(cam.width), h: Math.round(cam.height) },
    chipsBottom: Math.round(chips.bottom),
    bottomTop: Math.round(bottom.top),
    box: { x: box[0], y: box[1], w: box[2], h: box[3] },
  };
})()`);
console.log('phone:', JSON.stringify(phone));
await shot('capture-phone');

const ok =
  geo.cam.y >= geo.chipsBottom - 1 &&
  geo.cam.y + geo.cam.h <= geo.bottomTop + 1 &&
  Math.abs(geo.camRatio - geo.videoRatio) < 0.02 &&
  after.gapTop >= 0 &&
  after.gapTop <= 10 &&
  after.gapBottom >= 0 &&
  after.coverRatio > 0.97 &&
  !crop.err &&
  Math.abs(crop.pageRatio - crop.boxRatio) / crop.boxRatio < 0.03 &&
  phone.cam.y >= phone.chipsBottom - 1 &&
  phone.cam.y + phone.cam.h <= phone.bottomTop + 1;
console.log(ok ? 'PASS 视频居中且框可顶满画面高度' : 'FAIL 见上面 geo/after/phone');
ws.close();
process.exit(ok ? 0 : 1);