/**
 * 后端接口。所有请求都带 cookie，401 统一抛 ApiError(401)。
 */

import { t, getLang } from './i18n.js';

export class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function call(path, { method = 'GET', body, type } = {}) {
  // X-OSE-Lang 让服务端的错误文案跟着界面语言走（比 Accept-Language 更准）
  const init = { method, credentials: 'same-origin', headers: { 'X-OSE-Lang': getLang() } };
  if (body instanceof Blob) {
    init.body = body;
    init.headers['Content-Type'] = type || body.type || 'application/octet-stream';
  } else if (body !== undefined) {
    init.body = JSON.stringify(body);
    init.headers['Content-Type'] = 'application/json';
  }

  const res = await fetch(path, init);
  if (res.status === 204) return null;
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  if (!res.ok) throw new ApiError(res.status, (data && data.error) || t('err.http', { status: res.status }));
  return data;
}

export const api = {
  session: () => call('/api/session'),
  login: (password) => call('/api/login', { method: 'POST', body: { password } }),
  logout: () => call('/api/logout', { method: 'POST' }),

  books: () => call('/api/books'),
  createBook: (data) => call('/api/books', { method: 'POST', body: data }),
  book: (id) => call(`/api/books/${id}`),
  patchBook: (id, data) => call(`/api/books/${id}`, { method: 'PATCH', body: data }),
  deleteBook: (id) => call(`/api/books/${id}`, { method: 'DELETE' }),

  addPage: (id, blob, { corners, after, status } = {}) => {
    const params = new URLSearchParams();
    if (corners && corners.length === 8) params.set('corners', corners.map((v) => Math.round(v * 1000) / 1000).join(','));
    if (after) params.set('after', after);
    if (status) params.set('status', status);
    const qs = params.toString();
    return call(`/api/books/${id}/pages${qs ? `?${qs}` : ''}`, { method: 'POST', body: blob });
  },
  putPage: (id, pid, blob, { status = 'done', raw = false } = {}) => {
    const params = new URLSearchParams({ status });
    if (raw) params.set('raw', '1');
    return call(`/api/books/${id}/pages/${pid}?${params}`, { method: 'PUT', body: blob });
  },
  patchPage: (id, pid, data) => call(`/api/books/${id}/pages/${pid}`, { method: 'PATCH', body: data }),
  deletePage: (id, pid) => call(`/api/books/${id}/pages/${pid}`, { method: 'DELETE' }),
  reorder: (id, ids) => call(`/api/books/${id}/order`, { method: 'POST', body: { ids } }),

  ocrGet: (id, pid) => call(`/api/books/${id}/pages/${pid}/ocr`),
  ocrPut: (id, pid, data) => call(`/api/books/${id}/pages/${pid}/ocr`, { method: 'POST', body: data }),
  search: (id, q) => call(`/api/books/${id}/search?q=${encodeURIComponent(q)}`),
};

export const pageImage = (page) => page.pageUrl || page.rawUrl;