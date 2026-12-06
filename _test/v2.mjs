/**
 * v1.1 新功能冒烟：可缩放取景框 / 双页自动切分 / 处理页调整持久化 / 本地 AI 找边。
 * 用法：node _test/v2.mjs
 * 前置：服务在 https://127.0.0.1:8443 跑着，口令 000000（可用 OSE_PASS 覆盖）；Chrome 起在 9223。
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';

const CDP = 'http://127.0.0.1:9223';
const PASS = process.env.OSE_PASS || '000000';
const HERE = path.dirname(fileURLToPath(import.meta.url));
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

class Session {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    this.problems = [];
    ws.addEventListener('message', (event) => {
      const msg = JSON.parse(event.data);
      if (msg.method === 'Runtime.exceptionThrown') {
        this.problems.push('exception: ' + (msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text));
      }
      if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
        this.problems.push('console.error: ' + msg.params.args.map((a) => a.value ?? a.description).join(' '));
      }
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(JSON.stringify(msg.error)));
        else resolve(msg.result);
      }
    });
  }

  send(method, params = {}) {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error(`超时：${method}`));
        }
      }, 60000);
    });
  }

  async eval(expression, awaitPromise = false) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise,
      returnByValue: true,
      userGesture: true,
    });
    if (res.exceptionDetails) {
      throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text);
    }
    return res.result?.value;
  }

  async wait(expression, timeout = 20000, label = expression) {
    const started = Date.now();
    while (Date.now() - started < timeout) {
      if (await this.eval(expression)) return true;
      await sleep(150);
    }
    throw new Error(`等待超时：${label}`);
  }
}

const log = (step, extra = '') => console.log(`· ${step}${extra ? ` — ${extra}` : ''}`);

async function main() {
  const target = await pageTarget();
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve);
    ws.addEventListener('error', reject);
  });
  const s = new Session(ws);
  globalThis.__session = s;

  await s.send('Runtime.enable');
  await s.send('Page.enable');
  await s.send('Log.enable');

  // 合成"相机"：1200×1600，深色桌面上一页带文字的纸（AI 框选才有边可找）
  await s.send('Page.addScriptToEvaluateOnNewDocument', {
    source: `(() => {
      const canvas = document.createElement('canvas');
      canvas.width = 1200;
      canvas.height = 1600;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#4a4038';
      ctx.fillRect(0, 0, 1200, 1600);
      ctx.fillStyle = '#f7f4ec';
      ctx.fillRect(110, 120, 980, 1370);
      ctx.fillStyle = '#141414';
      for (let i = 0; i < 24; i += 1) ctx.fillRect(170, 210 + i * 50, 700 + (i % 4) * 60, 16);
      const stream = canvas.captureStream(30);
      const devices = navigator.mediaDevices || {};
      devices.getUserMedia = async () => stream;
      navigator.mediaDevices = devices;
    })();`,
  });

  await s.send('Page.navigate', { url: 'https://127.0.0.1:8443/' });
  await sleep(1200);

  await s.wait(`!!document.getElementById('login-pass')`, 15000, '登录页出现');
  if ((await s.eval(`document.querySelector('.view.active')?.id`)) === 'view-login') {
    await s.eval(`document.getElementById('login-pass').value=${PASS}; document.getElementById('login-form').requestSubmit(); true`);
    await s.wait(`document.querySelector('.view.active')?.id === 'view-library'`, 15000, '登录成功');
  }
  log('登录成功');
  // 清掉上一轮留下的取景框/模式偏好，保证从默认状态开始
  await s.eval(`localStorage.clear(); true`);

  // ---- 0. 本地 AI 找边（DocAligner ONNX）单独验一遍
  const quad = await s.eval(`(async () => {
    const c = document.createElement('canvas');
    c.width = 900; c.height = 1200;
    const g = c.getContext('2d');
    g.fillStyle = '#6b5b4b'; g.fillRect(0, 0, 900, 1200);
    g.fillStyle = '#f5f2ea';
    g.beginPath();
    g.moveTo(120, 90); g.lineTo(790, 140); g.lineTo(760, 1120); g.lineTo(90, 1080);
    g.closePath(); g.fill();
    g.fillStyle = '#222';
    for (let i = 0; i < 20; i += 1) g.fillRect(190, 220 + i * 40, 380, 10);
    const m = await import('/src/edge.js');
    return await m.detectEdges(c);
  })()`, true);
  log('AI 找边', JSON.stringify(quad));
  if (!Array.isArray(quad) || quad.length !== 8) throw new Error('AI 找边没返回四角');
  const want = [0.13, 0.08, 0.88, 0.12, 0.84, 0.93, 0.1, 0.9];
  const off = quad.map((v, i) => Math.abs(v - want[i]));
  if (Math.max(...off) > 0.08) throw new Error(`AI 找边偏差太大：${off.map((v) => v.toFixed(2)).join(',')}`);
  log('AI 偏差', off.map((v) => v.toFixed(3)).join(','));

  await s.eval(`document.getElementById('btn-new').click(); true`);
  await s.wait(`document.getElementById('dlg-new').open`, 5000, '新建弹窗');
  await s.eval(`
    document.getElementById('new-name').value = 'v1.1 测试书';
    document.getElementById('new-aspect').value = '0.75';
    document.getElementById('new-filter').value = 'enhance';
    document.getElementById('new-ok').click(); true
  `);
  await s.wait(`document.querySelector('.view.active')?.id === 'view-capture'`, 20000, '进入拍照页');
  const bookId = await s.eval(`location.hash.split('/').pop()`);
  await s.wait(`document.getElementById('cam').videoWidth > 0`, 20000, '摄像头出画');
  await sleep(800);
  log('新建书本', bookId);

  const apiPages = () => s.eval(`fetch('/api/books/${bookId}').then(r => r.json()).then(d => d.book.pages.map(p => ({w:p.width,h:p.height})))`, true);

  // ---- 1. AI 框选：点一次按钮贴合页面，之后不再自己动
  const boxAt = () => s.eval(`document.getElementById('guide-canvas').dataset.box`);
  const boxBefore = await boxAt();
  await s.eval(`document.getElementById('btn-auto-frame').click(); true`);
  await s.wait(`document.getElementById('guide-canvas').dataset.box !== '${boxBefore}'`, 40000, 'AI 框选生效');
  // 贴合有 200ms 动画，等它停下来（连续 5 次采样不变）
  let boxAfter = '';
  let stable = 0;
  for (let i = 0; i < 200 && stable < 5; i += 1) {
    const now = await boxAt();
    if (now === boxAfter) stable += 1;
    else {
      boxAfter = now;
      stable = 0;
    }
    await sleep(100);
  }
  log('AI 框选', `${boxBefore} → ${boxAfter}`);
  if (boxBefore === boxAfter) throw new Error('AI 框选没有改变框');
  if (!/AI 框选/.test(await s.eval(`document.getElementById('btn-auto-frame').textContent`))) throw new Error('按钮文案没恢复');
  await sleep(1600); // 老版本每 750ms 跟一次，这里确认它不再自己动
  if ((await boxAt()) !== boxAfter) throw new Error('框还在自己动，应该只在点按钮时跑一次');
  log('一次性', '1.6s 后框未变');

  // ---- 1. 单页：AI 贴好框拍一张
  await s.eval(`document.getElementById('btn-shutter').click(); true`);
  await s.wait(`/^1 页/.test(document.getElementById('cap-count').textContent)`, 25000, '第 1 页上传');
  const first = (await apiPages())[0];
  log('单页默认框', `${first.w}×${first.h}`);

  // 拖右下角：先往里收，成图变小；再往外拉，成图变大
  const grip = async () => {
    const r = await s.eval(`(() => { const el = document.getElementById('guide-canvas'); const b = el.getBoundingClientRect(); const v = el.dataset.box.split(',').map(Number); return {x:b.x + v[0] + v[2], y:b.y + v[1] + v[3], box:v}; })()`);
    return r;
  };
  const drag = async (dx, dy) => {
    const { x, y, box } = await grip();
    const px = x - 5;
    const py = y - 5;
    const target = await s.eval(`(() => { const t = document.elementFromPoint(${px}, ${py}); return t ? (t.id || t.className || t.tagName) : 'none'; })()`);
    log('当前框', `${JSON.stringify(box)} 按下点=${Math.round(px)},${Math.round(py)} 命中=${target}`);
    await s.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: px, y: py, button: 'left', clickCount: 1 });
    await s.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: px + dx, y: py + dy, button: 'left', buttons: 1 });
    await s.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: px + dx, y: py + dy, button: 'left', clickCount: 1 });
    await sleep(400);
    const after = await s.eval(`document.getElementById('guide-canvas').dataset.box`);
    log('拖完', after);
    if (after === box.join(',')) throw new Error('拖角没改变框');
  };

  await drag(-40, -30); // 收小（幅度不能太大，框本来就顶到上下栏的极限了）
  await s.eval(`document.getElementById('btn-shutter').click(); true`);
  await s.wait(`/^2 页/.test(document.getElementById('cap-count').textContent)`, 25000, '第 2 页上传');
  const second = (await apiPages())[1];
  log('框收小之后', `${second.w}×${second.h}`);
  if (!(second.w < first.w)) throw new Error('框收小后成图没变小');

  await drag(60, 45); // 拉大
  await s.eval(`document.getElementById('btn-shutter').click(); true`);
  await s.wait(`/^3 页/.test(document.getElementById('cap-count').textContent)`, 25000, '第 3 页上传');
  const third = (await apiPages())[2];
  log('框拉大之后', `${third.w}×${third.h}`);
  if (!(third.w > second.w)) throw new Error('框拉大后成图没变大');

  // ---- 3. 双页：一次快门出两页
  await s.eval(`document.querySelector('#mode-chips .chip[data-mode="double"]').click(); true`);
  await sleep(300);
  await s.eval(`document.getElementById('btn-shutter').click(); true`);
  await s.wait(`/^5 页/.test(document.getElementById('cap-count').textContent)`, 30000, '双页切分上传');
  const all = await apiPages();
  log('双页一次出两页', `${all[3].w}×${all[3].h} / ${all[4].w}×${all[4].h}`);
  if (Math.abs(all[3].w - all[4].w) > 2) throw new Error('左右两页宽度不一致');

  // ---- 4. 处理页：AI 找边 + 调整持久化
  await s.eval(`document.getElementById('btn-done').click(); true`);
  await s.wait(`document.querySelector('.view.active')?.id === 'view-book'`, 10000, '进入书本详情');
  await s.eval(`document.querySelectorAll('.page-card')[0].click(); true`);
  await s.wait(`document.querySelector('.view.active')?.id === 'view-editor'`, 10000, '进入处理页');
  await s.wait(`document.getElementById('ed-base').width > 0`, 20000, '处理页就绪');

  const before = await s.eval(`Array.from(document.querySelectorAll('#ed-handles .dot')).map(c => [+c.getAttribute('cx'), +c.getAttribute('cy')])`);
  await s.eval(`document.getElementById('btn-ed-auto').click(); true`);
  await s.wait(`!/正在找页边/.test(document.getElementById('toast').textContent)`, 40000, 'AI 找边结束');
  log('AI 找边', await s.eval(`document.getElementById('toast').textContent`));
  const after = await s.eval(`Array.from(document.querySelectorAll('#ed-handles .dot')).map(c => [+c.getAttribute('cx'), +c.getAttribute('cy')])`);
  log('四角变化', JSON.stringify(before) + ' → ' + JSON.stringify(after));

  await s.eval(`document.querySelector('#ed-filter .chip[data-filter="bw"]').click(); true`);
  await s.eval(`(() => { const el = document.getElementById('ed-bright'); el.value = '20'; el.dispatchEvent(new Event('input', {bubbles:true})); return true; })()`);
  await sleep(1800); // 等防抖落盘
  const saved = await s.eval(`fetch('/api/books/${bookId}').then(r => r.json()).then(d => { const p = d.book.pages[0]; return {filter:p.filter, brightness:p.brightness, corners:p.corners}; })`, true);
  log('服务端已存', JSON.stringify(saved));
  if (saved.filter !== 'bw' || saved.brightness !== 20) throw new Error('调整没有落盘');

  // 重新进入这一页，应该还是刚才的样子
  await s.eval(`location.hash = '#/book/${bookId}'; true`);
  await s.wait(`document.querySelector('.view.active')?.id === 'view-book'`, 10000, '回到书本');
  await s.eval(`document.querySelectorAll('.page-card')[0].click(); true`);
  await s.wait(`document.querySelector('.view.active')?.id === 'view-editor'`, 10000, '再次进入处理页');
  await s.wait(`document.getElementById('ed-base').width > 0`, 20000, '处理页就绪');
  const chip = await s.eval(`document.querySelector('#ed-filter .chip[data-filter="bw"]').getAttribute('aria-pressed')`);
  const bright = await s.eval(`document.getElementById('ed-bright').value`);
  const restored = await s.eval(`Array.from(document.querySelectorAll('#ed-handles .dot')).map(c => [+c.getAttribute('cx'), +c.getAttribute('cy')])`);
  log('重新打开', `黑白=${chip} 亮度=${bright} 四角=${JSON.stringify(restored)}`);
  if (chip !== 'true' || bright !== '20') throw new Error('重开没有恢复上次的调整');

  // ---- 5. 旋转也要记住
  const dimsBefore = await s.eval(`[document.getElementById('ed-base').width, document.getElementById('ed-base').height]`);
  await s.eval(`document.getElementById('btn-ed-rotate').click(); true`);
  await s.wait(`fetch('/api/books/${bookId}').then(r => r.json()).then(d => d.book.pages[0].rotation === 90)`, 15000, '旋转落盘');
  const dimsRot = await s.eval(`[document.getElementById('ed-base').width, document.getElementById('ed-base').height]`);
  log('旋转后', `${dimsBefore.join('×')} → ${dimsRot.join('×')}`);
  if (!(dimsRot[0] > dimsRot[1] && dimsBefore[0] < dimsBefore[1])) throw new Error('旋转没改变画布方向');

  await s.eval(`location.hash = '#/book/${bookId}'; true`);
  await s.wait(`document.querySelector('.view.active')?.id === 'view-book'`, 10000, '回到书本');
  await s.eval(`document.querySelectorAll('.page-card')[0].click(); true`);
  await s.wait(`document.querySelector('.view.active')?.id === 'view-editor'`, 10000, '第三次进入处理页');
  await s.wait(`document.getElementById('ed-base').width > 0`, 20000, '处理页就绪');
  await sleep(300);
  const dimsBack = await s.eval(`[document.getElementById('ed-base').width, document.getElementById('ed-base').height]`);
  const rotSaved = await s.eval(`fetch('/api/books/${bookId}').then(r => r.json()).then(d => d.book.pages[0].rotation)`, true);
  log('重开看旋转', `${dimsBack.join('×')} rotation=${rotSaved}`);
  if (!(dimsBack[0] > dimsBack[1])) throw new Error('重开又转回去了');
  if (rotSaved !== 90) throw new Error('服务端没记住 rotation');

  // ---- 6. 预览图点一下铺满屏幕，再点关闭
  await s.eval(`document.getElementById('ed-preview-box').click(); true`);
  await s.wait(`document.getElementById('ed-lightbox').hidden === false`, 25000, '大图打开');
  const lb = await s.eval(`(() => {
    const c = document.getElementById('ed-lightbox-canvas');
    const box = document.getElementById('ed-lightbox').getBoundingClientRect();
    return {
      px: c.width, py: c.height,
      shown: Math.round(c.getBoundingClientRect().width),
      small: Math.round(document.getElementById('ed-preview').getBoundingClientRect().width),
      cover: Math.round(box.width), vw: innerWidth,
    };
  })()`);
  log('预览放大', `${lb.px}×${lb.py} 显示宽 ${lb.shown}（小图 ${lb.small}），遮罩 ${lb.cover}/${lb.vw}`);
  if (!(lb.shown > lb.small * 1.5)) throw new Error('放大图没有明显变大');
  if (lb.cover !== lb.vw) throw new Error('大图没铺满屏幕');
  await s.eval(`document.getElementById('ed-lightbox').click(); true`);
  await s.wait(`document.getElementById('ed-lightbox').hidden === true`, 5000, '再点关闭');
  log('再点关闭', '已收起');

  console.log('\nV2 通过');
  ws.close();
}

main().catch(async (err) => {
  console.error('\nV2 失败：', err.message);
  const s2 = globalThis.__session;
  if (s2) {
    try {
      const info = await s2.eval(`({
        view: document.querySelector('.view.active')?.id,
        count: document.getElementById('cap-count')?.textContent,
        toast: document.getElementById('toast')?.textContent,
        box: document.getElementById('guide-canvas')?.dataset.box,
        vw: document.getElementById('cam')?.videoWidth,
        vh: document.getElementById('cam')?.videoHeight,
        hash: location.hash,
      })`);
      console.error('页面状态：', JSON.stringify(info));
    } catch {}
  }
  const problems = s2?.problems || [];
  if (problems.length) console.error('页面报错：\n' + problems.join('\n'));
  process.exit(1);
});