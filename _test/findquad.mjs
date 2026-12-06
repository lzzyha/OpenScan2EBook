/**
 * 看 findQuad 的三步兜底到底各命中多少：node _test/findquad.mjs
 * 只统计，不判定，用来确认"第二步/第三步真的补上了"。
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
await send('Runtime.enable');
await send('Page.navigate', { url: 'https://127.0.0.1:8443/' });
await sleep(1500);
const r = await send('Runtime.evaluate', {
  expression: `(async () => {
    try {
      const { api } = await import('/src/api.js');
      const { findQuad } = await import('/src/edge.js');
      const { bitmapFromUrl, fitCanvas } = await import('/src/imageops.js');
      const summaries = (await api.books()).books || [];
      const rows = [];
      for (const s of summaries) {
        let book;
        try { book = (await api.book(s.id)).book; } catch { continue; }
        for (const p of book.pages) {
          const bmp = await bitmapFromUrl(p.rawUrl);
          const c = fitCanvas(bmp, bmp.width, bmp.height, 1600);
          bmp.close?.();
          const steps = [];
          const found = await findQuad(c, { onStep: (n) => steps.push(n) });
          rows.push({ book: s.name, page: p.index, attempt: found ? found.attempt : 0, steps: steps.join('>') });
          if (rows.length >= 14) break;
        }
        if (rows.length >= 14) break;
      }
      return rows;
    } catch (e) { return 'ERR ' + (e && (e.stack || e.message)); }
  })()`,
  returnByValue: true,
  awaitPromise: true,
});
console.log(JSON.stringify(r.exceptionDetails?.exception?.description || r.result?.value, null, 1));
ws.close();