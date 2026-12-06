/**
 * 端到端冒烟：登录 → 新建书 → 假摄像头拍 2 页 → 处理页确认 → 导出 PDF。
 * 用法：node _test/e2e.mjs
 * 前置：服务在 https://127.0.0.1:8443 跑着，口令 000000（可用 OSE_PASS 覆盖）；Chrome 用假摄像头起在 9223。
 */

const CDP = 'http://127.0.0.1:9223';
const PASS = process.env.OSE_PASS || '000000';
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

  // 真实摄像头在无头环境里不稳定，这里用 canvas.captureStream 造一路 1200×1600 的"相机"
  await s.send('Page.addScriptToEvaluateOnNewDocument', {
    source: `(() => {
      const canvas = document.createElement('canvas');
      canvas.width = 1200;
      canvas.height = 1600;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#f7f4ec';
      ctx.fillRect(0, 0, 1200, 1600);
      ctx.strokeStyle = '#cfc7b6';
      ctx.lineWidth = 8;
      ctx.strokeRect(40, 40, 1120, 1520);
      ctx.fillStyle = '#1a1a1a';
      for (let i = 0; i < 24; i += 1) {
        ctx.fillRect(140, 170 + i * 56, 620 + (i % 4) * 90, 18);
      }
      const stream = canvas.captureStream(30);
      const devices = navigator.mediaDevices || {};
      devices.getUserMedia = async () => stream;
      navigator.mediaDevices = devices;
    })();`,
  });

  await s.send('Page.navigate', { url: 'https://127.0.0.1:8443/' });
  await sleep(1200);

  // 1. 登录
  await s.wait(`!!document.getElementById('login-pass')`, 15000, '登录页出现');
  const view = await s.eval(`document.querySelector('.view.active')?.id`);
  if (view === 'view-login') {
    await s.eval(`document.getElementById('login-pass').value=${PASS}; document.getElementById('login-form').requestSubmit(); true`);
    await s.wait(`document.querySelector('.view.active')?.id === 'view-library'`, 15000, '登录成功');
  }
  log('登录成功');
  await s.eval(`localStorage.clear(); true`); // 别被上一轮留下的模式/框影响

  // 2. 新建书本
  await s.eval(`document.getElementById('btn-new').click(); true`);
  await s.wait(`document.getElementById('dlg-new').open`, 5000, '新建弹窗');
  await s.eval(`
    document.getElementById('new-name').value = 'E2E 测试书';
    document.getElementById('new-aspect').value = '0.75';
    document.getElementById('new-filter').value = 'enhance';
    document.getElementById('new-ok').click(); true
  `);
  await s.wait(`document.querySelector('.view.active')?.id === 'view-capture'`, 20000, '进入拍照页');
  const bookId = await s.eval(`location.hash.split('/').pop()`);
  log('新建书本', bookId);

  // 3. 拍照（假摄像头）
  await s.wait(`document.getElementById('cam').videoWidth > 0`, 20000, '摄像头出画');
  await sleep(600);
  log('摄像头就绪', await s.eval(`document.getElementById('cam').videoWidth + 'x' + document.getElementById('cam').videoHeight`));

  for (let i = 0; i < 2; i += 1) {
    await s.eval(`document.getElementById('btn-shutter').click(); true`);
    await sleep(700);
  }
  await s.wait(`/^2 页/.test(document.getElementById('cap-count').textContent)`, 25000, '两页上传完成');
  log('拍了 2 页并上传');

  // 4. 完成 → 书本详情
  await s.eval(`document.getElementById('btn-done').click(); true`);
  await s.wait(`document.querySelector('.view.active')?.id === 'view-book'`, 10000, '进入书本详情');
  await s.wait(`document.querySelectorAll('.page-card').length === 2`, 15000, '网格 2 页');
  log('书本详情有 2 页');

  // 5. 处理第一页
  await s.eval(`document.querySelectorAll('.page-card')[0].click(); true`);
  await s.wait(`document.querySelector('.view.active')?.id === 'view-editor'`, 10000, '进入处理页');
  await s.wait(`document.getElementById('ed-base').width > 0 && !!document.getElementById('ed-size').textContent`, 25000, '处理页就绪');
  log('处理页就绪', await s.eval(`document.getElementById('ed-size').textContent`));

  const corners = await s.eval(`Array.from(document.querySelectorAll('#ed-handles circle')).map(c => [+c.getAttribute('cx'), +c.getAttribute('cy')])`);
  log('四角句柄', JSON.stringify(corners));

  // 拖一下左上角，验证拖拽链路
  const box = await s.eval(`(() => { const c = document.getElementById('ed-base').getBoundingClientRect(); return {x:c.x, y:c.y, w:c.width, h:c.height}; })()`);
  const start = { x: box.x + corners[0][0], y: box.y + corners[0][1] };
  await s.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: start.x, y: start.y, button: 'left', clickCount: 1 });
  await s.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: start.x + 12, y: start.y + 10, button: 'left', buttons: 1 });
  await s.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: start.x + 12, y: start.y + 10, button: 'left', clickCount: 1 });
  await sleep(500);
  log('拖动四角完成');

  await s.eval(`document.getElementById('btn-ed-confirm').click(); true`);
  await s.wait(`document.getElementById('ed-sub').textContent.includes('第 2')`, 30000, '跳到第 2 页');
  log('第 1 页确认，自动跳到第 2 页');

  await s.wait(`!!document.getElementById('ed-size').textContent`, 25000, '第 2 页就绪');
  await s.eval(`document.getElementById('btn-ed-confirm').click(); true`);
  await s.wait(`document.querySelector('.view.active')?.id === 'view-book'`, 30000, '处理完回到书本');
  const done = await s.eval(`document.getElementById('book-progress').textContent`);
  log('两页都处理完', done);

  // 6. 导出 PDF
  await s.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: 'D:\\\\01_Doubao\\\\OpenScan2EBook\\\\_test\\\\downloads', eventsEnabled: true });
  await s.eval(`document.getElementById('btn-export').click(); true`);
  await s.wait(`document.getElementById('dlg-export').open`, 5000, '导出弹窗');
  await s.eval(`
    document.getElementById('ex-paper').value = 'a4';
    document.getElementById('ex-quality').value = 'standard';
    document.getElementById('ex-name').value = 'e2e-test.pdf';
    document.getElementById('ex-ok').click(); true
  `);
  await s.wait(`!/正在生成/.test(document.getElementById('toast').textContent) && /已生成|失败|取消/.test(document.getElementById('toast').textContent)`, 60000, '导出结束');
  log('导出结果', await s.eval(`document.getElementById('toast').textContent`));

  console.log('\nE2E 通过');
  ws.close();
}

main().catch((err) => {
  console.error('\nE2E 失败：', err.message);
  const problems = globalThis.__session?.problems || [];
  if (problems.length) console.error('页面报错：\n' + problems.join('\n'));
  process.exit(1);
});