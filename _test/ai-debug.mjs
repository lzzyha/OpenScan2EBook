/** 看模型输出长什么样：node _test/ai-debug.mjs */
const CDP = 'http://127.0.0.1:9223';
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
      const ort = await import('/vendor/ort/ort.wasm.min.mjs');
      ort.env.wasm.wasmPaths = new URL('/vendor/ort/', location.href).href;
      ort.env.wasm.numThreads = 1;
      const bytes = await (await fetch('/vendor/edge/lcnet100.onnx')).arrayBuffer();
      const sess = await ort.InferenceSession.create(bytes, { executionProviders: ['wasm'] });

      const c = document.createElement('canvas');
      c.width = 256; c.height = 256;
      const g = c.getContext('2d');
      g.fillStyle = '#6b5b4b'; g.fillRect(0, 0, 256, 256);
      g.fillStyle = '#f5f2ea';
      g.fillRect(33, 20, 190, 216);
      const px = g.getImageData(0, 0, 256, 256).data;
      const plane = 256 * 256;
      const t = new Float32Array(plane * 3);
      for (let i = 0; i < plane; i += 1) {
        t[i] = px[i * 4 + 2] / 255;
        t[plane + i] = px[i * 4 + 1] / 255;
        t[plane * 2 + i] = px[i * 4] / 255;
      }
      const feeds = {};
      feeds[sess.inputNames[0]] = new ort.Tensor('float32', t, [1, 3, 256, 256]);
      const out = await sess.run(feeds);
      const key = sess.outputNames[0];
      const heat = out[key];
      const info = { dims: heat.dims, type: heat.type };
      const stats = [];
      for (let k = 0; k < Math.min(4, heat.dims[1]); k += 1) {
        let mx = -1, at = -1;
        for (let i = 0; i < plane; i += 1) {
          const v = heat.data[k * plane + i];
          if (v > mx) { mx = v; at = i; }
        }
        stats.push({ k, max: +mx.toFixed(3), x: at % 256, y: Math.floor(at / 256) });
      }
      return JSON.stringify({ info, stats });
    } catch (e) { return 'err: ' + (e && (e.stack || e.message) || e); }
  })()`,
  awaitPromise: true,
  returnByValue: true,
});
console.log(res.result?.value ?? JSON.stringify(res));
ws.close();