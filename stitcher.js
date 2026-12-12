(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const MAX_PIXELS = 32000000, MAX_HEIGHT = 32760, MAX_BYTES = 300 * 1024 * 1024;
  const limits = { maxPixels: MAX_PIXELS, maxHeight: MAX_HEIGHT, maxWidth: 8192, maxGap: 500, maxImages: 50 };
  const edit = window.StitchEdit;
  let items = [], selected = 0, nextId = 0, segment = null;
  let scanning = false, masking = false, drag = null, seamNotice = '';
  let loading = false, generating = false, revision = 0, result = null, resultURL = null;
  const controls = ['stitchWidth', 'stitchGap', 'stitchFormat', 'stitchColor', 'stitchTransparent', 'stitchLimit', 'stitchKB'];
  const busy = () => loading || generating || scanning;
  const active = () => !$('stitchPanel').hidden;
  const kb = bytes => (Math.ceil(bytes / 100) / 10).toFixed(1);
  const canvas = (width, height) => Object.assign(document.createElement('canvas'), { width, height });

  document.addEventListener('toolmodechange', () => {
    if (active()) return resizePreviewGap();
    if (scanning || generating) {
      invalidate();
      seamNotice = '';
    }
    if (masking) setMasking(false);
  });

  async function decode(file) {
    const url = URL.createObjectURL(file), image = new Image();
    const release = () => { image.src = ''; URL.revokeObjectURL(url); };
    try { image.src = url; await image.decode(); return { image, release }; }
    catch (_) { release(); throw new Error('无法读取，请在「预览」中重新导出为 JPG 或 PNG。'); }
  }
  async function pngBlob(source) {
    const blob = await new Promise(resolve => source.toBlob(resolve, 'image/png'));
    if (!blob) throw new Error('图片内存不足，请减少图片尺寸。');
    return blob;
  }
  function layout() {
    const width = $('stitchWidth').valueAsNumber, gap = $('stitchGap').valueAsNumber;
    const maxKB = Number($('stitchKB').value), limited = $('stitchLimit').checked;
    const format = $('stitchFormat').value;
    return { ...edit.measureStrip(items, width, gap, limits), gap, format, color: $('stitchColor').value,
      transparent: format === 'png' && $('stitchTransparent').checked, limit: limited ? maxKB * 1000 : null };
  }
  function options(plan) {
    if (plan.limit !== null && (!Number.isInteger(plan.limit / 1000) || plan.limit < 1000 || plan.limit > 100000000)) {
      throw new Error('文件上限须为 1–100000 的整数 KB。');
    }
    const range = plan.segments[segment];
    if (plan.overflow && !range) throw new Error('整图超过 32760 px 或 3200 万像素，请缩小宽度、调整间距或裁切图片。');
    if (!range) return { ...plan, sources: items };
    return { ...plan, height: range.height, sources: items.slice(range.start, range.end),
      heights: plan.heights.slice(range.start, range.end) };
  }
  function invalidate() {
    revision++; result = null; $('stitchSave').disabled = true;
    if ($('stitchDialog').open) $('stitchDialog').close();
    $('stitchEncoded').removeAttribute('src');
    if (resultURL) { URL.revokeObjectURL(resultURL); resultURL = null; }
    $('stitchExportStatus').textContent = '';
  }
  function update() {
    let error = '', plan;
    if (items.length) {
      try { plan = layout(); options(plan); } catch (e) { error = e.message; }
    }
    renderRecovery(plan);
    updateEditor(plan);
    $('stitchError').textContent = error; $('stitchError').hidden = !error;
    $('stitchCount').textContent = items.length + ' 张';
    $('stitchOrder').hidden = !items.length;
    $('stitchChoose').disabled = busy();
    $('stitchAdd').disabled = busy() || items.length >= 50;
    $('stitchClear').disabled = busy() || !items.length;
    $('stitchFiles').disabled = busy();
    $('stitchExport').disabled = busy() || !items.length || !!error;
    const action = segment === null ? '拼接并导出' : `导出第 ${segment + 1} 段`;
    $('stitchExportLabel').textContent = generating ? '正在生成长图…' : action;
    for (const id of controls) $(id).disabled = busy();
    $('stitchTransparent').disabled = busy() || $('stitchFormat').value !== 'png';
    $('stitchColor').disabled = busy() || ($('stitchFormat').value === 'png' && $('stitchTransparent').checked);
    $('stitchKB').disabled = busy() || !$('stitchLimit').checked;
    $('stitchList').querySelectorAll('button').forEach(button => {
      const index = Number(button.dataset.index);
      button.disabled = busy() || (button.dataset.action === 'up' && index === 0) || (button.dataset.action === 'down' && index === items.length - 1);
    });
  }
  function renderRecovery(plan) {
    const parts = plan?.segments ?? [];
    const range = parts[segment];
    $('stitchRecovery').hidden = !!range || !(plan?.suggestedWidth || parts.length);
    $('stitchFit').hidden = !plan?.suggestedWidth;
    $('stitchSplit').hidden = !parts.length;
    $('stitchFit').textContent = `改为 ${plan?.suggestedWidth} px`;
    $('stitchSplit').textContent = `分为 ${parts.length} 张`;
    $('stitchParts').hidden = !range;
    for (const id of ['stitchFit', 'stitchSplit', 'stitchWhole']) $(id).disabled = busy();
    if (!range) return;
    $('stitchRange').textContent = `第 ${segment + 1} / ${parts.length} 段 · ${plan.width} × ${range.height} px`;
    $('stitchSegments').replaceChildren(...parts.map((part, index) => {
      const button = document.createElement('button');
      button.className = 'text-btn';
      button.type = 'button';
      button.disabled = busy();
      button.setAttribute('aria-pressed', index === segment);
      button.textContent = part.end === part.start + 1 ? `第 ${part.end} 张` : `第 ${part.start + 1}–${part.end} 张`;
      button.addEventListener('click', () => selectSegment(index));
      return button;
    }));
  }
  function updateEditor(plan) {
    const item = items[selected];
    if (!item) return;
    $('stitchDetect').hidden = items.length < 2;
    $('stitchSelection').textContent = `第 ${selected + 1} 张`;
    $('stitchSeams').textContent = seamNotice || (items.length > 1 && plan?.gap ? '连续截图建议使用 0 px 间距。' : '');
    $('stitchDetect').disabled = $('stitchTop').disabled = $('stitchBottom').disabled = busy();
    $('stitchUndo').disabled = busy() || !item.masks.length;
    $('stitchRestore').disabled = busy() || !items.some(row => row.top || row.bottom);
    $('stitchMask').disabled = busy() || !plan;
    $('stitchTop').max = item.height - item.bottom - 1;
    $('stitchBottom').max = item.height - item.top - 1;
    if (document.activeElement !== $('stitchTop')) $('stitchTop').value = item.top;
    if (document.activeElement !== $('stitchBottom')) $('stitchBottom').value = item.bottom;
    for (const button of $('stitchList').querySelectorAll('.stitch-select')) {
      button.setAttribute('aria-pressed', Number(button.dataset.index) === selected);
    }
  }

  function piece(item, index, width, height) {
    const wrapper = document.createElement('span');
    wrapper.className = 'stitch-piece';
    wrapper.dataset.index = index;
    wrapper.style.aspectRatio = `${width} / ${height}`;
    const view = edit.previewPiece(item, item.masks, width, height);
    const image = new Image();
    image.src = item.previewURL;
    image.alt = `第 ${index + 1} 张：${item.name}`;
    image.draggable = false;
    image.style.top = view.imageTop + '%';
    image.style.height = view.imageHeight + '%';
    wrapper.append(image);
    for (const cover of view.covers) {
      const overlay = document.createElement('span');
      overlay.className = 'stitch-cover';
      for (const key of ['left', 'top', 'width', 'height']) overlay.style[key] = cover[key] + '%';
      wrapper.append(overlay);
    }
    return wrapper;
  }
  function renderList() {
    const fragment = document.createDocumentFragment();
    let plan;
    try { plan = layout(); } catch { /* Keep selection available while a field is empty. */ }
    items.forEach((item, index) => {
      const row = document.createElement('li'); row.className = 'stitch-item';
      const number = document.createElement('span'); number.className = 'stitch-index'; number.textContent = index + 1;
      const select = document.createElement('button');
      select.className = 'stitch-select'; select.type = 'button'; select.dataset.index = index;
      select.addEventListener('click', () => selectImage(index));
      const thumbnail = document.createElement('span'); thumbnail.className = 'stitch-thumb';
      const width = plan?.width ?? item.width, height = plan?.heights[index] ?? item.height - item.top - item.bottom;
      const small = piece(item, index, width, height);
      small.style.width = Math.min(38, 44 * width / height) + 'px';
      thumbnail.append(small);
      const text = document.createElement('span'), name = document.createElement('span'), dimensions = document.createElement('span');
      name.className = 'stitch-file-name'; name.textContent = item.name; name.title = item.name;
      dimensions.className = 'stitch-file-size'; dimensions.textContent = item.width + ' × ' + item.height + ' px';
      text.append(name, dimensions);
      const actions = $('stitchActions').content.cloneNode(true);
      for (const button of actions.querySelectorAll('button')) {
        button.dataset.index = index;
        button.setAttribute('aria-label', button.title + '第 ' + (index + 1) + ' 张：' + item.name);
      }
      select.append(number, thumbnail, text);
      row.append(select, actions); fragment.append(row);
    });
    $('stitchList').replaceChildren(fragment);
  }
  function resizePreviewGap() {
    if (!items.length || !active()) return;
    const width = $('stitchWidth').valueAsNumber, gap = $('stitchGap').valueAsNumber;
    if (width > 0 && gap >= 0) $('stitchPreview').style.gap = gap * $('stitchPreview').clientWidth / width + 'px';
  }
  function renderPreview() {
    const preview = $('stitchPreview');
    preview.replaceChildren();
    $('stitchPreviewEmpty').hidden = !!items.length;
    $('stitchPreviewHeading').hidden = $('stitchPreviewStage').hidden = !items.length;
    if (!items.length) return;
    try {
      const value = layout();
      preview.hidden = false; $('stitchHint').hidden = true;
      preview.style.backgroundColor = value.transparent ? 'transparent' : value.color;
      preview.classList.toggle('has-transparency', value.transparent);
      items.forEach((item, index) => {
        preview.append(piece(item, index, value.width, value.heights[index]));
      });
      $('stitchDimensions').textContent = value.width + ' × ' + value.height + ' px';
      resizePreviewGap();
    } catch (_) {
      preview.hidden = true; $('stitchHint').hidden = false;
      $('stitchDimensions').textContent = '';
    }
  }
  function changed(replan = false) {
    if (replan) segment = null;
    invalidate();
    renderList();
    update();
    renderPreview();
  }

  function selectImage(index) {
    selected = index;
    update();
    const node = $('stitchPreview').children[index];
    if (!node) return;
    const stage = $('stitchPreviewStage');
    stage.scrollTop += node.getBoundingClientRect().top - stage.getBoundingClientRect().top - 16;
  }
  function selectSegment(index) {
    if (busy()) return;
    const range = layout().segments[index];
    segment = range ? index : null;
    invalidate();
    selectImage(range?.start ?? 0);
  }
  $('stitchWhole').addEventListener('click', () => selectSegment(null));
  $('stitchSplit').addEventListener('click', () => selectSegment(0));
  $('stitchFit').addEventListener('click', () => {
    const width = layout().suggestedWidth;
    if (!width) return;
    $('stitchWidth').value = width;
    changed(true);
  });

  async function readRows(item, index) {
    seamNotice = `正在识别截图 ${index + 1} / ${items.length}…`;
    $('stitchSeams').textContent = seamNotice;
    const { width, height } = edit.sampleSize(item);
    const decoded = await decode(item.file);
    const small = canvas(width, height);
    try {
      const ctx = small.getContext('2d');
      ctx.drawImage(decoded.image, 0, 0, width, height);
      return edit.captureRows(item, ctx.getImageData(0, 0, width, height).data);
    } finally {
      decoded.release();
      small.width = small.height = 0;
    }
  }
  $('stitchDetect').addEventListener('click', async () => {
    if (busy() || items.length < 2) return;
    setMasking(false);
    invalidate();
    const version = revision;
    scanning = true;
    update();
    try {
      const result = await edit.detectSeams(items, readRows, () => revision === version);
      if (!result || revision !== version) return;
      const { crops, matched } = result;
      items.forEach((item, index) => Object.assign(item, crops[index]));
      seamNotice = `已识别 ${matched} 处接缝，${items.length - 1 - matched} 处需手调。`;
      changed(true);
    } catch {
      if (version === revision) seamNotice = '识别失败，请手动调整接缝。';
    } finally {
      scanning = false;
      update();
    }
  });
  for (const [id, edge] of [['stitchTop', 'top'], ['stitchBottom', 'bottom']]) {
    const input = $(id);
    input.addEventListener('input', () => {
      const item = items[selected];
      const pixels = input.value === '' ? 0 : input.valueAsNumber;
      if (!item || busy()) return;
      if (!Number.isInteger(pixels) || pixels < 0 || pixels > Number(input.max)) {
        input.value = item[edge];
        seamNotice = `请输入 0–${input.max} 的整数像素，每张图片至少保留 1 行。`;
        update();
        return;
      }
      item[edge] = pixels;
      seamNotice = '';
      changed(true);
    });
    input.addEventListener('blur', () => {
      if (items[selected]) input.value = items[selected][edge];
    });
  }
  $('stitchRestore').addEventListener('click', () => {
    for (const item of items) item.top = item.bottom = 0;
    seamNotice = '';
    changed(true);
  });

  function cancelDrag() {
    if (!drag) return;
    drag.overlay.remove();
    drag = null;
  }
  function setMasking(enabled) {
    cancelDrag();
    masking = enabled;
    $('stitchPreviewStage').classList.toggle('is-masking', masking);
    $('stitchMaskHint').hidden = !masking;
    $('stitchMask').textContent = masking ? '退出遮挡' : '遮挡隐私';
    $('stitchMask').setAttribute('aria-pressed', masking);
    if (masking && window.innerWidth <= 760) $('stitchPreviewHeading').scrollIntoView({ block: 'start' });
  }
  $('stitchMask').addEventListener('click', () => setMasking(!masking));
  $('stitchExitMask').addEventListener('click', () => setMasking(false));
  $('stitchUndo').addEventListener('click', () => {
    if (items[selected]?.masks.pop()) changed();
  });
  const preview = $('stitchPreview');
  preview.addEventListener('pointerdown', event => {
    if (!masking || busy() || !event.isPrimary || event.button !== 0) return;
    const node = event.target.closest('.stitch-piece');
    if (!node) return;
    event.preventDefault();
    selected = Number(node.dataset.index);
    update();
    const bounds = node.getBoundingClientRect();
    const point = e => ({ x: (e.clientX - bounds.left) / bounds.width, y: (e.clientY - bounds.top) / bounds.height });
    const overlay = document.createElement('span');
    overlay.className = 'stitch-cover is-draft';
    node.append(overlay);
    drag = { id: event.pointerId, item: items[selected], start: point(event), point, overlay };
    preview.setPointerCapture(event.pointerId);
  });
  preview.addEventListener('pointermove', event => {
    if (drag?.id !== event.pointerId) return;
    const rect = edit.maskRect({ width: 100, height: 100 }, drag.start, drag.point(event));
    drag.overlay.hidden = !rect;
    if (rect) Object.assign(drag.overlay.style, {
      left: rect.x + '%', top: rect.y + '%', width: rect.width + '%', height: rect.height + '%',
    });
  });
  preview.addEventListener('pointerup', event => {
    if (drag?.id !== event.pointerId) return;
    const { item, start, point } = drag;
    const rect = edit.maskRect(item, start, point(event));
    cancelDrag();
    if (rect) {
      item.masks.push(rect);
      changed();
    }
  });
  preview.addEventListener('lostpointercapture', cancelDrag);
  preview.addEventListener('pointercancel', cancelDrag);
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && masking) setMasking(false);
  });

  async function addFiles(files) {
    if (busy() || !files.length) return;
    loading = true; invalidate(); update();
    const failures = [], wasEmpty = !items.length;
    let added = 0, bytes = items.reduce((sum, item) => sum + item.file.size, 0);
    $('stitchImportErrors').hidden = true;
    // Decode one source at a time; retain only the file and a small static preview.
    try {
      for (const [index, file] of [...files].entries()) {
        let decoded = null, small = null, frozen = null;
        $('stitchImportStatus').textContent = '正在读取 ' + (index + 1) + ' / ' + files.length + '…';
        if (items.length >= 50) { failures.push('最多保留 50 张图片，其余 ' + (files.length - index) + ' 个文件未添加。'); break; }
        try {
          if (!/\.(png|jpe?g|webp)$/i.test(file.name) && !/^image\/(png|jpeg|webp)$/.test(file.type)) throw new Error('请选择 JPG、PNG 或 WebP；HEIC 请先在「预览」中导出为 JPG。');
          if (file.size > 80 * 1024 * 1024) throw new Error('单张文件超过 80 MB，请先缩小。');
          if (bytes + file.size > MAX_BYTES) throw new Error('已达到 300 MB 总文件上限，请移除部分图片后重试。');
          decoded = await decode(file);
          const image = decoded.image, width = image.naturalWidth, height = image.naturalHeight;
          if (!width || !height || width * height > MAX_PIXELS || Math.max(width, height) > MAX_HEIGHT) throw new Error('单张图片须在 3200 万像素以内，单边不超过 32760 px。');
          let stored = file;
          if (file.type === 'image/webp' || /\.webp$/i.test(file.name)) {
            // Animated WebP must use the same frame for both preview and export.
            frozen = canvas(width, height); const ctx = frozen.getContext('2d');
            if (!ctx) throw new Error('图片内存不足，请缩小后重试。');
            ctx.drawImage(image, 0, 0); stored = await pngBlob(frozen);
          }
          if (bytes + stored.size > MAX_BYTES) throw new Error('保留静态图片后超过 300 MB 总文件上限，请减少图片。');
          const scale = Math.min(1, 480 / width, 1440 / height);
          small = canvas(Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)));
          const ctx = small.getContext('2d'); if (!ctx) throw new Error('图片内存不足，请减少图片。');
          ctx.drawImage(frozen || image, 0, 0, small.width, small.height);
          const preview = await pngBlob(small);
          items.push({ id: ++nextId, top: 0, bottom: 0, masks: [],
            file: stored, name: file.name || '图片', width, height, previewURL: URL.createObjectURL(preview) });
          bytes += stored.size; added++;
        } catch (error) { failures.push(file.name + '：' + (error.message || '读取失败，请尝试其他图片。')); }
        finally { decoded?.release(); if (small) small.width = small.height = 0; if (frozen) frozen.width = frozen.height = 0; }
      }
    } finally {
      if (wasEmpty && items.length) $('stitchWidth').value = Math.min(8192, Math.max(...items.map(item => item.width)));
      loading = false;
      seamNotice = '';
      changed(true);
      $('stitchImportStatus').textContent = failures.length ? '已添加 ' + added + ' 张，以下文件未添加。' : '';
      $('stitchImportErrors').replaceChildren(...failures.map(message => { const li = document.createElement('li'); li.textContent = message; return li; }));
      $('stitchImportErrors').hidden = !failures.length;
    }
  }

  $('stitchList').addEventListener('click', event => {
    const button = event.target.closest('button[data-action]'); if (!button || button.disabled || busy()) return;
    const index = Number(button.dataset.index), action = button.dataset.action;
    const previous = items.slice();
    const selection = items[selected];
    if (action === 'remove') { URL.revokeObjectURL(items[index].previewURL); items.splice(index, 1); }
    else { const target = index + (action === 'up' ? -1 : 1); [items[index], items[target]] = [items[target], items[index]]; }
    selected = items.indexOf(selection);
    if (selected < 0) selected = Math.max(0, Math.min(index, items.length - 1));
    items = edit.resetChangedSeams(previous, items);
    if (!items.length) setMasking(false);
    seamNotice = '';
    changed(true);
    const focusIndex = Math.min(items.length - 1, action === 'up' ? index - 1 : action === 'down' ? index + 1 : index);
    const next = $('stitchList').querySelector('button[data-index="' + focusIndex + '"][data-action="' + action + '"]');
    if (next && !next.disabled) next.focus(); else $(items.length ? 'stitchAdd' : 'stitchChoose').focus();
  });
  $('stitchClear').addEventListener('click', () => {
    if (busy()) return;
    items.forEach(item => URL.revokeObjectURL(item.previewURL)); items.length = 0;
    selected = 0; seamNotice = ''; setMasking(false);
    $('stitchImportStatus').textContent = ''; $('stitchImportErrors').hidden = true; $('stitchImportErrors').replaceChildren();
    changed(true);
  });
  for (const id of ['stitchAdd', 'stitchChoose']) $(id).addEventListener('click', () => $('stitchFiles').click());
  $('stitchFiles').addEventListener('change', event => { addFiles([...event.target.files]); event.target.value = ''; });
  for (const id of controls) $(id).addEventListener('input', () => changed(id === 'stitchWidth' || id === 'stitchGap'));
  new ResizeObserver(resizePreviewGap).observe($('stitchPreview'));
  window.PhotoFileDrop.register({ id: 'stitch', zone: 'stitchDrop', input: 'stitchFiles', onFiles: addFiles,
    blocked: () => busy() ? '长图正在读取或导出，请完成后再添加图片。' : '' });
  document.addEventListener('paste', event => {
    if (!active() || event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement || event.target.isContentEditable) return;
    const files = [...(event.clipboardData?.files || [])].filter(file => file.type.startsWith('image/'));
    if (files.length) { event.preventDefault(); addFiles(files); }
  });

  $('stitchExport').addEventListener('click', async () => {
    if (busy() || !items.length) return;
    let value;
    try { value = options(layout()); } catch (_) { update(); return; }
    setMasking(false);
    invalidate(); const version = revision;
    generating = true; update();
    let output = null;
    try {
      output = canvas(value.width, value.height); const ctx = output.getContext('2d');
      if (!ctx) throw new Error('无法创建长图，请减少输出宽度。');
      ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
      if (!value.transparent) { ctx.fillStyle = value.color; ctx.fillRect(0, 0, value.width, value.height); }
      let top = 0;
      for (const [index, item] of value.sources.entries()) {
        $('stitchExportStatus').textContent = '正在拼接 ' + (index + 1) + ' / ' + value.sources.length + '…';
        const decoded = await decode(item.file);
        try {
          if (version !== revision) return;
          const height = value.heights[index];
          ctx.drawImage(decoded.image, 0, item.top, item.width, item.height - item.top - item.bottom, 0, top, value.width, height);
          ctx.fillStyle = edit.MASK_COLOR;
          for (const mask of item.masks) {
            const rect = edit.projectMask(item, mask, value.width, height);
            if (rect) ctx.fillRect(rect.x, top + rect.y, rect.width, rect.height);
          }
        } finally { decoded.release(); }
        top += value.heights[index] + value.gap;
      }
      $('stitchExportStatus').textContent = '正在生成文件并检查大小…';
      const encoded = await window.PhotoExport.encode(output, value.format, value.limit, message => {
        if (version === revision) $('stitchExportStatus').textContent = message;
      });
      output.width = output.height = 0;
      if (version !== revision) return;
      resultURL = URL.createObjectURL(encoded.blob); $('stitchEncoded').src = resultURL;
      await $('stitchEncoded').decode();
      if (version !== revision) return;
      if ($('stitchEncoded').naturalWidth !== value.width || $('stitchEncoded').naturalHeight !== value.height) throw new Error('生成文件的尺寸不符，请减少宽度后重试。');
      const passes = !value.limit || encoded.blob.size <= value.limit, extension = value.format === 'jpeg' ? 'jpg' : 'png';
      const prefix = segment === null ? '' : `第${segment + 1}段-`;
      result = { version, passes, filename: `拼接长图-${prefix}${value.sources.length}张-${value.width}x${value.height}.${extension}` };
      $('stitchDialogTitle').textContent = segment === null ? '检查拼接长图' : `检查第 ${segment + 1} 段`;
      zoom(false);
      $('stitchActualFormat').textContent = value.transparent ? '透明 PNG' : extension.toUpperCase();
      $('stitchActualDimensions').textContent = value.width + ' × ' + value.height;
      $('stitchActualSize').textContent = kb(encoded.blob.size) + ' KB'; $('stitchActualSize').title = encoded.blob.size + ' 字节';
      $('stitchVerdict').classList.toggle('error', !passes);
      $('stitchVerdict').textContent = passes
        ? '已拼接 ' + value.sources.length + ' 张图片。' + (value.limit ? '符合 ' + value.limit / 1000 + ' KB 上限。' : '可上下滚动检查，确认后保存。')
        : value.format === 'png' ? 'PNG 超出 KB 上限，请返回改选 JPG、减小宽度或提高上限。' : '压缩后仍超过 KB 上限，请减小输出宽度或提高上限。';
      $('stitchSave').disabled = !passes;
      $('stitchExportStatus').textContent = (passes ? '已生成：' : '超出大小上限：') + value.width + ' × ' + value.height + ' px · ' + kb(encoded.blob.size) + ' KB';
      $('stitchDialog').showModal(); $('stitchEncoded').parentElement.scrollTop = 0;
    } catch (error) {
      if (version !== revision) return;
      invalidate(); $('stitchExportStatus').textContent = error.message || '生成失败，请减少宽度或图片数量后重试。';
    } finally { if (output) output.width = output.height = 0; generating = false; update(); }
  });
  function zoom(actual) {
    $('stitchEncoded').classList.toggle('actual-size', actual);
    $('stitchZoom').setAttribute('aria-pressed', actual);
    $('stitchZoom').textContent = actual ? '适合宽度' : '原始大小';
  }
  $('stitchZoom').addEventListener('click', () => zoom(!$('stitchEncoded').classList.contains('actual-size')));
  for (const id of ['stitchClose', 'stitchAdjust']) $(id).addEventListener('click', () => $('stitchDialog').close());
  $('stitchSave').addEventListener('click', () => {
    if (!result?.passes || result.version !== revision || !resultURL) return;
    const link = document.createElement('a'); link.href = resultURL; link.download = result.filename;
    document.body.append(link); link.click(); link.remove();
    $('stitchExportStatus').textContent = '已生成下载：' + result.filename;
  });
  update();
})();
