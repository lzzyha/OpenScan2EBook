/**
 * 拍照页：取景框 + 快门 + 上传队列。
 * 这里只负责"拍全"——拍下来的整帧（含框坐标）直接上传，裁正留给电脑端。
 */

import { api } from './api.js';
import { fitCanvas, toBlob, canvasOf } from './imageops.js';
import { $, toast, prefs } from './ui.js';

const MAX_EDGE = 2400;
const ASPECTS = [0.75, 0.7071, 0.6667, 1];

export async function initCapture(bookId) {
  const { book } = await api.book(bookId);

  const video = $('cam');
  const overlay = $('guide-canvas');
  const filmstrip = $('filmstrip');
  const hint = $('cap-hint');

  let pages = book.pages.slice();
  let aspect = ASPECTS.includes(book.aspect) ? book.aspect : 0.75;
  let facing = 'environment';
  let stream = null;
  let started = false;
  let queue = []; // {key, blob, corners, url, state}
  let uploading = false;
  let wakeLock = null;

  $('cap-name').textContent = book.name;
  paintChips();
  updateCount();
  renderStrip();

  // -------- 摄像头

  async function openCamera() {
    stopCamera();
    if (!navigator.mediaDevices?.getUserMedia) {
      toast('这个浏览器不支持摄像头，试试“导入”', 4000);
      return;
    }
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          facingMode: { ideal: facing },
          width: { ideal: 3840 },
          height: { ideal: 2160 },
        },
      });
      video.srcObject = stream;
      await video.play();
      // 有些设备（尤其虚拟机、无摄像头的电脑）会给出离谱的低分辨率，退一步重开
      if (video.videoWidth && video.videoWidth < 320) {
        stream.getTracks().forEach((track) => track.stop());
        stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: true });
        video.srcObject = stream;
        await video.play();
      }
      started = true;
      resizeOverlay();
      drawGuide();
      hint.classList.remove('gone');
      setTimeout(() => hint.classList.add('gone'), 4000);
    } catch (err) {
      started = false;
      toast(`打不开摄像头：${err.message || err.name}。可以用“导入”选照片。`, 6000);
    }
  }

  function stopCamera() {
    if (stream) {
      stream.getTracks().forEach((track) => track.stop());
      stream = null;
    }
    video.srcObject = null;
    started = false;
  }

  // -------- 取景框

  function resizeOverlay() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const rect = overlay.getBoundingClientRect();
    overlay.width = Math.round(rect.width * dpr);
    overlay.height = Math.round(rect.height * dpr);
    overlay.getContext('2d').setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  function guideRect() {
    const width = overlay.clientWidth;
    const height = overlay.clientHeight;
    const maxW = width * 0.92;
    const maxH = height * 0.58;
    let w = maxW;
    let h = w / aspect;
    if (h > maxH) {
      h = maxH;
      w = h * aspect;
    }
    return { x: (width - w) / 2, y: height * 0.44 - h / 2, w, h };
  }

  function drawGuide() {
    const ctx = overlay.getContext('2d');
    const width = overlay.clientWidth;
    const height = overlay.clientHeight;
    ctx.clearRect(0, 0, width, height);
    if (!started) return;

    const g = guideRect();

    // 框外压暗
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, width, height);
    ctx.rect(g.x + g.w, g.y, -g.w, g.h);
    ctx.fillStyle = 'rgba(0,0,0,.52)';
    ctx.fill('evenodd');
    ctx.restore();

    // 虚线
    ctx.save();
    ctx.setLineDash([7, 6]);
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = 'rgba(255,255,255,.9)';
    ctx.strokeRect(g.x, g.y, g.w, g.h);
    ctx.restore();

    // 四角角标
    const arm = Math.min(26, g.w * 0.14);
    ctx.save();
    ctx.strokeStyle = '#60a5fa';
    ctx.lineWidth = 3.5;
    ctx.lineCap = 'round';
    const corners = [
      [g.x, g.y, 1, 1],
      [g.x + g.w, g.y, -1, 1],
      [g.x + g.w, g.y + g.h, -1, -1],
      [g.x, g.y + g.h, 1, -1],
    ];
    for (const [x, y, dx, dy] of corners) {
      ctx.beginPath();
      ctx.moveTo(x + dx * arm, y);
      ctx.lineTo(x, y);
      ctx.lineTo(x, y + dy * arm);
      ctx.stroke();
    }
    ctx.restore();
  }

  function paintChips() {
    document.querySelectorAll('#guide-chips .chip').forEach((chip) => {
      const value = Number(chip.dataset.aspect);
      chip.setAttribute('aria-pressed', String(Math.abs(value - aspect) < 0.0005));
    });
  }

  /** 预览（cover 裁切）坐标 → 照片像素坐标的比例映射。 */
  function coverMap() {
    const cssW = video.clientWidth;
    const cssH = video.clientHeight;
    const vw = video.videoWidth || 1;
    const vh = video.videoHeight || 1;
    const scale = Math.max(cssW / vw, cssH / vh);
    return { scale, ox: (cssW - vw * scale) / 2, oy: (cssH - vh * scale) / 2, vw, vh };
  }

  // -------- 快门

  async function shoot() {
    if (!started || !video.videoWidth) {
      toast('摄像头还没准备好');
      return;
    }
    const map = coverMap();
    const g = guideRect();
    const scale = Math.min(1, MAX_EDGE / Math.max(map.vw, map.vh));
    const canvas = canvasOf(map.vw * scale, map.vh * scale);
    canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);

    const pts = [
      [g.x, g.y],
      [g.x + g.w, g.y],
      [g.x + g.w, g.y + g.h],
      [g.x, g.y + g.h],
    ].map(([x, y]) => [((x - map.ox) / map.scale) / map.vw, ((y - map.oy) / map.scale) / map.vh]);

    const corners = pts.flat().map((v) => Math.min(1, Math.max(0, v)));
    const blob = await toBlob(canvas, 0.9);
    enqueue(blob, corners);
  }

  // -------- 上传队列

  function enqueue(blob, corners) {
    queue.push({
      key: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      blob,
      corners,
      url: URL.createObjectURL(blob),
      state: 'pending',
    });
    renderStrip();
    pump();
  }

  async function pump() {
    if (uploading) return;
    uploading = true;
    try {
      for (;;) {
        const item = queue.find((entry) => entry.state === 'pending');
        if (!item) break;
        item.state = 'uploading';
        renderStrip();
        try {
          const { page } = await api.addPage(bookId, item.blob, { corners: item.corners });
          pages.push(page);
          queue = queue.filter((entry) => entry !== item);
          URL.revokeObjectURL(item.url);
          updateCount();
        } catch (err) {
          item.state = 'failed';
          renderStrip();
          toast(err.message || '上传失败，点缩略图重试', 3500);
          break; // 停下来，别把后面的页顶到前面去
        }
        renderStrip();
      }
    } finally {
      uploading = false;
    }
    if (queue.some((entry) => entry.state === 'pending')) pump();
  }

  function retryFailed() {
    let changed = false;
    queue.forEach((item) => {
      if (item.state === 'failed') {
        item.state = 'pending';
        changed = true;
      }
    });
    if (changed) {
      renderStrip();
      pump();
    }
  }

  function updateCount() {
    $('cap-count').textContent = `${pages.length} 页`;
  }

  function renderStrip() {
    const frag = document.createDocumentFragment();
    const tail = pages.slice(-8);
    for (const page of tail) {
      const el = document.createElement('div');
      el.className = 'thumb';
      const img = document.createElement('img');
      img.src = page.rawUrl;
      img.alt = `第 ${page.index + 1} 页`;
      el.appendChild(img);
      frag.appendChild(el);
    }
    for (const item of queue) {
      const el = document.createElement('div');
      el.className = `thumb ${item.state === 'failed' ? 'failed' : 'pending'}`;
      const img = document.createElement('img');
      img.src = item.url;
      el.appendChild(img);
      const badge = document.createElement('span');
      badge.className = 'badge';
      badge.textContent = item.state === 'failed' ? '失败' : '上传中';
      el.appendChild(badge);
      if (item.state === 'failed') el.addEventListener('click', retryFailed);
      frag.appendChild(el);
    }
    filmstrip.replaceChildren(frag);
    filmstrip.scrollLeft = filmstrip.scrollWidth;
  }

  // -------- 导入

  async function importFiles(files) {
    for (const file of files) {
      try {
        const bitmap = await createImageBitmap(file);
        const canvas = fitCanvas(bitmap, bitmap.width, bitmap.height, MAX_EDGE);
        bitmap.close?.();
        const blob = await toBlob(canvas, 0.9);
        enqueue(blob, [0, 0, 1, 0, 1, 1, 0, 1]);
      } catch (err) {
        toast(`这张读不了：${file.name}`);
      }
    }
  }

  // -------- 生命周期

  async function requestWakeLock() {
    if (!('wakeLock' in navigator) || document.visibilityState !== 'visible') return;
    try {
      wakeLock = await navigator.wakeLock.request('screen');
    } catch {}
  }

  function releaseWakeLock() {
    try {
      wakeLock?.release();
    } catch {}
    wakeLock = null;
  }

  function onVisibility() {
    if (document.visibilityState !== 'visible') {
      releaseWakeLock();
      return;
    }
    requestWakeLock();
    if (!started) openCamera();
  }

  function guardUnload(event) {
    if (queue.some((entry) => entry.state === 'pending' || entry.state === 'failed')) {
      event.preventDefault();
      event.returnValue = '';
    }
  }

  // -------- 事件

  // 拍照页会被反复进入，按钮还是同一批 DOM，所以监听必须可拆
  const unbinds = [];
  const on = (target, type, handler) => {
    target.addEventListener(type, handler);
    unbinds.push(() => target.removeEventListener(type, handler));
  };

  const onResize = () => {
    resizeOverlay();
    drawGuide();
  };

  on($('btn-shutter'), 'click', shoot);
  on($('btn-flip'), 'click', async () => {
    facing = facing === 'environment' ? 'user' : 'environment';
    await openCamera();
  });
  on($('btn-import'), 'click', () => $('file-import').click());
  on($('file-import'), 'change', async (event) => {
    const files = Array.from(event.target.files || []);
    event.target.value = '';
    if (files.length) await importFiles(files);
  });
  on($('btn-done'), 'click', () => {
    const left = queue.filter((entry) => entry.state !== 'uploading').length;
    if (left && !window.confirm(`还有 ${left} 页没传完，确定结束？`)) return;
    location.hash = `#/book/${bookId}`;
  });
  on($('btn-cap-back'), 'click', () => {
    if (queue.length && !window.confirm('还有页面没传完，确定返回？')) return;
    location.hash = `#/book/${bookId}`;
  });

  document.querySelectorAll('#guide-chips .chip').forEach((chip) => {
    on(chip, 'click', () => {
      aspect = Number(chip.dataset.aspect) || 0.75;
      prefs.set('guideAspect', aspect);
      paintChips();
      drawGuide();
    });
  });

  on(window, 'resize', onResize);
  on(window, 'orientationchange', onResize);
  on(document, 'visibilitychange', onVisibility);
  on(window, 'beforeunload', guardUnload);

  await openCamera();
  requestWakeLock();

  return () => {
    unbinds.forEach((fn) => fn());
    stopCamera();
    releaseWakeLock();
    queue.forEach((item) => URL.revokeObjectURL(item.url));
    queue = [];
  };
}