/**
 * 全书识别 + 检索验证：点「识别全书」把一本大图书的文字层跑出来，
 * 再搜关键词，点结果看高亮。node _test/search.mjs
 */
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
    await sleep(250);
  }
  throw new Error(`等待超时：${label}`);
};
const log = (s, extra = '') => console.log(`· ${s}${extra ? ` — ${extra}` : ''}`);

await send('Runtime.enable');
await send('Page.enable');
await send('Page.navigate', { url: 'https://127.0.0.1:8443/' });
await sleep(1500);
if (await ev(`!!document.getElementById('login-pass')`)) {
  await ev(`document.getElementById('login-pass').value=${PASS}; document.getElementById('login-form').requestSubmit(); true`);
  await wait(`document.querySelector('.view.active')?.id === 'view-library'`, 15000, '登录');
}
log('登录成功');

const bookId = await ev(`(async () => {
  const books = (await (await fetch('/api/books')).json()).books;
  for (const b of books) {
    const d = await (await fetch('/api/books/' + b.id)).json();
    const p = d.book.pages.find((x) => x.pageUrl);
    if (!p) continue;
    const img = new Image();
    img.src = p.pageUrl;
    await img.decode();
    if (img.naturalWidth >= 1000) return b.id;
  }
  return null;
})()`);
if (!bookId) throw new Error('没有大图的书可用');
await ev(`location.hash = '#/book/${bookId}'; true`);
await wait(`document.querySelectorAll('.page-card').length > 0`, 20000, '书本详情');
log('打开书', `${await ev(`document.querySelectorAll('.page-card').length`)} 页，${await ev(`document.getElementById('ocr-status').textContent`)}`);

// 先清掉可能存在的旧文字层，从零跑一次
await ev(`(async () => {
  const d = await (await fetch('/api/books/${bookId}')).json();
  for (const p of d.book.pages) await fetch('/api/books/${bookId}/pages/' + p.id + '/ocr', { method: 'DELETE' });
  return true;
})()`);
await ev(`location.hash = '#/library'; true`);
await sleep(300);
await ev(`location.hash = '#/book/${bookId}'; true`);
await wait(`document.getElementById('ocr-status').textContent.includes('0/')`, 15000, '状态归零');

const t0 = Date.now();
await ev(`document.getElementById('btn-ocr-all').click(); true`);
await wait(`/已全部识别|继续识别/.test(document.getElementById('btn-ocr-all').textContent)`, 300000, '识别完成');
log('识别完成', `${((Date.now() - t0) / 1000).toFixed(1)} s · ${await ev(`document.getElementById('ocr-status').textContent`)}`);
log('页卡角标', `${await ev(`document.querySelectorAll('.page-card .ocr-tag').length`)} 个`);

// 搜一个正文里一定有的词
await ev(`document.getElementById('bk-search').value = '纸书'; document.getElementById('book-search-form').requestSubmit(); true`);
await wait(`!document.getElementById('search-panel').hidden`, 15000, '搜索结果');
log('搜索概览', await ev(`document.querySelector('.search-head').textContent`));
log('命中行数', String(await ev(`document.querySelectorAll('.hit-row').length`)));
log('高亮标记', String(await ev(`document.querySelectorAll('.hit-text mark').length`)));

await ev(`document.querySelector('.hit-row').click(); true`);
await sleep(1200);
const hit = await ev(`({
  open: !document.getElementById('hit-view').hidden,
  marks: document.querySelectorAll('#hit-marks i').length,
  tip: document.getElementById('hit-tip').textContent,
  loaded: document.getElementById('hit-img').complete && document.getElementById('hit-img').naturalWidth > 0,
})`);
log('命中看图', JSON.stringify(hit));
if (!hit.open) throw new Error('点结果没打开看图');
if (!hit.marks) throw new Error('看图里没有高亮框');
if (!hit.loaded) throw new Error('看图没加载出页面');
await ev(`document.getElementById('hit-view').click(); true`);
await wait(`document.getElementById('hit-view').hidden`, 4000, '关闭看图');

log('没有字的页面', String(await ev(`document.querySelectorAll('.page-card:not(:has(.ocr-tag))').length`)));
if (problems.length) console.log('\n页面异常：\n' + problems.join('\n'));
console.log('\n检索链路通过');
ws.close();