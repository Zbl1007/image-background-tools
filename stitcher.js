(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const MAX_PIXELS = 32000000, MAX_HEIGHT = 32760, MAX_BYTES = 300 * 1024 * 1024;
  const items = [];
  let loading = false, generating = false, revision = 0, result = null, resultURL = null;
  const controls = ['stitchWidth', 'stitchGap', 'stitchFormat', 'stitchColor', 'stitchTransparent', 'stitchLimit', 'stitchKB'];
  const busy = () => loading || generating;
  const active = () => !$('stitchPanel').hidden;
  const kb = bytes => (Math.ceil(bytes / 100) / 10).toFixed(1);
  const canvas = (width, height) => Object.assign(document.createElement('canvas'), { width, height });

  document.addEventListener('toolmodechange', () => { if (active()) resizePreviewGap(); });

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
  function options() {
    const width = Number($('stitchWidth').value), gap = Number($('stitchGap').value);
    if (!Number.isInteger(width) || width < 1 || width > 8192) throw new Error('输出宽度须为 1–8192 的整数像素。');
    if ($('stitchGap').value === '' || !Number.isInteger(gap) || gap < 0 || gap > 500) throw new Error('图片间距须为 0–500 的整数像素。');
    const heights = items.map(item => Math.max(1, Math.round(item.height * width / item.width)));
    const height = heights.reduce((sum, h) => sum + h, 0) + Math.max(0, items.length - 1) * gap;
    if (height > MAX_HEIGHT || width * height > MAX_PIXELS) throw new Error('长图超过可导出尺寸（高度 32760 px、总计 3200 万像素）。请减小输出宽度或间距，或移除部分图片。');
    const maxKB = Number($('stitchKB').value), limited = $('stitchLimit').checked;
    if (limited && (!Number.isInteger(maxKB) || maxKB < 1 || maxKB > 100000)) throw new Error('文件上限须为 1–100000 的整数 KB。');
    const format = $('stitchFormat').value;
    return { width, height, heights, gap, format, color: $('stitchColor').value,
      transparent: format === 'png' && $('stitchTransparent').checked, limit: limited ? maxKB * 1000 : null };
  }
  function invalidate() {
    revision++; result = null; $('stitchSave').disabled = true;
    if ($('stitchDialog').open) $('stitchDialog').close();
    $('stitchEncoded').removeAttribute('src');
    if (resultURL) { URL.revokeObjectURL(resultURL); resultURL = null; }
    $('stitchExportStatus').textContent = '图片仅在本机拼接，不需要启动抠图模型。';
  }
  function update() {
    let error = '';
    try { options(); } catch (e) { error = e.message; }
    $('stitchError').textContent = error; $('stitchError').hidden = !error;
    $('stitchCount').textContent = items.length + ' 张';
    $('stitchEmptyList').hidden = !!items.length;
    $('stitchAdd').disabled = busy() || items.length >= 50;
    $('stitchAdd').textContent = loading ? '正在读取图片…' : items.length ? '继续添加图片' : '选择多张图片';
    $('stitchClear').disabled = busy() || !items.length;
    $('stitchFiles').disabled = busy();
    $('stitchExport').disabled = busy() || !items.length || !!error;
    $('stitchExport').textContent = generating ? '正在生成长图…' : '拼接并导出';
    for (const id of controls) $(id).disabled = busy();
    $('stitchTransparent').disabled = busy() || $('stitchFormat').value !== 'png';
    $('stitchColor').disabled = busy() || ($('stitchFormat').value === 'png' && $('stitchTransparent').checked);
    $('stitchKB').disabled = busy() || !$('stitchLimit').checked;
    $('stitchList').querySelectorAll('button').forEach(button => {
      const index = Number(button.dataset.index);
      button.disabled = busy() || (button.dataset.action === 'up' && index === 0) || (button.dataset.action === 'down' && index === items.length - 1);
    });
  }
  function renderList() {
    const fragment = document.createDocumentFragment();
    items.forEach((item, index) => {
      const row = document.createElement('li'); row.className = 'stitch-item';
      const number = document.createElement('span'); number.className = 'stitch-index'; number.textContent = index + 1;
      const thumbnail = new Image(); thumbnail.className = 'stitch-thumb'; thumbnail.alt = ''; thumbnail.src = item.previewURL;
      const text = document.createElement('div'), name = document.createElement('span'), dimensions = document.createElement('span');
      name.className = 'stitch-file-name'; name.textContent = item.name;
      dimensions.className = 'stitch-file-size'; dimensions.textContent = item.width + ' × ' + item.height + ' px';
      text.append(name, dimensions);
      const actions = document.createElement('div'); actions.className = 'stitch-item-actions';
      for (const [action, label] of [['up', '上移'], ['down', '下移'], ['remove', '移除']]) {
        const button = document.createElement('button'); button.type = 'button'; button.textContent = label;
        button.dataset.index = index; button.dataset.action = action; button.setAttribute('aria-label', label + '第 ' + (index + 1) + ' 张：' + item.name);
        actions.append(button);
      }
      row.append(number, thumbnail, text, actions); fragment.append(row);
    });
    $('stitchList').replaceChildren(fragment); update();
  }
  function resizePreviewGap() {
    if (!items.length || !active()) return;
    try { const value = options(); $('stitchPreview').style.gap = value.gap * $('stitchPreview').clientWidth / value.width + 'px'; } catch (_) { /* Invalid inputs are explained next to the fields. */ }
  }
  function renderPreview() {
    const preview = $('stitchPreview'), empty = $('stitchPreviewEmpty');
    preview.replaceChildren();
    if (!items.length) {
      preview.hidden = true; empty.hidden = false; empty.textContent = '添加图片后，长图会出现在这里。';
      $('stitchDimensions').textContent = '等待添加图片'; return;
    }
    try {
      const value = options();
      preview.hidden = false; empty.hidden = true;
      preview.style.backgroundColor = value.transparent ? 'transparent' : value.color;
      items.forEach((item, index) => {
        const image = new Image(); image.src = item.previewURL; image.alt = '第 ' + (index + 1) + ' 张：' + item.name;
        image.style.aspectRatio = value.width + ' / ' + value.heights[index];
        preview.append(image);
      });
      $('stitchDimensions').textContent = value.width + ' × ' + value.height + ' px';
      $('stitchHint').textContent = items.length + ' 张图片 · 等比例统一宽度 · 可上下滚动检查完整长图';
      resizePreviewGap();
    } catch (_) {
      preview.hidden = true; empty.hidden = false; empty.textContent = '请调整上方设置后继续。';
      $('stitchDimensions').textContent = '请检查设置';
    }
  }
  function changed(rebuild = false) { invalidate(); if (rebuild) renderList(); update(); renderPreview(); }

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
          items.push({ file: stored, name: file.name || '图片', width, height, previewURL: URL.createObjectURL(preview) });
          bytes += stored.size; added++;
        } catch (error) { failures.push(file.name + '：' + (error.message || '读取失败，请尝试其他图片。')); }
        finally { decoded?.release(); if (small) small.width = small.height = 0; if (frozen) frozen.width = frozen.height = 0; }
      }
    } finally {
      if (wasEmpty && items.length) $('stitchWidth').value = Math.min(8192, Math.max(...items.map(item => item.width)));
      loading = false; changed(true);
      $('stitchImportStatus').textContent = '已添加 ' + added + ' 张，共 ' + items.length + ' 张。' + (failures.length ? '部分文件未添加，原因见下方。' : '');
      $('stitchImportErrors').replaceChildren(...failures.map(message => { const li = document.createElement('li'); li.textContent = message; return li; }));
      $('stitchImportErrors').hidden = !failures.length;
    }
  }

  $('stitchList').addEventListener('click', event => {
    const button = event.target.closest('button[data-action]'); if (!button || button.disabled || busy()) return;
    const index = Number(button.dataset.index), action = button.dataset.action;
    if (action === 'remove') { URL.revokeObjectURL(items[index].previewURL); items.splice(index, 1); }
    else { const target = index + (action === 'up' ? -1 : 1); [items[index], items[target]] = [items[target], items[index]]; }
    changed(true);
    const focusIndex = Math.min(items.length - 1, action === 'up' ? index - 1 : action === 'down' ? index + 1 : index);
    const next = $('stitchList').querySelector('button[data-index="' + focusIndex + '"][data-action="' + action + '"]');
    if (next && !next.disabled) next.focus(); else $('stitchAdd').focus();
  });
  $('stitchClear').addEventListener('click', () => {
    if (busy()) return;
    items.forEach(item => URL.revokeObjectURL(item.previewURL)); items.length = 0;
    $('stitchImportStatus').textContent = ''; $('stitchImportErrors').hidden = true; $('stitchImportErrors').replaceChildren();
    changed(true);
  });
  $('stitchAdd').addEventListener('click', () => $('stitchFiles').click());
  $('stitchFiles').addEventListener('change', event => { addFiles([...event.target.files]); event.target.value = ''; });
  for (const id of controls) $(id).addEventListener('input', () => changed());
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
    try { value = options(); } catch (_) { update(); return; }
    invalidate(); const version = revision;
    generating = true; update();
    let output = null;
    try {
      output = canvas(value.width, value.height); const ctx = output.getContext('2d');
      if (!ctx) throw new Error('无法创建长图，请减少输出宽度。');
      ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
      if (!value.transparent) { ctx.fillStyle = value.color; ctx.fillRect(0, 0, value.width, value.height); }
      let top = 0;
      for (const [index, item] of items.entries()) {
        $('stitchExportStatus').textContent = '正在拼接 ' + (index + 1) + ' / ' + items.length + '…';
        const decoded = await decode(item.file);
        try { ctx.drawImage(decoded.image, 0, top, value.width, value.heights[index]); }
        finally { decoded.release(); }
        top += value.heights[index] + value.gap;
      }
      $('stitchExportStatus').textContent = '正在生成文件并检查大小…';
      const encoded = await window.PhotoExport.encode(output, value.format, value.limit, message => $('stitchExportStatus').textContent = message);
      output.width = output.height = 0;
      if (version !== revision) return;
      resultURL = URL.createObjectURL(encoded.blob); $('stitchEncoded').src = resultURL;
      await $('stitchEncoded').decode();
      if ($('stitchEncoded').naturalWidth !== value.width || $('stitchEncoded').naturalHeight !== value.height) throw new Error('生成文件的尺寸不符，请减少宽度后重试。');
      const passes = !value.limit || encoded.blob.size <= value.limit, extension = value.format === 'jpeg' ? 'jpg' : 'png';
      result = { version, passes, filename: '拼接长图-' + items.length + '张-' + value.width + 'x' + value.height + '.' + extension };
      $('stitchActualFormat').textContent = value.transparent ? '透明 PNG' : extension.toUpperCase();
      $('stitchActualDimensions').textContent = value.width + ' × ' + value.height;
      $('stitchActualSize').textContent = kb(encoded.blob.size) + ' KB'; $('stitchActualSize').title = encoded.blob.size + ' 字节';
      $('stitchVerdict').classList.toggle('error', !passes);
      $('stitchVerdict').textContent = passes
        ? '已拼接 ' + items.length + ' 张图片。' + (value.limit ? '符合 ' + value.limit / 1000 + ' KB 上限。' : '可上下滚动检查，确认后保存。')
        : value.format === 'png' ? 'PNG 超出 KB 上限，请返回改选 JPG、减小宽度或提高上限。' : '压缩后仍超过 KB 上限，请减小输出宽度或提高上限。';
      $('stitchSave').disabled = !passes;
      $('stitchExportStatus').textContent = (passes ? '已生成：' : '超出大小上限：') + value.width + ' × ' + value.height + ' px · ' + kb(encoded.blob.size) + ' KB';
      $('stitchDialog').showModal(); $('stitchEncoded').parentElement.scrollTop = 0;
    } catch (error) {
      invalidate(); $('stitchExportStatus').textContent = error.message || '生成失败，请减少宽度或图片数量后重试。';
    } finally { if (output) output.width = output.height = 0; generating = false; update(); }
  });
  for (const id of ['stitchClose', 'stitchAdjust']) $(id).addEventListener('click', () => $('stitchDialog').close());
  $('stitchSave').addEventListener('click', () => {
    if (!result?.passes || result.version !== revision || !resultURL) return;
    const link = document.createElement('a'); link.href = resultURL; link.download = result.filename;
    document.body.append(link); link.click(); link.remove();
    $('stitchExportStatus').textContent = '已生成下载：' + result.filename;
  });
  update();
})();
