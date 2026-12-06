/** 零碎 UI：提示条、忙碌遮罩、本地偏好。 */

import { t } from './i18n.js';

export const $ = (id) => document.getElementById(id);

let toastTimer = null;

export function toast(message, ms = 2200) {
  const el = $('toast');
  el.textContent = message;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.hidden = true;
  }, ms);
}

let busyDepth = 0;

export function busy(text = t('ed.busy')) {
  busyDepth += 1;
  $('busy-text').textContent = text;
  $('busy').hidden = false;
}

export function busyText(text) {
  $('busy-text').textContent = text;
}

export function idle() {
  busyDepth = Math.max(0, busyDepth - 1);
  if (busyDepth === 0) $('busy').hidden = true;
}

export const prefs = {
  get(key, fallback) {
    try {
      const raw = localStorage.getItem(`ose.${key}`);
      return raw === null ? fallback : JSON.parse(raw);
    } catch {
      return fallback;
    }
  },
  set(key, value) {
    try {
      localStorage.setItem(`ose.${key}`, JSON.stringify(value));
    } catch {}
  },
  del(key) {
    try {
      localStorage.removeItem(`ose.${key}`);
    } catch {}
  },
};

export const isDesktop = () => window.matchMedia('(min-width: 900px)').matches;

export function formatDate(stamp) {
  const date = new Date((stamp || 0) * 1000);
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function defaultBookName() {
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}`;
}