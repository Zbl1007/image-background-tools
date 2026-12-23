window.PhotoTools = (() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const { PHOTO_SPECS, describeSpec, encodeSpec, parseRequirements } = PhotoSpec;
  const mm = px => (px / 300 * 25.4).toFixed(1);
  const pixels = ({width, height}) => `${width} × ${height}`;
  const key = ({width, height}) => `${width}x${height}`;

  function printInfo(options, image) {
    const {width, height} = options;
    const paper = PrintLayout.planPrint(width, height);
    const scale = options.fit === 'cover' ? Math.max : Math.min;
    const enlarged = scale(width / image.naturalWidth, height / image.naturalHeight) > 1;
    return `单张 ${mm(width)} × ${mm(height)} mm，六寸可排 ${paper.tiles.length} 份。` +
      (enlarged ? '照片会放大，请检查清晰度。' : '');
  }

  function printCanvas(tile) {
    const paper = PrintLayout.planPrint(tile.width, tile.height);
    const canvas = Object.assign(document.createElement('canvas'), { width: paper.width, height: paper.height });
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, paper.width, paper.height);
    for (const {x, y} of paper.tiles) ctx.drawImage(tile, x, y);
    ctx.strokeStyle = '#777777';
    ctx.beginPath();
    for (const [x, y, x2, y2] of paper.lines) {
      ctx.moveTo(x, y);
      ctx.lineTo(x2, y2);
    }
    ctx.stroke();
    return canvas;
  }

  function create({ getSource, settings, setColor, apply, draw, status }) {
    for (const preset of PHOTO_SPECS) $('sizePreset').add(new Option(preset.label, preset.id));
    for (const button of document.querySelectorAll('[data-close]')) {
      button.addEventListener('click', () => button.closest('dialog').close());
    }
    function toSpec() {
      const {width, height, format, fit, minKB, limitKB} = settings();
      return { width, height, fit, minKB, limitKB, format: format === 'jpeg' ? 'jpg' : 'png', color: getSource().color };
    }
    function parseNotice() {
      const text = $('noticeText').value.trim();
      const { values, warnings, blocked } = parseRequirements(text);
      const found = !blocked && Object.keys(values).length > 0;
      const next = { ...toSpec(), ...values };
      const preset = PHOTO_SPECS.find(item => item.width === values.width && item.height === values.height);
      if (preset && !values.fit) next.fit = preset.fit;
      const error = PhotoSpec.validateKB(next.minKB, next.limitKB);
      if (error && !warnings.includes(error)) warnings.push(error);
      if (values.color && !getSource().hasAlpha) warnings.push('先抠出人像，所选底色才会显示。');
      $('noticeSummary').textContent = found ? `应用后为 ${describeSpec(next)}` : '';
      $('noticeWarnings').textContent = text ? warnings.join(' ') : '仅在本机识别，未提及的项目沿用当前设置。';
      $('applyNotice').disabled = !found || !!error;
      return next;
    }
    $('requirements').addEventListener('click', () => {
      $('noticeText').value = '';
      parseNotice();
      $('noticeDialog').showModal();
      $('noticeText').focus();
    });
    $('noticeText').addEventListener('input', parseNotice);
    $('noticeDialog').addEventListener('close', () => { $('noticeText').value = ''; });
    $('applyNotice').addEventListener('click', () => {
      const next = parseNotice();
      if ($('applyNotice').disabled) return;
      $('noticeDialog').close();
      if (next.color) setColor(next.color);
      apply(next);
    });
    $('copySpec').addEventListener('click', async () => {
      let code;
      try { code = encodeSpec(toSpec()); }
      catch (error) { status(error.message, true); return; }
      try {
        await navigator.clipboard.writeText(code);
        status('已复制规格码，可粘贴给对方。');
      } catch {
        $('specCode').value = code;
        $('copyDialog').showModal();
        $('specCode').select();
      }
    });

    let batch = null;
    const dialog = $('versionsDialog');
    function clearBatch() {
      if (!batch) return;
      for (const item of batch.items) if (item.url) URL.revokeObjectURL(item.url);
      batch = null;
      $('versionResults').replaceChildren();
    }
    function choices(id, values, label) {
      const group = $(id);
      group.replaceChildren();
      values.forEach((value, index) => {
        const row = document.createElement('label');
        const input = Object.assign(document.createElement('input'), { type: 'checkbox', value, checked: index === 0 });
        row.append(input, label(value));
        group.append(row);
      });
    }
    function selected(id) {
      return [...$(id).querySelectorAll(':checked')].map(input => input.value);
    }
    function refreshBatch() {
      clearBatch();
      const sizes = selected('versionSizes'), colors = selected('versionColors');
      const items = [];
      for (const size of sizes) {
        const [width, height] = size.split('x').map(Number);
        for (const color of colors) {
          const row = document.createElement('div'), description = document.createElement('span');
          const message = document.createElement('span');
          description.textContent = `${pixels({width,height})} · ${color}`;
          message.textContent = '等待生成';
          row.append(description, message);
          $('versionResults').append(row);
          items.push({width, height, color, message});
        }
      }
      batch = { items, busy: false };
      $('versionCount').textContent = `${sizes.length} 种尺寸 × ${colors.length} 种底色，共 ${items.length} 张`;
      $('makeVersions').disabled = !items.length;
      $('makeVersions').textContent = '生成版本';
    }
    $('versions').addEventListener('click', () => {
      const source = getSource();
      if (source.isSample) return;
      const colors = [source.color];
      if (source.hasAlpha) colors.push('#FFFFFF', '#438EDB', '#D94646');
      const names = { '#FFFFFF': '纯白', '#438EDB': '证件蓝', '#D94646': '证件红' };
      choices('versionColors', [...new Set(colors)], value => names[value] || value);
      choices('versionSizes', [...new Set([key(settings()), ...PHOTO_SPECS.map(spec => spec.id)])], value => value.replace('x', ' × '));
      $('versionHint').textContent = source.hasAlpha ? '' : '先抠出人像，才能选择多种底色。';
      refreshBatch();
      dialog.showModal();
    });
    dialog.addEventListener('change', refreshBatch);
    dialog.addEventListener('close', () => { if (!dialog.open) clearBatch(); });
    $('makeVersions').addEventListener('click', async () => {
      if (!batch || batch.busy) return;
      const run = batch, source = getSource(), original = settings();
      const current = () => batch === run && dialog.open;
      run.busy = true;
      $('makeVersions').disabled = true;
      for (const item of run.items) {
        if (!current()) return;
        if (item.url) continue;
        const {width, height, color, message} = item;
        const options = { ...original, width, height };
        const canvas = Object.assign(document.createElement('canvas'), { width, height });
        message.textContent = '正在生成…';
        try {
          draw(canvas, { ...source, color }, options, false);
          const file = await ExportCheck.inspect(canvas, options, () => {});
          if (!current() || file.error) {
            URL.revokeObjectURL(file.url);
            if (!current()) return;
            message.textContent = file.error;
            continue;
          }
          item.url = file.url;
          const link = document.createElement('a');
          link.href = file.url;
          const ext = options.format === 'jpeg' ? 'jpg' : 'png';
          link.download = `${source.filename.replace(/\.[^.]+$/, '')}-${color.slice(1)}-${key(options)}.${ext}`;
          link.textContent = `下载 ${ExportCheck.kb(file.bytes)} KB`;
          link.addEventListener('click', () => { link.textContent = '再次下载'; });
          message.replaceChildren(link);
        } catch (error) {
          message.textContent = error.message || '生成失败';
        } finally { canvas.width = canvas.height = 0; }
      }
      if (!current()) return;
      run.busy = false;
      const done = run.items.filter(item => item.url).length;
      $('versionCount').textContent = `已生成 ${done} / ${run.items.length} 张`;
      $('makeVersions').disabled = done === run.items.length;
      $('makeVersions').textContent = done === run.items.length ? '全部生成' : '重试失败项';
    });
    return () => { clearBatch(); dialog.close(); };
  }
  return { create, printCanvas, printInfo };
})();
