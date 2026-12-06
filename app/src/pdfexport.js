/**
 * PDF 导出。逐页读取 → 缩放到目标长边 → 交给 wasm 的 PdfBuilder 编码成 JPEG 并写页。
 * 一次只保留一页像素，100 页也不会把内存撑爆。
 */

import init, { PdfBuilder } from '../vendor/docscan/docscan.js';
import { fitCanvas, bitmapFromUrl } from './imageops.js';
import { api, pageImage } from './api.js';
import { recognize, warmOcr } from './ocr.js';
import { t } from './i18n.js';

export const QUALITY = {
  draft: { edge: 1200, jpeg: 70, key: 'ex.q.draft' },
  standard: { edge: 1800, jpeg: 82, key: 'ex.q.standard' },
  high: { edge: 2400, jpeg: 90, key: 'ex.q.high' },
};

export const CANCEL = 'cancelled';

export const MARGIN_PT = 18;

export async function exportPdf({ bookId, pages, paper = 'a4', quality = 'standard', title = '', ocr = false, onProgress, isCancelled }) {
  await init();
  const cfg = QUALITY[quality] || QUALITY.standard;
  const builder = new PdfBuilder(paper, MARGIN_PT, cfg.jpeg, title || null);

  try {
    // 文字层要先把模型拉起来（约 21 MB，只在第一次），失败就让调用方决定跳过还是中止
    if (ocr) await warmOcr();

    for (let i = 0; i < pages.length; i += 1) {
      if (isCancelled && isCancelled()) throw new Error(CANCEL);

      const page = pages[i];
      const bitmap = await bitmapFromUrl(pageImage(page));
      const canvas = fitCanvas(bitmap, bitmap.width, bitmap.height, cfg.edge);
      bitmap.close?.();

      let text = null;
      if (ocr) {
        // 已经识别过的页直接取服务端存的文字，导出就是秒出；没识别过的才现场跑一遍
        if (page.ocr) {
          try {
            const stored = await api.ocrGet(bookId, page.id);
            if (stored?.ocr?.words?.length) {
              text = JSON.stringify({
                words: stored.ocr.words,
                width: stored.ocr.width,
                height: stored.ocr.height,
              });
            }
          } catch {
            text = null;
          }
        }
        if (!text) {
          const res = await recognize(canvas, {
            onProgress: (line, lines) => onProgress?.(i + 1, pages.length, t('ex.ocrLine', { n: i + 1, line, lines })),
          });
          if (res.words.length) {
            text = JSON.stringify({ words: res.words, width: res.width, height: res.height });
            // 顺手存下来，下次导出和全书检索都能直接用
            api
              .ocrPut(bookId, page.id, { words: res.words, width: res.width, height: res.height, text: res.text })
              .then(() => {
                page.ocr = true;
                page.ocrChars = res.text.length;
              })
              .catch(() => {});
          }
        }
      }

      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
      builder.addPage(new Uint8Array(image.data.buffer), canvas.width, canvas.height, text);

      onProgress?.(i + 1, pages.length);
      // 给 UI 一次喘息，进度条才能画出来
      await new Promise((r) => setTimeout(r, 0));
    }

    const bytes = builder.finish();
    return new Blob([bytes], { type: 'application/pdf' });
  } catch (err) {
    try {
      builder.free();
    } catch {}
    throw err;
  }
}

export function download(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export function pdfFilename(name) {
  const stamp = new Date();
  const y = stamp.getFullYear();
  const m = String(stamp.getMonth() + 1).padStart(2, '0');
  const d = String(stamp.getDate()).padStart(2, '0');
  const safe = (name || 'scan').replace(/[\\/:*?"<>|]/g, '_').trim() || 'scan';
  return `${safe}_${y}${m}${d}.pdf`;
}