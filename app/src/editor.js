/**
 * 处理页：拖四角、选滤镜、切成两页、确认下一张。
 * 全部本地计算，不联网。
 */

import { api } from './api.js';
import {
  bitmapFromUrl,
  fitCanvas,
  detect,
  rectifyTo,
  applyLook,
  toBlob,
  canvasOf,
  fullCorners,
  rotateCorners,
  rotateCanvas,
} from './imageops.js';
import { warmEdge, findQuad } from './edge.js';
import { $, toast, busy, idle, prefs } from './ui.js';
import { t } from './i18n.js';

const WORK_EDGE = 2400;
const PREVIEW_EDGE = 820;
const LIGHT_EDGE = 1900;
const SAVE_DELAY = 600;

function crop(source, sx, sy, sw, sh) {
  const out = canvasOf(sw, sh);
  out.getContext('2d').drawImage(source, sx, sy, sw, sh, 0, 0, sw, sh);
  return out;
}

export async function initEditor(bookId, pageId) {
  const { book } = await api.book(bookId);
  const pages = book.pages;
  const index = pages.findIndex((p) => p.id === pageId);
  if (index < 0) {
    location.hash = `#/book/${bookId}`;
    return () => {};
  }
  const page = pages[index];

  const canvas = $('ed-base');
  const overlay = $('ed-overlay');
  const polygon = $('ed-poly');
  const mask = $('ed-mask');
  const handles = $('ed-handles');
  const preview = $('ed-preview');
  const lightbox = $('ed-lightbox');
  const lightCanvas = $('ed-lightbox-canvas');
  const edgeHint = $('ed-edge-hint');
  const EDGE_STEPS = ['edge.step1', 'edge.step2', 'edge.step3'];
  const stepName = (n) => t(EDGE_STEPS[n - 1]);

  /** 按钮下方那行提示：找边进度、用第几次、成没成。 */
  function setEdgeHint(text, kind = '') {
    if (!edgeHint) return;
    edgeHint.hidden = !text;
    edgeHint.textContent = text || '';
    edgeHint.dataset.kind = kind;
  }

  let base = null;
  let corners = Array.isArray(page.corners) && page.corners.length === 8 ? page.corners.slice() : null;
  let filter = page.filter || book.filter || 'enhance';
  let brightness = Number.isFinite(page.brightness) ? page.brightness : 0;
  // 旋转按 90° 的圈数记（0..3），存盘时换成角度
  let rotation = [0, 90, 180, 270].includes(Number(page.rotation)) ? Number(page.rotation) / 90 : 0;
  let previewTimer = null;
  let previewToken = 0;
  let saveTimer = null;
  let dirty = false;
  let working = false;
  let drag = null;
  let lightToken = 0;
  let userTouched = false; // 用户已经动过这一页，自动找边就别插手
  let autoRan = false;

  $('ed-title').textContent = book.name;
  $('ed-sub').textContent = page.status === 'done' ? t('ed.subDone', { i: index + 1, n: pages.length }) : t('ed.sub', { i: index + 1, n: pages.length });
  $('ed-bright').value = String(brightness);
  $('ed-bright-val').textContent = String(brightness);
  paintChips();

  // -------- 载入原图

  const bitmap = await bitmapFromUrl(page.rawUrl);
  base = fitCanvas(bitmap, bitmap.width, bitmap.height, WORK_EDGE);
  bitmap.close?.();
  if (rotation) base = rotateCanvas(base, rotation); // 上次转过的角度接着用
  paintBase();

  if (!corners) {
    corners = (await detect(base)) || fullCorners.slice();
    markDirty(); // 老页面没有四角，这里认一次就直接存下来
  }
  syncOverlay();
  schedulePreview();
  warmEdge();
  maybeAutoFrame();

  /** 四角还是满幅（等于没人调过）。 */
  function isFullFrame(list) {
    return (
      Array.isArray(list) &&
      list.length === 8 &&
      list.every((value, i) => Math.abs(value - fullCorners[i]) < 0.002)
    );
  }

  /** 四边形面积占整幅的比例（鞋带公式）。 */
  function quadArea(q) {
    let sum = 0;
    for (let i = 0; i < 4; i += 1) {
      const x1 = q[i * 2];
      const y1 = q[i * 2 + 1];
      const x2 = q[((i + 1) % 4) * 2];
      const y2 = q[((i + 1) % 4) * 2 + 1];
      sum += x1 * y2 - x2 * y1;
    }
    return Math.abs(sum) / 2;
  }

  /**
   * 找出来的四边形得像"页面"。
   * strict 给自动找边用：太小（多半认到字块）或贴着整幅（本来就裁好了）都不动，
   * 宁可不动，也别把一张好页改坏；手动点按钮时放宽，只要不跑到画面外就认。
   */
  function checkQuad(q, strict) {
    if (q.some((value) => value < -0.02 || value > 1.02)) return { ok: false, reason: t('edge.reason.out') };
    const area = quadArea(q);
    if (strict && area > 0.985) return { ok: false, reason: t('edge.reason.full') };
    if (strict && area < 0.45) return { ok: false, reason: t('edge.reason.small') };
    if (area < 0.05) return { ok: false, reason: t('edge.reason.tiny') };
    return { ok: true };
  }

  /**
   * 首次打开一页、且这页没被调过：自动跑一次 AI 找边。
   * 只跑一次，用户一动手就让路；结果照常自动存盘，「重置」能退回满幅。
   */
  async function maybeAutoFrame() {
    if (autoRan) return;
    if (page.status === 'done') return;
    if (!isFullFrame(corners)) return;
    // 同一页在这台机器上只自动跑一次：重置过也别再自作主张
    const stamp = `autoEdge.${page.id}`;
    if (prefs.get(stamp)) return;
    autoRan = true;
    // 让首屏预览先出来，别和它抢主线程
    await new Promise((resolve) => setTimeout(resolve, 300));
    if (userTouched || working) return;
    setEdgeHint(t('edge.autoRunning'), 'busy');
    try {
      const found = await findQuad(base, { onStep: (n) => setEdgeHint(t('edge.autoStep', { n, name: stepName(n) }), 'busy') });
      if (!found || userTouched || working || drag) {
        setEdgeHint(t('edge.autoNone'), '');
        return;
      }
      const check = checkQuad(found.quad, true);
      if (!check.ok) {
        setEdgeHint(check.reason, '');
        return;
      }
      corners = found.quad.map((value) => Math.min(1, Math.max(0, value)));
      paintOverlay();
      schedulePreview();
      markDirty();
      setEdgeHint(t('edge.autoOk', { n: found.attempt, name: stepName(found.attempt) }), 'ok');
    } catch {
      setEdgeHint('');
      // 模型没起来或者这一帧太糊，就当没发生过
    } finally {
      prefs.set(stamp, Date.now());
    }
  }

  function paintBase() {
    canvas.width = base.width;
    canvas.height = base.height;
    canvas.getContext('2d').drawImage(base, 0, 0);
  }

  // -------- 叠加层

  function syncOverlay() {
    const stage = $('ed-stage').getBoundingClientRect();
    const rect = canvas.getBoundingClientRect();
    overlay.style.left = `${rect.left - stage.left}px`;
    overlay.style.top = `${rect.top - stage.top}px`;
    overlay.style.width = `${rect.width}px`;
    overlay.style.height = `${rect.height}px`;
    overlay.setAttribute('viewBox', `0 0 ${rect.width} ${rect.height}`);
    paintOverlay();
  }

  function paintOverlay() {
    const rect = canvas.getBoundingClientRect();
    const w = rect.width;
    const h = rect.height;
    const pts = corners.map((value, i) => value * (i % 2 === 0 ? w : h));
    polygon.setAttribute('points', `${pts[0]},${pts[1]} ${pts[2]},${pts[3]} ${pts[4]},${pts[5]} ${pts[6]},${pts[7]}`);

    // 框外压暗：整幅矩形挖掉四边形（evenodd）
    mask.setAttribute(
      'd',
      `M0 0H${w}V${h}H0Z M${pts[0]} ${pts[1]}L${pts[2]} ${pts[3]}L${pts[4]} ${pts[5]}L${pts[6]} ${pts[7]}Z`,
    );

    if (!handles.childElementCount) {
      for (let i = 0; i < 4; i += 1) {
        const group = document.createElementNS('http://www.w3.org/2000/svg', 'g');
        group.dataset.index = String(i);
        const hit = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
        hit.setAttribute('r', '22');
        hit.setAttribute('class', 'hit');
        const dot = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
        dot.setAttribute('r', '8');
        dot.setAttribute('class', 'dot');
        group.append(hit, dot);
        handles.appendChild(group);
      }
    }
    Array.from(handles.children).forEach((group, i) => {
      const x = corners[i * 2] * w;
      const y = corners[i * 2 + 1] * h;
      Array.from(group.children).forEach((circle) => {
        circle.setAttribute('cx', String(x));
        circle.setAttribute('cy', String(y));
      });
    });
  }

  function onHandleDown(event) {
    const group = event.target.closest('#ed-handles g[data-index]');
    if (!group) return;
    event.preventDefault();
    userTouched = true;
    drag = { i: Number(group.dataset.index) };
    group.setPointerCapture?.(event.pointerId);
  }

  function onHandleMove(event) {
    if (!drag) return;
    const rect = canvas.getBoundingClientRect();
    const x = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
    const y = Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height));
    corners[drag.i * 2] = x;
    corners[drag.i * 2 + 1] = y;
    paintOverlay();
    schedulePreview();
  }

  function onHandleUp() {
    if (!drag) return;
    drag = null;
    markDirty();
  }

  // -------- 预览

  function schedulePreview() {
    clearTimeout(previewTimer);
    previewTimer = setTimeout(renderPreview, 200);
  }

  async function renderPreview() {
    const token = ++previewToken;
    try {
      const rectified = await rectifyTo(base, corners, PREVIEW_EDGE);
      if (token !== previewToken) return;
      const looked = await applyLook(rectified, filter, brightness);
      if (token !== previewToken) return;
      preview.width = looked.width;
      preview.height = looked.height;
      preview.getContext('2d').drawImage(looked, 0, 0);

      // 估算最终成图尺寸：先按四个角算自然尺寸，再套 2400 的上限
      const px = (k) => corners[k * 2] * base.width;
      const py = (k) => corners[k * 2 + 1] * base.height;
      const seg = (a, b) => Math.hypot(px(b) - px(a), py(b) - py(a));
      const naturalW = Math.max(seg(0, 1), seg(3, 2));
      const naturalH = Math.max(seg(0, 3), seg(1, 2));
      const k = Math.min(1, WORK_EDGE / Math.max(naturalW, naturalH, 1));
      $('ed-size').textContent = t('ed.size', {
        w: looked.width,
        h: looked.height,
        W: Math.round(naturalW * k),
        H: Math.round(naturalH * k),
      });
    } catch (err) {
      $('ed-size').textContent = t('ed.sizeFail');
    }
  }

  // -------- 记住这次调整（下次点进来还是这个样子）

  function markDirty() {
    dirty = true;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveEdits, SAVE_DELAY);
  }

  async function saveEdits() {
    if (!dirty) return;
    dirty = false;
    try {
      const patch = { corners, filter, brightness, rotation: rotation * 90 };
      if (page.status === 'done') patch.status = 'new'; // 改过就得重新确认
      const { page: fresh } = await api.patchPage(bookId, pageId, patch);
      page.corners = fresh.corners;
      page.filter = fresh.filter;
      page.brightness = fresh.brightness;
      page.rotation = fresh.rotation || 0;
      if (fresh.status !== page.status) {
        page.status = fresh.status;
        $('ed-sub').textContent = t('ed.subConfirm', { i: index + 1, n: pages.length });
      }
      flashSaved();
    } catch (err) {
      dirty = true;
      toast(err.message || t('ed.saveFail'), 3000);
    }
  }

  function flashSaved() {
    const el = $('ed-saved');
    if (!el) return;
    el.hidden = false;
    clearTimeout(flashSaved.timer);
    flashSaved.timer = setTimeout(() => {
      el.hidden = true;
    }, 1600);
  }

  // -------- 预览图放大（点一下铺满屏幕，再点关掉）

  async function openLightbox() {
    if (!lightbox.hidden) {
      closeLightbox();
      return;
    }
    const token = ++lightToken;
    try {
      const rectified = await rectifyTo(base, corners, LIGHT_EDGE);
      if (token !== lightToken) return;
      const looked = await applyLook(rectified, filter, brightness);
      if (token !== lightToken) return;
      lightCanvas.width = looked.width;
      lightCanvas.height = looked.height;
      lightCanvas.getContext('2d').drawImage(looked, 0, 0);
      lightbox.hidden = false;
    } catch (err) {
      toast(err.message || t('ed.zoomFail'), 3000);
    }
  }

  function closeLightbox() {
    lightToken += 1;
    lightbox.hidden = true;
  }

  // -------- 动作

  function paintChips() {
    document.querySelectorAll('#ed-filter .chip').forEach((chip) => {
      chip.setAttribute('aria-pressed', String(chip.dataset.filter === filter));
    });
  }

  function goNext() {
    for (let step = 1; step <= pages.length; step += 1) {
      const candidate = pages[(index + step) % pages.length];
      if (candidate.status !== 'done') {
        location.hash = `#/edit/${bookId}/${candidate.id}`;
        return;
      }
    }
    toast(t('ed.allDone'));
    location.hash = `#/book/${bookId}`;
  }

  function goSkip() {
    const next = pages[index + 1];
    if (next) {
      location.hash = `#/edit/${bookId}/${next.id}`;
    } else {
      location.hash = `#/book/${bookId}`;
    }
  }

  async function confirmPage() {
    if (working) return;
    working = true;
    busy(t('ed.busyPage'));
    try {
      const rectified = await rectifyTo(base, corners, WORK_EDGE);
      const looked = await applyLook(rectified, filter, brightness);
      const blob = await toBlob(looked, 0.92);
      await api.putPage(bookId, pageId, blob, { status: 'done' });
      await api.patchPage(bookId, pageId, { corners, filter, brightness, rotation: rotation * 90, status: 'done' });
      page.status = 'done';
      page.corners = corners.slice();
      page.filter = filter;
      page.brightness = brightness;
      page.rotation = rotation * 90;
      dirty = false;
      clearTimeout(saveTimer);
      toast(t('ed.pageSaved', { n: index + 1, w: looked.width, h: looked.height }));
      goNext();
    } catch (err) {
      toast(err.message || t('ed.pageSaveFail'), 3500);
    } finally {
      working = false;
      idle();
    }
  }

  async function autoDetect() {
    if (working) return;
    userTouched = true;
    working = true;
    const btn = $('btn-ed-auto');
    btn?.setAttribute('disabled', '');
    setEdgeHint(t('edge.runStep', { n: 1, name: stepName(1) }), 'busy');
    try {
      const found = await findQuad(base, {
        onStep: (n) => setEdgeHint(t('edge.runStep', { n, name: stepName(n) }), 'busy'),
      });
      if (!found) {
        setEdgeHint(t('edge.none'), 'warn');
        toast(t('edge.noneToast'), 3000);
        return;
      }
      const check = checkQuad(found.quad, false);
      if (!check.ok) {
        setEdgeHint(check.reason, 'warn');
        return;
      }
      corners = found.quad;
      paintOverlay();
      schedulePreview();
      markDirty();
      setEdgeHint(t('edge.ok', { n: found.attempt, name: stepName(found.attempt) }), 'ok');
    } catch (err) {
      setEdgeHint(t('edge.fail'), 'warn');
      toast(err.message || t('edge.fail'), 3000);
    } finally {
      working = false;
      btn?.removeAttribute('disabled');
      idle();
    }
  }

  async function splitPage() {
    if (working) return;
    if (!window.confirm(t('ed.splitAsk'))) return;
    working = true;
    busy(t('ed.splitting'));
    try {
      const rectified = await rectifyTo(base, corners, WORK_EDGE);
      const looked = await applyLook(rectified, filter, brightness);
      const half = Math.floor(looked.width / 2);
      const left = crop(looked, 0, 0, half, looked.height);
      const right = crop(looked, half, 0, looked.width - half, looked.height);
      const leftBlob = await toBlob(left, 0.92);
      const rightBlob = await toBlob(right, 0.92);

      // 左页：成图和原图都换成左半，四角归满幅、旋转归零，重新打开才对得上
      await api.putPage(bookId, pageId, leftBlob, { status: 'done', raw: true });
      await api.patchPage(bookId, pageId, {
        corners: fullCorners.slice(),
        rotation: 0,
        status: 'done',
      });
      const { page: created } = await api.addPage(bookId, rightBlob, {
        after: pageId,
        status: 'done',
        corners: fullCorners.slice(),
      });
      await api.putPage(bookId, created.id, rightBlob, { status: 'done' });
      toast(t('ed.splitDone'));

      const fresh = await api.book(bookId);
      const next = fresh.book.pages.find((p) => p.status !== 'done');
      location.hash = next ? `#/edit/${bookId}/${next.id}` : `#/book/${bookId}`;
    } catch (err) {
      toast(err.message || t('ed.splitFail'), 3500);
    } finally {
      working = false;
      idle();
    }
  }

  function rotate() {
    userTouched = true;
    base = rotateCanvas(base, 1);
    corners = rotateCorners(corners, 1);
    rotation = (rotation + 1) % 4;
    paintBase();
    syncOverlay();
    schedulePreview();
    markDirty();
  }

  function resetCorners() {
    userTouched = true;
    corners = fullCorners.slice();
    paintOverlay();
    schedulePreview();
    markDirty();
  }

  // -------- 事件

  const onKey = (event) => {
    if (!lightbox.hidden) {
      if (event.key === 'Escape' || event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        closeLightbox();
      }
      return; // 大图开着时别让左右键翻页
    }
    if (event.target.matches('input, select, textarea')) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      confirmPage();
    } else if (event.key === 'ArrowRight') {
      goSkip();
    } else if (event.key === 'Escape') {
      location.hash = `#/book/${bookId}`;
    } else if (event.key === 'ArrowLeft') {
      const prev = pages[index - 1];
      if (prev) location.hash = `#/edit/${bookId}/${prev.id}`;
    }
  };

  const onResize = () => syncOverlay();

  overlay.addEventListener('pointerdown', onHandleDown);
  overlay.addEventListener('pointermove', onHandleMove);
  overlay.addEventListener('pointerup', onHandleUp);
  overlay.addEventListener('pointercancel', onHandleUp);
  window.addEventListener('keydown', onKey);
  window.addEventListener('resize', onResize);

  // 处理页会被反复进入，按钮是同一批 DOM，所以每个监听都要能被拆掉
  const binds = [];
  const on = (target, type, handler) => {
    target.addEventListener(type, handler);
    binds.push(() => target.removeEventListener(type, handler));
  };

  on($('btn-ed-confirm'), 'click', confirmPage);
  on($('btn-ed-skip'), 'click', goSkip);
  on($('btn-ed-auto'), 'click', autoDetect);
  on($('btn-ed-retake'), 'click', () => {
    location.hash = `#/retake/${bookId}/${pageId}`;
  });
  on($('btn-ed-rotate'), 'click', rotate);
  on($('btn-ed-reset'), 'click', resetCorners);
  on($('btn-ed-split'), 'click', splitPage);
  on($('ed-preview-box'), 'click', openLightbox);
  on(lightbox, 'click', closeLightbox);
  on($('btn-ed-back'), 'click', () => {
    location.hash = `#/book/${bookId}`;
  });
  on($('ed-bright'), 'input', (event) => {
    userTouched = true;
    brightness = Number(event.target.value);
    $('ed-bright-val').textContent = String(brightness);
    schedulePreview();
    markDirty();
  });
  document.querySelectorAll('#ed-filter .chip').forEach((chip) => {
    on(chip, 'click', () => {
      userTouched = true;
      filter = chip.dataset.filter;
      paintChips();
      schedulePreview();
      markDirty();
    });
  });

  return () => {
    clearTimeout(previewTimer);
    clearTimeout(saveTimer);
    previewToken += 1;
    closeLightbox();
    if (dirty) saveEdits(); // 离开前把没落盘的调整补上
    binds.forEach((fn) => fn());
    window.removeEventListener('keydown', onKey);
    window.removeEventListener('resize', onResize);
    overlay.removeEventListener('pointerdown', onHandleDown);
    overlay.removeEventListener('pointermove', onHandleMove);
    overlay.removeEventListener('pointerup', onHandleUp);
    overlay.removeEventListener('pointercancel', onHandleUp);
  };
}