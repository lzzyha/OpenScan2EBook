/**
 * 图像处理：把 docscan 的 wasm 包一层，只暴露页面需要的几个动作。
 * 边缘检测、裁正、滤镜、PDF 全在本地算，不发网络请求。
 */

import init, { detectQuad, rectify, applyFilter } from '../vendor/docscan/docscan.js';
import { t } from './i18n.js';

let booting = null;

export function ensureWasm() {
  if (!booting) booting = init();
  return booting;
}

export function canvasOf(width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width));
  canvas.height = Math.max(1, Math.round(height));
  return canvas;
}

/** 把任意图源按最长边上限等比画进一张 canvas（不放大）。 */
export function fitCanvas(source, width, height, maxEdge) {
  const scale = maxEdge > 0 ? Math.min(1, maxEdge / Math.max(width, height)) : 1;
  const canvas = canvasOf(width * scale, height * scale);
  canvas.getContext('2d', { willReadFrequently: true }).drawImage(source, 0, 0, canvas.width, canvas.height);
  return canvas;
}

export async function bitmapFromBlob(blob) {
  return createImageBitmap(blob);
}

export async function bitmapFromUrl(url) {
  const res = await fetch(url, { credentials: 'same-origin' });
  if (!res.ok) throw new Error(t('err.image', { status: res.status }));
  return createImageBitmap(await res.blob());
}

function pixels(canvas) {
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  return ctx.getImageData(0, 0, canvas.width, canvas.height).data;
}

function fromRaster(raster) {
  const width = raster.width;
  const height = raster.height;
  const data = raster.intoData();
  const canvas = canvasOf(width, height);
  const ctx = canvas.getContext('2d');
  const view = data instanceof Uint8Array ? data : new Uint8Array(data);
  ctx.putImageData(new ImageData(new Uint8ClampedArray(view.buffer, view.byteOffset, view.byteLength), width, height), 0, 0);
  return canvas;
}

/** 边缘检测，返回 [x0,y0,...] 归一化到 0..1，或 null。 */
export async function detect(canvas) {
  await ensureWasm();
  const quad = detectQuad(pixels(canvas), canvas.width, canvas.height);
  if (!quad || quad.length !== 8) return null;
  const out = new Array(8);
  for (let i = 0; i < 8; i += 2) {
    out[i] = quad[i] / canvas.width;
    out[i + 1] = quad[i + 1] / canvas.height;
  }
  return out;
}

/** 按归一化四角裁正，最长边不超过 maxEdge。 */
export async function rectifyTo(canvas, corners, maxEdge = 2400) {
  await ensureWasm();
  const flat = new Float32Array(8);
  for (let i = 0; i < 8; i += 2) {
    flat[i] = corners[i] * canvas.width;
    flat[i + 1] = corners[i + 1] * canvas.height;
  }
  return fromRaster(rectify(pixels(canvas), canvas.width, canvas.height, flat, maxEdge));
}

/** 滤镜 + 亮度。brightness 为 -100..100。 */
export async function applyLook(canvas, filter = 'enhance', brightness = 0) {
  await ensureWasm();
  return fromRaster(applyFilter(pixels(canvas), canvas.width, canvas.height, filter, brightness));
}

export function toBlob(canvas, quality = 0.92) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error(t('err.encode')))), 'image/jpeg', quality);
  });
}

export const fullCorners = [0, 0, 1, 0, 1, 1, 0, 1];

/** 四角旋转 90°（顺时针），坐标系仍为 0..1。 */
export function rotateCorners(corners, turns = 1) {
  let out = corners.slice();
  for (let t = 0; t < turns; t += 1) {
    const next = new Array(8);
    for (let i = 0; i < 8; i += 2) {
      const x = out[i];
      const y = out[i + 1];
      next[i] = 1 - y;
      next[i + 1] = x;
    }
    out = next;
  }
  return out;
}

export function rotateCanvas(source, turns = 1) {
  let canvas = source;
  for (let t = 0; t < turns; t += 1) {
    const rotated = canvasOf(canvas.height, canvas.width);
    const ctx = rotated.getContext('2d', { willReadFrequently: true });
    ctx.translate(rotated.width / 2, rotated.height / 2);
    ctx.rotate(Math.PI / 2);
    ctx.drawImage(canvas, -canvas.width / 2, -canvas.height / 2);
    canvas = rotated;
  }
  return canvas;
}