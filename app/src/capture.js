/**
 * 拍照页：可缩放取景框 + 单/双页 + 快门 + 上传队列。
 *
 * 快门只保留框内的画面（双页模式再对半切），所以传上去的图就是页面本身，
 * 电脑端打开就能直接确认，透视微调只是补救手段。
 */

import { api } from './api.js';
import { fitCanvas, toBlob, canvasOf } from './imageops.js';
import { findQuad, warmEdge } from './edge.js';
import { $, toast, prefs } from './ui.js';
import { t } from './i18n.js';

const MAX_EDGE = 2600;
const ASPECTS = [0.75, 0.7071, 0.6667, 1];
const CORNER_HIT = 44;

const fullCorners = [0, 0, 1, 0, 1, 1, 0, 1];

export async function initCapture(bookId, options = {}) {
  const { book } = await api.book(bookId);

  const video = $('cam');
  const overlay = $('guide-canvas');
  const filmstrip = $('filmstrip');
  const hint = $('cap-hint');

  // 重拍模式：只拍一张，拍完整页替换掉原来那页
  const retakeAt = options.retakePageId ? book.pages.findIndex((p) => p.id === options.retakePageId) : -1;
  const retake = retakeAt >= 0 ? { pageId: options.retakePageId, index: retakeAt } : null;

  let pages = book.pages.slice();
  let aspect = ASPECTS.includes(book.aspect) ? book.aspect : 0.75;
  let mode = prefs.get('captureMode') === 'double' ? 'double' : 'single';
  let facing = 'environment';
  let stream = null;
  let started = false;
  let queue = [];
  let uploading = false;
  let replacing = false;
  let wakeLock = null;

  let box = null; // {x,y,w,h} 单位是 overlay 的 CSS 像素
  let view = null; // 视频画面在 overlay 里的显示矩形 {x,y,w,h,scale}
  let drag = null;
  let framing = false; // AI 框选正在跑
  let animRaf = 0;

  const hintDefault = t('cap.hint');

  if (retake) {
    mode = 'single'; // 重拍就是一页，不切双页
    $('mode-chips').hidden = true;
    $('aspect-chips').hidden = true;
    $('btn-import').hidden = true;
    filmstrip.hidden = true;
    $('btn-done').textContent = t('cap.cancelRetake');
    hint.textContent = t('cap.retakeHint');
  } else {
    // 这几个 DOM 是复用的，从重拍页出来得还原
    $('mode-chips').hidden = false;
    $('aspect-chips').hidden = false;
    $('btn-import').hidden = false;
    filmstrip.hidden = false;
    $('btn-done').textContent = t('cap.done');
    hint.textContent = hintDefault;
  }

  $('cap-name').textContent = retake ? t('cap.retakeTitle', { name: book.name, n: retake.index + 1 }) : book.name;
  paintChips();
  updateCount();
  renderStrip();

  // -------- 摄像头

  async function openCamera() {
    stopCamera();
    if (!navigator.mediaDevices?.getUserMedia) {
      toast(t('cap.noCam'), 4000);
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
      // 有些设备（虚拟机、无摄像头的电脑）会给出离谱的低分辨率，退一步重开
      if (video.videoWidth && video.videoWidth < 320) {
        stream.getTracks().forEach((track) => track.stop());
        stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: true });
        video.srcObject = stream;
        await video.play();
      }
      started = true;
      resizeOverlay();
      layoutVideo();
      resetBox();
      hint.classList.remove('gone');
      setTimeout(() => hint.classList.add('gone'), 4000);
    } catch (err) {
      started = false;
      toast(t('cap.openFail', { msg: err.message || err.name }), 6000);
    }
  }

  function stopCamera() {
    cancelAnimationFrame(animRaf);
    framing = false;
    setAutoBusy(false);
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

  /** 上下两条栏之间那块「舞台」，摄像头画面只在这里面显示。 */
  function stageRect() {
    const rect = overlay.getBoundingClientRect();
    const bar = $('guide-chips');
    const bottomBar = document.querySelector('.cap-bottom');
    let top = 8;
    let bottom = 8;
    if (bar) {
      const barRect = bar.getBoundingClientRect();
      if (barRect.height) top = Math.max(8, Math.round(barRect.bottom - rect.top) + 8);
    }
    if (bottomBar) {
      const barRect = bottomBar.getBoundingClientRect();
      if (barRect.height) bottom = Math.max(8, Math.round(rect.bottom - barRect.top) + 8);
    }
    const w = Math.max(80, overlay.clientWidth - 16);
    const h = Math.max(80, overlay.clientHeight - top - bottom);
    return { x: 8, y: top, w, h };
  }

  /**
   * 按视频比例把画面居中放进舞台（contain），并把实际位置写成内联样式。
   * 返回这块矩形，取景框、快门裁切、AI 框选全按它换算。
   */
  function layoutVideo() {
    const stage = stageRect();
    const vw = video.videoWidth || 16;
    const vh = video.videoHeight || 9;
    const scale = Math.min(stage.w / vw, stage.h / vh);
    const w = Math.max(1, Math.round(vw * scale));
    const h = Math.max(1, Math.round(vh * scale));
    view = {
      x: stage.x + Math.round((stage.w - w) / 2),
      y: stage.y + Math.round((stage.h - h) / 2),
      w,
      h,
      scale,
    };
    video.style.left = `${view.x}px`;
    video.style.top = `${view.y}px`;
    video.style.width = `${w}px`;
    video.style.height = `${h}px`;
    return view;
  }

  /** 框的活动范围 = 视频画面矩形，不再扣上下栏（栏本来就在画面外）。 */
  function bounds() {
    if (view && view.w && view.h) return view;
    return { x: 0, y: 0, w: overlay.clientWidth, h: overlay.clientHeight, scale: 1 };
  }

  /** 单页是页面比例，双页是两页并排（宽 = 2 × 页宽）。 */
  function targetRatio() {
    return mode === 'double' ? aspect * 2 : aspect;
  }

  const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), Math.max(lo, hi));

  /** 框四周留一点点余量，好让角标还画得下。 */
  const EDGE_PAD = 6;

  function clampBox(next) {
    const { x: VX, y: VY, w: VW, h: VH } = bounds();
    const ratio = next.w / next.h || 1;
    const minW = Math.min(VW * 0.24, 180);
    const maxW = VW - EDGE_PAD * 2;
    const maxH = VH - EDGE_PAD * 2;
    const w = Math.min(Math.max(next.w, Math.min(minW, maxW)), Math.min(maxW, maxH * ratio));
    const h = w / ratio;
    return {
      x: clamp(next.x, VX + EDGE_PAD, VX + VW - EDGE_PAD - w),
      y: clamp(next.y, VY + EDGE_PAD, VY + VH - EDGE_PAD - h),
      w,
      h,
    };
  }

  /** 从「居中 + 高度占 X%」开始，并把上次拖过的大小捡回来。 */
  function resetBox() {
    const { x: VX, y: VY, w: VW, h: VH } = bounds();
    if (!VW || !VH) return;
    // 重拍不沿用上次的框：从"居中、占九成高"开始，重新拍整页更稳
    const saved = retake ? null : prefs.get(`guideBox.${mode}`);
    const ratio = targetRatio();
    let h = VH * (retake ? 0.9 : 0.55);
    let w = h * ratio;
    if (w > VW * 0.94) {
      w = VW * 0.94;
      h = w / ratio;
    }
    if (saved && saved.w > 0 && saved.h > 0 && saved.cx > 0) {
      w = saved.w * VW;
      h = saved.h * VH;
      const ratioNow = w / h;
      if (Math.abs(ratioNow - ratio) / ratio > 0.08) h = w / ratio; // 换了模式就按新比例修正
    }
    const hasSaved = saved && saved.cx > 0 && saved.cy > 0;
    const cx = hasSaved ? VX + saved.cx * VW : VX + VW / 2;
    const cy = hasSaved ? VY + saved.cy * VH : VY + VH / 2;
    box = clampBox({ x: cx - w / 2, y: cy - h / 2, w, h });
    drawGuide();
  }

  function saveBox() {
    const { x: VX, y: VY, w: VW, h: VH } = bounds();
    if (retake || !box || !VW || !VH) return;
    prefs.set(`guideBox.${mode}`, {
      cx: (box.x + box.w / 2 - VX) / VW,
      cy: (box.y + box.h / 2 - VY) / VH,
      w: box.w / VW,
      h: box.h / VH,
    });
  }

  function boxCorners() {
    return [
      [box.x, box.y],
      [box.x + box.w, box.y],
      [box.x + box.w, box.y + box.h],
      [box.x, box.y + box.h],
    ];
  }

  function drawGuide() {
    const ctx = overlay.getContext('2d');
    const W = overlay.clientWidth;
    const H = overlay.clientHeight;
    ctx.clearRect(0, 0, W, H);
    if (!started) return;
    if (!box) {
      if (W && H) resetBox(); // 视图刚显示时量不到尺寸，这里补一次
      return;
    }
    overlay.dataset.box = `${Math.round(box.x)},${Math.round(box.y)},${Math.round(box.w)},${Math.round(box.h)}`;

    // 框外压暗（只压画面内，四周留黑）
    const { x: VX, y: VY, w: VW, h: VH } = bounds();
    ctx.save();
    ctx.beginPath();
    ctx.rect(VX, VY, VW, VH);
    ctx.rect(box.x + box.w, box.y, -box.w, box.h);
    ctx.fillStyle = 'rgba(0,0,0,.52)';
    ctx.fill('evenodd');
    ctx.restore();

    // 虚线
    ctx.save();
    ctx.setLineDash([7, 6]);
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = 'rgba(255,255,255,.9)';
    ctx.strokeRect(box.x, box.y, box.w, box.h);
    ctx.restore();

    // 双页模式：中间画一条分页线
    if (mode === 'double') {
      ctx.save();
      ctx.setLineDash([4, 5]);
      ctx.strokeStyle = 'rgba(96,165,250,.85)';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(box.x + box.w / 2, box.y + 4);
      ctx.lineTo(box.x + box.w / 2, box.y + box.h - 4);
      ctx.stroke();
      ctx.restore();
    }

    // 四角角标（拖它改大小）
    const arm = Math.min(28, box.w * 0.12, box.h * 0.12);
    ctx.save();
    ctx.strokeStyle = '#60a5fa';
    ctx.lineWidth = 3.5;
    ctx.lineCap = 'round';
    const corners = [
      [box.x, box.y, 1, 1],
      [box.x + box.w, box.y, -1, 1],
      [box.x + box.w, box.y + box.h, -1, -1],
      [box.x, box.y + box.h, 1, -1],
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

  function pointerPos(event) {
    const rect = overlay.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }

  function hitTest(pos) {
    const pts = boxCorners();
    for (let i = 0; i < 4; i += 1) {
      if (Math.hypot(pts[i][0] - pos.x, pts[i][1] - pos.y) <= CORNER_HIT) return i;
    }
    if (pos.x > box.x && pos.x < box.x + box.w && pos.y > box.y && pos.y < box.y + box.h) return 'move';
    return -1;
  }

  /**
   * AI 框选：点一下按钮，对当前这一帧跑一次检测，把框贴到画面里的书页上。
   * 不做持续跟踪——省电，也不会在你手动调框时跟你抢。
   */
  async function frameOnce() {
    if (framing) return;
    if (!started || !video.videoWidth || !box) {
      toast(t('cap.notReady'), 2500);
      return;
    }
    framing = true;
    setAutoBusy(true);
    try {
      warmEdge();
      const small = canvasOf(720, Math.round((720 * video.videoHeight) / video.videoWidth));
      small.getContext('2d').drawImage(video, 0, 0, small.width, small.height);
      const found = await findQuad(small, { onStep: (n) => setAutoBusy(true, n) });
      if (!found) {
        toast(t('cap.noPage'), 3000);
        return;
      }
      const quad = found.quad;
      const toCss = (nx, ny) => [view.x + nx * view.w, view.y + ny * view.h];
      const pts = [0, 1, 2, 3].map((i) => toCss(quad[i * 2], quad[i * 2 + 1]));
      const xs = pts.map((p) => p[0]);
      const ys = pts.map((p) => p[1]);
      const padX = (Math.max(...xs) - Math.min(...xs)) * 0.02;
      const padY = (Math.max(...ys) - Math.min(...ys)) * 0.02;
      animateTo(
        clampBox({
          x: Math.min(...xs) - padX,
          y: Math.min(...ys) - padY,
          w: Math.max(...xs) - Math.min(...xs) + padX * 2,
          h: Math.max(...ys) - Math.min(...ys) + padY * 2,
        }),
      );
    } catch (err) {
      toast(t('cap.frameFail', { msg: err.message || err.name }), 4000);
    } finally {
      framing = false;
      setAutoBusy(false);
    }
  }

  /** 框从当前位置滑到目标位置，200ms 左右，比生硬跳过去好判断。 */
  function animateTo(target) {
    cancelAnimationFrame(animRaf);
    const from = { ...box };
    const t0 = performance.now();
    const dur = 200;
    const step = (now) => {
      const t = Math.min(1, (now - t0) / dur);
      const e = 1 - (1 - t) ** 3;
      box = {
        x: from.x + (target.x - from.x) * e,
        y: from.y + (target.y - from.y) * e,
        w: from.w + (target.w - from.w) * e,
        h: from.h + (target.h - from.h) * e,
      };
      drawGuide();
      if (t < 1) animRaf = requestAnimationFrame(step);
      else {
        box = target;
        drawGuide();
        saveBox();
      }
    };
    animRaf = requestAnimationFrame(step);
  }

  function setAutoBusy(busy, step = 0) {
    const btn = $('btn-auto-frame');
    if (!btn) return;
    btn.classList.toggle('busy', busy);
    btn.setAttribute('aria-busy', String(busy));
    btn.textContent = busy ? t('cap.recognizing', { n: step || 1 }) : t('cap.auto');
  }

  // -------- 预览坐标（CSS 像素）→ 照片像素坐标的比例映射

  function coverMap() {
    const vw = video.videoWidth || 1;
    const vh = video.videoHeight || 1;
    const v = view || { x: 0, y: 0, w: video.clientWidth || vw, h: video.clientHeight || vh };
    return { scale: v.w / vw, ox: v.x, oy: v.y, vw, vh };
  }

  // -------- 快门

  async function shoot() {
    if (!started || !video.videoWidth || !box) {
      toast(t('cap.notReady'));
      return;
    }
    const map = coverMap();
    // 框（CSS 像素）→ 视频像素
    const sx = Math.max(0, (box.x - map.ox) / map.scale);
    const sy = Math.max(0, (box.y - map.oy) / map.scale);
    const sw = Math.min(map.vw - sx, box.w / map.scale);
    const sh = Math.min(map.vh - sy, box.h / map.scale);
    if (sw < 40 || sh < 40) {
      toast(t('cap.tooSmall'));
      return;
    }

    const k = Math.min(1, MAX_EDGE / Math.max(sw, sh));
    const crop = canvasOf(sw * k, sh * k);
    crop.getContext('2d').drawImage(video, sx, sy, sw, sh, 0, 0, crop.width, crop.height);

    if (retake) {
      await replacePage(await toBlob(crop, 0.9));
      return;
    }

    if (mode === 'double') {
      const half = Math.round(crop.width / 2);
      const left = canvasOf(half, crop.height);
      left.getContext('2d').drawImage(crop, 0, 0, half, crop.height, 0, 0, half, crop.height);
      const right = canvasOf(crop.width - half, crop.height);
      right.getContext('2d').drawImage(crop, half, 0, crop.width - half, crop.height, 0, 0, crop.width - half, crop.height);
      enqueue(await toBlob(left, 0.9));
      enqueue(await toBlob(right, 0.9));
    } else {
      enqueue(await toBlob(crop, 0.9));
    }
  }

  // -------- 重拍：一张替换掉原来那页

  async function replacePage(blob) {
    if (replacing) return;
    replacing = true;
    setShutterBusy(true);
    try {
      // raw=1 换掉原图（服务端会顺手删掉这页的旧文字层），四角归满幅、状态回待处理
      await api.putPage(bookId, retake.pageId, blob, { raw: true, status: 'new' });
      await api.patchPage(bookId, retake.pageId, {
        corners: fullCorners,
        rotation: 0,
        status: 'new',
      });
      prefs.del(`autoEdge.${retake.pageId}`); // 新图值得重新自动找一次边
      toast(t('cap.replaced'));
      location.hash = `#/edit/${bookId}/${retake.pageId}`;
    } catch (err) {
      toast(err.message || t('cap.replaceFail'), 3500);
      replacing = false;
      setShutterBusy(false);
    }
  }

  function setShutterBusy(busy) {
    const btn = $('btn-shutter');
    if (!btn) return;
    btn.disabled = busy;
    btn.title = busy ? t('cap.replacing') : '';
  }

  // -------- 上传队列

  function enqueue(blob, corners = fullCorners) {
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
          toast(err.message || t('cap.uploadFail'), 3500);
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
    $('cap-count').textContent = retake ? t('cap.retakeCount', { n: retake.index + 1 }) : t('cap.count', { n: pages.length });
  }

  function renderStrip() {
    const frag = document.createDocumentFragment();
    const tail = pages.slice(-8);
    for (const page of tail) {
      const el = document.createElement('div');
      el.className = 'thumb';
      const img = document.createElement('img');
      img.src = page.rawUrl;
      img.alt = t('common.page', { n: page.index + 1 });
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
      badge.textContent = item.state === 'failed' ? t('cap.failed') : t('cap.uploading');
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
        enqueue(blob);
      } catch (err) {
        toast(t('cap.readFail', { name: file.name }));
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
    if (started) layoutVideo();
    if (box) {
      // 窗口变了就按同比例缩放到新画面里
      box = clampBox(box);
    }
    drawGuide();
  };

  // 拖框：角上拖 = 改大小（保持比例），框内拖 = 挪位置
  const onPointDown = (event) => {
    if (!box || !started) return;
    const pos = pointerPos(event);
    const hit = hitTest(pos);
    if (hit === -1) return;
    event.preventDefault();
    overlay.setPointerCapture?.(event.pointerId);
    drag = { hit, startPos: pos, startBox: { ...box } };
    cancelAnimationFrame(animRaf); // 手动调框优先，停掉正在滑动的动画
  };

  const onPointMove = (event) => {
    if (!drag || !box) return;
    event.preventDefault();
    const pos = pointerPos(event);
    const dx = pos.x - drag.startPos.x;
    const dy = pos.y - drag.startPos.y;

    if (drag.hit === 'move') {
      box = clampBox({
        x: drag.startBox.x + dx,
        y: drag.startBox.y + dy,
        w: drag.startBox.w,
        h: drag.startBox.h,
      });
      drawGuide();
      return;
    }

    const ratio = drag.startBox.w / drag.startBox.h;
    const anchors = [
      [drag.startBox.x + drag.startBox.w, drag.startBox.y + drag.startBox.h],
      [drag.startBox.x, drag.startBox.y + drag.startBox.h],
      [drag.startBox.x, drag.startBox.y],
      [drag.startBox.x + drag.startBox.w, drag.startBox.y],
    ];
    const [ax, ay] = anchors[drag.hit];
    let w = Math.abs(pos.x - ax);
    let h = Math.abs(pos.y - ay);
    if (w / h > ratio) h = w / ratio;
    else w = h * ratio;
    const x = pos.x < ax ? ax - w : ax;
    const y = pos.y < ay ? ay - h : ay;
    box = clampBox({ x, y, w, h });
    drawGuide();
  };

  const onPointUp = (event) => {
    if (!drag) return;
    drag = null;
    overlay.releasePointerCapture?.(event.pointerId);
    saveBox();
  };

  on(overlay, 'pointerdown', onPointDown);
  on(overlay, 'pointermove', onPointMove);
  on(overlay, 'pointerup', onPointUp);
  on(overlay, 'pointercancel', onPointUp);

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
    if (retake) {
      location.hash = `#/edit/${bookId}/${retake.pageId}`;
      return;
    }
    const left = queue.filter((entry) => entry.state !== 'uploading').length;
    if (left && !window.confirm(t('cap.leavePending', { n: left }))) return;
    location.hash = `#/book/${bookId}`;
  });
  on($('btn-cap-back'), 'click', () => {
    if (retake) {
      location.hash = `#/edit/${bookId}/${retake.pageId}`;
      return;
    }
    if (queue.length && !window.confirm(t('cap.leaveBack'))) return;
    location.hash = `#/book/${bookId}`;
  });

  document.querySelectorAll('#mode-chips .chip').forEach((chip) => {
    on(chip, 'click', () => {
      mode = chip.dataset.mode === 'double' ? 'double' : 'single';
      prefs.set('captureMode', mode);
      paintChips();
      resetBox();
    });
  });

  document.querySelectorAll('#aspect-chips .chip').forEach((chip) => {
    on(chip, 'click', () => {
      aspect = Number(chip.dataset.aspect) || 0.75;
      prefs.set('guideAspect', aspect);
      paintChips();
      resetBox();
    });
  });

  on($('btn-auto-frame'), 'click', frameOnce);

  on(window, 'resize', onResize);
  on(window, 'orientationchange', onResize);
  on(video, 'loadedmetadata', onResize); // 有些设备 play() 之后才拿到真实尺寸
  on(video, 'resize', onResize);
  on(document, 'visibilitychange', onVisibility);
  on(window, 'beforeunload', guardUnload);

  function paintChips() {
    document.querySelectorAll('#mode-chips .chip').forEach((chip) => {
      chip.setAttribute('aria-pressed', String(chip.dataset.mode === mode));
    });
    document.querySelectorAll('#aspect-chips .chip').forEach((chip) => {
      chip.setAttribute('aria-pressed', String(Math.abs(Number(chip.dataset.aspect) - aspect) < 0.0005));
    });
  }

  await openCamera();
  warmEdge(); // 后台把模型准备好，点「AI 框选」时就不用等首次加载
  requestWakeLock();

  return () => {
    unbinds.forEach((fn) => fn());
    cancelAnimationFrame(animRaf);
    stopCamera();
    releaseWakeLock();
    queue.forEach((item) => URL.revokeObjectURL(item.url));
    queue = [];
  };
}