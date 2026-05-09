/* ===== PDF 笔记 — 核心逻辑 ===== */

// ---------- DOM 引用 ----------
const listView = document.getElementById('list-view');
const pdfView = document.getElementById('pdf-view');
const docList = document.getElementById('doc-list');
const listEmpty = document.getElementById('list-empty');
const docNameEl = document.getElementById('doc-name');
const pagesContainer = document.getElementById('pages-container');
const viewer = document.getElementById('viewer');
const fileInput = document.getElementById('file-input');
const pageInfo = document.getElementById('page-info');

const btnNewDoc = document.getElementById('btn-new-doc');
const btnBack = document.getElementById('btn-back');
const btnPen = document.getElementById('btn-pen');
const btnEraser = document.getElementById('btn-eraser');
const btnHighlighter = document.getElementById('btn-highlighter');
const btnHand = document.getElementById('btn-hand');
const colorPicker = document.getElementById('color-picker');
const lineWidth = document.getElementById('line-width');
const btnUndo = document.getElementById('btn-undo');
const btnExport = document.getElementById('btn-export');
const btnZoomIn = document.getElementById('btn-zoom-in');
const btnZoomOut = document.getElementById('btn-zoom-out');
const zoomLevelEl = document.getElementById('zoom-level');

// ---------- IndexedDB ----------
const DB_NAME = 'pdf-notes';
const DB_VER = 1;

function openDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VER);
    req.onupgradeneeded = () => {
      req.result.createObjectStore('docs', { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function dbPut(doc) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('docs', 'readwrite');
    tx.objectStore('docs').put(doc);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function dbGet(id) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('docs', 'readonly');
    const req = tx.objectStore('docs').get(id);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function dbGetAll() {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('docs', 'readonly');
    const req = tx.objectStore('docs').getAll();
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function dbDelete(id) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('docs', 'readwrite');
    tx.objectStore('docs').delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

// ---------- Toast ----------
function toast(msg) {
  let el = document.getElementById('toast');
  if (!el) {
    el = document.createElement('div');
    el.id = 'toast';
    document.body.appendChild(el);
  }
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(el._t);
  el._t = setTimeout(() => el.classList.remove('show'), 1800);
}

// ---------- PDF.js ----------
pdfjsLib.GlobalWorkerOptions.workerSrc = 'lib/pdf.worker.min.js';

// ---------- 当前会话状态 ----------
let currentDocId = null;
let currentDocName = '';
let pdfDoc = null;
let totalPages = 0;
let currentTool = 'pen';
let drawMode = false; // false=滚动模式, true=标注模式
let penSize = 4;
let penColor = '#e74c3c';
let eraserSize = 8;
let highlighterSize = 12;
let highlighterColor = '#FFEB3B';
let zoomLevel = 1;
const ZOOM_MIN = 0.3;
const ZOOM_MAX = 3.0;
const ZOOM_STEP = 0.1;
let isDrawing = false;
let lastX = 0, lastY = 0;
// 指针追踪
let activePointerId = null;
let pointerIsPen = false;
let scrollStartY = 0, scrollStartTop = 0;
let pinchPtrs = {};
let pinchStartDist = 0;
let pinchStartZoom = 1;
let autoSaveTimer = null;
let activeAnnoCanvas = null;
let lastEditedPageKey = null;
let lastEditedLayer = 'anno'; // 'anno' | 'hl'
const pageWrappers = [];
const undoStacks = {};
const hlUndoStacks = {};
const MAX_UNDO = 30;

// 橡皮擦光标
const eraserCursor = document.createElement('div');
eraserCursor.id = 'eraser-cursor';
document.body.appendChild(eraserCursor);

function showEraserCursor(e) {
  if (currentTool !== 'eraser') return;
  const x = e.touches ? e.touches[0].clientX : e.clientX;
  const y = e.touches ? e.touches[0].clientY : e.clientY;
  const size = eraserSize * 2.5 * zoomLevel;
  eraserCursor.style.width = size + 'px';
  eraserCursor.style.height = size + 'px';
  eraserCursor.style.left = (x - size / 2) + 'px';
  eraserCursor.style.top = (y - size / 2) + 'px';
  eraserCursor.style.display = 'block';
}

function hideEraserCursor() {
  eraserCursor.style.display = 'none';
}

// ---------- 工具切换 ----------
function applyTool(ctx) {
  ctx.globalAlpha = 1;
  if (currentTool === 'pen') {
    ctx.globalCompositeOperation = 'source-over';
    ctx.strokeStyle = colorPicker.value;
    ctx.lineWidth = penSize;
  } else if (currentTool === 'highlighter') {
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 0.35;
    ctx.strokeStyle = colorPicker.value;
    ctx.lineWidth = highlighterSize;
  } else {
    ctx.globalCompositeOperation = 'destination-out';
    ctx.lineWidth = eraserSize * 2.5;
  }
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
}

function setMode(mode) {
  drawMode = (mode === 'pen' || mode === 'eraser' || mode === 'highlighter');
  if (drawMode) {
    currentTool = mode;
    pagesContainer.classList.remove('scroll-mode');
  } else {
    pagesContainer.classList.add('scroll-mode');
  }
  if (mode === 'pen') { lineWidth.value = penSize; colorPicker.value = penColor; }
  else if (mode === 'eraser') lineWidth.value = eraserSize;
  else if (mode === 'highlighter') { lineWidth.value = highlighterSize; colorPicker.value = highlighterColor; }
  if (mode !== 'eraser') hideEraserCursor();
  btnPen.classList.toggle('active', mode === 'pen');
  btnEraser.classList.toggle('active', mode === 'eraser');
  btnHighlighter.classList.toggle('active', mode === 'highlighter');
  btnHand.classList.toggle('active', mode === 'hand');
}

btnHand.addEventListener('click', () => setMode('hand'));
btnPen.addEventListener('click', () => setMode('pen'));
btnEraser.addEventListener('click', () => setMode('eraser'));
btnHighlighter.addEventListener('click', () => setMode('highlighter'));
colorPicker.addEventListener('input', () => {
  if (currentTool === 'pen') penColor = colorPicker.value;
  else if (currentTool === 'highlighter') highlighterColor = colorPicker.value;
  setMode(currentTool);
});
lineWidth.addEventListener('change', () => {
  if (currentTool === 'pen') penSize = parseInt(lineWidth.value);
  else if (currentTool === 'eraser') eraserSize = parseInt(lineWidth.value);
  else if (currentTool === 'highlighter') highlighterSize = parseInt(lineWidth.value);
  setMode(currentTool);
});

// ---------- 缩放 ----------
function applyZoom() {
  pagesContainer.style.transform = `scale(${zoomLevel})`;
  zoomLevelEl.textContent = Math.round(zoomLevel * 100) + '%';
  btnZoomIn.disabled = zoomLevel >= ZOOM_MAX;
  btnZoomOut.disabled = zoomLevel <= ZOOM_MIN;
}

function zoomIn() {
  zoomLevel = Math.min(ZOOM_MAX, zoomLevel + ZOOM_STEP);
  applyZoom();
}

function zoomOut() {
  zoomLevel = Math.max(ZOOM_MIN, zoomLevel - ZOOM_STEP);
  applyZoom();
}

btnZoomIn.addEventListener('click', zoomIn);
btnZoomOut.addEventListener('click', zoomOut);

// 双指捏合缩放
let pinchDist0 = 0;
let pinchZoom0 = 1;

viewer.addEventListener('touchstart', (e) => {
  if (drawMode || e.touches.length !== 2) return;
  const dx = e.touches[0].clientX - e.touches[1].clientX;
  const dy = e.touches[0].clientY - e.touches[1].clientY;
  pinchDist0 = Math.hypot(dx, dy);
  pinchZoom0 = zoomLevel;
}, { passive: true });

viewer.addEventListener('touchmove', (e) => {
  if (drawMode || e.touches.length !== 2 || pinchDist0 === 0) return;
  e.preventDefault();
  const dx = e.touches[0].clientX - e.touches[1].clientX;
  const dy = e.touches[0].clientY - e.touches[1].clientY;
  const dist = Math.hypot(dx, dy);
  const scale = dist / pinchDist0;
  zoomLevel = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, pinchZoom0 * scale));
  applyZoom();
}, { passive: false });

viewer.addEventListener('touchend', (e) => {
  if (e.touches.length < 2) pinchDist0 = 0;
});

// ---------- 标注存储 ----------
function getPageKey(canvas) { return 'page_' + canvas.dataset.page; }

function saveSnapshot(canvas) {
  const isHL = canvas.classList.contains('hl-canvas');
  const key = isHL ? 'hl_page_' + canvas.dataset.page : 'page_' + canvas.dataset.page;
  const stacks = isHL ? hlUndoStacks : undoStacks;
  if (!stacks[key]) stacks[key] = [];
  const ctx = canvas.getContext('2d');
  const stack = stacks[key];
  stack.push(ctx.getImageData(0, 0, canvas.width, canvas.height));
  if (stack.length > MAX_UNDO) stack.shift();
  lastEditedPageKey = key;
  lastEditedLayer = isHL ? 'hl' : 'anno';
}

// ---------- ImageData ↔ data URL ----------
function imageDataToDataURL(imageData) {
  const c = document.createElement('canvas');
  c.width = imageData.width;
  c.height = imageData.height;
  c.getContext('2d').putImageData(imageData, 0, 0);
  return c.toDataURL('image/png');
}

async function dataURLToImage(imgEl, dataURL) {
  return new Promise((resolve, reject) => {
    imgEl.onload = () => resolve();
    imgEl.onerror = () => reject(new Error('image load failed'));
    imgEl.src = dataURL;
  });
}

// ---------- 撤销 ----------
btnUndo.addEventListener('click', () => {
  const key = lastEditedPageKey;
  if (!key) return;
  const isHL = lastEditedLayer === 'hl';
  const stacks = isHL ? hlUndoStacks : undoStacks;
  const stack = stacks[key];
  if (stack && stack.length > 0) {
    stack.pop();
    const pw = pageWrappers.find(p => {
      const c = isHL ? p.hlCanvas : p.annoCanvas;
      return (isHL ? 'hl_page_' + c.dataset.page : 'page_' + c.dataset.page) === key;
    });
    if (pw) {
      const canvas = isHL ? pw.hlCanvas : pw.annoCanvas;
      const ctx = canvas.getContext('2d');
      if (stack.length > 0) {
        ctx.putImageData(stack[stack.length - 1], 0, 0);
      } else {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
      }
    }
    scheduleAutoSave();
  }
});

// ---------- 自动保存 ----------
function collectAnnotations() {
  const result = {};
  for (const [key, stack] of Object.entries(undoStacks)) {
    if (stack.length > 0) result[key] = imageDataToDataURL(stack[stack.length - 1]);
  }
  return result;
}

function collectHighlights() {
  const result = {};
  for (const [key, stack] of Object.entries(hlUndoStacks)) {
    if (stack.length > 0) result[key] = imageDataToDataURL(stack[stack.length - 1]);
  }
  return result;
}

function getLatestImageData(pageNum) {
  const key = 'page_' + pageNum;
  const stack = undoStacks[key];
  if (stack && stack.length > 0) return stack[stack.length - 1];
  return null;
}

function getLatestHLImageData(pageNum) {
  const key = 'hl_page_' + pageNum;
  const stack = hlUndoStacks[key];
  if (stack && stack.length > 0) return stack[stack.length - 1];
  return null;
}

function scheduleAutoSave() {
  clearTimeout(autoSaveTimer);
  autoSaveTimer = setTimeout(() => doAutoSave(), 400);
}

async function doAutoSave() {
  if (!currentDocId || !pdfDoc) return;
  try {
    const doc = await dbGet(currentDocId);
    if (!doc) return;
    doc.annotations = collectAnnotations();
    doc.highlights = collectHighlights();
    doc.currentPage = currentPage;
    doc.lastModified = Date.now();
    await dbPut(doc);
  } catch (e) { /* 静默保存 */ }
}

// ---------- PDF 全页渲染 ----------
async function renderAllPages() {
  if (!pdfDoc) return;
  pagesContainer.innerHTML = '';
  pageWrappers.length = 0;

  for (let i = 1; i <= totalPages; i++) {
    const page = await pdfDoc.getPage(i);
    const vp = page.getViewport({ scale: 1.5 });
    const w = Math.floor(vp.width), h = Math.floor(vp.height);

    const wrapper = document.createElement('div');
    wrapper.className = 'page-wrapper';
    wrapper.style.width = w + 'px';
    wrapper.style.height = h + 'px';

    const pdfC = document.createElement('canvas');
    pdfC.className = 'pdf-canvas';
    pdfC.width = w; pdfC.height = h;

    const hlC = document.createElement('canvas');
    hlC.className = 'hl-canvas';
    hlC.dataset.page = i;
    hlC.width = w; hlC.height = h;

    const annoC = document.createElement('canvas');
    annoC.className = 'anno-canvas';
    annoC.dataset.page = i;
    annoC.width = w; annoC.height = h;

    wrapper.appendChild(pdfC);
    wrapper.appendChild(hlC);
    wrapper.appendChild(annoC);
    pagesContainer.appendChild(wrapper);

    // 渲染 PDF
    const pdfCtx = pdfC.getContext('2d');
    await page.render({ canvasContext: pdfCtx, viewport: vp }).promise;

    // 恢复标注
    const key = 'page_' + i;
    const stack = undoStacks[key];
    if (stack && stack.length > 0) {
      annoC.getContext('2d').putImageData(stack[stack.length - 1], 0, 0);
    }
    // 恢复荧光笔
    const hlKey = 'hl_page_' + i;
    const hlStack = hlUndoStacks[hlKey];
    if (hlStack && hlStack.length > 0) {
      hlC.getContext('2d').putImageData(hlStack[hlStack.length - 1], 0, 0);
    }

    // 绑定 Pointer Events（统一挂在顶层 annoC 上）
    annoC.addEventListener('pointerdown', onPointerDown);
    annoC.addEventListener('pointermove', onPointerMove);
    annoC.addEventListener('pointerup', onPointerUp);
    annoC.addEventListener('pointercancel', onPointerUp);
    annoC.addEventListener('pointerleave', onPointerUp);

    pageWrappers.push({ el: wrapper, pdfCanvas: pdfC, hlCanvas: hlC, annoCanvas: annoC, pageNum: i });
  }

  updateVisiblePage();
}

// 根据滚动位置更新页面指示器
function updateVisiblePage() {
  if (pageWrappers.length === 0) return;
  let best = pageWrappers[0];
  let bestArea = 0;
  const vRect = viewer.getBoundingClientRect();
  for (const pw of pageWrappers) {
    const r = pw.el.getBoundingClientRect();
    const top = Math.max(r.top, vRect.top);
    const bottom = Math.min(r.bottom, vRect.bottom);
    const area = Math.max(0, bottom - top);
    if (area > bestArea) { bestArea = area; best = pw; }
  }
  pageInfo.textContent = best.pageNum + ' / ' + totalPages;
}

viewer.addEventListener('scroll', () => {
  requestAnimationFrame(updateVisiblePage);
}, { passive: true });

// ---------- 绘图事件（Pointer Events）----------
function getDrawTargets(annoCanvas) {
  const pw = pageWrappers.find(p => p.annoCanvas === annoCanvas);
  if (!pw) return [annoCanvas];
  if (currentTool === 'highlighter') return [pw.hlCanvas];
  if (currentTool === 'eraser') return [pw.hlCanvas, pw.annoCanvas];
  return [pw.annoCanvas];
}

function getPos(e) {
  const canvas = activeAnnoCanvas;
  if (!canvas) return { x: 0, y: 0 };
  const rect = canvas.getBoundingClientRect();
  const sx = canvas.width / rect.width;
  const sy = canvas.height / rect.height;
  return { x: (e.clientX - rect.left) * sx, y: (e.clientY - rect.top) * sy };
}

function onPointerDown(e) {
  if (!pdfDoc || !drawMode) return;

  if (e.pointerType === 'pen' || e.pointerType === 'mouse') {
    // 笔/鼠标 → 绘图
    e.preventDefault();
    e.target.setPointerCapture(e.pointerId);
    activeAnnoCanvas = e.target;
    activePointerId = e.pointerId;
    pointerIsPen = true;
    const targets = getDrawTargets(activeAnnoCanvas);
    isDrawing = true;
    const pos = getPos(e);
    lastX = pos.x; lastY = pos.y;
    for (const c of targets) {
      const ctx = c.getContext('2d');
      applyTool(ctx);
      ctx.beginPath();
      ctx.moveTo(lastX, lastY);
    }
    showEraserCursor(e);
  } else if (e.pointerType === 'touch') {
    // 手指 → 滚动/捏合
    pinchPtrs[e.pointerId] = { x: e.clientX, y: e.clientY };
    const ids = Object.keys(pinchPtrs);
    if (ids.length === 1) {
      // 单指：记录滚动起点
      activePointerId = e.pointerId;
      pointerIsPen = false;
      scrollStartY = e.clientY;
      scrollStartTop = viewer.scrollTop;
    } else if (ids.length === 2) {
      // 双指：记录捏合起点
      const pts = Object.values(pinchPtrs);
      pinchStartDist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      pinchStartZoom = zoomLevel;
    }
  }
}

function onPointerMove(e) {
  if (!pdfDoc || !drawMode) return;

  if (pointerIsPen && isDrawing && e.pointerId === activePointerId) {
    // 笔绘图
    e.preventDefault();
    const targets = getDrawTargets(activeAnnoCanvas);
    const pos = getPos(e);
    for (const c of targets) {
      const ctx = c.getContext('2d');
      ctx.lineTo(pos.x, pos.y);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(pos.x, pos.y);
    }
    lastX = pos.x; lastY = pos.y;
    showEraserCursor(e);
  } else if (!pointerIsPen && e.pointerType === 'touch') {
    if (!(e.pointerId in pinchPtrs)) return;
    pinchPtrs[e.pointerId] = { x: e.clientX, y: e.clientY };
    const pts = Object.values(pinchPtrs);
    if (pts.length >= 2) {
      // 双指捏合缩放
      const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      if (pinchStartDist > 0) {
        zoomLevel = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, pinchStartZoom * dist / pinchStartDist));
        applyZoom();
      }
    } else if (e.pointerId === activePointerId) {
      // 单指滚动
      viewer.scrollTop = scrollStartTop - (e.clientY - scrollStartY);
    }
  }
}

function onPointerUp(e) {
  if (pointerIsPen && e.pointerId === activePointerId) {
    // 结束笔绘图
    if (isDrawing) {
      isDrawing = false;
      const targets = getDrawTargets(activeAnnoCanvas);
      for (const c of targets) {
        c.getContext('2d').beginPath();
        saveSnapshot(c);
      }
      scheduleAutoSave();
    }
    activeAnnoCanvas = null;
    activePointerId = null;
    hideEraserCursor();
  } else if (e.pointerType === 'touch') {
    delete pinchPtrs[e.pointerId];
    if (Object.keys(pinchPtrs).length === 0) {
      activePointerId = null;
    }
  }
}

// ---------- 导出 ----------
btnExport.addEventListener('click', async () => {
  if (!pdfDoc) return;
  if (!window.jspdf || !window.jspdf.jsPDF) {
    toast('jsPDF 库加载失败，请检查网络');
    return;
  }
  btnExport.style.opacity = '0.5';
  try {
    const { jsPDF } = window.jspdf;
    const outPdf = new jsPDF({ unit: 'pt', format: 'a4', compress: true });
    for (let i = 1; i <= totalPages; i++) {
      const page = await pdfDoc.getPage(i);
      const vp = page.getViewport({ scale: 1.5 });
      const w = vp.width, h = vp.height;
      const tmp = document.createElement('canvas');
      tmp.width = w; tmp.height = h;
      const tCtx = tmp.getContext('2d');
      await page.render({ canvasContext: tCtx, viewport: vp }).promise;

      const hlImgData = getLatestHLImageData(i);
      if (hlImgData) {
        const hlTmp = document.createElement('canvas');
        hlTmp.width = w; hlTmp.height = h;
        hlTmp.getContext('2d').putImageData(hlImgData, 0, 0);
        tCtx.drawImage(hlTmp, 0, 0);
      }
      const imgData = getLatestImageData(i);
      if (imgData) {
        const aTmp = document.createElement('canvas');
        aTmp.width = w; aTmp.height = h;
        aTmp.getContext('2d').putImageData(imgData, 0, 0);
        tCtx.drawImage(aTmp, 0, 0);
      }
      const jpg = tmp.toDataURL('image/jpeg', 0.85);
      const pw = outPdf.internal.pageSize.getWidth();
      const ph = outPdf.internal.pageSize.getHeight();
      if (i > 1) outPdf.addPage();
      outPdf.addImage(jpg, 'JPEG', 0, 0, pw, ph);
    }
    outPdf.save((currentDocName || '笔记') + '_已批注.pdf');
    toast('导出完成');
  } catch (err) {
    console.error('导出错误:', err);
    toast('导出失败: ' + (err.message || '未知错误'));
  } finally {
    btnExport.style.opacity = '';
  }
});

// ========== 文档管理 ==========

// ---------- 新建 ----------
btnNewDoc.addEventListener('click', () => fileInput.click());

fileInput.addEventListener('change', async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  try {
  const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const buf = await file.arrayBuffer();

  const doc = {
    id,
    name: file.name.replace(/\.pdf$/i, ''),
    pdfData: buf,
    annotations: {},
    currentPage: 1,
    totalPages: 0,
    lastModified: Date.now(),
  };

  await dbPut(doc);
  fileInput.value = '';
  await openDocument(id);
  } catch (err) {
    console.error(err);
    toast('打开失败: ' + (err.message || '文件可能损坏'));
  }
});

// ---------- 打开文档 ----------
async function openDocument(id) {
  try {
  const doc = await dbGet(id);
  if (!doc) { toast('文档不存在'); return; }

  currentDocId = doc.id;
  currentDocName = doc.name;
  docNameEl.textContent = doc.name;

  // slice(0) 拷贝一份，避免 PDF.js 把原始 ArrayBuffer detach
  const data = new Uint8Array(doc.pdfData.slice(0));
  pdfDoc = await pdfjsLib.getDocument({ data }).promise;
  totalPages = pdfDoc.numPages;
  currentPage = doc.currentPage || 1;

  if (doc.totalPages !== totalPages) {
    doc.totalPages = totalPages;
    await dbPut(doc);
  }

  // 还原标注
  for (const key of Object.keys(undoStacks)) delete undoStacks[key];
  for (const key of Object.keys(hlUndoStacks)) delete hlUndoStacks[key];
  for (const [key, dataURL] of Object.entries(doc.annotations || {})) {
    undoStacks[key] = [];
    const img = new Image();
    await dataURLToImage(img, dataURL);
    const c = document.createElement('canvas');
    c.width = img.width; c.height = img.height;
    const ctx = c.getContext('2d');
    ctx.drawImage(img, 0, 0);
    undoStacks[key].push(ctx.getImageData(0, 0, img.width, img.height));
  }
  for (const [key, dataURL] of Object.entries(doc.highlights || {})) {
    hlUndoStacks[key] = [];
    const img = new Image();
    await dataURLToImage(img, dataURL);
    const c = document.createElement('canvas');
    c.width = img.width; c.height = img.height;
    const ctx = c.getContext('2d');
    ctx.drawImage(img, 0, 0);
    hlUndoStacks[key].push(ctx.getImageData(0, 0, img.width, img.height));
  }

  listView.style.display = 'none';
  pdfView.style.display = '';
  zoomLevel = 1;
  setMode('hand');
  renderAllPages();
  applyZoom();
  } catch (err) {
    console.error(err);
    toast('打开文档失败: ' + (err.message || '未知错误'));
  }
}

// ---------- 返回列表 ----------
btnBack.addEventListener('click', async () => {
  await doAutoSave();
  pdfView.style.display = 'none';
  listView.style.display = '';
  pdfDoc = null;
  currentDocId = null;
  for (const key of Object.keys(undoStacks)) delete undoStacks[key];
  for (const key of Object.keys(hlUndoStacks)) delete hlUndoStacks[key];
  renderDocList();
});

// ---------- 文档列表渲染 ----------
async function renderDocList() {
  const docs = await dbGetAll();
  docs.sort((a, b) => b.lastModified - a.lastModified);

  docList.innerHTML = '';
  listEmpty.style.display = docs.length === 0 ? '' : 'none';

  for (const doc of docs) {
    const card = document.createElement('div');
    card.className = 'doc-card';
    card.innerHTML = `
      <div class="doc-icon">
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>
      </div>
      <div class="doc-info">
        <div class="name">${escapeHTML(doc.name)}</div>
        <div class="meta">${doc.totalPages || '?'} 页 · ${fmtTime(doc.lastModified)}</div>
      </div>
      <button class="btn-delete" data-id="${doc.id}" title="删除">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>
      </button>`;

    card.addEventListener('click', async (ev) => {
      if (ev.target.closest('.btn-delete')) return;
      try {
        await openDocument(doc.id);
      } catch (err) {
        toast('打开失败');
      }
    });
    card.querySelector('.btn-delete').addEventListener('click', async (ev) => {
      ev.stopPropagation();
      await dbDelete(doc.id);
      renderDocList();
      toast('已删除');
    });

    docList.appendChild(card);
  }
}

function escapeHTML(s) {
  const d = document.createElement('div');
  d.textContent = s;
  return d.innerHTML;
}

function fmtTime(ts) {
  const d = new Date(ts);
  const pad = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

// ---------- 启动 ----------
renderDocList();
setMode('hand');
applyZoom();
