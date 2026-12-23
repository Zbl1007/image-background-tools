async (page) => {
  const assert = (condition, message) => { if (!condition) throw new Error(message); };
  const el = id => page.locator('#' + id);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.setViewportSize({ width: 1280, height: 860 });
  await el('pdfTab').click();
  assert(await el('pdfComposeMode').count(), 'Missing local image-to-PDF tool');
  await el('pdfInput').setInputFiles('tmp/pdfs/many-pages.pdf');
  await el('pdfPick').waitFor({ state: 'visible' });
  await el('pdfPick').click();
  await el('pdfPickClear').click();
  assert(await el('pdfPickApply').isDisabled(), 'An empty draft is not a valid selection');
  const pick = number => page.locator(`#pdfPickGrid [data-page="${number}"]`).click();
  await pick(4);
  await pick(1);
  await pick(3);
  await el('pdfPickNext').click();
  await page.waitForFunction(() => document.querySelectorAll('#pdfPickGrid img').length === 6);
  await pick(9);
  await el('pdfPickApply').click();
  assert(await el('pdfRange').inputValue() === '1, 3-4, 9', 'Incorrect cross-group page ranges');
  await el('pdfDpi').selectOption('150');
  await el('pdfConvert').click();
  await el('pdfCancel').waitFor({ state: 'hidden' });
  const resultPages = () => page.locator('.pdf-card').evaluateAll(cards => cards.map(card => card.dataset.page).join(','));
  assert(await resultPages() === '1,3,4,9', 'Unexpected page order');
  await el('pdfPick').click();
  await el('pdfPickClear').click();
  await page.keyboard.press('Escape');
  assert(await resultPages() === '1,3,4,9', 'Cancelling the draft cleared results');
  await el('pdfComposeMode').click();
  const images = await page.evaluate(() => ['red', 'blue'].map((color, index) => {
    const canvas = document.createElement('canvas');
    canvas.width = index === 0 ? 400 : 200;
    canvas.height = index === 0 ? 200 : 400;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.clearRect(0, 0, 60, 60);
    return canvas.toDataURL().split(',')[1];
  }));
  const files = images.map((img, index) => ({ name: `page-${index}.png`, mimeType: 'image/png', buffer: Buffer.from(img, 'base64') }));
  await el('pdfPhotos').setInputFiles(files);
  await page.locator('#pdfBookList button').first().click();
  await el('pdfBookRotate').click();
  await el('pdfBookNext').click();
  await el('pdfBookGenerate').click();
  await el('pdfBookDownload').waitFor({ state: 'visible' });
  const pending = page.waitForEvent('download');
  await el('pdfBookDownload').click();
  const download = await pending;
  assert(download.suggestedFilename() === '图片合并.pdf', 'Missing PDF filename');
  const chunks = [];
  for await (const chunk of await download.createReadStream()) chunks.push(chunk);
  const rendered = await page.evaluate(async bytes => {
    const pdfjs = await import('/assets/pdfjs/legacy/build/pdf.min.mjs');
    const loading = pdfjs.getDocument({ data: new Uint8Array(bytes) });
    const samples = [];
    try {
      const doc = await loading.promise;
      for (let number = 1; number <= doc.numPages; number++) {
        const item = await doc.getPage(number);
        const viewport = item.getViewport({ scale: 1 });
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(viewport.width);
        canvas.height = Math.round(viewport.height);
        await item.render({ canvas, viewport }).promise;
        const ctx = canvas.getContext('2d');
        const pixel = (x, y) => [...ctx.getImageData(x, y, 1, 1).data].slice(0, 3);
        samples.push({ width: canvas.width, height: canvas.height, center: pixel(300, 400), margin: pixel(300, 16),
          left: pixel(148, 74), right: pixel(450, 74) });
      }
    } finally { await loading.destroy(); }
    return samples;
  }, [...Buffer.concat(chunks)]);
  const white = pixel => pixel.every(channel => channel > 230);
  assert(rendered.length === 2 && rendered.every(p => p.width === 595 && p.height === 842 && white(p.margin)), 'Wrong A4 size or margins');
  assert(rendered[0].center[2] > 230 && white(rendered[0].left), 'Blue page order or transparency incorrect');
  assert(rendered[1].center[0] > 230 && white(rendered[1].right) && !white(rendered[1].left), 'Red page rotation incorrect');
  assert((await el('pdfBookStatus').innerText()).includes('KB'), 'Small files should display their size in KB');
  await el('pdfExtractMode').click();
  assert(await resultPages() === '1,3,4,9', 'Lost existing PDF results');
  await el('pdfComposeMode').click();
  assert(await el('pdfBookDownload').isVisible(), 'Lost generated document');
  await el('pdfBookPaper').selectOption('image');
  assert(await el('pdfBookDownload').isHidden(), 'Settings did not invalidate the old file');
  for (const width of [320, 375, 768, 1280]) {
    await page.setViewportSize({ width, height: 810 });
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `Overflow at ${width}`);
  }
  await el('pdfBookClear').click();
  assert(!errors.length, errors.join('\n'));
  return { passed: true, pages: rendered.length, selected: [1, 3, 4, 9] };
}
