(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const results = [], isLocalFile = location.protocol === 'file:';
  const MAX_RESULTS = 160 * 1024 * 1024;
  let libraryPromise = null, loadingTask = null, pdf = null, renderTask = null;
  let phase = 'idle', cancelled = false, filename = '', targetCount = 0, previewIndex = -1, passwordReply = null;
  let archiveURL = null, longResult = null;
  const busy = () => phase !== 'idle';
  const isLong = () => $('pdfOutput').value === 'long';
  const { sizeText } = window.PdfBook;
  const pause = () => new Promise(resolve => setTimeout(resolve, 0));
  function error(message = '') { $('pdfError').textContent = message; $('pdfError').hidden = !message; }
  function status(message) { $('pdfStatus').textContent = message; }
  function safeBase() { return filename.replace(/\.pdf$/i, '').replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').slice(0, 70) || 'PDF'; }
  async function library() {
    if (!libraryPromise) libraryPromise = import('/assets/pdfjs/legacy/build/pdf.min.mjs').then(module => {
      module.GlobalWorkerOptions.workerSrc = '/assets/pdfjs/legacy/build/pdf.worker.min.mjs'; return module;
    }).catch(() => { libraryPromise = null; throw new Error('PDF 组件未能加载，请重新打开桌面应用。'); });
    return libraryPromise;
  }
  function selectedPages() {
    if (!pdf) return [];
    if ($('pdfAllPages').checked) {
      if (pdf.numPages > 200) throw new Error('此文档超过 200 页，请选「指定页码」分批转换。');
      return Array.from({ length: pdf.numPages }, (_, i) => i + 1);
    }
    const text = $('pdfRange').value.trim();
    if (!text || text.length > 2000) throw new Error('请填写页码，例如 1-3, 5。');
    const pages = new Set();
    for (const part of text.split(/[,，]/)) {
      if (!/^\s*\d+\s*(?:-\s*\d+\s*)?$/.test(part)) throw new Error('页码格式不正确，请使用 1-3, 5 这样的写法。');
      const [start, end = start] = part.trim().split('-').map(Number);
      if (start < 1 || end < start || end > pdf.numPages) throw new Error('页码须在 1–' + pdf.numPages + ' 之间，范围须从小到大。');
      if (end - start + 1 > 200) throw new Error('每次最多转换 200 页，请缩小页码范围。');
      for (let page = start; page <= end; page++) pages.add(page);
      if (pages.size > 200) throw new Error('每次最多转换 200 页，请缩小页码范围。');
    }
    return [...pages].sort((a, b) => a - b);
  }
  function longOptions() {
    const width = Number($('pdfLongWidth').value), gap = Number($('pdfLongGap').value);
    if (!Number.isInteger(width) || width < 1 || width > 8192) throw new Error('长图宽度须为 1–8192 的整数像素。');
    if ($('pdfLongGap').value === '' || !Number.isInteger(gap) || gap < 0 || gap > 500) throw new Error('页间距须为 0–500 的整数像素。');
    return { width, gap };
  }
  function pageSummary(pages) {
    return window.PdfCompose.formatPdfRange(pages).replaceAll('-', '–').replaceAll(', ', '、');
  }
  const picked = new Set();
  const picker = $('pdfPickDialog');
  const groupSize = 6;
  let groupFirst = 1, groupRevision = 0, pendingGroup = Promise.resolve(), previewTask = null;
  function releaseGroup() {
    groupRevision++;
    previewTask?.cancel();
    for (const image of $('pdfPickGrid').querySelectorAll('img')) URL.revokeObjectURL(image.src);
    $('pdfPickGrid').replaceChildren();
  }
  function updatePicked() {
    $('pdfPickCount').textContent = `已选 ${picked.size} 页`;
    $('pdfPickClear').disabled = $('pdfPickApply').disabled = !picked.size;
    $('pdfPickError').textContent = '';
    for (const button of $('pdfPickGrid').children) {
      const number = Number(button.dataset.page);
      const selected = picked.has(number);
      button.setAttribute('aria-pressed', String(selected));
      button.lastElementChild.textContent = `${selected ? '✓ ' : ''}第 ${number} 页`;
    }
  }
  function togglePage(number) {
    if (picked.has(number)) picked.delete(number);
    else if (picked.size >= 200) {
      $('pdfPickError').textContent = '每次最多转换 200 页，请先取消部分选择。';
      return;
    } else picked.add(number);
    updatePicked();
  }
  async function loadGroup(source, revision, buttons) {
    const current = () => groupRevision === revision && pdf === source && picker.open;
    for (const button of buttons) {
      if (!current()) return;
      let page;
      const canvas = document.createElement('canvas');
      const slot = button.firstElementChild;
      try {
        page = await source.getPage(Number(button.dataset.page));
        if (!current()) return;
        const base = page.getViewport({ scale: 1 });
        const viewport = page.getViewport({ scale: 240 / Math.max(base.width, base.height) });
        canvas.width = Math.max(1, Math.round(viewport.width));
        canvas.height = Math.max(1, Math.round(viewport.height));
        previewTask = page.render({ canvas, viewport });
        await previewTask.promise;
        if (!current()) return;
        const blob = await blobFrom(canvas, 'image/jpeg', 0.8);
        if (!current()) return;
        const image = new Image();
        image.alt = '';
        image.src = URL.createObjectURL(blob);
        slot.replaceChildren(image);
      } catch {
        if (current()) slot.textContent = '暂无预览';
      } finally {
        previewTask = null;
        canvas.width = canvas.height = 0;
        page?.cleanup();
      }
    }
  }
  function showGroup(first) {
    if (!pdf || first < 1 || first > pdf.numPages) return;
    releaseGroup();
    groupFirst = first;
    const last = Math.min(pdf.numPages, first + groupSize - 1);
    $('pdfPickGroup').textContent = `${first}–${last} / ${pdf.numPages} 页`;
    $('pdfPickPrev').disabled = first === 1;
    $('pdfPickNext').disabled = last === pdf.numPages;
    for (let number = first; number <= last; number++) {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.page = String(number);
      const slot = document.createElement('span');
      slot.textContent = '正在读取…';
      button.append(slot, document.createElement('span'));
      button.addEventListener('click', () => togglePage(number));
      $('pdfPickGrid').append(button);
    }
    updatePicked();
    const buttons = [...$('pdfPickGrid').children], source = pdf, revision = groupRevision;
    pendingGroup = pendingGroup.then(() => loadGroup(source, revision, buttons));
  }
  function closePicker() {
    releaseGroup();
    picked.clear();
    picker.close();
  }
  $('pdfPick').addEventListener('click', () => {
    if (!pdf || busy()) return;
    picked.clear();
    try { selectedPages().forEach(number => picked.add(number)); }
    catch { /* Invalid and over-limit ranges start with an empty draft. */ }
    picker.showModal();
    showGroup(1);
  });
  $('pdfPickPrev').addEventListener('click', () => showGroup(groupFirst - groupSize));
  $('pdfPickNext').addEventListener('click', () => showGroup(groupFirst + groupSize));
  $('pdfPickClear').addEventListener('click', () => { picked.clear(); updatePicked(); });
  $('pdfPickClose').addEventListener('click', closePicker);
  picker.addEventListener('cancel', event => { event.preventDefault(); closePicker(); });
  $('pdfPickApply').addEventListener('click', () => {
    if (!picked.size || !pdf) return;
    const all = picked.size === pdf.numPages;
    const range = all ? '' : window.PdfCompose.formatPdfRange(picked);
    const changed = $('pdfAllPages').checked !== all || $('pdfRange').value !== range;
    $('pdfAllPages').checked = all;
    $('pdfCustomPages').checked = !all;
    $('pdfRange').value = range;
    closePicker();
    if (changed) $('pdfRange').dispatchEvent(new Event('input'));
  });
  window.addEventListener('pagehide', () => { if (picker.open) closePicker(); });
  function update() {
    let selectionError = '', pages = [], optionsError = '';
    const merged = isLong();
    try { pages = selectedPages(); } catch (e) { selectionError = e.message; }
    if (merged) { try { longOptions(); } catch (e) { optionsError = e.message; } }
    $('pdfChoose').disabled = $('pdfReplace').disabled = $('pdfInput').disabled = busy() || isLocalFile;
    $('pdfExtractMode').disabled = $('pdfComposeMode').disabled = busy() || window.PdfBook.busy();
    $('pdfPick').hidden = !pdf;
    $('pdfPick').disabled = busy();
    $('pdfSource').hidden = !pdf;
    $('pdfChoose').hidden = !!pdf || isLocalFile;
    $('pdfClear').disabled = busy() || !pdf;
    for (const id of ['pdfOutput', 'pdfFormat', 'pdfDpi', 'pdfAllPages', 'pdfCustomPages', 'pdfLongWidth', 'pdfLongGap']) $(id).disabled = busy() || isLocalFile;
    $('pdfDpi').disabled = busy() || isLocalFile || merged;
    $('pdfDpiLabel').hidden = merged; $('pdfLongOptions').hidden = !merged;
    $('pdfRange').disabled = busy() || isLocalFile || $('pdfAllPages').checked;
    $('pdfConvert').disabled = busy() || !pdf || !!selectionError || !!optionsError;
    $('pdfConvertLabel').textContent = merged ? phase === 'merging' ? '正在生成长图…' : '生成长图' : phase === 'rendering' ? '正在转换…' : '转换为图片';
    $('pdfCancel').hidden = !busy(); $('pdfCancel').textContent = phase === 'archiving' ? '取消打包' : '取消转换'; $('pdfCancel').disabled = cancelled;
    $('pdfSelection').textContent = pdf ? selectionError || optionsError || '共 ' + pdf.numPages + ' 页，已选 ' + pages.length + ' 页' : '每次最多 200 页';
    $('pdfSelection').classList.toggle('error', !!(selectionError || optionsError));
    $('pdfRange').setAttribute('aria-invalid', String(!!selectionError));
    $('pdfDownloadAll').disabled = busy() || (merged ? !longResult : !results.length);
    $('pdfDownloadLabel').textContent = merged ? '保存长图' : phase === 'archiving' ? '正在打包…' : !results.length ? '打包下载 ZIP' : (results.length === targetCount ? '打包下载全部' : '打包下载已完成') + '（' + results.length + ' 页）';
    $('pdfResultCount').textContent = merged ? longResult ? longResult.pages.length + ' 页 → 1 张 · ' + longResult.width + ' × ' + longResult.height + ' px · ' + sizeText(longResult.blob.size) : '所选页面将合并为一张图片'
      : results.length ? '已完成 ' + results.length + ' / ' + targetCount + ' 页 · ' + sizeText(results.reduce((sum, item) => sum + item.blob.size, 0)) : '转换后可查看每一页';
    $('pdfResultsTitle').textContent = merged ? '拼接长图' : '整页图片';
    $('pdfEmptyTitle').textContent = pdf ? filename : '拖入 PDF 文件';
    $('pdfEmptyDescription').textContent = pdf ? (merged ? '合并为一张长图' : '每页一张图片') : '本机处理 · 单个文件最大 80 MB';
    $('pdfGallery').hidden = merged || !results.length; $('pdfLongResult').hidden = !merged || !longResult;
    $('pdfEmpty').hidden = merged ? !!longResult : !!results.length;
    $('pdfResultsHeading').hidden = !$('pdfEmpty').hidden;
  }
  function closePreview() {
    $('pdfPreviewDialog').close(); $('pdfPreviewImage').removeAttribute('src'); previewIndex = -1;
  }
  function clearResults() {
    closePreview(); results.forEach(item => { URL.revokeObjectURL(item.url); URL.revokeObjectURL(item.thumbnail); }); results.length = 0;
    $('pdfLongImage').removeAttribute('src'); $('pdfLongPages').textContent = '';
    if (longResult) { URL.revokeObjectURL(longResult.url); URL.revokeObjectURL(longResult.thumbnail); longResult = null; }
    $('pdfGallery').replaceChildren(); targetCount = 0;
    if (archiveURL) { URL.revokeObjectURL(archiveURL); archiveURL = null; }
    $('pdfProgress').hidden = true; $('pdfProgress').value = 0; update();
  }
  async function destroyDocument() {
    if (picker.open) closePicker();
    const old = loadingTask; loadingTask = null; pdf = null;
    if (old) await old.destroy().catch(() => {});
  }
  function cancel() {
    if (!busy()) return;
    cancelled = true; renderTask?.cancel();
    passwordReply = null; $('pdfPassword').value = '';
    if ($('pdfPasswordDialog').open) $('pdfPasswordDialog').close();
    if (phase === 'loading') loadingTask?.destroy().catch(() => {});
    status(phase === 'archiving' ? '正在取消打包…' : phase === 'merging' ? '正在取消长图生成…' : '正在取消，已完成页面会保留。'); update();
  }
  async function openPDF(files) {
    if (busy() || window.PdfBook.busy() || !files.length) return;
    window.PdfBook.show(false);
    if (isLocalFile) { error('请双击桌面「人像抠图与换底色」应用，再使用 PDF 转图片。'); return; }
    if (files.length !== 1) { error('请一次选择一个 PDF 文件；每个文档可以批量转换多页。'); return; }
    const file = files[0];
    if (!/\.pdf$/i.test(file.name) && file.type !== 'application/pdf') { error('请选择 PDF 文件。'); return; }
    if (!file.size || file.size > 80 * 1024 * 1024) { error('PDF 为空或超过 80 MB，请换一个文件或先拆分文档。'); return; }
    phase = 'loading'; cancelled = false; error(); clearResults(); status('正在读取 PDF…');
    try {
      await destroyDocument(); filename = ''; $('pdfFileInfo').hidden = true;
      const module = await library(), data = new Uint8Array(await file.arrayBuffer());
      if (cancelled) return;
      const base = new URL('/assets/pdfjs/', location.href).href;
      loadingTask = module.getDocument({ data, cMapUrl: base + 'cmaps/', cMapPacked: true,
        standardFontDataUrl: base + 'standard_fonts/', wasmUrl: base + 'wasm/', iccUrl: base + 'iccs/',
        useWorkerFetch: true, disableWorkerRendering: true, stopAtErrors: true, enableXfa: true });
      loadingTask.onPassword = (reply, reason) => {
        if (cancelled) return;
        passwordReply = reply; $('pdfPassword').value = '';
        $('pdfPasswordMessage').textContent = reason === module.PasswordResponses.INCORRECT_PASSWORD ? '密码不正确，请重新输入。' : '请输入打开文档的密码，仅在本机解锁。';
        if (!$('pdfPasswordDialog').open) $('pdfPasswordDialog').showModal(); $('pdfPassword').focus();
      };
      pdf = await loadingTask.promise;
      if (pdf.isPureXfa) throw new Error('这是动态 XFA 表单，请先在支持它的阅读器中打印为普通 PDF，再转换图片。');
      if (cancelled) { await destroyDocument(); return; }
      filename = file.name; $('pdfFileInfo').textContent = filename + ' · ' + pdf.numPages + ' 页 · ' + sizeText(file.size); $('pdfFileInfo').hidden = false;
      $('pdfAllPages').checked = true; $('pdfRange').value = '';
      status('');
    } catch (e) {
      await destroyDocument();
      if (!cancelled) error(e.name === 'InvalidPDFException' ? '无法读取这个 PDF，文件可能损坏。请重新导出后再试。' : e.message || 'PDF 读取失败，请尝试其他文件。');
      status(cancelled ? '已取消打开 PDF。' : '没有生成图片，请检查文件后重试。');
    } finally {
      if (cancelled && !pdf) status('已取消打开 PDF。');
      passwordReply = null; $('pdfPassword').value = ''; if ($('pdfPasswordDialog').open) $('pdfPasswordDialog').close();
      phase = 'idle'; update();
    }
  }
  function download(url, name) {
    const link = document.createElement('a'); link.href = url; link.download = name;
    document.body.append(link); link.click(); link.remove();
  }
  function showPreview(index) {
    const item = index === -2 ? longResult : results[index]; if (!item) return;
    previewIndex = index; $('pdfPreviewTitle').textContent = index === -2 ? item.pages.length + ' 页合并长图' : '第 ' + item.page + ' 页 · 整页图片'; $('pdfPreviewImage').src = item.url;
    $('pdfPreviewSave').textContent = index === -2 ? '保存长图' : '保存这一页';
    $('pdfPreviewImage').alt = index === -2 ? '完整的 PDF 拼接长图' : '完整的 PDF 页面图片';
    $('pdfPreviewInfo').textContent = item.width + ' × ' + item.height + ' px · ' + item.format + ' · ' + sizeText(item.blob.size);
    $('pdfPreviewDialog').showModal(); $('pdfPreviewImage').parentElement.scrollTop = 0;
  }
  function appendCard(item, index) {
    const card = document.createElement('article'); card.className = 'pdf-card'; card.dataset.page = item.page;
    const preview = document.createElement('button'); preview.type = 'button'; preview.className = 'pdf-card-image'; preview.setAttribute('aria-label', '查看第 ' + item.page + ' 页');
    const image = new Image(); image.src = item.thumbnail; image.alt = '第 ' + item.page + ' 页缩略图'; image.loading = 'lazy'; preview.append(image); preview.addEventListener('click', () => showPreview(index));
    const title = document.createElement('h3'); title.textContent = '第 ' + item.page + ' 页';
    const info = document.createElement('p'); info.textContent = item.width + ' × ' + item.height + ' px · ' + sizeText(item.blob.size);
    const save = document.createElement('button'); save.type = 'button'; save.className = 'secondary'; save.textContent = '保存 ' + item.format; save.setAttribute('aria-label', '保存第 ' + item.page + ' 页'); save.addEventListener('click', () => download(item.url, item.filename));
    card.append(preview, title, info, save); $('pdfGallery').append(card);
  }
  async function blobFrom(canvas, mime, quality) {
    const blob = await new Promise(resolve => canvas.toBlob(resolve, mime, quality));
    if (!blob || blob.type !== mime) throw new Error('无法生成所选格式，请减小输出尺寸后重试。');
    return blob;
  }
  async function convertLong(pages) {
    let options;
    try { options = longOptions(); } catch (e) { error(e.message); return; }
    clearResults(); error(); phase = 'merging'; cancelled = false; targetCount = pages.length; update();
    $('pdfProgress').hidden = false; $('pdfProgress').max = pages.length;
    let output = null, small = null, current = 0;
    try {
      const dimensions = [];
      // Inspect page geometry first: refuse oversized output before allocating or rendering it.
      for (const number of pages) {
        if (cancelled) return;
        current = number; status('正在检查第 ' + number + ' 页尺寸…');
        const page = await pdf.getPage(number);
        try {
          const viewport = page.getViewport({ scale: 1 });
          if (!Number.isFinite(viewport.width) || !Number.isFinite(viewport.height) || viewport.width <= 0 || viewport.height <= 0) throw new Error('页面尺寸无效，请尝试重新导出 PDF。');
          dimensions.push({ number, width: viewport.width, ratio: viewport.height / viewport.width });
        } finally { page.cleanup(); }
        await pause();
      }
      current = 0;
      const layoutAt = width => {
        const heights = dimensions.map(page => Math.max(1, Math.ceil(page.ratio * width - 1e-7)));
        const height = heights.reduce((sum, value) => sum + value, 0) + options.gap * (pages.length - 1);
        return { width, height, heights };
      };
      const fits = value => Number.isSafeInteger(value.height) && value.height <= 32760 && value.width * value.height <= 32000000;
      const layout = layoutAt(options.width);
      if (!fits(layout)) {
        let suggested = 0, low = 1, high = options.width;
        while (low <= high) { const middle = Math.floor((low + high) / 2); if (fits(layoutAt(middle))) { suggested = middle; low = middle + 1; } else high = middle - 1; }
        throw new Error('长图超过高度 32760 px 或总计 3200 万像素的上限。' + (suggested ? '可将宽度调为 ' + suggested + ' px 或更小，也可减少页数或间距。' : '请减少页数或页间距后重试。'));
      }
      if (cancelled) return;
      output = Object.assign(document.createElement('canvas'), { width: layout.width, height: layout.height });
      const context = output.getContext('2d'); if (!context) throw new Error('内存不足，请减小长图宽度后重试。');
      context.fillStyle = '#ffffff'; context.fillRect(0, 0, layout.width, layout.height);
      let top = 0;
      for (const [index, geometry] of dimensions.entries()) {
        if (cancelled) return;
        current = geometry.number; status('正在合并第 ' + current + ' 页…（' + (index + 1) + ' / ' + pages.length + '）');
        let page = null, pageCanvas = null;
        try {
          page = await pdf.getPage(current); if (cancelled) return;
          const viewport = page.getViewport({ scale: layout.width / geometry.width });
          pageCanvas = Object.assign(document.createElement('canvas'), { width: layout.width, height: layout.heights[index] });
          const pageContext = pageCanvas.getContext('2d'); if (!pageContext) throw new Error('内存不足，请减小长图宽度后重试。');
          renderTask = page.render({ canvasContext: pageContext, viewport, background: '#ffffff' });
          await renderTask.promise; renderTask = null; if (cancelled) return;
          context.drawImage(pageCanvas, 0, top); top += layout.heights[index] + options.gap;
          $('pdfProgress').value = index + 1;
        } finally { renderTask = null; if (pageCanvas) pageCanvas.width = pageCanvas.height = 0; page?.cleanup(); }
        await pause();
      }
      if (cancelled) return;
      current = 0;
      status('正在生成完整长图…');
      const format = $('pdfFormat').value, extension = format === 'jpeg' ? 'jpg' : 'png';
      const blob = await blobFrom(output, 'image/' + format, .92);
      if (blob.size > MAX_RESULTS) throw new Error('长图文件超过 160 MB，请减小宽度或改选 JPG。');
      if (cancelled) return;
      const scale = Math.min(1, 480 / layout.width, 8192 / layout.height, Math.sqrt(2000000 / (layout.width * layout.height)));
      small = Object.assign(document.createElement('canvas'), { width: Math.max(1, Math.round(layout.width * scale)), height: Math.max(1, Math.round(layout.height * scale)) });
      const smallContext = small.getContext('2d'); if (!smallContext) throw new Error('无法创建预览，请减小长图宽度。');
      smallContext.drawImage(output, 0, 0, small.width, small.height);
      const thumbnail = await blobFrom(small, 'image/png'); if (cancelled) return;
      longResult = { width: layout.width, height: layout.height, pages: [...pages], blob, format: extension.toUpperCase(),
        filename: safeBase() + '-长图-' + pages.length + '页-' + layout.width + 'x' + layout.height + '.' + extension,
        url: URL.createObjectURL(blob), thumbnail: URL.createObjectURL(thumbnail) };
      $('pdfLongImage').src = longResult.thumbnail; $('pdfLongImage').parentElement.scrollTop = 0;
      $('pdfLongPages').textContent = '包含第 ' + pageSummary(pages) + ' 页 · ' + longResult.format;
      status('已将 ' + pages.length + ' 页合并为一张长图，可直接保存。');
    } catch (e) {
      if (e.name === 'RenderingCancelledException') cancelled = true;
      if (!cancelled) { error((current ? '第 ' + current + ' 页：' : '') + (e.message || '长图生成失败，请减小宽度后重试。')); status('未生成完整长图，请调整后重试。'); }
    } finally {
      if (output) output.width = output.height = 0; if (small) small.width = small.height = 0;
      if (cancelled) status('已取消，未保存不完整的长图。可重新生成。');
      phase = 'idle'; $('pdfProgress').hidden = true; update();
    }
  }
  async function convert() {
    if (busy() || !pdf) return;
    let pages;
    try { pages = selectedPages(); } catch (e) { error(e.message); return; }
    if (isLong()) return convertLong(pages);
    clearResults(); error(); cancelled = false; phase = 'rendering'; targetCount = pages.length; update();
    $('pdfProgress').hidden = false; $('pdfProgress').max = pages.length;
    const dpi = Number($('pdfDpi').value), format = $('pdfFormat').value, extension = format === 'jpeg' ? 'jpg' : 'png';
    let totalBytes = 0, current = 0;
    try {
      for (const number of pages) {
        if (cancelled) break;
        current = number; status('正在转换第 ' + number + ' 页…（已完成 ' + results.length + ' / ' + pages.length + '）');
        let page = null, output = null, small = null;
        try {
          page = await pdf.getPage(number); if (cancelled) break;
          const viewport = page.getViewport({ scale: dpi / 72 });
          // Ignore floating-point noise at whole-pixel boundaries (e.g. 2000.0000000002).
          const width = Math.ceil(viewport.width - 1e-7), height = Math.ceil(viewport.height - 1e-7);
          if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1 || width * height > 32000000 || Math.max(width, height) > 16384) throw new Error('这一页尺寸过大或无效，请降低清晰度或单独处理该页。');
          output = Object.assign(document.createElement('canvas'), { width, height });
          const context = output.getContext('2d'); if (!context) throw new Error('内存不足，请降低清晰度或分批转换。');
          renderTask = page.render({ canvasContext: context, viewport, background: '#ffffff' });
          await renderTask.promise; renderTask = null; if (cancelled) break;
          const blob = await blobFrom(output, 'image/' + format, .92);
          if (totalBytes + blob.size > MAX_RESULTS) throw new Error('本批图片总大小超过 160 MB。请减少页码或改选 JPG，已完成页面可以保存。');
          const scale = Math.min(1, 320 / width, 360 / height);
          small = Object.assign(document.createElement('canvas'), { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) });
          small.getContext('2d').drawImage(output, 0, 0, small.width, small.height);
          const thumbnail = await blobFrom(small, 'image/png'); if (cancelled) break;
          const item = { page: number, width, height, blob, format: extension.toUpperCase(), filename: safeBase() + '-第' + String(number).padStart(4, '0') + '页.' + extension,
            url: URL.createObjectURL(blob), thumbnail: URL.createObjectURL(thumbnail) };
          totalBytes += blob.size; results.push(item); appendCard(item, results.length - 1); $('pdfProgress').value = results.length; update();
        } finally { renderTask = null; if (output) output.width = output.height = 0; if (small) small.width = small.height = 0; page?.cleanup(); }
        await pause();
      }
      status(cancelled ? '已取消。已完成 ' + results.length + ' / ' + pages.length + ' 页，可保存已完成页面。' : '转换完成：' + results.length + ' 页，可单页保存或打包下载。');
    } catch (e) {
      if (cancelled || e.name === 'RenderingCancelledException') status('已取消。已完成 ' + results.length + ' / ' + pages.length + ' 页，可保存已完成页面。');
      else { error('第 ' + current + ' 页转换失败：' + (e.message || '请降低清晰度后重试。')); status('已完成 ' + results.length + ' / ' + pages.length + ' 页。已完成图片保留，后续页面尚未转换。'); }
    } finally { phase = 'idle'; $('pdfProgress').hidden = true; update(); }
  }
  $('pdfDownloadAll').addEventListener('click', async () => {
    if (isLong()) {
      if (!busy() && longResult) { download(longResult.url, longResult.filename); status('已生成长图下载：' + longResult.filename); }
      return;
    }
    if (busy() || !results.length) return;
    phase = 'archiving'; cancelled = false; error(); update();
    try {
      const archive = await window.PhotoZip.create(results, (index, total) => status('正在打包 ' + index + ' / ' + total + ' 页…'), () => cancelled);
      if (archiveURL) URL.revokeObjectURL(archiveURL); archiveURL = URL.createObjectURL(archive);
      download(archiveURL, safeBase() + '-图片-' + results.length + '页.zip'); status('已生成 ZIP 下载，内含 ' + results.length + ' 张整页图片。');
    } catch (e) { status(e.message || '打包失败，仍可单页保存图片。'); }
    finally { phase = 'idle'; update(); }
  });
  for (const id of ['pdfChoose', 'pdfReplace']) $(id).addEventListener('click', () => $('pdfInput').click());
  $('pdfInput').addEventListener('change', event => { openPDF([...event.target.files]); event.target.value = ''; });
  $('pdfClear').addEventListener('click', async () => {
    if (busy()) return;
    phase = 'loading'; clearResults(); error(); await destroyDocument(); filename = ''; $('pdfFileInfo').hidden = true;
    phase = 'idle'; status(''); update();
  });
  for (const id of ['pdfOutput', 'pdfDpi', 'pdfFormat', 'pdfAllPages', 'pdfCustomPages', 'pdfRange', 'pdfLongWidth', 'pdfLongGap']) $(id).addEventListener('input', () => {
    if (busy()) return;
    clearResults(); error(); status(''); update();
  });
  $('pdfConvert').addEventListener('click', convert); $('pdfCancel').addEventListener('click', cancel);
  $('pdfPasswordCancel').addEventListener('click', cancel);
  $('pdfPasswordDialog').addEventListener('cancel', event => { event.preventDefault(); cancel(); });
  $('pdfPasswordForm').addEventListener('submit', event => {
    event.preventDefault(); if (!passwordReply) return;
    const reply = passwordReply, password = $('pdfPassword').value; passwordReply = null; $('pdfPassword').value = ''; $('pdfPasswordDialog').close(); reply(password);
  });
  for (const id of ['pdfPreviewClose', 'pdfPreviewBack']) $(id).addEventListener('click', closePreview);
  $('pdfPreviewDialog').addEventListener('cancel', event => { event.preventDefault(); closePreview(); });
  $('pdfPreviewSave').addEventListener('click', () => { const item = previewIndex === -2 ? longResult : results[previewIndex]; if (item) download(item.url, item.filename); });
  $('pdfLongOpen').addEventListener('click', () => showPreview(-2));
  window.PhotoFileDrop.register({
    id: 'pdf', zone: 'pdfDrop', input: 'pdfInput',
    onFiles: files => {
      const source = files[0];
      if (!source || source.type === 'application/pdf' || /\.pdf$/i.test(source.name)) return openPDF(files);
      return window.PdfBook.add(files);
    },
    blocked: () => {
      if (busy() || window.PdfBook.busy()) return 'PDF 正在处理，请等待完成或先取消，再拖入新文件。';
      return isLocalFile && $('pdfCompose').hidden ? 'PDF 拖入请先双击桌面「人像抠图与换底色」应用。' : '';
    },
  });
  $('pdfLocalHint').hidden = !isLocalFile; update();
})();
