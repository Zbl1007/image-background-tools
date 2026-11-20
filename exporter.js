window.PhotoExport = (() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const kb = bytes => (Math.ceil(bytes / 100) / 10).toFixed(1);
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
  async function encode(canvas, format, limit, progress) {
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
      if (candidate.blob.size <= limit) { best = candidate; lo = q; } else hi = q;
    }
    return best;
  }
  function create({ getSource, isBusy, validColor, setBusy, status }) {
    let ratio = 1, revision = 0, result = null, url = null, generating = false, frame = 0;
    const ids = ['sizePreset', 'exportWidth', 'exportHeight', 'lockRatio', 'exportFit', 'cropX', 'cropY', 'limitFileSize', 'maxKB'];
    function settings() {
      const width = Number($('exportWidth').value), height = Number($('exportHeight').value);
      if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width > 16384 || height > 16384 || width * height > 32000000) throw new Error('宽高须为 1–16384 的整数，总像素不超过 3200 万。');
      const maxKB = Number($('maxKB').value), limited = $('limitFileSize').checked;
      if (limited && (!Number.isInteger(maxKB) || maxKB < 1 || maxKB > 100000)) throw new Error('文件大小上限须为 1–100000 的整数 KB。');
      return { width, height, fit: $('exportFit').value, x: Number($('cropX').value) / 100, y: Number($('cropY').value) / 100,
        limit: limited ? maxKB * 1000 : null, format: document.querySelector('input[name=format]:checked').value };
    }
    function update() {
      const source = getSource(), unavailable = !source.image || isBusy();
      let error = '';
      try { settings(); } catch (e) { if (source.image) error = e.message; }
      $('exportError').textContent = error; $('exportError').hidden = !error;
      $('download').disabled = unavailable || !!error || !validColor();
      $('downloadTransparent').disabled = unavailable || !!error;
      $('download').textContent = generating ? '正在生成…' : '预览并导出';
      for (const id of ids) $(id).disabled = unavailable || (id === 'maxKB' && !$('limitFileSize').checked);
      document.querySelectorAll('input[name=format],button[data-kb]').forEach(e => e.disabled = unavailable);
      document.querySelectorAll('button[data-kb]').forEach(e => e.setAttribute('aria-pressed', String($('limitFileSize').checked && e.dataset.kb === $('maxKB').value)));
      $('exportNote').textContent = document.querySelector('input[name=format]:checked').value === 'jpeg'
        ? 'JPG 自动调整画质，保留指定像素。1 KB = 1000 字节。'
        : 'PNG 保持无损；若超出上限，可改选 JPG 或减少像素。1 KB = 1000 字节。';
    }
    function preview() {
      const source = getSource(), canvas = $('exportPreview');
      if (!source.image) return;
      try {
        const options = settings(), scale = Math.min(1, 440 / options.width, 280 / options.height);
        canvas.width = Math.max(1, Math.round(options.width * scale)); canvas.height = Math.max(1, Math.round(options.height * scale));
        draw(canvas, source, options, false);
        canvas.hidden = false; $('exportPreviewEmpty').hidden = true;
        $('exportDimensions').textContent = options.width + ' × ' + options.height + ' px';
        const mismatch = Math.abs(source.image.naturalWidth / source.image.naturalHeight - options.width / options.height) > .001;
        $('cropPosition').hidden = options.fit !== 'cover' || !mismatch;
        $('exportCompositionNote').textContent = mismatch ? options.fit === 'cover' ? '已裁剪填满。调整左右／上下位置，检查头顶和肩部是否完整。' : '完整保留照片，多余区域填底色；透明 PNG 则保留透明。' : '照片比例匹配，按指定像素输出。';
      } catch (_) { canvas.hidden = true; $('exportPreviewEmpty').hidden = false; $('exportPreviewEmpty').textContent = '请填写有效的尺寸和大小要求'; $('exportDimensions').textContent = '请检查设置'; }
    }
    function invalidate() {
      revision++; result = null; $('saveExport').disabled = true;
      if (url) { URL.revokeObjectURL(url); url = null; }
      if ($('exportDialog').open) $('exportDialog').close();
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
      else if (value !== 'custom') { const [w, h] = value.split('x'); $('exportWidth').value = w; $('exportHeight').value = h; }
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
    for (const id of ['exportFit', 'cropX', 'cropY', 'limitFileSize', 'maxKB']) $(id).addEventListener('input', invalidate);
    document.querySelectorAll('input[name=format]').forEach(e => e.addEventListener('change', invalidate));
    document.querySelectorAll('button[data-kb]').forEach(e => e.addEventListener('click', () => { $('limitFileSize').checked = true; $('maxKB').value = e.dataset.kb; invalidate(); }));
    async function generate(transparent) {
      if (!getSource().image || isBusy() || (!transparent && !validColor())) return;
      let options;
      try { options = settings(); } catch (error) { status(error.message, true); return; }
      if (transparent) options.format = 'png';
      const source = getSource(), version = revision;
      generating = true; setBusy(true); update();
      const output = Object.assign(document.createElement('canvas'), { width: options.width, height: options.height });
      $('encodingStatus').textContent = '正在生成并核对真实文件…';
      try {
        draw(output, source, options, transparent);
        const encoded = await encode(output, options.format, options.limit, message => $('encodingStatus').textContent = message);
        if (version !== revision || source.loadId !== getSource().loadId) { $('encodingStatus').textContent = '图片或设置已变化，请重新生成。'; return; }
        const passes = !options.limit || encoded.blob.size <= options.limit;
        const extension = options.format === 'jpeg' ? 'jpg' : 'png';
        result = { ...encoded, passes, version, filename: source.filename.replace(/\.[^.]+$/, '') + (transparent ? '-透明' : '-底色' + source.color.slice(1)) + '-' + options.width + 'x' + options.height + '.' + extension };
        if (url) URL.revokeObjectURL(url); url = URL.createObjectURL(encoded.blob);
        $('encodedImage').src = url; $('actualFormat').textContent = transparent ? '透明 PNG' : extension.toUpperCase();
        $('actualDimensions').textContent = options.width + ' × ' + options.height;
        $('actualSize').textContent = kb(encoded.blob.size) + ' KB'; $('actualSize').title = encoded.blob.size + ' 字节';
        $('exportVerdict').classList.toggle('error', !passes);
        $('exportVerdict').textContent = passes ? options.limit ? '符合要求：文件不超过 ' + (options.limit / 1000) + ' KB，像素尺寸保持不变。' : '已生成，可确认构图和实际大小后保存。'
          : options.format === 'png' ? '超出 ' + options.limit / 1000 + ' KB 上限。PNG 无损文件无法满足此要求，请返回改选 JPG 或减小像素尺寸。'
          : '在指定像素下压缩后仍超过 ' + options.limit / 1000 + ' KB。请返回减小像素尺寸或提高大小上限。';
        $('qualityNote').textContent = encoded.quality === null ? 'PNG 无损编码。' : 'JPG 编码画质约 ' + Math.round(encoded.quality * 100) + '%。' + (encoded.quality < .4 ? '压缩较强，请放大检查面部清晰度。' : '');
        $('saveExport').disabled = !passes;
        $('encodingStatus').textContent = (passes ? '已生成：' : '未满足大小要求：') + options.width + ' × ' + options.height + ' px · ' + kb(encoded.blob.size) + ' KB';
        $('exportDialog').showModal();
      } catch (error) { status(error.message || '导出失败，请重试。', true); $('encodingStatus').textContent = '生成失败，请检查设置后重试。'; }
      finally { output.width = output.height = 0; generating = false; setBusy(false); update(); }
    }
    $('download').addEventListener('click', () => generate(false)); $('downloadTransparent').addEventListener('click', () => generate(true));
    for (const id of ['closeExport', 'adjustExport']) $(id).addEventListener('click', () => $('exportDialog').close());
    $('saveExport').addEventListener('click', () => {
      if (!result?.passes || result.version !== revision || !url) return;
      const link = document.createElement('a'); link.href = url; link.download = result.filename; document.body.appendChild(link); link.click(); link.remove();
      status('已保存 ' + result.filename + '（' + kb(result.blob.size) + ' KB）。');
    });
    update();
    return { invalidate, imageLoaded, update };
  }
  return { create, encode };
})();
