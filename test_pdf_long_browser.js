async (page) => {
  const errors = [], uploads = [], engine = page.context().browser().browserType().name();
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => { if (request.method() === 'POST' && !/\/api\/(page-close|quit|launch)$/.test(new URL(request.url()).pathname)) uploads.push(request.url()); });
  const assert = (value, message) => { if (!value) throw new Error(message); };
  const idle = () => page.waitForFunction(() => document.querySelector('#pdfCancel').hidden);
  const generate = async () => { await page.locator('#pdfConvert').click(); await idle(); };
  const load = async file => { await page.locator('#pdfInput').setInputFiles(file); await idle(); };
  const save = async (name, button = '#pdfDownloadAll') => {
    const pending = page.waitForEvent('download'); await page.locator(button).click(); const downloaded = await pending;
    assert(!downloaded.suggestedFilename().endsWith('.zip'), 'Long-image download was a ZIP');
    await downloaded.saveAs('output/playwright/pdf-long-' + engine + '-' + name);
  };
  await page.setViewportSize({width:1280,height:1000}); await page.locator('#pdfTab').click();
  await load('tmp/pdfs/整页测试.pdf');
  await page.locator('#pdfOutput').selectOption('long');
  assert(await page.locator('#pdfDpiLabel').isHidden() && await page.locator('#pdfLongOptions').isVisible(), 'Output settings not switched');
  await page.locator('#pdfCustomPages').check(); await page.locator('#pdfRange').fill('6, 1, 3, 1');
  await page.locator('#pdfLongWidth').fill('360'); await page.locator('#pdfLongGap').fill('14');
  await generate();
  assert(await page.locator('#pdfLongResult').isVisible(), 'No long result: '+await page.locator('#pdfError').textContent());
  assert((await page.locator('#pdfResultCount').textContent()).includes('360 × 1228 px'), 'Sparse-page combined dimensions');
  assert((await page.locator('#pdfLongPages').textContent()).includes('1、3、6'), 'Page order or deduplication');
  assert(await page.locator('.pdf-card').count()===0, 'Long mode unnecessarily generated individual downloads');
  await save('sparse.png');
  await page.locator('#pdfLongOpen').click(); await page.locator('#pdfPreviewDialog').waitFor({state:'visible'});
  await page.waitForFunction(() => document.querySelector('#pdfPreviewImage').naturalHeight===1228);
  assert(await page.locator('#pdfPreviewSave').textContent()==='保存长图', 'Wrong preview save action');
  await save('preview-same.png','#pdfPreviewSave'); await page.locator('#pdfPreviewClose').click();
  await page.locator('#stitchTab').click(); await page.locator('#pdfTab').click();
  assert(await page.locator('#pdfLongResult').isVisible() && !await page.locator('#pdfDownloadAll').isDisabled(), 'Mode tab switch lost result');
  for (const width of [375,768,1280]) {
    await page.setViewportSize({width,height:1000});
    await page.locator('.pdf-settings').evaluate(element=>element.scrollTop=0);
    assert(!await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth), 'Overflow '+width);
    await page.screenshot({path:'output/playwright/pdf-long-'+engine+'-layout-'+width+'.png',fullPage:true});
  }
  for (const value of ['0','','8193','1.5']) {
    await page.locator('#pdfLongWidth').fill(value); assert(await page.locator('#pdfConvert').isDisabled(), 'Invalid width '+value);
    assert(await page.locator('#pdfDownloadAll').isDisabled() && await page.locator('#pdfLongResult').isHidden(), 'Stale output still saveable');
  }
  await page.locator('#pdfLongWidth').fill('360');
  for (const value of ['-1','','501','1.5']) {
    await page.locator('#pdfLongGap').fill(value); assert(await page.locator('#pdfConvert').isDisabled(), 'Invalid gap '+value);
  }
  await page.locator('#pdfLongGap').fill('0'); await page.locator('#pdfLongWidth').fill('8192'); await generate();
  assert((await page.locator('#pdfError').textContent()).includes('可将宽度调为'), 'Oversize image did not explain a fitting width');
  assert(await page.locator('#pdfDownloadAll').isDisabled(), 'Oversize output saveable');
  await page.locator('#pdfLongWidth').fill('1200'); await page.locator('#pdfRange').fill('2-3'); await page.locator('#pdfFormat').selectOption('jpeg');
  await generate(); assert((await page.locator('#pdfResultCount').textContent()).includes('1200 × 1550 px'), 'Landscape and rotated dimensions');
  await save('mixed.jpg');
  await page.locator('#pdfOutput').selectOption('pages');
  assert(await page.locator('#pdfDpiLabel').isVisible() && await page.locator('#pdfLongOptions').isHidden(), 'Cannot return to individual mode');
  assert(await page.locator('#pdfDownloadAll').isDisabled(), 'Old long image can be saved as ZIP');
  await generate(); assert(await page.locator('.pdf-card').count()===2, 'Individual pages broken after long mode');
  await page.locator('#pdfOutput').selectOption('long');
  assert(await page.locator('.pdf-card').count()===0 && await page.locator('#pdfDownloadAll').isDisabled(), 'Old pages leak into long result');
  await page.locator('#pdfFormat').selectOption('png'); await page.locator('#pdfRange').fill('5'); await page.locator('#pdfLongWidth').fill('360'); await page.locator('#pdfLongGap').fill('500');
  await generate(); assert((await page.locator('#pdfResultCount').textContent()).includes('360 × 480 px'), 'Single-page long image has extra gap'); await save('single-blank.png');
  await load('tmp/pdfs/many-pages.pdf'); await page.locator('#pdfLongWidth').fill('1200'); await page.locator('#pdfLongGap').fill('0'); await generate();
  assert((await page.locator('#pdfError').textContent()).includes('32760') && await page.locator('#pdfDownloadAll').isDisabled(), 'Height limit not enforced');
  await page.locator('#pdfLongWidth').fill('600'); await page.locator('#pdfConvert').click();
  await page.waitForFunction(()=>!document.querySelector('#pdfCancel').hidden && document.querySelector('#pdfProgress').value>=1);
  await page.locator('#pdfCancel').click(); await idle();
  assert((await page.locator('#pdfStatus').textContent()).includes('已取消'), 'Long conversion not cancelled');
  assert(await page.locator('#pdfLongResult').isHidden() && await page.locator('#pdfDownloadAll').isDisabled(), 'Incomplete long image can be saved');
  await page.locator('#pdfCustomPages').check(); await page.locator('#pdfRange').fill('1-2'); await page.locator('#pdfLongWidth').fill('360');
  await generate(); assert((await page.locator('#pdfResultCount').textContent()).includes('360 × 960 px'), 'Cannot retry after cancellation'); await save('retry.png');
  await page.locator('#pdfClear').click(); await idle();
  assert(await page.locator('#pdfLongResult').isHidden() && await page.locator('#pdfDownloadAll').isDisabled(), 'Clear left a result');
  assert(!errors.length, errors.join(';')); assert(!uploads.length, 'PDF was uploaded');
  return {passed:true,browser:engine,checks:'direct PNG/JPG download, sparse pages/dedup/order, dimensions/gaps, full preview same file, invalidation, individual/long mode switch, limits/suggested width, single blank page, cancellation/no partial result/retry, responsive layouts, no uploads'};
}
