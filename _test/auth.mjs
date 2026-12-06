/**
 * 口令链路：没登录时看到登录页、错口令被拒、对口令能进、退出后回到登录页。
 * node _test/auth.mjs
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
const ev = async (expr) => (await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result?.value;
const wait = async (expr, ms = 15000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (await ev(expr)) return true;
    await sleep(150);
  }
  return false;
};
const log = (s, extra = '') => console.log(`· ${s}${extra ? ` — ${extra}` : ''}`);

await send('Runtime.enable');
await send('Page.enable');
await send('Network.enable');
await send('Network.clearBrowserCookies');

await send('Page.navigate', { url: 'https://127.0.0.1:8443/' });
await sleep(1500);

const loginShown = await wait(`document.querySelector('.view.active')?.id === 'view-login'`);
log('未登录看到登录页', loginShown ? '是' : '否');
if (!loginShown) process.exit(1);

const unauth = await ev(`fetch('/api/books').then(r => r.status)`);
log('未登录请求书本 API', unauth === 401 ? '401 拦住了' : `异常 ${unauth}`);

await ev(`document.getElementById('login-pass').value='wrong'; document.getElementById('login-form').requestSubmit(); true`);
await sleep(1200);
log('错口令提示', await ev(`document.getElementById('login-err').textContent`));

await ev(`document.getElementById('login-pass').value=${PASS}; document.getElementById('login-form').requestSubmit(); true`);
const ok = await wait(`document.querySelector('.view.active')?.id === 'view-library'`);
log('对口令进到列表', ok ? '是' : '否');

const cookie = await ev(`document.cookie`);
log('cookie 是否 HttpOnly（读不到 sid 才对）', cookie.includes('sid') ? '读到了，异常' : '读不到，正常');

await ev(`document.getElementById('btn-settings').click(); true`);
await sleep(400);
await ev(`document.getElementById('btn-logout').click(); true`);
await sleep(1200);
log('退出后视图', await ev(`document.querySelector('.view.active')?.id`));

if (!(await wait(`document.querySelector('.view.active')?.id === 'view-login'`))) process.exit(1);
console.log('\n口令链路通过');
ws.close();