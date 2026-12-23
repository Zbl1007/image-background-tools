window.PdfBook = (() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const { MAX_PDF_IMAGES, composePdf, pdfPageLayout, rotationMatrix } = window.PdfCompose;
  const preview = $('pdfBookPreview');
  const list = $('pdfBookList');
  const paper = $('pdfBookPaper');
  const output = $('pdfBookDownload');
  const images = [];
  let active = 0, busy = false, result = null;

  function sizeText(bytes) {
    if (bytes < 1000) return `${bytes} B`;
    if (bytes < 1_000_000) return `${(Math.ceil(bytes / 100) / 10).toFixed(1)} KB`;
    return `${(bytes / 1_000_000).toFixed(2)} MB`;
  }

  function status(text) {
    $('pdfBookStatus').textContent = text;
  }

  function setBusy(value) {
    busy = value;
    $('pdfExtractMode').disabled = $('pdfComposeMode').disabled = value;
    update();
  }

  function show(composing) {
    if (busy || $('pdfExtractMode').disabled) return;
    $('pdfExtractMode').setAttribute('aria-pressed', String(!composing));
    $('pdfComposeMode').setAttribute('aria-pressed', String(composing));
    $('pdfExtract').hidden = $('pdfExtractControls').hidden = composing;
    $('pdfCompose').hidden = $('pdfBookControls').hidden = !composing;
  }

  function discardResult() {
    if (result) URL.revokeObjectURL(result.url);
    result = null;
    output.removeAttribute('href');
    output.hidden = true;
    $('pdfBookError').textContent = '';
    status('');
  }

  function draw(ctx, source, item, plan, x, y, width, height) {
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(width / plan.imageWidth, height / plan.imageHeight);
    ctx.transform(...rotationMatrix(item.width, item.height, item.rotation));
    ctx.drawImage(source, 0, 0, item.width, item.height);
    ctx.restore();
  }

  function renderPreview() {
    const item = images[active];
    if (!item) {
      preview.width = preview.height = 0;
      return;
    }
    const plan = pdfPageLayout(item.width, item.height, paper.value, item.rotation);
    const scale = 1200 / Math.max(plan.paperWidth, plan.paperHeight);
    preview.width = Math.max(1, Math.round(plan.paperWidth * scale));
    preview.height = Math.max(1, Math.round(plan.paperHeight * scale));
    preview.setAttribute('aria-label', `第 ${active + 1} 页纸张预览`);
    const ctx = preview.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, preview.width, preview.height);
    ctx.scale(preview.width / plan.paperWidth, preview.height / plan.paperHeight);
    draw(ctx, item.thumb, item, plan, plan.drawX, plan.drawY, plan.drawWidth, plan.drawHeight);
  }

  function update() {
    const count = images.length;
    $('pdfBookEmpty').hidden = count > 0;
    $('pdfBookStage').hidden = !count;
    $('pdfBookAdd').hidden = $('pdfBookClear').hidden = !count;
    $('pdfBookHint').hidden = count > 0;
    $('pdfBookCount').textContent = count ? `${active + 1} / ${count} 页` : '';
    $('pdfBookChoose').disabled = $('pdfPhotos').disabled = $('pdfBookAdd').disabled = busy || count >= MAX_PDF_IMAGES;
    $('pdfBookClear').disabled = $('pdfBookRotate').disabled = $('pdfBookRemove').disabled = busy || !count;
    $('pdfBookPrev').disabled = busy || active === 0;
    $('pdfBookNext').disabled = busy || active >= count - 1;
    paper.disabled = busy;
    $('pdfBookMargin').textContent = paper.value === 'image' ? '图片铺满纸张，长边 297 mm。' : '四周至少保留 10 mm 白边。';
    $('pdfBookGenerate').disabled = busy || !count;
    $('pdfBookGenerate').hidden = !!result;
    output.hidden = !result || busy;
    if (result && !busy) status(`${count} 页 · ${sizeText(result.bytes)}`);
    for (const button of list.children) button.disabled = busy;
  }

  function select(index) {
    active = index;
    for (const [i, button] of [...list.children].entries()) button.setAttribute('aria-pressed', String(i === index));
    const current = list.children[index];
    if (current && current.offsetTop < list.scrollTop) list.scrollTop = current.offsetTop;
    if (current && current.offsetTop + current.offsetHeight > list.scrollTop + list.clientHeight) {
      list.scrollTop = current.offsetTop + current.offsetHeight - list.clientHeight;
    }
    renderPreview();
    update();
  }

  function edit(index) {
    discardResult();
    list.replaceChildren();
    images.forEach((item, i) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.title = item.file.name;
      const label = document.createElement('span');
      label.textContent = `第 ${i + 1} 页`;
      item.thumb.style.transform = `rotate(${item.rotation}deg)`;
      button.append(item.thumb, label);
      button.addEventListener('click', () => select(i));
      list.append(button);
    });
    select(Math.max(0, Math.min(index, images.length - 1)));
  }

  async function withImage(file, use) {
    const url = URL.createObjectURL(file);
    try {
      // HTMLImageElement decodes JPEG orientation before exposing naturalWidth/naturalHeight.
      const image = new Image();
      image.src = url;
      try { await image.decode(); }
      catch { throw new Error(`无法读取「${file.name}」，请换一张图片。`); }
      return await use(image);
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  async function prepare(file) {
    return withImage(file, async image => {
      const { naturalWidth: width, naturalHeight: height } = image;
      const scale = Math.min(1, 960 / Math.max(width, height));
      const canvas = document.createElement('canvas');
      try {
        canvas.width = Math.max(1, Math.round(width * scale));
        canvas.height = Math.max(1, Math.round(height * scale));
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
        const thumb = new Image();
        thumb.alt = '';
        thumb.src = canvas.toDataURL('image/jpeg', 0.85);
        await thumb.decode();
        return { file, width, height, rotation: 0, thumb };
      } finally { canvas.width = canvas.height = 0; }
    });
  }

  async function add(files) {
    if (busy || !files.length) return;
    if (files.length + images.length > MAX_PDF_IMAGES) {
      $('pdfBookError').textContent = `最多选择 ${MAX_PDF_IMAGES} 张，还可添加 ${MAX_PDF_IMAGES - images.length} 张。`;
      return;
    }
    const additions = [];
    setBusy(true);
    $('pdfBookError').textContent = '';
    try {
      for (const file of files) {
        status(`正在读取第 ${additions.length + 1} / ${files.length} 张…`);
        additions.push(await prepare(file));
      }
      const first = images.length;
      images.push(...additions);
      edit(first);
    } catch (error) {
      $('pdfBookError').textContent = error.message || '无法读取图片，请重新选择。';
      status('');
    } finally { setBusy(false); }
  }

  function encode(item, plan, index) {
    status(`正在生成第 ${index + 1} / ${images.length} 页…`);
    return withImage(item.file, async image => {
      const canvas = document.createElement('canvas');
      try {
        canvas.width = plan.pixelWidth;
        canvas.height = plan.pixelHeight;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        draw(ctx, image, item, plan, 0, 0, canvas.width, canvas.height);
        const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.9));
        if (!blob) throw new Error(`无法编码第 ${index + 1} 页，请检查图片。`);
        return new Uint8Array(await blob.arrayBuffer());
      } finally { canvas.width = canvas.height = 0; }
    });
  }

  async function generate() {
    if (busy || !images.length || result) return;
    setBusy(true);
    $('pdfBookError').textContent = '';
    try {
      const bytes = await composePdf(images, paper.value, encode);
      const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
      result = { url, bytes: bytes.length };
      output.href = url;
    } catch (error) {
      $('pdfBookError').textContent = error.message || '生成失败，请减少图片后重试。';
      status('');
    } finally { setBusy(false); }
  }

  function move(step) {
    const next = active + step;
    if (busy || !images[next]) return;
    images.splice(next, 0, ...images.splice(active, 1));
    edit(next);
  }

  $('pdfExtractMode').addEventListener('click', () => show(false));
  $('pdfComposeMode').addEventListener('click', () => show(true));
  for (const id of ['pdfBookAdd', 'pdfBookChoose']) $(id).addEventListener('click', () => $('pdfPhotos').click());
  $('pdfPhotos').addEventListener('change', event => {
    void add([...event.target.files]);
    event.target.value = '';
  });
  $('pdfBookPrev').addEventListener('click', () => move(-1));
  $('pdfBookNext').addEventListener('click', () => move(1));
  $('pdfBookRotate').addEventListener('click', () => {
    images[active].rotation = (images[active].rotation + 90) % 360;
    edit(active);
  });
  $('pdfBookRemove').addEventListener('click', () => { images.splice(active, 1); edit(active); });
  $('pdfBookClear').addEventListener('click', () => { images.length = 0; edit(0); });
  paper.addEventListener('change', () => { discardResult(); renderPreview(); update(); });
  $('pdfBookGenerate').addEventListener('click', generate);
  window.addEventListener('pagehide', event => { if (!event.persisted) discardResult(); });
  update();
  return { show, add, sizeText, busy: () => busy };
})();
