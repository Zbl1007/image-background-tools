(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const makeCanvas = (w = 1, h = 1) => Object.assign(document.createElement('canvas'), { width: w, height: h });
  const context = c => c.getContext('2d', { willReadFrequently: true });
  const canvas = $('previewCanvas'), ctx = context(canvas);
  const mask = makeCanvas(), mx = context(mask), effective = makeCanvas(), ex = context(effective);
  const composite = makeCanvas(), cx = context(composite);
  const state = { image: null, file: null, filename: '', color: '#FFFFFF', view: 'result', loading: false, processing: false,
    exporting: false, loadId: 0, validColor: true, token: null, tool: 'view', zoom: 1, history: [], baseline: null, stroke: null };
  let exporter;
  const pageConnection = window.PhotoPageConnection.create({
    onStopped: message => { state.token = null; $('modelStatus').textContent = message; $('serviceLabel').textContent = message.includes('正在') ? '本地服务正在退出' : '本地服务已停止'; status(message); updateButtons(); },
    onConnected: token => { state.token = token; $('serviceLabel').textContent = '本地处理 · 无需联网'; updateButtons(); }
  });
  const presets = [...document.querySelectorAll('.swatch')];
  const busy = () => state.loading || state.processing || state.exporting;
  function status(message, error = false) { $('status').textContent = message; $('status').classList.toggle('error', error); }
  function updateButtons() {
    const unavailable = !state.image || busy();
    $('removeBackground').disabled = unavailable || !state.token;
    $('quitTool').disabled = busy() || !state.token;
    $('removeBackground').textContent = state.processing ? '正在抠图…' : '自动抠人像';
    for (const id of ['resultView', 'originalView', 'transparentView', 'eraseTool', 'restoreTool', 'viewTool', 'resetMask', 'resetOriginal', 'zoom', 'feather', 'brushSize', 'brushSoftness']) $(id).disabled = unavailable;
    $('undo').disabled = unavailable || !state.history.length;
    $('processing').hidden = !state.processing;
    exporter?.update();
  }
  async function connect() {
    if (location.protocol === 'file:') {
      $('modelStatus').textContent = '自动抠图请双击桌面「人像抠图与换底色」应用。';
      $('openLocal').hidden = false; return;
    }
    try {
      const response = await fetch('/api/health', { signal: AbortSignal.timeout(5000) });
      const data = await response.json();
      if (data.app !== 'portrait-background-tool' || !data.model) throw new Error('模型尚未安装完成');
      state.token = data.token;
      if (data.lifecycleVersion === 1 && !data.stopping) pageConnection.start(data.token);
      $('modelStatus').textContent = '人像模型已就绪 · 全程本机处理';
    } catch (error) { state.token = null; $('modelStatus').textContent = '服务未就绪，请重新打开桌面应用。'; }
    updateButtons();
  }
  function remember() {
    state.history.push({ pixels: mx.getImageData(0, 0, mask.width, mask.height), feather: $('feather').value });
    if (state.history.length > 8) state.history.shift();
    updateButtons();
  }
  function fitCanvas() {
    if (!state.image || $('portraitPanel')?.hidden) return;
    const stage = $('dropZone'), padding = 40;
    const ratio = Math.min((stage.clientWidth - padding) / state.image.naturalWidth, (stage.clientHeight - padding) / state.image.naturalHeight);
    const w = Math.max(1, Math.round(state.image.naturalWidth * ratio * state.zoom));
    const h = Math.max(1, Math.round(state.image.naturalHeight * ratio * state.zoom));
    canvas.style.width = w + 'px'; canvas.style.height = h + 'px';
    $('canvasWrap').style.width = Math.max(w + padding, stage.clientWidth) + 'px';
    $('canvasWrap').style.height = Math.max(h + padding, stage.clientHeight) + 'px';
  }
  // Separable box filter gives consistent feathering in Safari and Chromium.
  function soften(alpha, w, h, radius) {
    const temp = new Float32Array(alpha.length), out = new Float32Array(alpha.length), count = radius * 2 + 1;
    for (let y = 0; y < h; y++) {
      const row = y * w; let sum = 0;
      for (let i = -radius; i <= radius; i++) sum += alpha[row + Math.max(0, Math.min(w - 1, i))];
      for (let x = 0; x < w; x++) {
        temp[row + x] = sum / count;
        sum += alpha[row + Math.min(w - 1, x + radius + 1)] - alpha[row + Math.max(0, x - radius)];
      }
    }
    for (let x = 0; x < w; x++) {
      let sum = 0;
      for (let i = -radius; i <= radius; i++) sum += temp[Math.max(0, Math.min(h - 1, i)) * w + x];
      for (let y = 0; y < h; y++) {
        out[y * w + x] = sum / count;
        sum += temp[Math.min(h - 1, y + radius + 1) * w + x] - temp[Math.max(0, y - radius) * w + x];
      }
    }
    return out;
  }
  function refreshMask() {
    effective.width = mask.width; effective.height = mask.height;
    const radius = Number($('feather').value);
    if (!radius) { ex.drawImage(mask, 0, 0); return; }
    const image = mx.getImageData(0, 0, mask.width, mask.height);
    let alpha = new Float32Array(mask.width * mask.height);
    for (let i = 0; i < alpha.length; i++) alpha[i] = image.data[i * 4 + 3];
    alpha = soften(alpha, mask.width, mask.height, radius);
    for (let i = 0; i < alpha.length; i++) image.data[i * 4 + 3] = Math.round(alpha[i]);
    ex.putImageData(image, 0, 0);
  }
  function render() {
    if (!state.image) return;
    const ratio = Math.min(1, 1600 / Math.max(state.image.naturalWidth, state.image.naturalHeight));
    const w = Math.max(1, Math.round(state.image.naturalWidth * ratio)), h = Math.max(1, Math.round(state.image.naturalHeight * ratio));
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    if (composite.width !== w || composite.height !== h) { composite.width = w; composite.height = h; }
    ctx.clearRect(0, 0, w, h);
    if (state.view === 'original') { ctx.drawImage(state.image, 0, 0, w, h); }
    else {
      if (state.view === 'result') { ctx.fillStyle = state.color; ctx.fillRect(0, 0, w, h); }
      cx.clearRect(0, 0, w, h); cx.globalCompositeOperation = 'source-over'; cx.drawImage(state.image, 0, 0, w, h);
      cx.globalCompositeOperation = 'destination-in'; cx.drawImage(effective, 0, 0, w, h); cx.globalCompositeOperation = 'source-over';
      ctx.drawImage(composite, 0, 0);
    }
    for (const [id, view] of [['originalView', 'original'], ['resultView', 'result'], ['transparentView', 'transparent']]) $(id).setAttribute('aria-pressed', String(state.view === view));
    canvas.setAttribute('aria-label', state.view === 'original' ? '未经处理的原图' : state.view === 'transparent' ? '透明抠图结果' : '已填充 ' + state.color + ' 底色的图片');
    fitCanvas();
    exporter?.invalidate();
  }
  function setTool(tool) {
    state.tool = tool;
    for (const name of ['view', 'erase', 'restore']) $(name + 'Tool').setAttribute('aria-pressed', String(name === tool));
    canvas.style.cursor = tool === 'view' ? 'default' : 'crosshair';
    canvas.style.touchAction = tool === 'view' ? 'auto' : 'none';
    $('brushControls').hidden = tool === 'view';
    if (tool !== 'view' && state.view === 'original') state.view = 'transparent';
    render();
  }
  function setColor(value, rewrite = true) {
    let color = value.trim().replace(/^#/, '');
    if (!/^([0-9a-f]{3}|[0-9a-f]{6})$/i.test(color)) {
      state.validColor = false; $('hexColor').setAttribute('aria-invalid', 'true'); $('colorError').hidden = false; updateButtons(); return;
    }
    if (color.length === 3) color = color.split('').map(c => c + c).join('');
    state.color = '#' + color.toUpperCase(); state.validColor = true; state.view = 'result';
    $('colorPicker').value = state.color; if (rewrite) $('hexColor').value = state.color;
    $('hexColor').removeAttribute('aria-invalid'); $('colorError').hidden = true;
    let name = state.color;
    presets.forEach(button => { const selected = button.dataset.color === state.color; button.setAttribute('aria-pressed', String(selected)); if (selected) name = button.dataset.name; });
    $('colorName').textContent = '当前底色：' + name; updateButtons(); render();
    document.documentElement.style.setProperty('--picked', state.color);
  }
  async function imageFrom(blob) {
    const url = URL.createObjectURL(blob), image = new Image();
    try { image.src = url; await image.decode(); return image; } finally { URL.revokeObjectURL(url); }
  }
  function whiteMask() { mx.clearRect(0, 0, mask.width, mask.height); mx.globalCompositeOperation = 'source-over'; mx.fillStyle = 'white'; mx.fillRect(0, 0, mask.width, mask.height); }
  async function loadFile(file) {
    if (!file) return;
    const id = ++state.loadId;
    exporter?.invalidate();
    state.loading = true; state.processing = false; state.stroke = null; updateButtons(); status('正在读取图片…');
    try {
      if (!/\.(png|webp|jpe?g|gif|avif|bmp)$/i.test(file.name) && !/^image\/(png|webp|jpeg|gif|avif|bmp)$/.test(file.type)) throw new Error('请选择 PNG、WebP、JPG 等图片；HEIC 请先导出为 PNG。');
      if (file.size > 80 * 1024 * 1024) throw new Error('图片超过 80 MB，请缩小后重试。');
      const image = await imageFrom(file);
      if (id !== state.loadId) return;
      const w = image.naturalWidth, h = image.naturalHeight;
      if (!w || !h || w * h > 32000000 || Math.max(w, h) > 16384) throw new Error('请使用 3200 万像素以内、单边不超过 16384 像素的图片。');
      // Freeze animated formats, and send a normalized still image to the model.
      let still = image;
      if (/\.(gif|webp|avif)$/i.test(file.name) || /image\/(gif|webp|avif)/.test(file.type)) {
        const frozen = makeCanvas(w, h); context(frozen).drawImage(image, 0, 0);
        still = await imageFrom(await new Promise(resolve => frozen.toBlob(resolve))); frozen.width = frozen.height = 0;
      }
      if (id !== state.loadId) return;
      state.image = still; state.file = file; state.filename = file.name || '图片'; state.view = 'result'; state.zoom = 1; state.history = [];
      $('zoom').value = '1'; $('feather').value = '0'; $('featherValue').textContent = '0';
      const scale = Math.min(1, 2048 / Math.max(w, h)); mask.width = Math.max(1, Math.round(w * scale)); mask.height = Math.max(1, Math.round(h * scale));
      whiteMask(); state.baseline = mx.getImageData(0, 0, mask.width, mask.height); refreshMask();
      $('emptyState').hidden = true; $('canvasWrap').hidden = false; $('replaceFile').hidden = false; $('editToolbar').hidden = false; $('dropZone').classList.add('has-image');
      $('fileInfo').textContent = state.filename + ' · ' + w + ' × ' + h + ' px'; $('fileInfo').title = $('fileInfo').textContent;
      exporter.imageLoaded(); setTool('view'); render();
      status('图片已就绪。点击「自动抠人像」，也可以直接手动修边或换底色。');
    } catch (error) { if (id === state.loadId) status(error.message || '无法读取图片，请重试。', true); }
    finally { if (id === state.loadId) { state.loading = false; updateButtons(); } }
  }
  $('removeBackground').addEventListener('click', async () => {
    if (!state.image || busy() || !state.token) return;
    const id = state.loadId; state.processing = true; updateButtons(); setTool('view');
    status('正在本机识别人像和发丝，首次运行需要加载模型，请稍候…');
    let elapsed = 0;
    const timer = setInterval(() => { if (id === state.loadId) $('processTime').textContent = '已用时 ' + (++elapsed) + ' 秒 · 首次运行稍慢'; }, 1000);
    $('processTime').textContent = '正在准备模型…';
    try {
      // Browser-decoded pixels ensure EXIF orientation and animated images match the preview.
      const source = makeCanvas(state.image.naturalWidth, state.image.naturalHeight); context(source).drawImage(state.image, 0, 0);
      const blob = await new Promise(resolve => source.toBlob(resolve, 'image/png')); source.width = source.height = 0;
      if (!blob) throw new Error('图片内存不足，请缩小后重试。');
      const response = await fetch('/api/remove-background', { method: 'POST', headers: { 'Content-Type': 'image/png', 'X-Tool-Token': state.token }, body: blob, signal: AbortSignal.timeout(300000) });
      if (!response.ok) { const data = await response.json(); throw new Error(data.error || '抠图失败，请重试。'); }
      const result = await imageFrom(await response.blob());
      if (id !== state.loadId) return;
      remember(); mx.clearRect(0, 0, mask.width, mask.height); mx.drawImage(result, 0, 0, mask.width, mask.height);
      const pixels = mx.getImageData(0, 0, mask.width, mask.height);
      for (let i = 0; i < pixels.data.length; i += 4) { const alpha = pixels.data[i]; pixels.data[i] = pixels.data[i + 1] = pixels.data[i + 2] = 255; pixels.data[i + 3] = alpha; }
      mx.putImageData(pixels, 0, 0); state.baseline = mx.getImageData(0, 0, mask.width, mask.height);
      $('feather').value = '0'; $('featherValue').textContent = '0'; state.view = 'result'; refreshMask(); render();
      status('抠图完成。可切换透明结果检查边缘；用「擦除／恢复」修补，再选底色导出。');
    } catch (error) {
      if (id === state.loadId) status(error.name === 'TimeoutError' ? '处理超时，请稍后重试或使用更小的图片。' : error.message === 'Failed to fetch' ? '本地服务连接中断，请重新打开桌面应用。' : error.message, true);
    } finally { clearInterval(timer); if (id === state.loadId) { state.processing = false; updateButtons(); } }
  });
  function point(event) {
    const rect = canvas.getBoundingClientRect();
    return { x: (event.clientX - rect.left) * mask.width / rect.width, y: (event.clientY - rect.top) * mask.height / rect.height };
  }
  function dab(p) {
    const radius = Number($('brushSize').value) / 2, softness = Number($('brushSoftness').value) / 100;
    mx.globalCompositeOperation = state.tool === 'erase' ? 'destination-out' : 'source-over';
    const gradient = mx.createRadialGradient(p.x, p.y, radius * (1 - softness), p.x, p.y, radius);
    gradient.addColorStop(0, 'rgba(255,255,255,1)'); gradient.addColorStop(1, 'rgba(255,255,255,0)');
    mx.fillStyle = softness ? gradient : 'white'; mx.beginPath(); mx.arc(p.x, p.y, radius, 0, Math.PI * 2); mx.fill(); mx.globalCompositeOperation = 'source-over';
  }
  let paintFrame = 0;
  function painted() { if (!paintFrame) paintFrame = requestAnimationFrame(() => { paintFrame = 0; refreshMask(); render(); }); }
  canvas.addEventListener('pointerdown', event => {
    if (state.tool === 'view' || !state.image || busy() || event.button !== 0) return;
    event.preventDefault(); remember(); canvas.setPointerCapture(event.pointerId); state.stroke = point(event); dab(state.stroke); painted();
  });
  canvas.addEventListener('pointermove', event => {
    if (!state.stroke) return;
    const p = point(event), last = state.stroke, distance = Math.hypot(p.x - last.x, p.y - last.y);
    const steps = Math.max(1, Math.ceil(distance / Math.max(1, Number($('brushSize').value) / 8)));
    for (let i = 1; i <= steps; i++) dab({ x: last.x + (p.x - last.x) * i / steps, y: last.y + (p.y - last.y) * i / steps });
    state.stroke = p; painted();
  });
  function endStroke(event) {
    if (!state.stroke) return; state.stroke = null;
    if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
    refreshMask(); render(); updateButtons();
  }
  canvas.addEventListener('pointerup', endStroke); canvas.addEventListener('pointercancel', endStroke);
  function undo() {
    if (!state.history.length || busy()) return;
    const prior = state.history.pop(); mx.putImageData(prior.pixels, 0, 0); $('feather').value = prior.feather; $('featherValue').textContent = prior.feather;
    refreshMask(); render(); updateButtons(); status('已撤销上一步。');
  }
  $('undo').addEventListener('click', undo);
  $('resetMask').addEventListener('click', () => {
    remember(); mx.putImageData(state.baseline, 0, 0); $('feather').value = '0'; $('featherValue').textContent = '0'; refreshMask(); render(); status('已恢复到最近一次自动抠图结果。');
  });
  $('resetOriginal').addEventListener('click', () => {
    remember(); whiteMask(); $('feather').value = '0'; $('featherValue').textContent = '0'; refreshMask(); render(); status('已恢复完整原图，可重新抠图。');
  });
  for (const tool of ['view', 'erase', 'restore']) $(tool + 'Tool').addEventListener('click', () => setTool(tool));
  $('brushSize').addEventListener('input', event => $('brushSizeValue').textContent = event.target.value);
  $('brushSoftness').addEventListener('input', event => $('brushSoftnessValue').textContent = event.target.value + '%');
  let featherStart = '0';
  $('feather').addEventListener('pointerdown', () => { featherStart = $('feather').value; });
  $('feather').addEventListener('keydown', () => { featherStart = $('feather').value; });
  $('feather').addEventListener('input', event => { $('featherValue').textContent = event.target.value; refreshMask(); render(); });
  $('feather').addEventListener('change', () => { const value = $('feather').value; $('feather').value = featherStart; remember(); $('feather').value = value; });
  $('zoom').addEventListener('change', event => { state.zoom = Number(event.target.value); fitCanvas(); const stage = $('dropZone'); stage.scrollLeft = (stage.scrollWidth - stage.clientWidth) / 2; stage.scrollTop = (stage.scrollHeight - stage.clientHeight) / 2; });
  new ResizeObserver(fitCanvas).observe($('dropZone'));
  $('chooseFile').addEventListener('click', () => $('fileInput').click()); $('replaceFile').addEventListener('click', () => $('fileInput').click());
  $('fileInput').addEventListener('change', event => { loadFile(event.target.files[0]); event.target.value = ''; });
  presets.forEach(button => button.addEventListener('click', () => setColor(button.dataset.color)));
  $('colorPicker').addEventListener('input', event => setColor(event.target.value));
  $('hexColor').addEventListener('input', event => setColor(event.target.value, false)); $('hexColor').addEventListener('change', event => setColor(event.target.value));
  for (const [id, view] of [['originalView', 'original'], ['resultView', 'result'], ['transparentView', 'transparent']]) $(id).addEventListener('click', () => { state.view = view; if (view === 'original') setTool('view'); render(); });
  window.PhotoFileDrop.register({ id: 'portrait', zone: 'dropZone', input: 'fileInput', onFiles: files => loadFile(files[0]),
    blocked: () => state.exporting ? '图片正在导出，请完成后再拖入。' : '' });
  document.addEventListener('paste', event => {
    if ($('portraitPanel')?.hidden) return;
    if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement || event.target.isContentEditable) return;
    const item = [...(event.clipboardData?.items || [])].find(entry => entry.type.startsWith('image/'));
    if (item) { event.preventDefault(); loadFile(item.getAsFile()); }
  });
  document.addEventListener('keydown', event => {
    if ($('portraitPanel')?.hidden) return;
    if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement || event.target.isContentEditable) return;
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'z') { event.preventDefault(); undo(); }
  });
  exporter = window.PhotoExport.create({
    getSource: () => ({ image: state.image, mask: effective, color: state.color, filename: state.filename, loadId: state.loadId }),
    isBusy: busy, validColor: () => state.validColor,
    setBusy: value => { state.exporting = value; updateButtons(); }, status
  });
  $('quitTool').addEventListener('click', async () => {
    $('quitTool').disabled = true;
    try { await pageConnection.quit(); }
    catch (error) { status(error.message || '退出失败，请稍后重试。', true); }
    finally { updateButtons(); }
  });
  connect(); updateButtons();
})();
