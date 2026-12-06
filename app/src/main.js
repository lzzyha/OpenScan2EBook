/**
 * 入口：登录、路由、书本列表、书本详情、导出。
 * 拍照页与处理页各自在 capture.js / editor.js 里，这里只负责挂载和卸载。
 */

import { api, ApiError, pageImage } from './api.js';
import { initCapture } from './capture.js';
import { initEditor } from './editor.js';
import { exportPdf, download, pdfFilename } from './pdfexport.js';
import { runBookOcr } from './ocrjob.js';
import { $, toast, busy, idle, busyText, prefs, isDesktop, formatDate, defaultBookName } from './ui.js';
import { t, initI18n, getLang, setLang } from './i18n.js';

const VIEWS = ['login', 'library', 'book', 'capture', 'editor'];

let cleanup = null;
let sessionOk = null;
let current = { book: null };

function show(name) {
  for (const view of VIEWS) {
    const el = $(`view-${view}`);
    if (el) el.classList.toggle('active', view === name);
  }
}

async function teardown() {
  if (cleanup) {
    try {
      cleanup();
    } catch {}
    cleanup = null;
  }
}

function setNet(ok) {
  $('net-dot').classList.toggle('off', !ok);
  $('net-text').textContent = ok ? t('net.on') : t('net.off');
}

async function ensureAuth() {
  if (sessionOk) return true;
  const info = await api.session();
  sessionOk = Boolean(info && info.authed);
  return sessionOk;
}

// ---------------------------------------------------------------- 路由

async function router() {
  const raw = location.hash.replace(/^#/, '') || '/library';
  const parts = raw.split('/').filter(Boolean);

  await teardown();

  try {
    if (parts[0] === 'login' || !(await ensureAuth())) {
      show('login');
      $('login-pass').focus();
      return;
    }

    const [head, a, b] = parts;
    if (head === 'back' || head === undefined) return renderLibrary();
    if (head === 'book' && a) return renderBook(a);
    if (head === 'capture' && a) return renderCapture(a);
    if (head === 'retake' && a && b) return renderCapture(a, b);
    if (head === 'edit' && a && b) return renderEditor(a, b);
    return renderLibrary();
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) {
      sessionOk = false;
      show('login');
      return;
    }
    console.error(err);
    toast(err.message || t('common.err'), 4000);
    show('library');
  }
}

// ---------------------------------------------------------------- 书本列表

function bookCard(book) {
  const card = document.createElement('div');
  card.className = 'book-card';
  card.tabIndex = 0;
  card.setAttribute('role', 'button');

  const cover = document.createElement('div');
  cover.className = 'book-cover';
  if (book.cover) cover.style.backgroundImage = `url("${book.cover}")`;
  else cover.textContent = t('lib.emptyBook');

  const meta = document.createElement('div');
  meta.className = 'book-meta';

  const title = document.createElement('strong');
  title.textContent = book.name;

  const info = document.createElement('span');
  info.textContent = t('lib.meta', { pages: book.pageCount, done: book.doneCount });

  const when = document.createElement('span');
  when.textContent = formatDate(book.created);

  const rename = document.createElement('button');
  rename.className = 'rename';
  rename.type = 'button';
  rename.textContent = t('lib.rename');
  rename.addEventListener('click', async (event) => {
    event.stopPropagation();
    const name = window.prompt(t('lib.renamePrompt'), book.name);
    if (!name || name.trim() === book.name) return;
    await api.patchBook(book.id, { name: name.trim() });
    renderLibrary();
  });

  meta.append(title, info, when, rename);
  card.append(cover, meta);

  const open = () => {
    location.hash = `#/book/${book.id}`;
  };
  card.addEventListener('click', open);
  card.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ' ') open();
  });

  return card;
}

async function renderLibrary() {
  show('library');
  const { books } = await api.books();
  setNet(true);
  const grid = $('book-grid');
  grid.replaceChildren(...books.map(bookCard));
  $('lib-empty').hidden = books.length > 0;
  $('book-count').textContent = books.length ? `（${books.length}）` : '';
}

// ---------------------------------------------------------------- 书本详情

async function renderBook(id) {
  show('book');
  const { book } = await api.book(id);
  current.book = book;

  $('book-name').textContent = book.name;
  $('book-h1').textContent = t('lib.total', { n: book.pageCount });
  $('book-progress').textContent = t('lib.progress', { done: book.doneCount, total: book.pageCount });
  $('btn-export').hidden = !isDesktop();
  $('btn-export').disabled = book.pageCount === 0;
  syncOcrBar(book);
  hideSearch();

  const grid = $('page-grid');
  grid.replaceChildren();
  $('book-empty').hidden = book.pageCount > 0;

  let dragId = null;

  for (const page of book.pages) {
    const card = document.createElement('div');
    card.className = `page-card ${page.status}`;
    card.draggable = true;
    card.dataset.pid = page.id;

    const img = document.createElement('img');
    img.src = pageImage(page);
    img.alt = t('common.page', { n: page.index + 1 });
    img.loading = 'lazy';

    const num = document.createElement('span');
    num.className = 'num';
    num.textContent = String(page.index + 1);

    const state = document.createElement('span');
    state.className = 'state';
    state.title = page.status === 'done' ? t('book.state.done') : t('book.state.todo');

    const del = document.createElement('button');
    del.className = 'del';
    del.textContent = '×';
    del.title = t('book.delPage');
    del.addEventListener('click', async (event) => {
      event.stopPropagation();
      if (!window.confirm(t('book.delPageAsk', { n: page.index + 1 }))) return;
      await api.deletePage(id, page.id);
      renderBook(id);
    });

    card.append(img, num, state, del);
    if (page.ocr) {
      const tag = document.createElement('span');
      tag.className = 'ocr-tag';
      tag.textContent = t('book.ocrTag');
      tag.title = t('book.ocrTagTip', { n: page.ocrChars });
      card.appendChild(tag);
    }
    card.addEventListener('click', () => {
      location.hash = `#/edit/${id}/${page.id}`;
    });

    card.addEventListener('dragstart', (event) => {
      dragId = page.id;
      card.classList.add('dragging');
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', page.id);
    });
    card.addEventListener('dragend', () => {
      dragId = null;
      card.classList.remove('dragging');
      document.querySelectorAll('.drop-target').forEach((el) => el.classList.remove('drop-target'));
    });
    card.addEventListener('dragover', (event) => {
      if (!dragId || dragId === page.id) return;
      event.preventDefault();
      card.classList.add('drop-target');
    });
    card.addEventListener('dragleave', () => card.classList.remove('drop-target'));
    card.addEventListener('drop', async (event) => {
      event.preventDefault();
      card.classList.remove('drop-target');
      if (!dragId || dragId === page.id) return;
      const ids = book.pages.map((p) => p.id).filter((pid) => pid !== dragId);
      const at = ids.indexOf(page.id);
      ids.splice(at, 0, dragId);
      await api.reorder(id, ids);
      renderBook(id);
    });

    grid.appendChild(card);
  }
}

// ---------------------------------------------------------------- 文字层：识别与检索

let ocrRunning = false;
let ocrStop = false;

function syncOcrBar(book) {
  const btn = $('btn-ocr-all');
  const total = book.pageCount || 0;
  const done = book.ocrCount || 0;
  if (ocrRunning) {
    btn.disabled = false;
    btn.textContent = t('book.stop');
    return;
  }
  btn.textContent = total && done >= total ? t('book.ocrAllDone') : done ? t('book.ocrResume', { done, total }) : t('book.ocrAll');
  btn.disabled = total === 0 || (total > 0 && done >= total);
  $('ocr-status').textContent = total ? t('book.ocrStatus', { done, total }) : '';
}

async function startOcr() {
  const book = current.book;
  if (!book || ocrRunning) return;
  const btn = $('btn-ocr-all');
  ocrRunning = true;
  ocrStop = false;
  btn.textContent = t('book.stop');
  btn.disabled = false;
  $('ocr-status').textContent = t('book.ocrLoading');
  let spent = 0;
  try {
    const res = await runBookOcr({
      bookId: book.id,
      pages: book.pages,
      bookFilter: book.filter,
      onProgress: ({ done, total, page, error, ms }) => {
        spent += ms || 0;
        const scale = done ? t('book.ocrAvg', { s: (spent / done / 1000).toFixed(1) }) : '';
        $('ocr-status').textContent = error
          ? t('book.ocrSkip', { n: page.index + 1, done, total, avg: scale })
          : t('book.ocrRunning', { done, total, n: page.index + 1, s: ((ms || 0) / 1000).toFixed(1), avg: scale });
      },
      isCancelled: () => ocrStop,
    });
    if (ocrStop) toast(t('book.ocrStopped', { n: res.done }));
    else if (res.failed) toast(t('book.ocrFinished', { n: res.done, s: (spent / Math.max(1, res.done + res.failed) / 1000).toFixed(1), failed: res.failed }), 4200);
    else if (res.done) toast(t('book.ocrFinishedOk', { n: res.done, s: (spent / res.done / 1000).toFixed(1) }), 3600);
    else toast(t('book.ocrAllDoneToast'));
  } catch (err) {
    toast(err.message || t('book.ocrFail'), 4000);
  } finally {
    ocrRunning = false;
    renderBook(book.id);
  }
}

function hideSearch() {
  const panel = $('search-panel');
  panel.hidden = true;
  panel.replaceChildren();
}

async function doSearch(event) {
  event?.preventDefault?.();
  const book = current.book;
  const q = $('bk-search').value.trim();
  if (!book || !q) return;
  if (!book.ocrCount) {
    toast(t('book.noText'));
    return;
  }
  try {
    renderSearch(book, await api.search(book.id, q));
  } catch (err) {
    toast(err.message || t('book.searchFail'), 3500);
  }
}

function markText(text, query) {
  const parts = [];
  const needle = query.toLowerCase();
  const low = text.toLowerCase();
  let at = 0;
  let hit = low.indexOf(needle);
  while (hit >= 0) {
    if (hit > at) parts.push(document.createTextNode(text.slice(at, hit)));
    const mark = document.createElement('mark');
    mark.textContent = text.slice(hit, hit + needle.length);
    parts.push(mark);
    at = hit + needle.length;
    hit = low.indexOf(needle, at);
  }
  if (at < text.length) parts.push(document.createTextNode(text.slice(at)));
  return parts;
}

function renderSearch(book, res) {
  const panel = $('search-panel');
  panel.replaceChildren();

  const head = document.createElement('div');
  head.className = 'search-head';
  head.textContent = res.hits.length
    ? t('book.searchHits', { q: res.query, n: res.matched, pages: res.hits.length, scanned: res.scanned })
    : t('book.searchNone', { q: res.query, scanned: res.scanned });
  panel.appendChild(head);

  for (const hit of res.hits) {
    const row = document.createElement('div');
    row.className = 'hit-row';
    const num = document.createElement('span');
    num.className = 'hit-page';
    num.textContent = t('common.page', { n: hit.index + 1 });
    const text = document.createElement('span');
    text.className = 'hit-text';
    text.append(...markText(hit.snippet || '', res.query));
    row.append(num, text);
    row.addEventListener('click', () => openHit(book, hit));
    panel.appendChild(row);
  }
  panel.hidden = false;
}

function openHit(book, hit) {
  const page = book.pages.find((p) => p.id === hit.id);
  if (!page) return;
  $('hit-img').src = pageImage(page);
  $('hit-marks').replaceChildren(
    ...hit.boxes.map(([x0, y0, x1, y1]) => {
      const el = document.createElement('i');
      el.style.left = `${x0 * 100}%`;
      el.style.top = `${y0 * 100}%`;
      el.style.width = `${(x1 - x0) * 100}%`;
      el.style.height = `${(y1 - y0) * 100}%`;
      return el;
    }),
  );
  $('hit-tip').textContent = t('hit.tip', { n: hit.index + 1, c: hit.count });
  $('hit-view').hidden = false;
}

// ---------------------------------------------------------------- 拍照 / 处理

async function renderCapture(bookId, retakePageId) {
  show('capture');
  cleanup = await initCapture(bookId, { retakePageId });
}

async function renderEditor(bookId, pageId) {
  show('editor');
  cleanup = await initEditor(bookId, pageId);
}

// ---------------------------------------------------------------- 导出

let cancelExport = null;

async function runExport() {
  const book = current.book;
  if (!book) return;
  const paper = $('ex-paper').value;
  const quality = $('ex-quality').value;
  const withOcr = $('ex-ocr').checked;
  const filename = ($('ex-name').value || '').trim() || pdfFilename(book.name);
  prefs.set('ocr', withOcr ? '1' : '0');

  let cancelled = false;
  cancelExport = () => {
    cancelled = true;
  };
  $('busy-cancel').hidden = false;

  busy(withOcr ? t('ex.loadingModel') : t('ex.building', { done: 0, total: book.pages.length }));
  try {
    const blob = await exportPdf({
      bookId: book.id,
      pages: book.pages,
      paper,
      quality,
      title: book.name,
      ocr: withOcr,
      onProgress: (done, total, hint) => busyText(hint || t('ex.building', { done, total })),
      isCancelled: () => cancelled,
    });
    download(blob, filename);
    toast(t('ex.done', { name: filename, mb: (blob.size / 1048576).toFixed(1) }), 3500);
  } catch (err) {
    toast(err.message === 'cancelled' ? t('ex.cancelled') : err.message || t('ex.fail'), 3500);
  } finally {
    cancelExport = null;
    $('busy-cancel').hidden = true;
    idle();
  }
}

// ---------------------------------------------------------------- 对话框

function wireDialogs() {
  $('dlg-new').addEventListener('close', async () => {
    const dialog = $('dlg-new');
    if (dialog.returnValue !== 'ok') return;
    const name = $('new-name').value.trim() || defaultBookName();
    const aspect = Number($('new-aspect').value) || 0.75;
    const filter = $('new-filter').value;
    try {
      busy(t('new.creating'));
      const { book } = await api.createBook({ name, aspect, filter });
      location.hash = `#/capture/${book.id}`;
    } catch (err) {
      toast(err.message || t('new.fail'));
    } finally {
      idle();
    }
  });

  $('dlg-export').addEventListener('close', () => {
    const dialog = $('dlg-export');
    if (dialog.returnValue !== 'ok') return;
    runExport();
  });

  $('dlg-settings').addEventListener('close', () => {
    prefs.set('author', $('set-author').value.trim());
    prefs.set('quality', $('set-quality').value);
  });

  // 语言切换：存下来、去掉地址里的 ?lang（否则 reload 会照旧用它）、再 reload
  $('set-lang').addEventListener('change', () => {
    const next = $('set-lang').value;
    if (next === getLang()) return;
    setLang(next);
    const url = new URL(location.href);
    if (url.searchParams.has('lang')) {
      url.searchParams.delete('lang');
      history.replaceState(null, '', url);
    }
    location.reload();
  });

  $('btn-logout').addEventListener('click', async () => {
    await api.logout();
    sessionOk = false;
    $('dlg-settings').close();
    show('login');
  });

  $('busy-cancel').addEventListener('click', () => cancelExport?.());

  $('btn-ocr-all').addEventListener('click', () => {
    if (ocrRunning) {
      ocrStop = true;
      $('ocr-status').textContent = t('book.ocrStopping');
      return;
    }
    startOcr();
  });

  $('book-search-form').addEventListener('submit', doSearch);

  $('hit-view').addEventListener('click', () => {
    $('hit-view').hidden = true;
  });

  document.addEventListener('keydown', (event) => {
    if ($('hit-view').hidden) return;
    if (event.key === 'Escape' || event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      $('hit-view').hidden = true;
    }
  });
}

function wireButtons() {
  $('btn-new').addEventListener('click', () => {
    $('new-name').value = defaultBookName();
    $('dlg-new').showModal();
    $('new-name').select();
  });

  $('btn-settings').addEventListener('click', () => {
    $('set-author').value = prefs.get('author', '');
    $('set-quality').value = prefs.get('quality', 'standard');
    $('set-lang').value = getLang();
    $('dlg-settings').showModal();
  });

  $('btn-book-back').addEventListener('click', () => {
    location.hash = '#/library';
  });
  $('btn-book-shoot').addEventListener('click', () => {
    if (current.book) location.hash = `#/capture/${current.book.id}`;
  });
  $('btn-book-delete').addEventListener('click', async () => {
    if (!current.book) return;
    if (!window.confirm(t('book.delBookAsk', { name: current.book.name }))) return;
    await api.deleteBook(current.book.id);
    location.hash = '#/library';
  });
  $('btn-export').addEventListener('click', () => {
    if (!current.book) return;
    if (!isDesktop()) {
      toast(t('ex.desktopOnly'));
      return;
    }
    $('ex-name').value = pdfFilename(current.book.name);
    $('ex-quality').value = prefs.get('quality', 'standard');
    $('ex-ocr').checked = prefs.get('ocr', '0') === '1';
    const left = current.book.pageCount - current.book.doneCount;
    $('ex-note').textContent = left > 0 ? t('ex.pending', { n: left }) : t('ex.ready');
    $('dlg-export').showModal();
  });
}

function wireLogin() {
  $('login-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const password = $('login-pass').value;
    $('login-err').textContent = '';
    try {
      await api.login(password);
      sessionOk = true;
      $('login-pass').value = '';
      location.hash = '#/library';
      router();
    } catch (err) {
      $('login-err').textContent = err.status === 401 ? t('login.bad') : err.message;
    }
  });
}

// ---------------------------------------------------------------- 启动

initI18n();

wireDialogs();
wireButtons();
wireLogin();

window.addEventListener('hashchange', router);
window.addEventListener('online', () => setNet(true));
window.addEventListener('offline', () => setNet(false));

router();

// 供调试用：控制台里能看到当前状态
window.__ose = { prefs, get book() { return current.book; } };