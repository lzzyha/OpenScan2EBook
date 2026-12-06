/** 预处理对照实验：node _test/ai-probe.mjs */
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
      const key = sess.outputNames[0];

      // 用一张真实的"桌上文档"照片（如果没有就画一张更真实的）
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

      const run = async (mode) => {
        const t = new Float32Array(256 * 256 * 3);
        const small = document.createElement('canvas');
        small.width = 256; small.height = 256;
        small.getContext('2d').drawImage(c, 0, 0, 256, 256);
        const px = small.getContext('2d').getImageData(0, 0, 256, 256).data;
        const plane = 256 * 256;
        const mean = [0.485, 0.456, 0.406];
        const std = [0.229, 0.224, 0.225];
        for (let i = 0; i < plane; i += 1) {
          const r = px[i * 4] / 255, gg = px[i * 4 + 1] / 255, b = px[i * 4 + 2] / 255;
          if (mode === 'bgr') { t[i] = b; t[plane + i] = gg; t[plane * 2 + i] = r; }
          if (mode === 'rgb') { t[i] = r; t[plane + i] = gg; t[plane * 2 + i] = b; }
          if (mode === 'bgr-mean') { t[i] = (b - mean[2]) / std[2]; t[plane + i] = (gg - mean[1]) / std[1]; t[plane * 2 + i] = (r - mean[0]) / std[0]; }
          if (mode === 'rgb-mean') { t[i] = (r - mean[0]) / std[0]; t[plane + i] = (gg - mean[1]) / std[1]; t[plane * 2 + i] = (b - mean[2]) / std[2]; }
        }
        const feeds = {};
        feeds[sess.inputNames[0]] = new ort.Tensor('float32', t, [1, 3, 256, 256]);
        const out = await sess.run(feeds);
        const heat = out[key];
        const hw = heat.dims[3], hh = heat.dims[2];
        const planeOut = hw * hh;
        const stats = [];
        for (let k = 0; k < Math.min(4, heat.dims[1]); k += 1) {
          let mx = -99, at = -1;
          for (let i = 0; i < planeOut; i += 1) {
            const v = heat.data[k * planeOut + i];
            if (v > mx) { mx = v; at = i; }
          }
          stats.push([k, +mx.toFixed(3), at % hw, Math.floor(at / hw)]);
        }
        return { mode, hw, hh, stats };
      };

      const results = [];
      for (const m of ['bgr', 'rgb', 'bgr-mean', 'rgb-mean']) results.push(await run(m));
      return JSON.stringify(results);
    } catch (e) { return 'err: ' + (e && (e.stack || e.message) || e); }
  })()`,
  awaitPromise: true,
  returnByValue: true,
});
console.log(res.result?.value ?? JSON.stringify(res));
ws.close();