/**
 * 截图检查布局：手机竖屏拍照页 / 手机书本列表 / 桌面处理页。
 * node _test/shots.mjs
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
const ev = async (expression) => (await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result?.value;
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

await send('Runtime.enable');
await send('Page.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });

// 无头环境没有摄像头，造一路"桌上摊开一本书"的视频，截图才有内容
await send('Page.addScriptToEvaluateOnNewDocument', {
  source: `(() => {
    const c = document.createElement('canvas');
    c.width = 1080; c.height = 1920;
    const g = c.getContext('2d');
    const bg = g.createLinearGradient(0, 0, 1080, 1920);
    bg.addColorStop(0, '#8d7f6d'); bg.addColorStop(1, '#5b4f43');
    g.fillStyle = bg; g.fillRect(0, 0, 1080, 1920);
    g.fillStyle = '#f7f4ec';
    g.fillRect(120, 260, 840, 1400);
    g.fillStyle = '#1a1a1a';
    g.fillRect(300, 330, 300, 16);
    for (let i = 0; i < 26; i += 1) g.fillRect(190, 420 + i * 44, 480 + (i % 3) * 70, 12);
    const stream = c.captureStream(30);
    const devices = navigator.mediaDevices || {};
    devices.getUserMedia = async () => stream;
    navigator.mediaDevices = devices;
  })();`,
});

await send('Page.navigate', { url: 'https://127.0.0.1:8443/' });
await sleep(1500);

if (await ev(`!!document.getElementById('login-pass')`)) {
  const active = await ev(`document.querySelector('.view.active')?.id`);
  if (active === 'view-login') {
    await ev(`document.getElementById('login-pass').value=${PASS}; document.getElementById('login-form').requestSubmit(); true`);
    await wait(`document.querySelector('.view.active')?.id === 'view-library'`);
  }
}
await sleep(800);
await shot('m-library');

const bookId = await ev(`document.querySelector('.book-card') ? (document.querySelector('.book-card').click(), location.hash.split('/').pop()) : null`);
await sleep(1200);
await shot('m-book');

await ev(`location.hash = '#/capture/${bookId}'; true`);
await wait(`document.querySelector('.view.active')?.id === 'view-capture'`);
await sleep(2500);
await shot('m-capture');

await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 860, deviceScaleFactor: 1, mobile: false });
await ev(`location.hash = '#/book/${bookId}'; true`);
await sleep(1500);
await shot('d-book');

const pageId = await ev(`document.querySelector('.page-card') ? (document.querySelector('.page-card').click(), location.hash.split('/').pop()) : null`);
await sleep(3000);
await shot('d-editor');

ws.close();