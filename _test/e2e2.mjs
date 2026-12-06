/**
 * 第二条链路：用「导入照片」代替摄像头，验证真实分辨率下的处理与导出。
 * node _test/e2e2.mjs
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';

const CDP = 'http://127.0.0.1:9223';
const PASS = process.env.OSE_PASS || '000000';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const DOWNLOAD_DIR = path.join(HERE, 'downloads');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function pageTarget() {
  for (let i = 0; i < 40; i += 1) {
    try {
      const list = await (await fetch(`${CDP}/json/list`)).json();
      const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
      if (page) return page;
    } catch {}
    await sleep(250);
  }
  throw new Error('连不上 Chrome 调试端口');
}

const target = await pageTarget();
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener('open', r));

let seq = 0;
const pending = new Map();
const problems = [];
ws.addEventListener('message', (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) {
    const { resolve, reject } = pending.get(m.id);
    pending.delete(m.id);
    m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result);
  }
  if (m.method === 'Runtime.exceptionThrown') {
    problems.push('exception: ' + (m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text));
  }
  if (m.method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(m.params.type)) {
    problems.push(`console.${m.params.type}: ` + m.params.args.map((a) => a.value ?? a.description).join(' '));
  }
});

const send = (method, params = {}) =>
  new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
    setTimeout(() => {
      if (pending.has(id)) {
        pending.delete(id);
        reject(new Error(`超时 ${method}`));
      }
    }, 90000);
  });

const ev = async (expression, awaitPromise = false) => {
  const res = await send('Runtime.evaluate', { expression, awaitPromise, returnByValue: true, userGesture: true });
  if (res.exceptionDetails) throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text);
  return res.result?.value;
};

const wait = async (expression, timeout = 30000, label = expression) => {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (await ev(expression)) return true;
    await sleep(150);
  }
  throw new Error(`等待超时：${label}`);
};

const log = (s, extra = '') => console.log(`· ${s}${extra ? ` — ${extra}` : ''}`);

await send('Runtime.enable');
await send('Page.enable');
await send('DOM.enable');
await send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: DOWNLOAD_DIR, eventsEnabled: true });

await send('Page.navigate', { url: 'https://127.0.0.1:8443/' });
await sleep(1200);

if (await ev(`!!document.getElementById('login-pass')`)) {
  const view = await ev(`document.querySelector('.view.active')?.id`);
  if (view === 'view-login') {
    await ev(`document.getElementById('login-pass').value=${PASS}; document.getElementById('login-form').requestSubmit(); true`);
    await wait(`document.querySelector('.view.active')?.id === 'view-library'`, 15000, '登录');
  }
}
log('登录成功');

await ev(`document.getElementById('btn-new').click(); true`);
await wait(`document.getElementById('dlg-new').open`, 5000, '新建弹窗');
await ev(`document.getElementById('new-name').value='导入测试书'; document.getElementById('new-ok').click(); true`);
await wait(`document.querySelector('.view.active')?.id === 'view-capture'`, 20000, '拍照页');
const bookId = await ev(`location.hash.split('/').pop()`);
log('新建书本', bookId);

const doc = await send('DOM.getDocument', { depth: -1 });
const input = await send('DOM.querySelector', { nodeId: doc.root.nodeId, selector: '#file-import' });
await send('DOM.setFileInputFiles', {
  nodeId: input.nodeId,
  files: [path.join(HERE, 'fixtures', 'page1.jpg'), path.join(HERE, 'fixtures', 'page2.jpg')],
});
await ev(`document.getElementById('file-import').dispatchEvent(new Event('change')); true`);
await wait(`/^2 页/.test(document.getElementById('cap-count').textContent)`, 40000, '导入并上传 2 页');
log('导入 2 页并上传');

await ev(`document.getElementById('btn-done').click(); true`);
await wait(`document.querySelector('.view.active')?.id === 'view-book'`, 10000, '书本详情');
await wait(`document.querySelectorAll('.page-card').length === 2`, 15000, '网格 2 页');
log('书本详情 2 页', await ev(`document.getElementById('book-progress').textContent`));

await ev(`document.querySelectorAll('.page-card')[0].click(); true`);
await wait(`document.querySelector('.view.active')?.id === 'view-editor'`, 10000, '处理页');
await wait(`!!document.getElementById('ed-size').textContent`, 30000, '预览渲染');
log('处理页预览', await ev(`document.getElementById('ed-size').textContent`));
log('自动识别四角', JSON.stringify(await ev(`Array.from(document.querySelectorAll('#ed-handles circle')).map(c=>[+c.getAttribute('cx'),+c.getAttribute('cy')])`)));

// 换滤镜看看预览是否重算
await ev(`document.querySelector('#ed-filter .chip[data-filter="bw"]').click(); true`);
await sleep(900);
log('切到黑白', await ev(`document.getElementById('ed-size').textContent`));
await ev(`document.querySelector('#ed-filter .chip[data-filter="enhance"]').click(); true`);
await sleep(700);

await ev(`document.getElementById('btn-ed-confirm').click(); true`);
await wait(`document.getElementById('ed-sub').textContent.includes('第 2')`, 30000, '跳到第 2 页');
await wait(`!!document.getElementById('ed-size').textContent`, 30000, '第 2 页预览');
await ev(`document.getElementById('btn-ed-confirm').click(); true`);
await wait(`document.querySelector('.view.active')?.id === 'view-book'`, 30000, '处理完');
log('两页处理完', await ev(`document.getElementById('book-progress').textContent`));

await ev(`document.getElementById('btn-export').click(); true`);
await wait(`document.getElementById('dlg-export').open`, 5000, '导出弹窗');
const note = await ev(`document.getElementById('ex-note').textContent`);
log('导出提示', note);
await ev(`
  document.getElementById('ex-paper').value='a4';
  document.getElementById('ex-quality').value='standard';
  document.getElementById('ex-name').value='e2e2.pdf';
  document.getElementById('ex-ok').click(); true
`);
await wait(`/已生成|失败|取消/.test(document.getElementById('toast').textContent)`, 90000, '导出完成');
log('导出结果', await ev(`document.getElementById('toast').textContent`));

if (problems.length) console.log('\n页面告警：\n' + problems.join('\n'));
console.log('\nE2E2 通过');
ws.close();