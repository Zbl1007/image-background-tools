async (page) => {
  const assert = (condition, reason) => { if (!condition) throw new Error(reason); };
  const byId = id => page.locator('#' + id);
  const ready = () => page.waitForFunction(() => !document.getElementById('stitchFiles').disabled);
  await page.setViewportSize({ width: 1280, height: 1000 });
  await byId('stitchTab').click();
  const fixtures = await page.evaluate(() => {
    return [0, 230].map(offset => {
      const c = document.createElement('canvas'); c.width = 360; c.height = 700;
      const ctx = c.getContext('2d');
      const data = ctx.createImageData(c.width, c.height);
      for (let y = 0; y < c.height; y++) {
        const row = y < 64 || y >= 620 ? y : y + offset;
        for (let x = 0; x < c.width; x++) {
          const shade = Math.floor(Math.abs(87323 * Math.sin(82521 * row + Math.floor(x / 8) * 237.1)) % 230);
          data.data.set([shade, shade, shade, 255], (y * c.width + x) * 4);
        }
      }
      ctx.putImageData(data, 0, 0);
      return c.toDataURL().split(',')[1];
    });
  });
  const files = fixtures.map((data, i) => ({ name: `chat-${i}.png`, mimeType: 'image/png', buffer: Buffer.from(data, 'base64') }));
  await byId('stitchFiles').setInputFiles(files);
  await ready();
  assert(await byId('stitchDetect').isVisible(), 'Missing screenshot deduplication control');
  await byId('stitchDetect').click();
  await ready();
  assert(await byId('stitchDimensions').textContent() === '360 × 930 px', 'Repeated chat rows or missing toolbar');
  await byId('stitchMask').click();
  const bounds = await page.locator('#stitchPreview .stitch-piece').first().boundingBox();
  await page.mouse.move(bounds.x + bounds.width * 0.7, bounds.y + 120);
  await page.mouse.down();
  await page.mouse.move(bounds.x - 12, bounds.y + 10);
  await page.mouse.up();
  assert(await page.locator('#stitchList .stitch-cover').count() === 1, 'Reel did not update after redacting');
  await byId('stitchMask').click();
  await byId('stitchTransparent').check();
  await byId('stitchExport').click();
  await byId('stitchDialog').waitFor({ state: 'visible' });
  const pixel = await byId('stitchEncoded').evaluate(image => {
    const c = document.createElement('canvas');
    const ctx = c.getContext('2d');
    ctx.drawImage(image, 0, 0);
    return [...ctx.getImageData(10, 40, 1, 1).data];
  });
  assert(pixel.join(',') === '37,40,45,255', 'Mask missing from encoded PNG');
  await byId('stitchAdjust').click();
  await byId('stitchUndo').click();
  assert(await byId('stitchSave').isDisabled(), 'Undo did not invalidate the checked result');
  await byId('stitchRestore').click();
  await byId('stitchWidth').fill('3600');
  assert(await byId('stitchExport').isDisabled(), 'Oversize image generated');
  assert(await page.locator('#stitchPreview img').count() === 2, 'Oversize preview missing');
  await byId('stitchSplit').click();
  await page.locator('#stitchSegments button').nth(1).click();
  await byId('stitchExport').click();
  await byId('stitchDialog').waitFor({ state: 'visible' });
  assert(await byId('stitchActualDimensions').textContent() === '3600 × 7000', 'Unexpected segment dimensions');
  const pending = page.waitForEvent('download');
  await byId('stitchSave').click();
  assert((await pending).suggestedFilename().includes('第2段'), 'Missing part number');
  await byId('stitchAdjust').click();
  await byId('stitchClear').click();

  const receipts = await page.evaluate(() => [false, true].map(second => {
    const c = document.createElement('canvas'); c.width = 360; c.height = 700;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#eee'; ctx.fillRect(0, 0, 360, 700);
    const photoTop = second ? 120 : 360;
    for (let row = 0; row < 150; row++) {
      for (let x = 0; x < 30; x++) {
        const shade = Math.round(Math.abs(98777 * Math.sin(row * 821 + x * 843.557)) % 220);
        ctx.fillStyle = `rgb(${shade},${shade},${shade})`;
        ctx.fillRect(50 + x * 8, photoTop + row, 8, 1);
      }
    }
    ctx.fillStyle = '#b00020'; ctx.font = '16px sans-serif';
    ctx.fillText(second ? '¥365.00' : '¥108.00', 90, second ? 95 : 550);
    return c.toDataURL().split(',')[1];
  }));
  await byId('stitchFiles').setInputFiles(receipts.map((data, i) => ({
    name: `receipt-${i}.png`, mimeType: 'image/png', buffer: Buffer.from(data, 'base64'),
  })));
  await ready();
  await byId('stitchDetect').click();
  await ready();
  assert(await byId('stitchDimensions').textContent() === '360 × 1400 px', 'A repeated photo caused different amounts to be cropped');
  await byId('stitchExport').click();
  await byId('stitchDialog').waitFor({ state: 'visible' });
  const keptBothAmounts = await byId('stitchEncoded').evaluate(image => {
    const c = document.createElement('canvas'); c.width = 360; c.height = 1400;
    const ctx = c.getContext('2d');
    ctx.drawImage(image, 0, 0);
    return [550, 700 + 95].every(y => ctx.getImageData(90, y - 18, 100, 20).data
      .some((red, i, rgba) => i % 4 === 0 && red > rgba[i + 1] + 70));
  });
  assert(keptBothAmounts, 'The encoded PNG lost an amount beside a repeated photo');
  await byId('stitchAdjust').click();
  await byId('stitchClear').click();
  return { passed: true, checks: 'fixed bars, deduplication, conflicting amounts, reverse drag, burnt-in mask, undo, over-limit preview and segment export' };
}
