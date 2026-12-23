window.PhotoExport = (() => {
  'use strict';
  const $ = id => document.getElementById(id);
  function geometry(sw, sh, tw, th, fit, x = .5, y = .5) {
    if (fit === 'cover') {
      const scale = Math.max(tw / sw, th / sh), cw = tw / scale, ch = th / scale;
      return { sx: (sw - cw) * x, sy: (sh - ch) * y, sw: cw, sh: ch, dx: 0, dy: 0, dw: tw, dh: th };
    }
    const scale = Math.min(tw / sw, th / sh), dw = sw * scale, dh = sh * scale;
    return { sx: 0, sy: 0, sw, sh, dx: (tw - dw) / 2, dy: (th - dh) / 2, dw, dh };
  }
  function draw(output, source, settings, transparent) {
    const ctx = output.getContext('2d');
    if (!ctx) throw new Error('图片内存不足，请减少输出像素。');
    const image = source.image, mask = source.mask;
    const g = geometry(image.naturalWidth, image.naturalHeight, output.width, output.height, settings.fit, settings.x, settings.y);
    ctx.clearRect(0, 0, output.width, output.height); ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
    ctx.globalCompositeOperation = 'source-over';
    ctx.drawImage(image, g.sx, g.sy, g.sw, g.sh, g.dx, g.dy, g.dw, g.dh);
    const mx = mask.width / image.naturalWidth, my = mask.height / image.naturalHeight;
    ctx.globalCompositeOperation = 'destination-in';
    ctx.drawImage(mask, g.sx * mx, g.sy * my, g.sw * mx, g.sh * my, g.dx, g.dy, g.dw, g.dh);
    if (!transparent) { ctx.globalCompositeOperation = 'destination-over'; ctx.fillStyle = source.color; ctx.fillRect(0, 0, output.width, output.height); }
    ctx.globalCompositeOperation = 'source-over';
  }
  async function encode(canvas, format, limit, progress, minimum = 0) {
    const mime = 'image/' + format;
    async function attempt(quality) {
      const blob = await new Promise(resolve => canvas.toBlob(resolve, mime, quality));
      if (!blob) throw new Error('无法生成图片，请降低输出尺寸。');
      if (blob.type !== mime) throw new Error('当前浏览器无法导出所选格式，请尝试 Safari 或 Chrome。');
      return { blob, quality: format === 'jpeg' ? quality : null };
    }
    const full = await attempt(.98);
    if (!limit || full.blob.size <= limit || format !== 'jpeg') return full;
    let best = await attempt(.10);
    if (best.blob.size > limit) return best;
    let lo = .10, hi = .98;
    for (let i = 0; i < 10; i++) {
      progress('正在寻找符合大小上限的较高画质… ' + (i + 1) + '/10');
      const q = (lo + hi) / 2, candidate = await attempt(q);
      if (candidate.blob.size <= limit) {
        if (candidate.blob.size >= minimum || best.blob.size < minimum) best = candidate;
        lo = q;
      } else hi = q;
    }
    return best;
  }
  function create({ getSource, isBusy, validColor, setBusy, status, setColor, showComposition }) {
    let ratio = 1, revision = 0, generating = false, frame = 0;
    const ids = ['sizePreset', 'exportWidth', 'exportHeight', 'lockRatio', 'exportFit', 'cropX', 'cropY', 'limitFileSize', 'minKB', 'maxKB'];
    const resetBatch = PhotoTools.create({ getSource, settings, setColor, apply, draw, status });
    function settings() {
      const width = Number($('exportWidth').value), height = Number($('exportHeight').value);
      ExportCheck.dimensions(width, height);
      const bounds = ExportCheck.limits($('minKB'), $('maxKB'), $('limitFileSize').checked);
      return { width, height, ...bounds, fit: $('exportFit').value, x: Number($('cropX').value) / 100,
        y: Number($('cropY').value) / 100, format: document.querySelector('input[name=format]:checked').value };
    }
    function apply(spec) {
      const size = `${spec.width}x${spec.height}`;
      if (spec.width !== Number($('exportWidth').value) || spec.height !== Number($('exportHeight').value) || spec.fit !== $('exportFit').value) {
        $('sizePreset').value = PhotoSpec.PHOTO_SPECS.some(item => item.id === size) ? size : 'custom';
        $('exportWidth').value = spec.width;
        $('exportHeight').value = spec.height;
        ratio = spec.width / spec.height;
        $('exportFit').value = spec.fit;
        $('cropX').value = $('cropY').value = '50';
      }
      $('minKB').value = spec.minKB ?? '';
      $('maxKB').value = spec.limitKB ?? '';
      $('limitFileSize').checked = !!(spec.minKB || spec.limitKB);
      document.querySelector(`input[name=format][value=${spec.format === 'jpg' ? 'jpeg' : 'png'}]`).checked = true;
      showComposition(true);
    }
    function update() {
      const source = getSource(), unavailable = !source.image || isBusy();
      let error = '', options;
      try { options = settings(); } catch (e) { if (source.image) error = e.message; }
      $('exportError').textContent = error; $('exportError').hidden = !error;
      const blocked = unavailable || !!error || !validColor();
      for (const id of ['download', 'requirements', 'copySpec']) $(id).disabled = blocked;
      $('versions').disabled = $('printPhoto').disabled = blocked || source.isSample;
      $('printSummary').textContent = source.isSample ? '导入自己的照片后，可保存、生成多版本或冲印。' : '';
      if (options && source.image && !source.isSample) {
        try { $('printSummary').textContent = PhotoTools.printInfo(options, source.image); }
        catch (e) { $('printPhoto').disabled = true; $('printSummary').textContent = e.message; }
      }
      $('downloadTransparent').disabled = unavailable || !!error || !source.hasAlpha;
      $('transparentHint').hidden = !source.image || !!source.hasAlpha;
      $('download').querySelector('span').textContent = generating ? '正在生成…' : source.isSample ? '预览示例' : '预览并导出';
      for (const id of ids) $(id).disabled = unavailable;
      $('photoBounds').hidden = !$('limitFileSize').checked;
      document.querySelectorAll('input[name=format],button[data-kb]').forEach(e => e.disabled = unavailable);
      document.querySelectorAll('button[data-kb]').forEach(e => e.setAttribute('aria-pressed', String($('limitFileSize').checked && e.dataset.kb === $('maxKB').value)));
      $('exportNote').hidden = !$('limitFileSize').checked;
      $('exportNote').textContent = document.querySelector('input[name=format]:checked').value === 'jpeg'
        ? 'JPG 自动调整画质，1 KB = 1000 字节。'
        : 'PNG 无损，超出上限可改用 JPG。';
    }
    function preview() {
      const source = getSource(), canvas = $('exportPreview');
      if (!source.image) return;
      try {
        const options = settings();
        const mismatch = Math.abs(source.image.naturalWidth / source.image.naturalHeight - options.width / options.height) > .001;
        $('fitRow').hidden = !mismatch;
        $('cropPosition').hidden = options.fit !== 'cover' || !mismatch;
        if ($('composition').hidden) return;
        const scale = Math.min(1, 1600 / Math.max(options.width, options.height));
        canvas.width = Math.max(1, Math.round(options.width * scale));
        canvas.height = Math.max(1, Math.round(options.height * scale));
        draw(canvas, source, options, false);
        canvas.hidden = false; $('exportPreviewEmpty').hidden = true;
        $('exportDimensions').textContent = options.width + ' × ' + options.height + ' px';
        $('exportCompositionNote').textContent = mismatch ? options.fit === 'cover' ? '裁剪填满' : '完整留白' : '原图比例';
      } catch (_) {
        canvas.hidden = true; $('exportPreviewEmpty').hidden = false;
        $('exportPreviewEmpty').textContent = '请填写有效的尺寸和大小要求';
        $('exportDimensions').textContent = $('exportCompositionNote').textContent = '';
      }
    }
    function invalidate() {
      revision++;
      resetBatch();
      if (!$('portraitPanel').hidden) ExportCheck.discard();
      $('encodingStatus').textContent = '';
      if (!frame) frame = requestAnimationFrame(() => { frame = 0; preview(); });
      update();
    }
    function imageLoaded() {
      const image = getSource().image;
      if ($('sizePreset').value === 'original' || !$('exportWidth').value || !$('exportHeight').value) {
        $('exportWidth').value = image.naturalWidth; $('exportHeight').value = image.naturalHeight;
      }
      ratio = Number($('exportWidth').value) / Number($('exportHeight').value);
      $('cropX').value = $('cropY').value = '50'; invalidate();
    }
    $('sizePreset').addEventListener('change', () => {
      const value = $('sizePreset').value, image = getSource().image;
      if (value === 'original') { $('exportWidth').value = image.naturalWidth; $('exportHeight').value = image.naturalHeight; }
      else if (value !== 'custom') { const [w, h] = value.split('x'); $('exportWidth').value = w; $('exportHeight').value = h; $('exportFit').value = 'cover'; }
      ratio = Number($('exportWidth').value) / Number($('exportHeight').value); invalidate();
    });
    for (const id of ['exportWidth', 'exportHeight']) $(id).addEventListener('input', () => {
      $('sizePreset').value = 'custom';
      const value = Number($(id).value);
      if ($('lockRatio').checked && value > 0 && Number.isFinite(ratio) && ratio > 0) {
        $(id === 'exportWidth' ? 'exportHeight' : 'exportWidth').value = Math.max(1, Math.round(id === 'exportWidth' ? value / ratio : value * ratio));
      }
      invalidate();
    });
    $('lockRatio').addEventListener('change', () => { ratio = Number($('exportWidth').value) / Number($('exportHeight').value); invalidate(); });
    for (const id of ['exportFit', 'cropX', 'cropY', 'limitFileSize', 'minKB', 'maxKB']) $(id).addEventListener('input', invalidate);
    document.querySelectorAll('input[name=format]').forEach(e => e.addEventListener('change', invalidate));
    document.querySelectorAll('button[data-kb]').forEach(e => e.addEventListener('click', () => { $('limitFileSize').checked = true; $('maxKB').value = e.dataset.kb; invalidate(); }));
    async function generate(transparent, print = false) {
      const source = getSource();
      if (!source.image || isBusy() || (print && source.isSample) || (transparent ? !source.hasAlpha : !validColor())) return;
      let options;
      try { options = settings(); } catch (error) { status(error.message, true); return; }
      if (transparent) options.format = 'png';
      const version = revision;
      generating = true;
      setBusy(true);
      const tile = Object.assign(document.createElement('canvas'), { width: options.width, height: options.height });
      let output = tile;
      const progress = message => { if (version === revision) $('encodingStatus').textContent = message; };
      progress('正在生成并核对真实文件…');
      try {
        draw(tile, source, options, transparent);
        if (print) {
          output = PhotoTools.printCanvas(tile);
          options = { width: output.width, height: output.height, format: 'jpeg', minKB: null, limitKB: null };
        }
        const file = await ExportCheck.inspect(output, options, progress);
        if (version !== revision || source.loadId !== getSource().loadId) {
          URL.revokeObjectURL(file.url);
          return;
        }
        const extension = options.format === 'jpeg' ? 'jpg' : 'png';
        const label = print ? '六寸冲印' : transparent ? '透明' : `底色${source.color.slice(1)}`;
        const filename = `${source.filename.replace(/\.[^.]+$/, '')}-${label}-${options.width}x${options.height}.${extension}`;
        progress(`${options.width} × ${options.height} px · ${ExportCheck.kb(file.bytes)} KB`);
        ExportCheck.show(file, options, {
          filename: source.isSample ? null : filename, transparent,
          note: source.isSample ? '示例仅供预览，请导入自己的照片后保存。' : print ? '按六寸满幅冲印，关闭自动裁切和缩放。排版按 300 ppi 计算。' : '',
          onSave: name => status(`已保存 ${name}。`),
          retry: () => {
            document.querySelector('input[name=format][value=jpeg]').checked = true;
            invalidate();
            generate(false);
          },
        });
      } catch (error) {
        progress(error.message || '生成失败，请检查设置后重试。');
      } finally {
        tile.width = tile.height = output.width = output.height = 0;
        generating = false;
        setBusy(false);
      }
    }
    $('download').addEventListener('click', () => generate(false));
    $('downloadTransparent').addEventListener('click', () => generate(true));
    $('printPhoto').addEventListener('click', () => generate(false, true));
    document.addEventListener('toolmodechange', () => { if ($('portraitPanel').hidden) invalidate(); });
    update();
    return { invalidate, imageLoaded, update };
  }
  return { create, encode };
})();
