/** 只验 AI 找边：node _test/ai-check.mjs */
const CDP = 'http://127.0.0.1:9223';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const list = await (await fetch(`${CDP}/json/list`)).json();
const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener('open', r));
let id = 0;
const pending = new Map();
ws.addEventListener('message', (e) => {
  const msg = JSON.parse(e.data);
  if (msg.id && pending.has(msg.id)) {
    pending.get(msg.id)(msg);
    pending.delete(msg.id);
  }
  if (msg.method === 'Runtime.consoleAPICalled') {
    console.log('[console]', msg.params.type, msg.params.args.map((a) => a.value ?? a.description).join(' '));
  }
});
const send = (method, params = {}) => {
  const mid = ++id;
  ws.send(JSON.stringify({ id: mid, method, params }));
  return new Promise((r) => pending.set(mid, r));
};
await send('Runtime.enable');
const res = await send('Runtime.evaluate', {
  expression: `(async () => {
    try {
      const c = document.createElement('canvas');
      c.width = 1000; c.height = 1300;
      const g = c.getContext('2d');
      const bg = g.createLinearGradient(0, 0, 1000, 1300);
      bg.addColorStop(0, '#8a7b6b'); bg.addColorStop(1, '#5a4d42');
      g.fillStyle = bg; g.fillRect(0, 0, 1000, 1300);
      g.save();
      g.translate(500, 650); g.rotate(0.03); g.translate(-500, -650);
      g.fillStyle = '#f6f3ea';
      g.fillRect(140, 110, 720, 1080);
      g.fillStyle = '#222';
      for (let i = 0; i < 22; i += 1) g.fillRect(200, 190 + i * 44, 420 + (i % 3) * 60, 12);
      g.restore();
      globalThis.__oseEdgeDebug = true;
      const m = await import('/src/edge.js');
      const quad = await m.detectEdges(c);
      return JSON.stringify({quad, err: globalThis.__oseEdgeError || null, info: globalThis.__oseEdgeInfo || null});
    } catch (e) { return 'err: ' + (e && (e.stack || e.message) || e); }
  })()`,
  awaitPromise: true,
  returnByValue: true,
});
console.log(JSON.stringify(res.result?.value ?? res, null, 1));
await sleep(200);
ws.close();