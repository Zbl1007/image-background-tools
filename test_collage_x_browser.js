// Check the off-center partition against samples chosen independently of its layout code.
async (page) => {
  const assert = require('node:assert/strict');
  const fs = require('node:fs/promises');
  const id = key => page.locator('#' + key);
  const handle = id('collJunction');
  const clickTemplate = key => page.locator(`[data-template="${key}"]`).click();
  const ready = () => page.waitForFunction(() => !document.getElementById('collSave').disabled);
  await id('collageTab').click();
  await id('collGroup').selectOption('创意拼贴'); await id('collQuantity').selectOption('4');
  await clickTemplate('x-split');
  assert.equal(await page.locator('.coll-slot').count(), 4);
  assert.ok(await handle.isVisible()); assert.ok(await id('collSave').isDisabled());
  const colors = ['#cb3945', '#388b57', '#3768d1', '#df9b33'];
  const images = await page.evaluate(colors => colors.map(color => {
    const c = document.createElement('canvas'); c.width = c.height = 200;
    const ctx = c.getContext('2d'); ctx.fillStyle = color; ctx.fillRect(0, 0, 200, 200);
    return c.toDataURL().split(',')[1];
  }), colors);
  await id('collInput').setInputFiles(images.map((s, i) => ({name: `slot-${i}.png`, mimeType: 'image/png', buffer: Buffer.from(s, 'base64')})));
  await ready(); await id('collMargin').fill('0'); await id('collSize').selectOption('2160');
  await handle.scrollIntoViewIfNeeded();
  const box = await id('collSheet').boundingBox();
  const x = u => box.x + box.width * u, y = v => box.y + box.height * v;
  await page.mouse.move(x(.5), y(.5)); await page.mouse.down();
  await page.mouse.move(x(.72), y(.32), {steps:4}); await page.mouse.up();
  const location = () => handle.evaluate(b => [parseFloat(b.style.left), parseFloat(b.style.top)]);
  const [cx, cy] = await location(); assert.ok(Math.abs(cx - 72) < .5 && Math.abs(cy - 32) < .5);
  await handle.press('ArrowRight'); await handle.press('ArrowLeft');
  for (const [u,v,i] of [[.5,.08,0],[.93,.50,1],[.55,.88,2],[.55,.40,3]]) {
    await page.mouse.click(x(u),y(v)); assert.equal(await page.locator('.coll-slot[aria-pressed=true]').getAttribute('data-index'),String(i));
  }
  for (const format of ['png','jpeg']) {
    await id('collFormat').selectOption(format);
    const pending = page.waitForEvent('download'); await id('collSave').click();
    const download = await pending; const blob = await fs.readFile(await download.path());
    const pixels = await page.evaluate(async ({source, format, cx, cy}) => {
      const im = new Image(); im.src=`data:image/${format};base64,${source}`; await im.decode();
      const c = document.createElement('canvas'); c.width=im.width;c.height=im.height;c.getContext('2d').drawImage(im,0,0);
      return [[.5,.08],[.93,.5],[.55,.88],[.55,.40],[cx/100,cy/100]].map(([u,v]) => [c,document.getElementById('collCanvas')].map(canvas => [...canvas.getContext('2d').getImageData(Math.floor(u*canvas.width),Math.floor(v*canvas.height),1,1).data].slice(0,3)));
    }, {source:blob.toString('base64'),format,cx,cy});
    [...colors,'#f8f4ec'].forEach((hex,i) => {
      const rgb = hex.match(/[\da-f]{2}/g).map(v => parseInt(v,16));
      for (const values of pixels[i]) assert.ok(values.every((value,j) => Math.abs(value-rgb[j])<=5),`${format} slot ${i}: ${values}`);
    }); await ready();
  }
  await clickTemplate('accordion'); assert.ok(await handle.isHidden()); await clickTemplate('x-split');
  assert.deepEqual(await location(),[cx,cy]); await id('collResetJunction').click();assert.deepEqual(await location(),[50,50]);
  await page.setViewportSize({width:375,height:800}); await handle.press('Shift+ArrowUp');
  assert.deepEqual(await location(),[50,45]); assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth));
  return 'Center drag, triangle hits, preview and decoded JPEG/PNG, template switching, reset, small viewport and keyboard passed';
}
