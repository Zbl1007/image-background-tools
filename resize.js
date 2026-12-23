(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const panel = $('resizePanel'), preview = document.createElement('canvas');
  preview.id = 'resizeOriginal';
  preview.setAttribute('aria-label', '原始图片');
  const width = $('resizeWidth'), height = $('resizeHeight');
  const controls = panel.querySelectorAll('.adjustments input, .adjustments button');
  const format = () => panel.querySelector('input[name=resizeFormat]:checked').value;
  let source, name, ratio = 1, revision = 0, importId = 0, loading = false, generating = false;

  function settings() {
    const w = Number(width.value), h = Number(height.value);
    ExportCheck.dimensions(w, h);
    return { width: w, height: h, format: format(), ...ExportCheck.limits($('resizeMin'), $('resizeMax')) };
  }
  function update(error = '') {
    if (source && !error) {
      try { settings(); } catch (e) { error = e.message; }
    }
    $('resizeError').textContent = error;
    $('resizeError').hidden = !error;
    $('resizeGenerate').disabled = !source || !!error || loading || generating;
    $('resizeGenerate').textContent = generating ? '正在生成…' : '生成并检查';
    $('resizeWarning').hidden = $('resizeLock').checked;
    $('resizeNote').textContent = format() === 'jpeg' ? '透明区域填白，自动调整画质以满足上限。' : '保留透明区域，使用无损编码。';
    for (const control of controls) control.disabled = !source || loading;
    for (const button of panel.querySelectorAll('[data-resize-kb]')) {
      button.setAttribute('aria-pressed', String(button.dataset.resizeKb === $('resizeMax').value));
    }
  }
  function invalidate() {
    revision++;
    $('resizeStatus').textContent = '';
    if (!panel.hidden) ExportCheck.discard();
    update();
  }
  function scale(percent) {
    if (!source) return;
    ratio = source.width / source.height;
    width.value = Math.max(1, Math.round(source.width * percent / 100));
    height.value = Math.max(1, Math.round(source.height * percent / 100));
    invalidate();
  }
  async function load(file) {
    if (!file) return;
    const id = ++importId;
    loading = true;
    invalidate();
    $('resizeStatus').textContent = '正在读取原图…';
    try {
      if (file.size > 80 * 1024 * 1024) throw new Error('请选择 80 MB 以内的图片。');
      // ImageBitmap freezes the first frame and applies the embedded orientation once.
      const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
      if (id !== importId) { bitmap.close(); return; }
      source?.close();
      source = bitmap;
      name = file.name.replace(/\.[^.]+$/, '') || '图片';
      const factor = Math.min(1, 1800 / Math.max(bitmap.width, bitmap.height));
      preview.width = Math.max(1, Math.round(bitmap.width * factor));
      preview.height = Math.max(1, Math.round(bitmap.height * factor));
      preview.getContext('2d').drawImage(bitmap, 0, 0, preview.width, preview.height);
      $('resizeImage')?.replaceWith(preview);
      $('resizeCaption').textContent = `原图 ${bitmap.width} × ${bitmap.height} px · ${ExportCheck.kb(file.size)} KB`;
      $('resizeInfo').textContent = file.name;
      $('resizeChoose').querySelector('span').textContent = '更换图片';
      $('resizeLock').checked = true;
      scale(100);
    } catch (error) {
      if (id === importId) $('resizeStatus').textContent = error.name === 'InvalidStateError' ? '无法读取这张图片，请换一张试试。' : error.message;
    } finally {
      if (id === importId) { loading = false; update(); }
    }
  }
  $('resizeChoose').addEventListener('click', () => $('resizeFile').click());
  $('resizeFile').addEventListener('change', event => { load(event.target.files[0]); event.target.value = ''; });
  PhotoFileDrop.register({id: 'resize', zone: 'resizeDrop', input: 'resizeFile', onFiles: files => load(files[0])});
  document.addEventListener('paste', event => {
    if (panel.hidden || document.querySelector('dialog[open]') || event.target.matches?.('input, textarea, [contenteditable]')) return;
    const image = [...(event.clipboardData?.items || [])].find(item => item.type.startsWith('image/'));
    if (image) { event.preventDefault(); load(image.getAsFile()); }
  });
  document.addEventListener('toolmodechange', () => { if (panel.hidden) invalidate(); });
  for (const button of panel.querySelectorAll('[data-resize-scale]')) {
    button.addEventListener('click', () => scale(Number(button.dataset.resizeScale)));
  }
  for (const button of panel.querySelectorAll('[data-resize-kb]')) {
    button.addEventListener('click', () => { $('resizeMax').value = button.dataset.resizeKb; invalidate(); });
  }
  $('resizeUnlimited').addEventListener('click', () => { $('resizeMin').value = $('resizeMax').value = ''; invalidate(); });
  panel.querySelector('.adjustments').addEventListener('input', event => {
    const input = event.target;
    if ($('resizeLock').checked) {
      if (input.id === 'resizeLock' && Number(width.value) && Number(height.value)) ratio = width.value / height.value;
      if (input === width && Number(width.value) > 0) height.value = Math.max(1, Math.round(width.value / ratio));
      if (input === height && Number(height.value) > 0) width.value = Math.max(1, Math.round(height.value * ratio));
    }
    invalidate();
  });
  async function generate() {
    if (!source || generating || loading) return;
    let options;
    try { options = settings(); } catch (e) { update(e.message); return; }
    generating = true;
    const version = revision;
    const progress = message => { if (version === revision) $('resizeStatus').textContent = message; };
    const canvas = Object.assign(document.createElement('canvas'), {width: options.width, height: options.height});
    update();
    try {
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('无法创建画布，请缩小尺寸后重试。');
      if (options.format === 'jpeg') {
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, options.width, options.height);
      }
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(source, 0, 0, options.width, options.height);
      const file = await ExportCheck.inspect(canvas, options, progress);
      if (version !== revision) { URL.revokeObjectURL(file.url); return; }
      const ext = options.format === 'jpeg' ? 'jpg' : 'png';
      progress(`${options.width} × ${options.height} px · ${ExportCheck.kb(file.bytes)} KB`);
      ExportCheck.show(file, options, {
        filename: `${name}-${options.width}x${options.height}.${ext}`,
        note: file.retry ? '改用 JPG 后，透明区域将填成白色。' : '',
        retry: () => {
          panel.querySelector('input[name=resizeFormat][value=jpeg]').checked = true;
          invalidate();
          generate();
        },
      });
    } catch (error) { progress(error.message || '生成失败，请缩小尺寸后重试。'); }
    finally { canvas.width = canvas.height = 0; generating = false; update(); }
  }
  $('resizeGenerate').addEventListener('click', generate);
  update();
})();
