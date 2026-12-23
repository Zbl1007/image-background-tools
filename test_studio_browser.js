// Visual feedback: the backdrop follows the chosen color, and effects never linger.
async (page) => {
  const assert = (value, message) => { if (!value) throw new Error(message); };
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.waitForFunction(() => !document.querySelector('#download').disabled);
  const settled = color => page.waitForFunction(expected =>
    document.querySelector('.backdrop-paper').style.getPropertyValue('--paper-color').toLowerCase() === expected
    && document.querySelector('.backdrop-next').hidden, color, { timeout: 4000 });
  for (const name of ['证件蓝', '证件红', '奶油', '深黑']) await page.locator(`[data-name=${name}]`).click();
  await settled('#242a26');
  // Custom colors keep the same label, so the paper must not depend on its text changing.
  await page.locator('#hexColor').fill('#112233'); await settled('#112233');
  await page.locator('#hexColor').fill('#445566'); await settled('#445566');
  const paper = await page.evaluate(() => {
    const ctx = document.createElement('canvas').getContext('2d');
    ctx.fillStyle = getComputedStyle(document.querySelector('.backdrop-paper')).backgroundColor; ctx.fillRect(0, 0, 1, 1);
    return [...ctx.getImageData(0, 0, 1, 1).data];
  });
  assert(Math.min(...paper) > 150, 'Backdrop paper must stay pale: ' + paper);

  const announce = () => page.evaluate(() => { document.querySelector('#status').textContent = ''; document.querySelector('#status').textContent = '抠图完成'; });
  await announce();
  await page.waitForFunction(() => !document.querySelector('#shutter').hidden);
  await page.waitForFunction(() => document.querySelector('#shutter').hidden, null, { timeout: 4000 });

  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.locator('[data-name=纯白]').click();
  await page.evaluate(() => new Promise(resolve => setTimeout(resolve)));
  assert(await page.evaluate(() => document.querySelector('.backdrop-next').hidden
    && document.querySelector('.backdrop-paper').style.getPropertyValue('--paper-color') === '#ffffff'), 'Reduced motion must switch at once');
  await announce();
  assert(await page.locator('#shutter').isHidden(), 'Reduced motion must skip the shutter');

  assert(await page.evaluate(() => document.fonts.load('20px "Studio Title"', '底色').then(fonts => fonts.length === 1)), 'Title font missing');
  for (const width of [320, 375, 550, 768, 935, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    const clear = await page.evaluate(() => document.querySelector('.backdrop-roll').getBoundingClientRect().top
      >= document.querySelector('#fileInfo').getBoundingClientRect().bottom - 1);
    assert(clear, 'The backdrop roll covers the file details at ' + width);
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'Overflow at ' + width);
  }
  assert(!errors.length, errors.join('; '));
}
