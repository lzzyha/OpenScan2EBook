/**
 * 本地 AI 找边：DocAligner（LCNet100，Apache-2.0）跑在浏览器里，纯离线。
 *
 * 预处理按 docsaid 官方 ONNX 流程：BGR、缩到 256×256、ImageNet 均值方差归一化。
 * 输出 4 通道热力图（实际分辨率 128×128），顺序固定 左上 → 右上 → 右下 → 左下，
 * 取每张图的峰值邻域做加权质心，再按热力图尺寸归一化。
 *
 * 加载失败或结果不可信时返回 null，调用方自己退回经典算法。
 */

import { applyLook, detect, fitCanvas } from './imageops.js';
import { t } from './i18n.js';

const SIZE = 256;
const THRESHOLD = 0.3;
const PEAK_MIN = 0.5;
const MEAN = [0.406, 0.456, 0.485]; // BGR
const STD = [0.225, 0.224, 0.229];

let ortModule = null;
let sessionPromise = null;

async function loadOrt() {
  if (!ortModule) {
    ortModule = await import('../vendor/ort/ort.wasm.min.mjs');
    ortModule.env.wasm.wasmPaths = new URL('../vendor/ort/', import.meta.url).href;
  }
  return ortModule;
}

async function getSession() {
  if (!sessionPromise) {
    sessionPromise = (async () => {
      const ort = await loadOrt();
      ort.env.wasm.numThreads = 1;
      ort.env.wasm.proxy = false;
      ort.env.logLevel = 'error';
      const res = await fetch(new URL('../vendor/edge/lcnet100.onnx', import.meta.url));
      if (!res.ok) throw new Error(t('err.model', { status: res.status }));
      const bytes = await res.arrayBuffer();
      return ort.InferenceSession.create(bytes, {
        executionProviders: ['wasm'],
        graphOptimizationLevel: 'all',
      });
    })().catch((err) => {
      sessionPromise = null;
      throw err;
    });
  }
  return sessionPromise;
}

function inputTensor(ort, source) {
  const canvas = document.createElement('canvas');
  canvas.width = SIZE;
  canvas.height = SIZE;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, SIZE, SIZE);
  ctx.drawImage(source, 0, 0, SIZE, SIZE);

  const { data } = ctx.getImageData(0, 0, SIZE, SIZE);
  const plane = SIZE * SIZE;
  const tensor = new Float32Array(plane * 3);
  for (let i = 0; i < plane; i += 1) {
    const r = data[i * 4];
    const g = data[i * 4 + 1];
    const b = data[i * 4 + 2];
    tensor[i] = (b / 255 - MEAN[0]) / STD[0];
    tensor[plane + i] = (g / 255 - MEAN[1]) / STD[1];
    tensor[plane * 2 + i] = (r / 255 - MEAN[2]) / STD[2];
  }
  return new ort.Tensor('float32', tensor, [1, 3, SIZE, SIZE]);
}

/** 一张热力图（hw×hh）→ 归一化角点，检测不到返回 null。 */
function peakCenter(heat, hw, hh) {
  let peak = 0;
  let peakIndex = 0;
  for (let i = 0; i < heat.length; i += 1) {
    if (heat[i] > peak) {
      peak = heat[i];
      peakIndex = i;
    }
  }
  if (peak < PEAK_MIN) return null;

  const px = peakIndex % hw;
  const py = (peakIndex - px) / hw;
  const radius = Math.max(6, Math.round(Math.min(hw, hh) * 0.1));
  let sum = 0;
  let sx = 0;
  let sy = 0;
  const top = Math.max(0, py - radius);
  const bottom = Math.min(hh - 1, py + radius);
  const left = Math.max(0, px - radius);
  const right = Math.min(hw - 1, px + radius);
  for (let y = top; y <= bottom; y += 1) {
    const row = y * hw;
    for (let x = left; x <= right; x += 1) {
      const value = heat[row + x];
      if (value < THRESHOLD) continue;
      sum += value;
      sx += value * (x + 0.5);
      sy += value * (y + 0.5);
    }
  }
  if (!sum) return null;
  return [sx / sum / hw, sy / sum / hh];
}

function area(quad) {
  let total = 0;
  for (let i = 0; i < 4; i += 1) {
    const [x1, y1] = quad[i];
    const [x2, y2] = quad[(i + 1) % 4];
    total += x1 * y2 - x2 * y1;
  }
  return Math.abs(total) / 2;
}

/** 四个点乱序时按“左上起点顺时针”重排。 */
function order(quad) {
  const cx = quad.reduce((sum, p) => sum + p[0], 0) / 4;
  const cy = quad.reduce((sum, p) => sum + p[1], 0) / 4;
  const sorted = quad.slice().sort((a, b) => Math.atan2(a[1] - cy, a[0] - cx) - Math.atan2(b[1] - cy, b[0] - cx));
  // atan2 从正左方开始递增，找到左上角再旋转
  let start = 0;
  let best = Infinity;
  sorted.forEach((p, i) => {
    const score = p[0] + p[1];
    if (score < best) {
      best = score;
      start = i;
    }
  });
  const out = [];
  for (let i = 0; i < 4; i += 1) out.push(sorted[(start + i) % 4]);
  return out;
}

/** 给一张 canvas 找页面四角，返回 [x0,y0,…] 归一化坐标，失败返回 null。 */
export async function detectEdges(source) {
  try {
    const ort = await loadOrt();
    const session = await getSession();
    const feeds = {};
    feeds[session.inputNames[0]] = inputTensor(ort, source);
    const outputs = await session.run(feeds);
    const heat = outputs[session.outputNames[0]];
    if (!heat || heat.dims?.length !== 4) return null;
    const channels = heat.dims[1];
    const hh = heat.dims[2];
    const hw = heat.dims[3];
    if (channels < 4 || !hw || !hh) return null;

    const plane = hw * hh;
    const quad = [];
    for (let k = 0; k < 4; k += 1) {
      const view = heat.data.subarray(k * plane, (k + 1) * plane);
      const point = peakCenter(view, hw, hh);
      if (!point) return null;
      quad.push(point);
    }
    if (area(quad) < 0.04) return null;

    const fixed = order(quad);
    return fixed.flat().map((v) => Math.min(1, Math.max(0, v)));
  } catch (err) {
    console.warn('[edge] 本地找边不可用，改用经典算法：', err.message || err);
    return null;
  }
}

/** 预热：进处理页就开始加载模型和 wasm，省得第一次拖动才等。 */
export function warmEdge() {
  getSession().catch(() => {});
}

export const edgeReady = () => sessionPromise !== null;

/**
 * 找页边的三步走：AI 原图 → AI 去阴影后 → 经典边缘检测。
 * 单靠第一步命中率不够（暗光、阴影、浅底浅边都会失手），所以依次兜底，
 * 谁先给出结果就用谁。onStep(第几次, 共几次) 用于界面上报进度。
 */
export async function findQuad(source, { onStep } = {}) {
  const notify = (n) => {
    try {
      onStep?.(n, 3);
    } catch {}
  };

  notify(1);
  let quad = await detectEdges(source);
  if (quad) return { quad, attempt: 1 };

  notify(2);
  try {
    const small = fitCanvas(source, source.width, source.height, 1200);
    const looked = await applyLook(small, 'enhance', 0);
    quad = await detectEdges(looked);
    if (quad) return { quad, attempt: 2 };
  } catch {
    // 滤镜跑不了就当这一步没有
  }

  notify(3);
  try {
    quad = await detect(source);
    if (quad) return { quad, attempt: 3 };
  } catch {
    // 同上
  }

  return null;
}