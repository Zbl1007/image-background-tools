// Only a decoded file with matching dimensions, MIME type and byte range can be saved.
window.ExportCheck = (() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const kb = bytes => (Math.ceil(bytes / 100) / 10).toFixed(1);
  const dialog = $('exportDialog');
  let active = null;

  function dimensions(width, height) {
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 ||
        width > 16384 || height > 16384 || width * height > 32000000) {
      throw new Error('宽高须为 1–16384 的整数，总像素不超过 3200 万。');
    }
  }

  function limits(min, max, enabled = true) {
    if (!enabled) return { minKB: null, limitKB: null };
    const minKB = min.value !== '' ? Number(min.value) : null;
    const limitKB = max.value !== '' ? Number(max.value) : null;
    const error = PhotoSpec.validateKB(minKB, limitKB);
    if (error || min.validity.badInput || max.validity.badInput) throw new Error(error || '请输入有效的 KB 数值。');
    return { minKB, limitKB };
  }

  async function inspect(canvas, options, progress) {
    const { width, height, format, minKB, limitKB } = options;
    const { blob, quality } = await PhotoExport.encode(canvas, format, limitKB && limitKB * 1000, progress, minKB && minKB * 1000);
    const url = URL.createObjectURL(blob);
    try {
      const image = new Image();
      image.src = url;
      await image.decode();
      if (image.naturalWidth !== width || image.naturalHeight !== height || blob.type !== `image/${format}`) {
        throw new Error('生成文件的格式或尺寸与设置不符，请重新生成。');
      }
      const exceeded = limitKB !== null && blob.size > limitKB * 1000;
      let error = PhotoSpec.checkBytes(blob.size, minKB, limitKB);
      if (exceeded && format === 'jpeg') error = `在指定像素下压缩后仍超过 ${limitKB} KB，请减小像素尺寸或提高上限。`;
      return { url, bytes: blob.size, quality, error, retry: exceeded && format === 'png' };
    } catch (error) {
      URL.revokeObjectURL(url);
      throw error;
    }
  }

  function discard() {
    if (!active) return;
    URL.revokeObjectURL(active.url);
    active = null;
    $('encodedImage').removeAttribute('src');
    $('saveExport').disabled = true;
    dialog.close();
  }

  function show(file, options, { filename, transparent = false, note, retry, onSave }) {
    discard();
    active = { ...file, filename, retry: file.retry ? retry : null, onSave };
    $('actualPreview').classList.remove('zoomed');
    $('encodedImage').src = file.url;
    $('actualFormat').textContent = transparent ? '透明 PNG' : options.format === 'jpeg' ? 'JPG' : 'PNG';
    $('actualDimensions').textContent = `${options.width} × ${options.height}`;
    $('actualSize').textContent = `${kb(file.bytes)} KB`;
    $('actualSize').title = `${file.bytes} 字节`;
    $('exportVerdict').classList.toggle('error', !!file.error);
    $('exportVerdict').textContent = file.error || (options.limitKB || options.minKB ? '文件大小符合要求。' : '已核对文件格式和像素尺寸。');
    const quality = file.quality === null ? 'PNG 无损编码。' : `JPG 画质约 ${Math.round(file.quality * 100)}%。`;
    $('qualityNote').textContent = note || (file.retry ? '改用 JPG 会将透明区域填入底色。' : quality + '点击图片可放大检查。');
    $('retryJpg').hidden = !file.retry;
    $('saveExport').hidden = file.retry;
    $('saveExport').disabled = !!file.error || !filename;
    dialog.showModal();
  }

  for (const id of ['closeExport', 'adjustExport']) $(id).addEventListener('click', discard);
  dialog.addEventListener('close', () => { if (!dialog.open) discard(); });
  $('saveExport').addEventListener('click', () => {
    if (!active?.filename || active.error) return;
    const link = document.createElement('a');
    link.href = active.url;
    link.download = active.filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    active.onSave?.(active.filename);
  });
  $('retryJpg').addEventListener('click', () => {
    if (!active?.retry) return;
    const retry = active.retry;
    discard();
    retry();
  });
  $('actualPreview').addEventListener('click', () => $('actualPreview').classList.toggle('zoomed'));
  $('actualPreview').addEventListener('keydown', event => {
    if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); $('actualPreview').click(); }
  });
  return { dimensions, limits, inspect, show, discard, kb };
})();
