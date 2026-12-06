/**
 * 本地 OCR：PP-OCRv5 mobile（检测 + 识别）跑在浏览器里，纯离线。
 *
 * 检测用 DB（Differentiable Binarization）模型：输入整页缩到长边 ≤ 960、边长补成 32 的倍数，
 * 输出 1/4 分辨率的概率图。这里不做多边形拟合，只把概率图二值化后做连通域，
 * 每个连通域当一行文字，用「面积 / 周长 × 比例」把框向外扩一点（DB 的 unclip），
 * 得到轴对齐的行框。页面在本工具里已经被透视拉正，轴对齐够用，也省掉一堆几何代码。
 *
 * 识别用 CTC 模型：每行裁出来缩到高 48，按比例给宽度，输出序列按字符表贪心解码。
 *
 * 拿不到模型或推理失败时抛错，调用方自己决定是跳过文字层还是中止导出。
 */

import { t } from './i18n.js';

const DET_LIMIT = 960;       // 检测时整页长边上限
const DET_STRIDE = 32;       // 检测网络对输入边长的整除要求
const BIN_THRESH = 0.3;      // 概率图二值化阈值
const BOX_THRESH = 0.5;      // 行框平均置信度下限
const MIN_AREA = 16;         // 概率图像素面积下限，滤掉噪点
const UNCLIP = 1.6;          // 行框外扩比例
const REC_HEIGHT = 48;       // 识别输入高度

const MEAN = [0.485, 0.456, 0.406];
const STD = [0.229, 0.224, 0.225];

let ortModule = null;
let dictPromise = null;
let sessionsPromise = null;

async function loadOrt() {
  if (!ortModule) {
    ortModule = await import('../vendor/ort/ort.wasm.min.mjs');
    ortModule.env.wasm.wasmPaths = new URL('../vendor/ort/', import.meta.url).href;
  }
  return ortModule;
}

async function loadDict() {
  if (!dictPromise) {
    dictPromise = (async () => {
      const res = await fetch(new URL('../vendor/ocr/ppocrv5_dict.txt', import.meta.url));
      if (!res.ok) throw new Error(t('err.dict', { status: res.status }));
      const text = await res.text();
      // PaddleOCR 的 CTC 约定：0 是 blank，字典按行排，末尾再补一个空格字符
      const chars = text.split(/\r?\n/).filter((line) => line.length > 0);
      return ['', ...chars, ' '];
    })().catch((err) => {
      dictPromise = null;
      throw err;
    });
  }
  return dictPromise;
}

async function loadSession(file) {
  const ort = await loadOrt();
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.proxy = false;
  ort.env.logLevel = 'error';
  const res = await fetch(new URL(`../vendor/ocr/${file}`, import.meta.url));
  if (!res.ok) throw new Error(t('err.model', { status: res.status }));
  const bytes = await res.arrayBuffer();
  return ort.InferenceSession.create(bytes, {
    executionProviders: ['wasm'],
    graphOptimizationLevel: 'all',
  });
}

async function getSessions() {
  if (!sessionsPromise) {
    sessionsPromise = (async () => {
      const ort = await loadOrt();
      const [det, rec, chars] = await Promise.all([loadSession('ppocr_v5_det.onnx'), loadSession('ppocr_v5_rec.onnx'), loadDict()]);
      return { ort, det, rec, chars };
    })().catch((err) => {
      sessionsPromise = null;
      throw err;
    });
  }
  return sessionsPromise;
}

/** 预热：进处理页或打开导出面板时先加载，省得第一页干等。 */
export async function warmOcr() {
  await getSessions();
}

/** 画到 canvas 上，方便后面 getImageData 取像素。 */
function toCanvas(source) {
  const w = source.width || source.naturalWidth;
  const h = source.height || source.naturalHeight;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  canvas.getContext('2d').drawImage(source, 0, 0, w, h);
  return canvas;
}

function fitDim(w, h, maxSide) {
  const scale = maxSide / Math.max(w, h);
  const nw = Math.max(1, Math.round(w * scale));
  const nh = Math.max(1, Math.round(h * scale));
  return { nw, nh };
}

/** 整页 → 归一化后的 NCHW 张量，同时返回缩放比。 */
function detInput(canvas) {
  const { nw, nh } = fitDim(canvas.width, canvas.height, DET_LIMIT);
  const width = Math.ceil(nw / DET_STRIDE) * DET_STRIDE;
  const height = Math.ceil(nh / DET_STRIDE) * DET_STRIDE;

  const scaled = document.createElement('canvas');
  scaled.width = width;
  scaled.height = height;
  const ctx = scaled.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(canvas, 0, 0, nw, nh);

  const { data } = ctx.getImageData(0, 0, width, height);
  const plane = width * height;
  const tensor = new Float32Array(plane * 3);
  for (let i = 0; i < plane; i += 1) {
    for (let c = 0; c < 3; c += 1) {
      tensor[c * plane + i] = (data[i * 4 + c] / 255 - MEAN[c]) / STD[c];
    }
  }
  return { tensor, width, height };
}

/** 概率图 → 行框（原图像素坐标）。 */
function boxesFromProb(prob, mapW, mapH, srcW, srcH) {
  const seen = new Uint8Array(mapW * mapH);
  const sx = srcW / mapW;
  const sy = srcH / mapH;
  const boxes = [];
  const stack = [];

  for (let start = 0; start < prob.length; start += 1) {
    if (seen[start] || prob[start] < BIN_THRESH) continue;

    stack.length = 0;
    stack.push(start);
    seen[start] = 1;
    let minX = mapW;
    let maxX = -1;
    let minY = mapH;
    let maxY = -1;
    let count = 0;
    let sum = 0;

    while (stack.length) {
      const idx = stack.pop();
      const y = (idx / mapW) | 0;
      const x = idx - y * mapW;
      count += 1;
      sum += prob[idx];
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;

      if (x > 0 && !seen[idx - 1] && prob[idx - 1] >= BIN_THRESH) {
        seen[idx - 1] = 1;
        stack.push(idx - 1);
      }
      if (x + 1 < mapW && !seen[idx + 1] && prob[idx + 1] >= BIN_THRESH) {
        seen[idx + 1] = 1;
        stack.push(idx + 1);
      }
      if (y > 0 && !seen[idx - mapW] && prob[idx - mapW] >= BIN_THRESH) {
        seen[idx - mapW] = 1;
        stack.push(idx - mapW);
      }
      if (y + 1 < mapH && !seen[idx + mapW] && prob[idx + mapW] >= BIN_THRESH) {
        seen[idx + mapW] = 1;
        stack.push(idx + mapW);
      }
    }

    if (count < MIN_AREA || sum / count < BOX_THRESH) continue;

    const bw = maxX - minX + 1;
    const bh = maxY - minY + 1;
    // DB 的 unclip：把二值区域按「面积 / 周长」的比例向外撑，近似一圈等距外扩
    const pad = Math.min((UNCLIP * count) / Math.max(1, 2 * (bw + bh)), Math.min(bw, bh) * 0.5);
    const x0 = Math.max(0, (minX - pad) * sx);
    const y0 = Math.max(0, (minY - pad) * sy);
    const x1 = Math.min(srcW, (maxX + 1 + pad) * sx);
    const y1 = Math.min(srcH, (maxY + 1 + pad) * sy);
    if (x1 - x0 < 4 || y1 - y0 < 4) continue;
    boxes.push({ x: x0, y: y0, width: x1 - x0, height: y1 - y0 });
  }

  // 从上到下、从左到右，读起来顺
  boxes.sort((a, b) => (Math.abs(a.y - b.y) > 8 ? a.y - b.y : a.x - b.x));
  return boxes;
}

/** 一行 → 归一化张量（高 48，宽度按比例）。 */
function recInput(canvas, box) {
  const ratio = box.width / box.height;
  let width = Math.round(REC_HEIGHT * ratio);
  width = Math.max(16, Math.min(1600, width));

  const c = document.createElement('canvas');
  c.width = width;
  c.height = REC_HEIGHT;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, width, REC_HEIGHT);
  ctx.drawImage(canvas, box.x, box.y, box.width, box.height, 0, 0, width, REC_HEIGHT);

  const { data } = ctx.getImageData(0, 0, width, REC_HEIGHT);
  const plane = width * REC_HEIGHT;
  const tensor = new Float32Array(plane * 3);
  for (let i = 0; i < plane; i += 1) {
    for (let ch = 0; ch < 3; ch += 1) {
      tensor[ch * plane + i] = data[i * 4 + ch] / 255 / 0.5 - 1;
    }
  }
  return { tensor, width };
}

/** CTC 贪心解码。 */
function decode(output, dims, chars) {
  // dims 通常是 [1, T, C]
  const steps = dims[dims.length - 2];
  const classes = dims[dims.length - 1];
  let prev = -1;
  let text = '';
  let score = 0;
  let kept = 0;
  for (let t = 0; t < steps; t += 1) {
    let best = 0;
    let bestIdx = 0;
    for (let c = 0; c < classes; c += 1) {
      const v = output[t * classes + c];
      if (v > best) {
        best = v;
        bestIdx = c;
      }
    }
    if (bestIdx !== 0 && bestIdx !== prev) {
      text += chars[bestIdx] ?? '';
      score += best;
      kept += 1;
    }
    prev = bestIdx;
  }
  return { text, confidence: kept ? score / kept : 0 };
}

/**
 * 识别一页。
 * @param {CanvasImageSource & {width:number,height:number}} source 已经拉正、加了滤镜的成图
 * @returns {{width:number,height:number,words:Array,text:string}}
 */
export async function recognize(source, { onProgress } = {}) {
  const { ort, det, rec, chars } = await getSessions();
  const canvas = toCanvas(source);

  const { tensor, width, height } = detInput(canvas);
  const detOut = await det.run({
    [det.inputNames[0]]: new ort.Tensor('float32', tensor, [1, 3, height, width]),
  });
  const probTensor = detOut[det.outputNames[0]];
  const pdims = probTensor.dims;
  const mapH = pdims[pdims.length - 2];
  const mapW = pdims[pdims.length - 1];
  const boxes = boxesFromProb(probTensor.data, mapW, mapH, canvas.width, canvas.height);

  const words = [];
  for (let i = 0; i < boxes.length; i += 1) {
    const box = boxes[i];
    const { tensor: rt, width: rw } = recInput(canvas, box);
    const out = await rec.run({
      [rec.inputNames[0]]: new ort.Tensor('float32', rt, [1, 3, REC_HEIGHT, rw]),
    });
    const t = out[rec.outputNames[0]];
    const { text, confidence } = decode(t.data, t.dims, chars);
    const clean = text.trim();
    if (clean.length && confidence >= 0.35) {
      words.push({
        text: clean,
        x: box.x,
        y: box.y,
        width: box.width,
        height: box.height,
        confidence,
      });
    }
    onProgress?.(i + 1, boxes.length);
  }

  return {
    width: canvas.width,
    height: canvas.height,
    words,
    text: words.map((w) => w.text).join('\n'),
  };
}