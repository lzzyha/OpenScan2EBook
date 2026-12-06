/** 单页 OCR 冒烟测试：拿书里已有的一页跑识别，打印行数与前几行文字。node _test/ocr.mjs */
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const CDP = 'http://127.0.0.1:9223';
const PASS = process.env.OSE_PASS || '000000';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const list = await (await fetch(`${CDP}/json/list`)).json();
const target = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r, j) => {
  ws.addEventListener('open', r);
  ws.addEventListener('error', j);
});
let id = 0;
const pend = new Map();
ws.addEventListener('message', (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pend.has(m.id)) {
    pend.get(m.id).res(m);
    pend.delete(m.id);
  }
});
const send = (method, params = {}) =>
  new Promise((res) => {
    const n = ++id;
    ws.send(JSON.stringify({ id: n, method, params }));
    pend.set(n, { res });
  });
const ev = async (expression) => {
  const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
  const d = r.result;
  if (d.exceptionDetails) throw new Error(d.exceptionDetails.exception?.description || d.exceptionDetails.text);
  return d.result.value;
};

await send('Runtime.enable');
await send('Page.enable');
await send('Page.navigate', { url: 'https://127.0.0.1:8443/' });
await sleep(1800);
if (await ev(`!!document.getElementById('login-pass')`)) {
  await ev(`document.getElementById('login-pass').value=${PASS}; document.getElementById('login-form').requestSubmit(); true`);
  await sleep(1500);
}

// 找一张有真实文字的页（用 e2e 造的测试书）
const info = await ev(`(async () => {
  const books = (await (await fetch('/api/books')).json()).books;
  for (const b of books) {
    const d = await (await fetch('/api/books/' + b.id)).json();
    const p = d.book.pages.find((x) => x.pageUrl);
    if (p) return { book: b.name, id: b.id, pid: p.id, url: p.pageUrl };
  }
  return null;
})()`);
if (!info) throw new Error('没有可用页面');
console.log('页面：', info.book, info.url);

const t0 = Date.now();
const res = await ev(`(async () => {
  const mod = await import('/src/ocr.js');
  const img = new Image();
  img.src = ${JSON.stringify(info.url)};
  await img.decode();
  const started = performance.now();
  const out = await mod.recognize(img);
  return { ms: Math.round(performance.now() - started), lines: out.words.length, w: out.width, h: out.height, head: out.words.slice(0, 4).map((w) => w.text), text: out.text };
})()`);
console.log(`耗时 ${res.ms} ms，${res.lines} 行，页 ${res.w}×${res.h}`);
console.log('前几行：', res.head);
writeFileSync(path.join(HERE, 'shots', 'ocr.txt'), res.text, 'utf8');
console.log('全文写入 _test/shots/ocr.txt');
ws.close();