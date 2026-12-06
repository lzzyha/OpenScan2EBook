/**
 * OCR 文字层导出验证：勾上"写字图层"导出，检查 PDF 里真的有隐形文字。
 * node _test/ocr-pdf.mjs
 */
import { readFileSync, existsSync, rmSync } from 'node:fs';
import zlib from 'node:zlib';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const CDP = 'http://127.0.0.1:9223';
const PASS = process.env.OSE_PASS || '000000';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const DOWNLOAD_DIR = path.join(HERE, 'downloads');
const OUT = path.join(DOWNLOAD_DIR, 'ocr.pdf');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const list = await (await fetch(`${CDP}/json/list`)).json();
const target = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r, j) => {
  ws.addEventListener('open', r);
  ws.addEventListener('error', j);
});
let seq = 0;
const pend = new Map();
const problems = [];
ws.addEventListener('message', (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pend.has(m.id)) {
    pend.get(m.id).res(m);
    pend.delete(m.id);
  }
  if (m.method === 'Runtime.exceptionThrown') problems.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
});
const send = (method, params = {}) =>
  new Promise((res) => {
    const n = ++seq;
    ws.send(JSON.stringify({ id: n, method, params }));
    pend.set(n, { res });
  });
const ev = async (expression) => {
  const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
  if (r.result.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text);
  return r.result.result.value;
};
const wait = async (expression, timeout = 30000, label = expression) => {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (await ev(expression)) return true;
    await sleep(200);
  }
  throw new Error(`等待超时：${label}`);
};
const log = (s, extra = '') => console.log(`· ${s}${extra ? ` — ${extra}` : ''}`);

await send('Runtime.enable');
await send('Page.enable');
await send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: DOWNLOAD_DIR, eventsEnabled: true });
await send('Page.navigate', { url: 'https://127.0.0.1:8443/' });
await sleep(1500);
if (await ev(`!!document.getElementById('login-pass')`)) {
  await ev(`document.getElementById('login-pass').value=${PASS}; document.getElementById('login-form').requestSubmit(); true`);
  await wait(`document.querySelector('.view.active')?.id === 'view-library'`, 15000, '登录');
}
log('登录成功');

// 找一本页面像素够大的书（小图上的字识别不出来，测不出文字层）
const bookId = await ev(`(async () => {
  const books = (await (await fetch('/api/books')).json()).books;
  for (const b of books) {
    const d = await (await fetch('/api/books/' + b.id)).json();
    if (d.book.pages.length < 2) continue;
    const p = d.book.pages.find((x) => x.pageUrl);
    if (!p) continue;
    const img = new Image();
    img.src = p.pageUrl;
    await img.decode();
    if (img.naturalWidth >= 1000) return b.id;
  }
  return null;
})()`);
if (!bookId) throw new Error('没有像素足够的书可用（先把大图导入一本）');
await ev(`location.hash = '#/book/${bookId}'; true`);
await wait(`document.querySelectorAll('.page-card').length >= 2`, 20000, '书本详情');

if (existsSync(OUT)) rmSync(OUT);
await ev(`document.getElementById('btn-export').click(); true`);
await wait(`document.getElementById('dlg-export').open`, 5000, '导出弹窗');
await ev(`
  const c = document.getElementById('ex-ocr');
  c.checked = true;
  c.dispatchEvent(new Event('change', { bubbles: true }));
  document.getElementById('ex-paper').value = 'a4';
  document.getElementById('ex-quality').value = 'standard';
  document.getElementById('ex-name').value = 'ocr.pdf';
  document.getElementById('ex-ok').click(); true
`);
const t0 = Date.now();
await wait(`/已生成|失败|取消/.test(document.getElementById('toast').textContent)`, 240000, '导出完成');
log('导出结果', await ev(`document.getElementById('toast').textContent`));
log('耗时', `${((Date.now() - t0) / 1000).toFixed(1)} s`);

if (!existsSync(OUT)) {
  // 下载是异步落盘的，给它几秒
  for (let i = 0; i < 40 && !existsSync(OUT); i += 1) await sleep(250);
}
if (!existsSync(OUT)) throw new Error('没拿到 ocr.pdf');
const buf = readFileSync(OUT);

// 解压所有 Flate 流，看页面内容里有没有隐形文字（3 Tr + Tj）
let textOps = 0;
let invisibleOps = 0;
let pages = 0;
const marker = Buffer.from('stream');
let at = 0;
while ((at = buf.indexOf(marker, at)) >= 0) {
  let start = at + marker.length;
  if (buf[start] === 0x0d) start += 1;
  if (buf[start] === 0x0a) start += 1;
  const end = buf.indexOf(Buffer.from('endstream'), start);
  if (end < 0) break;
  const chunk = buf.subarray(start, end);
  at = end + 9;
  let plain = null;
  try {
    plain = zlib.inflateSync(chunk).toString('latin1');
  } catch {
    continue;
  }
  const tj = (plain.match(/\bTj\b|\bTJ\b/g) || []).length;
  if (tj) {
    pages += 1;
    textOps += tj;
    invisibleOps += (plain.match(/3\s+Tr/g) || []).length;
  }
}

log('PDF 大小', `${(buf.length / 1048576).toFixed(2)} MB`);
log('页面内容流', `${pages} 页（解压后），文字绘制 ${textOps} 次，隐形模式 ${invisibleOps} 次`);
// 有的内容流不压缩，补一遍明文统计
const plainAll = buf.toString('latin1');
const rawTj = (plainAll.match(/\bTj\b|\bTJ\b/g) || []).length;
if (!textOps && rawTj) log('明文内容流', `文字绘制 ${rawTj} 次`);
if (!textOps && !rawTj) throw new Error('PDF 里没有文字对象，文字层没写进去');
if (!invisibleOps && !/3\s+Tr/.test(plainAll)) throw new Error('文字不是隐形模式，会盖住原图');

// 顺带取一页文字层的内容，看看识别质量
const sample = await ev(`(async () => {
  const mod = await import('/src/ocr.js');
  const d = await (await fetch('/api/books/${bookId}')).json();
  const p = d.book.pages[0];
  const img = new Image();
  img.src = p.pageUrl;
  await img.decode();
  const out = await mod.recognize(img);
  return out.words.slice(0, 3).map((w) => w.text);
})()`);
log('识别样例', JSON.stringify(sample));

if (problems.length) console.log('\n页面异常：\n' + problems.join('\n'));
console.log('\nOCR 导出通过');
ws.close();