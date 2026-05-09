# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## 项目背景

用户需要一个免费的 PDF 手写标注工具，功能对标"享做笔记"的 PDF 批注部分。面向 Android 平板，触控 + 触控笔操作。用户不会编程，需要我编写全部代码。目标是简洁可用，不需要过多功能。

## 启动方式

```bash
cd pdf-notes
node server.js
```

访问 `http://localhost:3001`。纯静态文件，无需构建或安装 npm 包。

平板通过局域网访问：`http://192.168.1.4:3001`（电脑 IP 可能变化，需确认）。

## 技术栈

- **PDF 渲染**: PDF.js v3.11 (CDN)
- **导出**: jsPDF v2.5 (CDN)
- **持久化**: IndexedDB (`pdf-notes` 数据库, `docs` object store)
- **服务器**: Node 内置 `http` 模块，零依赖
- **PWA**: manifest.json + sw.js（开发阶段 SW 已禁用避免缓存问题）

## 架构

### 双视图结构

- **列表视图** (`#list-view`): 文档列表，新建/打开/删除文档
- **PDF 视图** (`#pdf-view`): 全页竖向连续滚动，顶部工具栏

### PDF 渲染（连续竖向）

`renderAllPages()` 一次性渲染所有页面到 `#pages-container`。每页一个 `.page-wrapper` 包含两个 canvas：
- `.pdf-canvas` — 下层，渲染 PDF 页面 (scale 1.5)
- `.anno-canvas` — 上层(z-index:2)，手写标注，`data-page` 属性标记页码

所有页面垂直排列，`#viewer` (`overflow-y: auto`) 负责滚动。

### 标注系统

- `undoStacks`: `{ "page_N": [ImageData, ...] }`，每画完一笔 push 快照，pop 即撤销，最多 30 步
- 橡皮擦用 `globalCompositeOperation: "destination-out"` 直接在标注 canvas 擦除
- 每个 `.anno-canvas` 独立绑定 touch/mouse 事件
- `onDrawEnd` 时 `saveSnapshot(canvas)` + `scheduleAutoSave()`（延迟 400ms 写 IndexedDB）

### 模式切换

三种模式，工具栏按钮互斥：
- **手形** (`btn-hand`): 滚动模式，`.anno-canvas` 设 `pointer-events: none`，触摸穿透，允许滚动和捏合缩放
- **笔** (`btn-pen`): 标注模式，source-over 绘制
- **橡皮** (`btn-eraser`): 标注模式，destination-out 擦除

默认打开文档时进入手形/滚动模式。

### 缩放

- `zoomLevel` 范围 0.3 ~ 3.0，步进 0.1
- 通过 `pages-container` 的 CSS `transform: scale()` 实现
- `transform-origin: top center`
- 工具栏 +/− 按钮，以及双指捏合手势

### 文档数据模型

IndexedDB 存储：
```
{ id, name, pdfData (ArrayBuffer), annotations ({ page_N: PNG-dataURL }), currentPage, totalPages, lastModified }
```

- `pdfData` 使用 `.slice(0)` 拷贝后再传给 PDF.js，避免 ArrayBuffer 被 detach
- 标注以像素存储（非矢量），导出分辨率取决于渲染 scale

## 当前状态

### 已完成
- PDF 打开（按钮 + 拖放）
- 手写标注（笔刷颜色/粗细、橡皮擦）
- 连续竖向翻页 + 滚动位置指示
- 缩放（按钮 + 双指捏合）
- 撤销（最后编辑页）
- 导出带标注的 PDF
- IndexedDB 自动保存/恢复
- 文档管理（新建/打开/删除）
- 模式切换（滚动/笔/橡皮）

### 下一步可能的方向
- 部署到公网（Netlify / GitHub Pages），实现随时随地使用
- 矩形/椭圆图形工具
- 文本框工具
- 更多笔刷样式
