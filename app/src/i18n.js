/**
 * 界面文案（中/英）。
 *
 * 用法：
 *   t('lib.new')                       取当前语言的文案
 *   t('book.count', { n: 12 })         带占位符
 *   applyStatic()                       把 index.html 里 data-i18n* 的元素刷一遍
 *
 * 语言选择优先级：?lang= 参数（顺手记住）> localStorage 里记住的 > 浏览器语言（zh 开头用中文，其它用英文）。
 * 切换语言后由调用方 reload，避免把已经渲染出来的动态内容漏掉。
 */

const DICT = {
  zh: {
    'common.back': '返回',
    'common.cancel': '取消',
    'common.ok': '好',
    'common.err': '出错了',
    'common.done': '完成',
    'common.page': '第 {n} 页',
    'err.http': '请求失败（{status}）',
    'err.model': '模型读取失败（{status}）',
    'err.dict': '字符表读取失败（{status}）',
    'err.image': '读取图片失败（{status}）',
    'err.encode': '编码失败',

    'login.tip': '输入访问口令。口令写在服务启动窗口里，也存在 books/.access。',
    'login.pass': '访问口令',
    'login.enter': '进入',
    'login.bad': '口令不对',
    'login.ca':
      '手机第一次用：先 <a href="/ca.crt">下载证书</a> 并在系统里装成“受信任的根证书”，否则浏览器不允许开摄像头。',

    'net.on': '已连接',
    'net.off': '离线',

    'lib.mine': '我的书',
    'lib.new': '＋ 新建书本',
    'lib.empty1': '还没有书。',
    'lib.empty2': '先新建一本书，然后开始拍。',
    'lib.emptyBook': '空书',
    'lib.meta': '{pages} 页 · {done} 已处理',
    'lib.rename': '重命名',
    'lib.renamePrompt': '新书名',
    'lib.total': '共 {n} 页',
    'lib.progress': '{done}/{total} 已完成',

    'cap.single': '单页',
    'cap.double': '双页',
    'cap.auto': 'AI 框选',
    'cap.autoTitle': '点一下，把框贴到画面里的页面上',
    'cap.recognizing': '识别中 {n}/3…',
    'cap.hint': '拖角改框大小 · 框内拖动挪位置 · 点「AI 框选」自动贴页',
    'cap.import': '导入',
    'cap.importTitle': '从相册导入',
    'cap.shutter': '拍照',
    'cap.flip': '切换摄像头',
    'cap.done': '完成',
    'cap.cancelRetake': '取消重拍',
    'cap.retakeHint': '重拍这一页：按快门即替换，返回则不改',
    'cap.retakeTitle': '{name} · 重拍第 {n} 页',
    'cap.retakeCount': '替换第 {n} 页',
    'cap.count': '{n} 页',
    'cap.noCam': '这个浏览器不支持摄像头，试试“导入”',
    'cap.openFail': '打不开摄像头：{msg}。可以用“导入”选照片。',
    'cap.notReady': '摄像头还没准备好',
    'cap.noPage': '这一帧没认出页面，稳住手机再点一次',
    'cap.frameFail': 'AI 框选用不了（{msg}），手动拖一下框',
    'cap.tooSmall': '框太小了，拉大一点',
    'cap.replaced': '已替换这一页，接着确认一下',
    'cap.replaceFail': '替换失败，再拍一张试试',
    'cap.replacing': '正在替换…',
    'cap.uploadFail': '上传失败，点缩略图重试',
    'cap.uploading': '上传中',
    'cap.failed': '失败',
    'cap.readFail': '这张读不了：{name}',
    'cap.leavePending': '还有 {n} 页没传完，确定结束？',
    'cap.leaveBack': '还有页面没传完，确定返回？',

    'book.continue': '继续拍',
    'book.pages': '页面',
    'book.export': '导出 PDF',
    'book.delete': '删除本书',
    'book.searchPh': '在书里搜文字（先识别）',
    'book.search': '搜',
    'book.ocrAll': '识别全书',
    'book.stop': '停止',
    'book.ocrAllDone': '已全部识别',
    'book.ocrResume': '继续识别（{done}/{total}）',
    'book.ocrStatus': '{done}/{total} 页有文字层',
    'book.ocrLoading': '加载识别模型…',
    'book.ocrStopping': '正在停下…',
    'book.ocrRunning': '识别中 {done}/{total} · 第 {n} 页 · 这页 {s}s{avg}',
    'book.ocrSkip': '第 {n} 页没认出来，跳过（{done}/{total}{avg}）',
    'book.ocrAvg': ' · 均 {s}s/页',
    'book.ocrStopped': '已停止，识别了 {n} 页',
    'book.ocrFinished': '识别完 {n} 页（均 {s}s/页），{failed} 页没认出文字',
    'book.ocrFinishedOk': '识别完 {n} 页 · 均 {s}s/页',
    'book.ocrAllDoneToast': '这些页都已经识别过了',
    'book.ocrFail': '识别失败',
    'book.empty1': '这本书还没有页面。',
    'book.empty2': '点右上角“继续拍”开始。',
    'book.state.done': '已处理',
    'book.state.todo': '待处理',
    'book.delPage': '删除这一页',
    'book.delPageAsk': '删除第 {n} 页？',
    'book.delBookAsk': '删除《{name}》及全部页面？不可恢复。',
    'book.ocrTag': '文',
    'book.ocrTagTip': '已识别 {n} 字',
    'book.noText': '这本书还没有文字层，先点「识别全书」',
    'book.searchHits': '「{q}」命中 {n} 处，在 {pages} 页里（共扫过 {scanned} 页）',
    'book.searchNone': '「{q}」没搜到（共扫过 {scanned} 页）',
    'book.searchFail': '搜索失败',
    'hit.tip': '第 {n} 页 · {c} 处命中 · 点任意处关闭',
    'hit.close': '点任意处关闭',

    'ed.skip': '跳过',
    'ed.confirm': '确认，下一张',
    'ed.busy': '处理中…',
    'ed.sub': '第 {i} / {n} 页',
    'ed.subDone': '第 {i} / {n} 页 · 已处理',
    'ed.subConfirm': '第 {i} / {n} 页 · 调整待确认',
    'ed.filter': '滤镜',
    'ed.filter.original': '原图',
    'ed.filter.enhance': '增强',
    'ed.filter.bw': '黑白',
    'ed.shadow': '去阴影 / 亮度',
    'ed.preview': '预览',
    'ed.tapZoom': '· 点图放大',
    'ed.zoomTitle': '点击放大看细节',
    'ed.saved': '已保存调整',
    'ed.auto': 'AI 找边',
    'ed.retake': '重拍本张',
    'ed.retakeTitle': '重新拍这一页，拍完替换掉当前这张',
    'ed.rotate': '旋转 90°',
    'ed.rotateTitle': '旋转 90°，方向会记住',
    'ed.reset': '重置四角',
    'ed.resetTitle': '把四角退回整页满幅',
    'ed.split': '切成两页',
    'ed.keys': '← → 切页 · Enter 确认 · 拖动四角微调',
    'ed.size': '预览 {w}×{h}，成图约 {W}×{H}',
    'ed.sizeFail': '预览失败，四角可能重叠了',
    'ed.saveFail': '保存调整失败',
    'ed.zoomFail': '放大失败',
    'ed.allDone': '这本书都处理完了，可以去导出',
    'ed.busyPage': '正在生成页面…',
    'ed.pageSaved': '第 {n} 页已保存 · {w}×{h}',
    'ed.pageSaveFail': '保存失败',
    'ed.splitAsk': '把这一页按中线切成左右两页？切完这一页会成为左页。',
    'ed.splitting': '正在切分…',
    'ed.splitDone': '已切成两页',
    'ed.splitFail': '切分失败',
    'ed.lightboxTip': '再点一下关闭',

    'edge.step1': '原图',
    'edge.step2': '去阴影后',
    'edge.step3': '经典边缘',
    'edge.autoRunning': '自动找边…',
    'edge.autoStep': '自动找边：第 {n}/3 次（{name}）…',
    'edge.autoNone': '没找到明显页边（可能这页已经是整页），要再试可点「AI 找边」',
    'edge.autoOk': '已自动找边（第 {n} 次：{name}），不满意点「重置四角」',
    'edge.runStep': 'AI 找边：第 {n}/3 次（{name}）…',
    'edge.ok': '已吸附到页面边缘（第 {n} 次：{name}）',
    'edge.none': '原图、去阴影、经典边缘都没找到页边，拖一下四角手动框',
    'edge.fail': '找边失败，拖一下四角手动框',
    'edge.noneToast': '没找到页边，手动拖四角吧',
    'edge.reason.out': '框跑到画面外了',
    'edge.reason.full': '页边就是满幅，保持不变',
    'edge.reason.small': '只认出中间一块，保持不变',
    'edge.reason.tiny': '认出来的框太小，保持不变',

    'new.title': '新建书本',
    'new.name': '书名',
    'new.aspect': '开本',
    'new.aspect.34': '3:4 竖版',
    'new.aspect.a4': 'A4',
    'new.aspect.23': '2:3 竖版（32 开）',
    'new.aspect.16': '16 开',
    'new.aspect.11': '1:1 方图',
    'new.filter': '默认滤镜',
    'new.create': '创建并开始拍',
    'new.creating': '正在创建…',
    'new.fail': '创建失败',

    'ex.title': '导出 PDF',
    'ex.paper': '纸张',
    'ex.paper.a4': 'A4 统一（推荐）',
    'ex.paper.original': '逐页原始尺寸',
    'ex.quality': '质量',
    'ex.q.draft': '草稿（小、快）',
    'ex.q.standard': '标准',
    'ex.q.high': '高清（大、慢）',
    'ex.name': '文件名',
    'ex.ocr': '写字图层（可搜索、能选中复制，逐页识别，慢一些）',
    'ex.start': '开始导出',
    'ex.pending': '还有 {n} 页没处理，会用原图直接导出。',
    'ex.ready': '全部页面都已处理。',
    'ex.desktopOnly': '导出只在电脑上做，屏幕大一点更好操作',
    'ex.loadingModel': '正在加载识别模型…',
    'ex.building': '正在生成 PDF {done}/{total}',
    'ex.done': '已生成 {name}（{mb} MB）',
    'ex.cancelled': '已取消导出',
    'ex.fail': '导出失败',
    'ex.ocrLine': '第 {n} 页识别中 {line}/{lines} 行',

    'set.title': '设置',
    'set.author': '默认作者（写进 PDF 属性，可留空）',
    'set.quality': '默认质量',
    'set.lang': '语言 / Language',
    'set.logout': '退出登录',
  },

  en: {
    'common.back': 'Back',
    'common.cancel': 'Cancel',
    'common.ok': 'OK',
    'common.err': 'Something went wrong',
    'common.done': 'Done',
    'common.page': 'Page {n}',
    'err.http': 'Request failed ({status})',
    'err.model': 'Cannot load the model ({status})',
    'err.dict': 'Cannot load the character map ({status})',
    'err.image': 'Cannot read the image ({status})',
    'err.encode': 'Encoding failed',

    'login.tip': 'Enter the access code. It is printed in the server window and stored in books/.access.',
    'login.pass': 'Access code',
    'login.enter': 'Enter',
    'login.bad': 'Wrong access code',
    'login.ca':
      'First time on a phone: <a href="/ca.crt">download the certificate</a> and trust it as a root CA, otherwise the browser will not allow the camera.',

    'net.on': 'Connected',
    'net.off': 'Offline',

    'lib.mine': 'My books',
    'lib.new': '＋ New book',
    'lib.empty1': 'No books yet.',
    'lib.empty2': 'Create a book, then start shooting.',
    'lib.emptyBook': 'Empty',
    'lib.meta': '{pages} pages · {done} done',
    'lib.rename': 'Rename',
    'lib.renamePrompt': 'New title',
    'lib.total': '{n} pages',
    'lib.progress': '{done}/{total} done',

    'cap.single': 'Single',
    'cap.double': 'Spread',
    'cap.auto': 'AI frame',
    'cap.autoTitle': 'Tap to snap the frame onto the page in view',
    'cap.recognizing': 'Detecting {n}/3…',
    'cap.hint': 'Drag a corner to resize · drag inside to move · tap AI frame to snap',
    'cap.import': 'Import',
    'cap.importTitle': 'Import from photos',
    'cap.shutter': 'Shutter',
    'cap.flip': 'Switch camera',
    'cap.done': 'Done',
    'cap.cancelRetake': 'Cancel retake',
    'cap.retakeHint': 'Retake this page: the shutter replaces it, going back changes nothing',
    'cap.retakeTitle': '{name} · retake page {n}',
    'cap.retakeCount': 'Replacing page {n}',
    'cap.count': '{n} pages',
    'cap.noCam': 'This browser has no camera support — try "Import"',
    'cap.openFail': 'Cannot open the camera: {msg}. You can pick photos with "Import".',
    'cap.notReady': 'Camera is not ready yet',
    'cap.noPage': 'No page found in this frame — hold steady and tap again',
    'cap.frameFail': 'AI frame failed ({msg}), drag the frame manually',
    'cap.tooSmall': 'Frame is too small — make it bigger',
    'cap.replaced': 'Page replaced — check it over',
    'cap.replaceFail': 'Replace failed, take another shot',
    'cap.replacing': 'Replacing…',
    'cap.uploadFail': 'Upload failed, tap the thumbnail to retry',
    'cap.uploading': 'Uploading',
    'cap.failed': 'Failed',
    'cap.readFail': 'Cannot read this file: {name}',
    'cap.leavePending': '{n} page(s) still uploading — finish anyway?',
    'cap.leaveBack': 'Pages are still uploading — leave anyway?',

    'book.continue': 'Keep shooting',
    'book.pages': 'Pages',
    'book.export': 'Export PDF',
    'book.delete': 'Delete book',
    'book.searchPh': 'Search text in this book (recognize first)',
    'book.search': 'Go',
    'book.ocrAll': 'Recognize all',
    'book.stop': 'Stop',
    'book.ocrAllDone': 'All recognized',
    'book.ocrResume': 'Resume ({done}/{total})',
    'book.ocrStatus': '{done}/{total} pages with text',
    'book.ocrLoading': 'Loading OCR model…',
    'book.ocrStopping': 'Stopping…',
    'book.ocrRunning': 'Recognizing {done}/{total} · page {n} · {s}s this page{avg}',
    'book.ocrSkip': 'Page {n} not recognized, skipped ({done}/{total}{avg})',
    'book.ocrAvg': ' · avg {s}s/page',
    'book.ocrStopped': 'Stopped after {n} pages',
    'book.ocrFinished': 'Recognized {n} pages (avg {s}s/page), {failed} failed',
    'book.ocrFinishedOk': 'Recognized {n} pages · avg {s}s/page',
    'book.ocrAllDoneToast': 'These pages are already recognized',
    'book.ocrFail': 'Recognition failed',
    'book.empty1': 'This book has no pages yet.',
    'book.empty2': 'Tap "Keep shooting" in the top right to start.',
    'book.state.done': 'Done',
    'book.state.todo': 'To do',
    'book.delPage': 'Delete this page',
    'book.delPageAsk': 'Delete page {n}?',
    'book.delBookAsk': 'Delete "{name}" and all its pages? This cannot be undone.',
    'book.ocrTag': 'T',
    'book.ocrTagTip': '{n} characters recognized',
    'book.noText': 'This book has no text layer yet — run "Recognize all" first',
    'book.searchHits': '"{q}" — {n} hits on {pages} page(s) (scanned {scanned})',
    'book.searchNone': '"{q}" — no hits (scanned {scanned} pages)',
    'book.searchFail': 'Search failed',
    'hit.tip': 'Page {n} · {c} hits · tap anywhere to close',
    'hit.close': 'Tap anywhere to close',

    'ed.skip': 'Skip',
    'ed.confirm': 'Confirm & next',
    'ed.busy': 'Working…',
    'ed.sub': 'Page {i} / {n}',
    'ed.subDone': 'Page {i} / {n} · done',
    'ed.subConfirm': 'Page {i} / {n} · changes pending',
    'ed.filter': 'Filter',
    'ed.filter.original': 'Original',
    'ed.filter.enhance': 'Enhance',
    'ed.filter.bw': 'B&W',
    'ed.shadow': 'Shadow removal / brightness',
    'ed.preview': 'Preview',
    'ed.tapZoom': '· tap to zoom',
    'ed.zoomTitle': 'Click to zoom in',
    'ed.saved': 'Adjustments saved',
    'ed.auto': 'AI edges',
    'ed.retake': 'Retake',
    'ed.retakeTitle': 'Shoot this page again and replace the current one',
    'ed.rotate': 'Rotate 90°',
    'ed.rotateTitle': 'Rotate 90°; the direction is remembered',
    'ed.reset': 'Reset',
    'ed.resetTitle': 'Reset the corners back to the whole image',
    'ed.split': 'Split in two',
    'ed.keys': '← → pages · Enter confirm · drag corners to fine-tune',
    'ed.size': 'Preview {w}×{h}, output about {W}×{H}',
    'ed.sizeFail': 'Preview failed — corners may overlap',
    'ed.saveFail': 'Saving adjustments failed',
    'ed.zoomFail': 'Zoom failed',
    'ed.allDone': 'This book is done — time to export',
    'ed.busyPage': 'Rendering page…',
    'ed.pageSaved': 'Page {n} saved · {w}×{h}',
    'ed.pageSaveFail': 'Save failed',
    'ed.splitAsk': 'Split this page into left/right halves? This page becomes the left one.',
    'ed.splitting': 'Splitting…',
    'ed.splitDone': 'Split into two pages',
    'ed.splitFail': 'Split failed',
    'ed.lightboxTip': 'Tap again to close',

    'edge.step1': 'original',
    'edge.step2': 'shadow removed',
    'edge.step3': 'classic edges',
    'edge.autoRunning': 'Auto edge detection…',
    'edge.autoStep': 'Auto detect: try {n}/3 ({name})…',
    'edge.autoNone': 'No clear page edge (this page may already be the full page) — tap "AI edges" to retry',
    'edge.autoOk': 'Auto detected ({n}: {name}) — tap "Reset corners" if it is wrong',
    'edge.runStep': 'AI edges: try {n}/3 ({name})…',
    'edge.ok': 'Snapped to the page edge ({n}: {name})',
    'edge.none': 'Original, shadow-removed and classic detection all failed — drag the corners',
    'edge.fail': 'Edge detection failed — drag the corners',
    'edge.noneToast': 'No page edge found, drag the corners',
    'edge.reason.out': 'Corners fell outside the image',
    'edge.reason.full': 'Page edge already full-frame, unchanged',
    'edge.reason.small': 'Only the middle block was found, unchanged',
    'edge.reason.tiny': 'Detected box is too small, unchanged',

    'new.title': 'New book',
    'new.name': 'Title',
    'new.aspect': 'Page size',
    'new.aspect.34': '3:4 portrait',
    'new.aspect.a4': 'A4',
    'new.aspect.23': '2:3 portrait (32mo)',
    'new.aspect.16': '16mo',
    'new.aspect.11': '1:1 square',
    'new.filter': 'Default filter',
    'new.create': 'Create & start shooting',
    'new.creating': 'Creating…',
    'new.fail': 'Create failed',

    'ex.title': 'Export PDF',
    'ex.paper': 'Paper',
    'ex.paper.a4': 'Uniform A4 (recommended)',
    'ex.paper.original': 'Original size per page',
    'ex.quality': 'Quality',
    'ex.q.draft': 'Draft (small, fast)',
    'ex.q.standard': 'Standard',
    'ex.q.high': 'High (large, slow)',
    'ex.name': 'File name',
    'ex.ocr': 'Invisible text layer (searchable, selectable, page by page, slower)',
    'ex.start': 'Start export',
    'ex.pending': '{n} page(s) not processed yet — they will be exported from the raw image.',
    'ex.ready': 'All pages are processed.',
    'ex.desktopOnly': 'Export is done on a computer — a bigger screen helps',
    'ex.loadingModel': 'Loading OCR model…',
    'ex.building': 'Building PDF {done}/{total}',
    'ex.done': 'Saved {name} ({mb} MB)',
    'ex.cancelled': 'Export cancelled',
    'ex.fail': 'Export failed',
    'ex.ocrLine': 'Page {n}: recognizing line {line}/{lines}',

    'set.title': 'Settings',
    'set.author': 'Default author (written into PDF metadata, optional)',
    'set.quality': 'Default quality',
    'set.lang': '语言 / Language',
    'set.logout': 'Sign out',
  },
};

const STORE_KEY = 'ose.lang';

function pickLang() {
  // ?lang= 是明确的指令（分享链接、测试脚本都靠它），顺手记进 localStorage
  const query = new URLSearchParams(location.search).get('lang');
  if (query === 'zh' || query === 'en') {
    try {
      localStorage.setItem(STORE_KEY, query);
    } catch {}
    return query;
  }
  try {
    const saved = localStorage.getItem(STORE_KEY);
    if (saved === 'zh' || saved === 'en') return saved;
  } catch {}
  const nav = (navigator.language || 'zh').toLowerCase();
  return nav.startsWith('zh') ? 'zh' : 'en';
}

let lang = pickLang();

export const getLang = () => lang;

export function setLang(next) {
  if (next !== 'zh' && next !== 'en') return;
  lang = next;
  try {
    localStorage.setItem(STORE_KEY, next);
  } catch {}
  document.documentElement.lang = next === 'zh' ? 'zh-CN' : 'en';
}

/** 取文案，缺 key 时回退中文，再回退 key 本身。 */
export function t(key, vars) {
  const raw = DICT[lang]?.[key] ?? DICT.zh[key] ?? key;
  if (!vars) return raw;
  return raw.replace(/\{(\w+)\}/g, (match, name) => (vars[name] === undefined ? match : String(vars[name])));
}

/** 把 index.html 里标了 data-i18n* 的静态文案刷成本地语言。 */
export function applyStatic(root = document) {
  root.querySelectorAll('[data-i18n]').forEach((el) => {
    el.textContent = t(el.dataset.i18n);
  });
  root.querySelectorAll('[data-i18n-html]').forEach((el) => {
    el.innerHTML = t(el.dataset.i18nHtml);
  });
  root.querySelectorAll('[data-i18n-title]').forEach((el) => {
    el.title = t(el.dataset.i18nTitle);
  });
  root.querySelectorAll('[data-i18n-ph]').forEach((el) => {
    el.placeholder = t(el.dataset.i18nPh);
  });
  root.querySelectorAll('[data-i18n-aria]').forEach((el) => {
    el.setAttribute('aria-label', t(el.dataset.i18nAria));
  });
  root.querySelectorAll('[data-i18n-label]').forEach((el) => {
    // <label> 里常带子元素（input/select），只换第一个文本节点
    const first = Array.from(el.childNodes).find((node) => node.nodeType === Node.TEXT_NODE && node.textContent.trim());
    if (first) first.textContent = ` ${t(el.dataset.i18nLabel)} `;
  });
}

/** 启动时调一次：定语言、刷静态文案。 */
export function initI18n() {
  setLang(lang);
  applyStatic();
}