/**
 * i18n 冒烟：中英两套语言各走一遍登录 → 书库 → 书本 → 处理页，抓控制台错误和截图。
 * 用法：node _test\i18n.mjs
 */
import fs from 'node:fs';
import path from 'node:path';

const CDP = 'http://127.0.0.1:9223';
const BASE = 'https://127.0.0.1:8443';
const PASS = process.env.OSE_PASS || '000000';
const SHOTS = path.resolve('_test/shots');
fs.mkdirSync(SHOTS, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function connect() {
  const list = await (await fetch(`${CDP}/json/list`)).json();
  const target = list.find((t) => t.type === 'page');
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => {
    ws.addEventListener('open', res);
    ws.addEventListener('error', rej);
  });
  let id = 0;
  const pending = new Map();
  const logs = [];
  ws.addEventListener('message', (e) => {
    const msg = JSON.parse(e.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result);
      return;
    }
    if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
      logs.push(msg.params.args.map((a) => a.value ?? a.description).join(' '));
    }
    if (msg.method === 'Runtime.exceptionThrown') {
      logs.push(msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text);
    }
  });
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const mid = ++id;
      pending.set(mid, { resolve, reject });
      ws.send(JSON.stringify({ id: mid, method, params }));
    });
  await send('Runtime.enable');
  await send('Page.enable');
  return { send, logs, close: () => ws.close() };
}

async function evalIn(page, expression) {
  const { result } = await page.send('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true,
  });
  if (result.subtype === 'error') throw new Error(result.description);
  return result.value;
}

async function goto(page, url) {
  await page.send('Page.navigate', { url });
  await sleep(900);
}

async function shot(page, name) {
  const { data } = await page.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(SHOTS, name), Buffer.from(data, 'base64'));
}

async function login(page) {
  await goto(page, `${BASE}/#/login`);
  await sleep(700);
  await evalIn(page, `document.getElementById('login-pass').value = ${JSON.stringify(PASS)}; document.getElementById('login-form').requestSubmit(); true`);
  await sleep(1200);
}

const page = await connect();
let failed = 0;
const check = (label, cond, extra = '') => {
  console.log(`${cond ? 'ok  ' : 'FAIL'} ${label}${cond ? '' : ` ${extra}`}`);
  if (!cond) failed += 1;
};

for (const lang of ['zh', 'en']) {
  await capture(`lang=${lang}`);
}

async function capture(tag) {
  const lang = tag.split('=')[1];
  await goto(page, `${BASE}/?lang=${lang}#/login`);
  await sleep(600);
  const stored = await evalIn(page, `localStorage.getItem('ose.lang')`);
  check(`${tag} lang stored`, stored === lang, `got ${stored}`);

  const loginTip = await evalIn(page, `document.querySelector('#view-login p.muted').textContent.trim()`);
  check(`${tag} login tip`, lang === 'zh' ? loginTip.includes('访问口令') : loginTip.startsWith('Enter the access code'), loginTip);
  const htmlLang = await evalIn(page, `document.documentElement.lang`);
  check(`${tag} <html lang>`, lang === 'zh' ? htmlLang === 'zh-CN' : htmlLang === 'en', htmlLang);
  await shot(page, `i18n-login-${lang}.png`);

  await login(page);
  const brandCount = await evalIn(page, `document.getElementById('book-count').textContent`);
  const newBtn = await evalIn(page, `document.getElementById('btn-new').textContent`);
  check(`${tag} new book button`, newBtn === (lang === 'zh' ? '＋ 新建书本' : '＋ New book'), newBtn);
  check(`${tag} book count`, typeof brandCount === 'string', brandCount);
  await shot(page, `i18n-library-${lang}.png`);

  // 挑第一本书进去
  const bookId = await evalIn(page, `(async () => { const r = await fetch('/api/books'); const j = await r.json(); return j.books[0]?.id || ''; })()`);
  if (!bookId) {
    check(`${tag} has a book`, false, 'no books');
    return;
  }
  await goto(page, `${BASE}/?lang=${lang}#/book/${bookId}`);
  await sleep(1400);
  const searchPh = await evalIn(page, `document.getElementById('bk-search').placeholder`);
  check(`${tag} search placeholder`, lang === 'zh' ? searchPh.includes('在书里搜') : searchPh.startsWith('Search text'), searchPh);
  const h1 = await evalIn(page, `document.getElementById('book-h1').textContent`);
  check(`${tag} book h1`, lang === 'zh' ? /^共 \d+ 页$/.test(h1) : /^\d+ pages$/.test(h1), h1);
  await shot(page, `i18n-book-${lang}.png`);

  // 拍照页：取景框 chips / 提示 / 按钮
  await goto(page, `${BASE}/?lang=${lang}#/capture/${bookId}`);
  await sleep(2000);
  const singleChip = await evalIn(page, `document.querySelector('#mode-chips .chip').textContent`);
  check(`${tag} capture single chip`, singleChip === (lang === 'zh' ? '单页' : 'Single'), singleChip);
  const capHint = await evalIn(page, `document.getElementById('cap-hint').textContent`);
  check(`${tag} capture hint`, lang === 'zh' ? capHint.includes('拖角') : capHint.startsWith('Drag a corner'), capHint);
  const shutterTitle = await evalIn(page, `document.getElementById('btn-shutter').getAttribute('aria-label')`);
  check(`${tag} shutter aria`, shutterTitle === (lang === 'zh' ? '拍照' : 'Shutter'), shutterTitle);
  await shot(page, `i18n-capture-${lang}.png`);

  const pageId = await evalIn(page, `(async () => { const r = await fetch('/api/books/${bookId}'); const j = await r.json(); return j.book.pages[0]?.id || ''; })()`);
  if (!pageId) {
    check(`${tag} has a page`, false, 'no pages');
    return;
  }
  await goto(page, `${BASE}/?lang=${lang}#/edit/${bookId}/${pageId}`);
  await sleep(2600);
  const edSub = await evalIn(page, `document.getElementById('ed-sub').textContent`);
  check(`${tag} editor sub`, lang === 'zh' ? edSub.startsWith('第 ') : edSub.startsWith('Page '), edSub);
  const autoBtn = await evalIn(page, `document.getElementById('btn-ed-auto').textContent`);
  check(`${tag} editor auto button`, autoBtn === (lang === 'zh' ? 'AI 找边' : 'AI edges'), autoBtn);
  const keys = await evalIn(page, `document.querySelector('#view-editor p.muted.small').textContent`);
  check(`${tag} editor keyboard hint`, lang === 'zh' ? keys.includes('切页') : keys.includes('pages'), keys);
  await shot(page, `i18n-editor-${lang}.png`);

  const settings = await evalIn(page, `(() => { const s = document.getElementById('set-lang'); return s ? s.options.length : 0; })()`);
  check(`${tag} settings language select`, settings === 2, String(settings));

  // 服务端错误文案也要跟着前端语言走（api.js 带 X-OSE-Lang）
  const srvMsg = await evalIn(
    page,
    `(async () => { const { api } = await import('/src/api.js'); try { await api.book('000000000000'); return 'no-error'; } catch (e) { return e.message; } })()`,
  );
  check(`${tag} server error language`, srvMsg === (lang === 'zh' ? '书本不存在' : 'Book not found'), srvMsg);
}

// 设置里切语言：存下来、reload，界面整体变中文（URL 上的 ?lang 也要被清掉）
await goto(page, `${BASE}/?lang=en#/login`);
await sleep(800);
await evalIn(page, `(() => { const s = document.getElementById('set-lang'); s.value = 'zh'; s.dispatchEvent(new Event('change')); return true; })()`);
await sleep(1600);
const afterSwitch = await evalIn(page, `document.getElementById('btn-new').textContent`);
check('switch to zh via settings', afterSwitch === '＋ 新建书本', afterSwitch);
const urlAfter = await evalIn(page, `location.search`);
check('?lang removed on switch', urlAfter === '', urlAfter);
const storedAfter = await evalIn(page, `localStorage.getItem('ose.lang')`);
check('switch persisted', storedAfter === 'zh', String(storedAfter));

// 跑完把语言偏好抹掉，别让后续脚本（断言中文文案）跟着变英文
await evalIn(page, `localStorage.removeItem('ose.lang'); true`).catch(() => {});

check('no console errors', page.logs.length === 0, page.logs.slice(0, 4).join(' | '));
page.close();
console.log(failed ? `\n${failed} check(s) failed` : '\nall i18n checks passed');
process.exit(failed ? 1 : 0);