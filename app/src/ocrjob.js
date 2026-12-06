/**
 * 全书识别任务：一页一页跑，每跑完一页立刻把结果存到服务端，
 * 所以中途关页面 / 刷新 / 取消都不丢进度，下次点「继续识别」接着往下走。
 *
 * 每页之间让一次主线程，每 batchSize 页再多歇 250ms，导出、滚动、
 * 别的事情还能动——它就是个"慢一点但不用守着"的后台活。
 */

import { recognize, warmOcr } from './ocr.js';
import { api, pageImage } from './api.js';
import { bitmapFromUrl, fitCanvas } from './imageops.js';

export const JOB_EDGE = 1600;   // 识别用的成图长边，够看清小字，又不至于慢到没法用

export async function runBookOcr({ bookId, pages, batchSize = 4, onProgress, isCancelled }) {
  const todo = pages.filter((p) => !p.ocr && pageImage(p));
  if (!todo.length) return { done: 0, total: 0, failed: 0 };

  await warmOcr();   // 模型先起来，进度条上能看到"加载模型"

  let done = 0;
  let failed = 0;
  for (const page of todo) {
    if (isCancelled?.()) break;
    const started = performance.now();
    try {
      const bitmap = await bitmapFromUrl(pageImage(page));
      const canvas = fitCanvas(bitmap, bitmap.width, bitmap.height, JOB_EDGE);
      bitmap.close?.();
      const result = await recognize(canvas);
      if (result.words.length) {
        await api.ocrPut(bookId, page.id, {
          words: result.words,
          width: result.width,
          height: result.height,
          text: result.text,
        });
        page.ocr = true;
        page.ocrChars = result.text.length;
        done += 1;
      } else {
        failed += 1;
      }
      onProgress?.({
        done,
        failed,
        total: todo.length,
        page,
        lines: result.words.length,
        ms: Math.round(performance.now() - started),
      });
    } catch (err) {
      failed += 1;
      onProgress?.({
        done,
        failed,
        total: todo.length,
        page,
        error: err,
        ms: Math.round(performance.now() - started),
      });
    }
    // 让出主线程；处理完一批再歇久一点，别把界面卡成幻灯片
    await new Promise((r) => setTimeout(r, done % batchSize === 0 ? 250 : 0));
  }
  return { done, total: todo.length, failed };
}