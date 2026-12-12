async (page) => {
  const assert = (value, message) => { if (!value) throw new Error(message); };
  const el = id => page.locator('#' + id);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.waitForFunction(() => !document.querySelector('#download').disabled);
  assert(await el('resizeTab').count(), 'Missing compression tool');
  await el('sizePreset').selectOption('295x413');
  assert(await el('printPhoto').isDisabled() && await el('versions').isDisabled(), 'Demo offered batch export or printing');
  await el('download').click();
  await el('exportDialog').waitFor();
  assert(await el('saveExport').isDisabled(), 'Demo allowed saving');
  await el('closeExport').click();
  await el('transparentView').click();
  const alpha = await el('previewCanvas').evaluate(canvas => canvas.toDataURL().split(',')[1]);
  await el('fileInput').setInputFiles({ name: 'portrait.png', mimeType: 'image/png', buffer: Buffer.from(alpha, 'base64') });
  await page.waitForFunction(() => document.querySelector('#fileName').textContent === 'portrait.png');
  await el('requirements').click();
  for (const invalid of ['295×413 JPG 最小 30 KB 最大 20 KB', '1.bad.413.jpg.0.20.cover.438EDB']) {
    await el('noticeText').fill(invalid);
    assert(await el('applyNotice').isDisabled() && await el('noticeWarnings').textContent(), 'Invalid spec accepted: ' + invalid);
  }
  await el('noticeText').fill('白底，295 × 413 像素，JPG，10–20 KB');
  await el('applyNotice').click();
  await el('versions').click();
  await page.locator('#versionSizes input[value="480x640"]').check();
  for (const color of ['#FFFFFF', '#438EDB', '#D94646']) {
    await page.locator(`#versionColors input[value="${color}"]`).check();
  }
  await el('makeVersions').click();
  await page.waitForFunction(() => document.querySelector('#versionCount').textContent === '已生成 6 / 6 张');
  const versions = [];
  for (const link of await page.locator('#versionResults a').all()) {
    const pending = page.waitForEvent('download');
    await link.click();
    const download = await pending;
    const chunks = [];
    for await (const chunk of await download.createReadStream()) chunks.push(chunk);
    const bytes = Buffer.concat(chunks);
    assert(bytes.readUInt16BE(0) === 0xffd8, 'Batch file was not JPEG');
    const size = await page.evaluate(async data => {
      const image = new Image();
      image.src = 'data:image/jpeg;base64,' + data;
      await image.decode();
      return `${image.naturalWidth}x${image.naturalHeight}`;
    }, bytes.toString('base64'));
    versions.push({name: download.suggestedFilename(), size, bytes: bytes.length});
  }
  assert(new Set(versions.map(file => file.name)).size === 6, 'Missing or duplicate batch output');
  for (const size of ['295x413', '480x640']) {
    for (const color of ['FFFFFF', '438EDB', 'D94646']) {
      const file = versions.find(item => item.name.endsWith(`-${color}-${size}.jpg`));
      assert(file?.size === size, `Invalid ${color} ${size} output`);
      assert(file.bytes >= 10000 && file.bytes <= 20000, `Out of range: ${file.name}`);
    }
  }
  await page.locator('#versionsDialog [data-close]').first().click();
  await el('minKB').fill('');
  await el('minKB').press('Minus');
  assert(await el('download').isDisabled(), 'Invalid KB field accepted while enabled');
  await el('limitFileSize').uncheck();
  assert(await el('download').isEnabled(), 'Hidden invalid KB field blocked an unlimited export');
  await page.reload();
  await page.waitForFunction(() => !document.querySelector('#download').disabled);
  await el('fileInput').setInputFiles('output/playwright/portrait-closeup.jpg');
  await page.waitForFunction(() => document.querySelector('#fileName').textContent.includes('portrait-closeup'));
  assert(await el('downloadTransparent').isDisabled(), 'Opaque photo offered transparent export');
  await el('requirements').click();
  await el('noticeText').fill('近期白底证件照，295×413 像素，JPG，大小 10–20 KB');
  assert((await el('noticeSummary').textContent()).includes('10–20 KB'), 'Range not recognized');
  assert(await el('exportWidth').inputValue() === '852', 'Notice applied without confirmation');
  await el('applyNotice').click();
  assert(await el('exportWidth').inputValue() === '295' && await el('exportHeight').inputValue() === '413', 'Wrong notice size');
  assert(await el('exportFit').inputValue() === 'cover', 'Wrong preset composition');
  await el('cropX').fill('0');
  await el('requirements').click();
  await el('noticeText').fill('20KB以内');
  await el('applyNotice').click();
  assert(await el('cropX').inputValue() === '0', 'KB-only requirements changed the crop');
  await el('cropX').fill('50');
  await el('sizePreset').selectOption('413x579');
  await el('exportFit').selectOption('contain');
  assert(!(await el('printSummary').textContent()).includes('放大'), 'Contained landscape photo incorrectly flagged for enlargement');
  await el('sizePreset').selectOption('295x413');
  await el('download').click();
  await el('exportDialog').waitFor();
  assert(await el('saveExport').isEnabled(), 'Expected original image to fit the specified range');
  await el('closeExport').click();
  await el('printPhoto').click();
  await el('exportDialog').waitFor();
  assert(await el('actualDimensions').textContent() === '1800 × 1200' && await el('saveExport').isEnabled(), 'Print sheet was KB limited or the wrong size');
  await el('closeExport').click();
  await el('resizeTab').click();
  const fixture = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 640; canvas.height = 480;
    const context = canvas.getContext('2d');
    context.fillStyle = 'red'; context.fillRect(10, 0, 630, 480);
    return canvas.toDataURL().split(',')[1];
  });
  await el('resizeFile').setInputFiles({ name: 'alpha.png', mimeType: 'image/png', buffer: Buffer.from(fixture, 'base64') });
  await page.waitForFunction(() => document.querySelector('#resizeWidth').value === '640');
  const half = page.locator('[data-resize-scale="50"]');
  await half.click(); await half.click();
  assert(await el('resizeWidth').inputValue() === '320' && await el('resizeHeight').inputValue() === '240', 'Compounded scaling');
  await page.locator('input[name=resizeFormat][value=png]').check();
  await el('resizeMax').fill('1');
  await el('resizeGenerate').click();
  await el('exportDialog').waitFor();
  const pixel = () => el('encodedImage').evaluate(image => {
    const ctx = document.createElement('canvas').getContext('2d');
    ctx.drawImage(image, 0, 0);
    return Array.from(ctx.getImageData(0,0,1,1).data);
  });
  assert((await pixel())[3] === 0, 'PNG lost transparency');
  assert(await el('saveExport').isDisabled(), 'Exceeded PNG limit');
  await el('retryJpg').click();
  await page.waitForFunction(() => document.querySelector('#exportDialog').open && document.querySelector('#actualFormat').textContent === 'JPG');
  assert((await pixel()).every(c => c > 225), 'JPG background is not white');
  await el('closeExport').click();
  await el('resizeMin').fill('30');
  assert(await el('resizeGenerate').isDisabled(), 'Invalid range allowed');
  await el('resizeMax').fill('40');
  await el('resizeGenerate').click();
  await el('exportDialog').waitFor();
  assert(await el('saveExport').isDisabled() && (await el('exportVerdict').textContent()).includes('下限'), 'Did not enforce minimum size');
  await el('closeExport').click();
  await el('portraitTab').click();
  assert(await el('exportWidth').inputValue() === '295', 'Switching tools discarded settings');
  for (const width of [320, 375, 768, 1280]) {
    await page.setViewportSize({width, height: 810});
    for (const tool of ['portrait', 'resize', 'stitch', 'collage', 'pdf']) {
      await el(tool + 'Tab').click();
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${tool} overflow at ${width}`);
    }
  }
  assert(!errors.length, errors.join('\n'));
}
