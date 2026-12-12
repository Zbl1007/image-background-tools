window.PhotoFileDrop = (() => {
  'use strict';
  const tools = new Map();
  let dragging = false, idleTimer = null, noticeTimer = null, nativeTimer = null, nativeInput = null, nativeSlot = null;
  const overlay = document.createElement('div'); overlay.id = 'fileDropOverlay'; overlay.className = 'file-drop-overlay'; overlay.hidden = true;
  const card = document.createElement('div'), title = document.createElement('strong'), hint = document.createElement('p');
  card.append(title, hint); overlay.append(card); document.body.append(overlay);
  const feedback = document.createElement('p'); feedback.id = 'fileDropFeedback'; feedback.className = 'file-drop-feedback'; feedback.hidden = true; feedback.setAttribute('role', 'status'); feedback.setAttribute('aria-live', 'polite'); document.body.append(feedback);
  const active = () => [...tools.values()].find(tool => !document.getElementById(tool.id + 'Panel').hidden);
  const kind = file => /\.pdf$/i.test(file.name || '') || file.type === 'application/pdf' ? 'pdf'
    : /^image\//i.test(file.type || '') || /\.(png|jpe?g|webp|gif|avif|bmp|heic|heif)$/i.test(file.name || '') ? 'image' : 'other';
  function notice(message, failed = false) {
    clearTimeout(noticeTimer); (document.querySelector('dialog[open]') || document.body).append(feedback);
    feedback.textContent = message; feedback.classList.toggle('error', failed); feedback.hidden = false;
    noticeTimer = setTimeout(() => { feedback.hidden = true; }, failed ? 8000 : 4500);
  }
  function reset() {
    clearTimeout(idleTimer); dragging = false; overlay.hidden = true; document.body.classList.remove('file-dragging');
    overlay.classList.remove('coll-drop-compact');
    tools.forEach(tool => {tool.zone.classList.remove('dragover'); tool.highlight?.(null);});
  }
  function fileDrag(transfer) {
    if (!transfer) return false;
    return Array.from(transfer.types || []).some(type => ['Files', 'application/x-moz-file', 'public.file-url'].includes(type))
      || Array.from(transfer.items || []).some(item => item.kind === 'file') || !!transfer.files?.length;
  }
  function filesFrom(transfer) {
    const files = Array.from(transfer?.files || []);
    if (files.length) return files;
    // Some browser drag sources expose items without populating the FileList.
    return Array.from(transfer?.items || []).filter(item => item.kind === 'file').map(item => item.getAsFile?.()).filter(Boolean);
  }
  const composing = () => document.getElementById('pdfCompose')?.hidden === false;
  function destination(files) {
    const kinds = files.map(kind);
    if (kinds.every(type => type === 'pdf')) {
      if (files.length !== 1) throw new Error('请一次拖入一个 PDF，再选择其中需要的页面。');
      return tools.get('pdf');
    }
    if (kinds.every(type => type === 'image')) {
      const current = active()?.id;
      if (current === 'resize' && files.length === 1) return tools.get('resize');
      if (current === 'pdf' && composing()) return tools.get('pdf');
      if (current === 'collage' || current === 'stitch') return tools.get(current);
      return tools.get(files.length > 1 ? 'stitch' : 'portrait');
    }
    throw new Error(kinds.includes('pdf') ? '请将 PDF 和图片分开拖入。' : '请从 Finder 拖入实际的图片或 PDF 文件；不支持文件夹和网址。');
  }
  async function importFiles(files, slot = null) {
    try {
      if (!files.length) throw new Error('没有读取到文件，请拖到虚线框内，或点击「选择文件」按钮。');
      if (document.querySelector('dialog[open]')) throw new Error('请先关闭当前预览或密码窗口，再拖入文件。');
      const tool = destination(files), reason = tool.blocked?.();
      if (reason) throw new Error(reason);
      if (document.getElementById(tool.id + 'Panel').hidden) document.getElementById(tool.id + 'Tab').click();
      notice(kind(files[0]) === 'pdf' ? '已接收 PDF，正在读取…' : '已接收 ' + files.length + ' 张图片，正在读取…');
      await tool.onFiles(files, slot && tool.zone.contains(slot) ? slot : null);
    } catch (error) { notice(error.message || '文件导入失败，请重新拖入或使用选择按钮。', true); }
  }
  function show(event) {
    if (!fileDrag(event.dataTransfer)) return;
    event.preventDefault();
    const tool = active(); if (!tool) return;
    const blocked = document.querySelector('dialog[open]');
    dragging = true; overlay.hidden = false; document.body.classList.add('file-dragging');
    tools.forEach(entry => entry.zone.classList.toggle('dragover', entry === tool && !blocked));
    const items = Array.from(event.dataTransfer.items || []).filter(item => item.kind === 'file');
    const types = items.map(item => item.type || '');
    title.textContent = blocked ? '请先关闭当前窗口' : types.length && types.every(type => type === 'application/pdf') ? '松开，导入 PDF'
      : tool.id === 'collage' && types.length && types.every(type => type.startsWith('image/')) ? '松开，添加到自定义拼图'
      : items.length > 1 && types.every(type => type.startsWith('image/')) ? '松开，添加到长图拼接' : '松开鼠标，导入文件';
    hint.textContent = blocked ? '关闭预览或密码窗口后，再拖入文件。' : tool.id === 'collage' ? '图片将加入当前拼图，PDF 将打开 PDF 工具。' : 'PDF 自动进入 PDF 工具，多张图片自动进入长图拼接。';
    if (!blocked && tool.id === 'pdf' && composing() && !types.includes('application/pdf')) {
      title.textContent = '松开，添加到图片转 PDF';
      hint.textContent = '每张图片生成一页，可调整顺序和方向。';
    }
    if (tool.hitTest) {
      const canPlace = !blocked && !types.some(type => type && !type.startsWith('image/'));
      const slot = canPlace ? tool.hitTest(event) : null;
      tool.highlight(slot);
      overlay.classList.toggle('coll-drop-compact', canPlace);
      if (slot) title.textContent = '松开，' + slot.dataset.dropLabel + '（第 ' + slot.dataset.number + ' 格）';
      else if (canPlace) title.textContent = '拖到格子填入或替换，拖到空白处批量添加';
    }
    try { event.dataTransfer.dropEffect = blocked ? 'none' : 'copy'; } catch (_) { /* Older drag sources may expose a read-only effect. */ }
    clearTimeout(idleTimer); idleTimer = setTimeout(reset, 1800);
  }
  // Capture file drops before inputs, previews or browser defaults can consume them.
  window.addEventListener('dragenter', show, { capture: true, passive: false });
  window.addEventListener('dragover', show, { capture: true, passive: false });
  window.addEventListener('dragleave', event => {
    if (dragging && !event.relatedTarget && (event.target === document.documentElement || event.target === document || event.clientX <= 0 || event.clientY <= 0 || event.clientX >= innerWidth || event.clientY >= innerHeight)) reset();
  }, true);
  window.addEventListener('drop', event => {
    if (!dragging && !fileDrag(event.dataTransfer)) return;
    const slot = active()?.hitTest?.(event) || null;
    reset(); clearTimeout(nativeTimer); nativeInput = nativeSlot = null;
    const items = Array.from(event.dataTransfer?.items || []);
    if (items.some(item => { try { return item.webkitGetAsEntry?.()?.isDirectory; } catch (_) { return false; } })) {
      event.preventDefault(); event.stopImmediatePropagation(); notice('请拖入文件夹里的图片或 PDF，暂不支持整个文件夹。', true); return;
    }
    const files = filesFrom(event.dataTransfer);
    if (!files.length && event.target instanceof HTMLInputElement && event.target.classList.contains('file-drop-native') && !event.target.disabled && !document.querySelector('dialog[open]')) {
      // Let the native file input receive OS file drops when DataTransfer is unavailable.
      nativeInput = event.target; nativeSlot = slot;
      nativeTimer = setTimeout(() => { nativeInput = nativeSlot = null; notice('没有读取到文件，请从 Finder 重新拖入，或点击选择按钮。', true); }, 1200);
      return;
    }
    event.preventDefault(); event.stopImmediatePropagation(); importFiles(files, slot);
  }, { capture: true, passive: false });
  for (const name of ['dragend', 'blur', 'pagehide']) window.addEventListener(name, reset);
  document.addEventListener('toolmodechange', reset);
  document.addEventListener('keydown', event => { if (event.key === 'Escape') reset(); });
  function register({ id, zone, input, onFiles, blocked, hitTest, highlight }) {
    const entry = { id, zone: document.getElementById(zone), input: document.getElementById(input), onFiles, blocked, hitTest, highlight };
    tools.set(id, entry); entry.zone.classList.add('file-drop-zone');
    // The same input remains usable by the existing chooser button and its change handler.
    entry.input.hidden = false; entry.input.classList.add('file-drop-native'); entry.input.tabIndex = -1; entry.input.setAttribute('aria-hidden', 'true'); entry.zone.append(entry.input);
    entry.input.addEventListener('change', event => {
      if (nativeInput !== entry.input) return;
      const slot = nativeSlot; clearTimeout(nativeTimer); nativeInput = nativeSlot = null; event.stopImmediatePropagation();
      const files = Array.from(entry.input.files || []); entry.input.value = ''; importFiles(files, slot);
    }, true);
  }
  return { register };
})();
