async (page) => {
  const errors = [], unexpectedNetwork = [], origin = new URL(page.url()).origin;
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => {
    if ((request.url().startsWith('http') && new URL(request.url()).origin !== origin) || (request.method() === 'POST' && !/\/api\/(page-close|quit|launch)$/.test(new URL(request.url()).pathname))) unexpectedNetwork.push(request.url());
  });
  const assert = (value, message) => { if (!value) throw new Error(message); };
  const idle = () => page.waitForFunction(() => document.querySelector('#pdfCancel').hidden);
  const load = async path => { await page.locator('#pdfInput').setInputFiles(path); await idle(); };
  const convert = async () => { await page.locator('#pdfConvert').click(); await idle(); };
  const saveZip = async name => {
    const pending = page.waitForEvent('download'); await page.locator('#pdfDownloadAll').click();
    await (await pending).saveAs('output/playwright/' + name); await idle();
  };
  await page.setViewportSize({ width:1280, height:1000 });
  await page.locator('#portraitTab').click(); await page.locator('#fileInput').setInputFiles('output/playwright/portrait-closeup.jpg');
  await page.waitForFunction(() => !document.querySelector('#download').disabled);
  const portraitInfo = await page.locator('#fileInfo').textContent();
  await page.locator('#stitchTab').click(); await page.locator('#stitchFiles').setInputFiles('output/playwright/portrait-closeup.jpg');
  await page.waitForFunction(() => !document.querySelector('#stitchFiles').disabled);
  await page.locator('#pdfTab').click();
  await page.evaluate(() => document.querySelector('#pdfInput').addEventListener('change', event => { window.pdfTestFile = event.target.files[0]; }, {capture:true,once:true}));
  await load('tmp/pdfs/整页测试.pdf');
  assert((await page.locator('#pdfFileInfo').textContent()).includes('6 页'), 'Page count');
  assert(!await page.locator('#pdfConvert').isDisabled(), 'Valid PDF conversion disabled');
  await convert();
  assert(await page.locator('.pdf-card').count()===6, 'Expected all six rendered pages: '+await page.locator('#pdfError').textContent());
  assert((await page.locator('#pdfResultCount').textContent()).includes('6 / 6'), 'Completion count');
  await page.locator('.pdf-card[data-page="1"] .pdf-card-image').click();
  await page.locator('#pdfPreviewDialog').waitFor({state:'visible'});
  const pending=page.waitForEvent('download'); await page.locator('#pdfPreviewSave').click(); await (await pending).saveAs('output/playwright/pdf-page1.png');
  await page.screenshot({path:'output/playwright/pdf-preview.png',fullPage:true});
  await page.locator('#pdfPreviewClose').click();
  await saveZip('pdf-all-pages.zip');
  await page.locator('#portraitTab').click();
  assert(await page.locator('#fileInfo').textContent()===portraitInfo,'PDF replaced portrait');
  await page.locator('#stitchTab').click(); assert(await page.locator('#stitchCount').textContent()==='1 张','PDF replaced stitching files');
  await page.locator('#pdfTab').click(); assert(await page.locator('.pdf-card').count()===6,'Mode switch lost pages');
  for (const width of [375,768,1280]) {
    await page.setViewportSize({width,height:1000});
    assert(!await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), 'Overflow '+width);
    await page.screenshot({path:'output/playwright/pdf-layout-'+width+'.png',fullPage:true});
  }
  await page.locator('#pdfCustomPages').check();
  assert(await page.locator('.pdf-card').count()===0 && await page.locator('#pdfDownloadAll').isDisabled(),'Stale output after settings change');
  for (const range of ['', '0', '7', '3-1', '1,,2', '1.5', '1-100000000']) {
    await page.locator('#pdfRange').fill(range); assert(await page.locator('#pdfConvert').isDisabled(),'Invalid page range '+range);
  }
  await page.locator('#pdfRange').fill('3, 1-2, 2'); await page.locator('#pdfDpi').selectOption('300'); await page.locator('#pdfFormat').selectOption('jpeg');
  await convert();
  assert((await page.locator('.pdf-card').evaluateAll(cards=>cards.map(card=>card.dataset.page))).join(',')==='1,2,3','Range not sorted/deduplicated');
  assert((await page.locator('.pdf-card[data-page="1"] p').textContent()).startsWith('1500 × 2000 px'), '300 DPI pixel rounding');
  await saveZip('pdf-range-300dpi-jpg.zip');
  await page.locator('#pdfInput').setInputFiles('tmp/pdfs/locked.pdf');
  await page.locator('#pdfPasswordDialog').waitFor({state:'visible'});
  await page.locator('#pdfPassword').fill('wrong-password'); await page.locator('#pdfPasswordForm button[type=submit]').click();
  await page.waitForFunction(() => document.querySelector('#pdfPasswordDialog').open && document.querySelector('#pdfPasswordMessage').textContent.includes('不正确'));
  await page.locator('#pdfPassword').fill('test-password'); await page.locator('#pdfPasswordForm button[type=submit]').click(); await idle();
  assert(!await page.locator('#pdfConvert').isDisabled() && (await page.locator('#pdfFileInfo').textContent()).includes('6 页'),'Correct password not accepted');
  assert(await page.locator('#pdfPassword').inputValue()==='', 'Password retained in input');
  await page.locator('#pdfInput').setInputFiles('tmp/pdfs/locked.pdf'); await page.locator('#pdfPasswordDialog').waitFor({state:'visible'});
  await page.locator('#pdfPasswordCancel').click(); await idle();
  assert(await page.locator('#pdfConvert').isDisabled(), 'Cancelled password load left a document');
  await load('tmp/pdfs/broken.pdf');
  assert(await page.locator('#pdfError').isVisible() && await page.locator('#pdfConvert').isDisabled(), 'Invalid PDF not rejected');
  await load('tmp/pdfs/huge-page.pdf'); await convert();
  assert((await page.locator('#pdfError').textContent()).includes('尺寸过大') && await page.locator('.pdf-card').count()===0,'Oversize page not blocked');
  await load('tmp/pdfs/201-pages.pdf');
  assert(await page.locator('#pdfConvert').isDisabled(),'All-pages batch cap missing');
  await page.locator('#pdfCustomPages').check(); await page.locator('#pdfRange').fill('201');
  await page.locator('#pdfDpi').selectOption('150'); await page.locator('#pdfFormat').selectOption('png'); await convert();
  assert(await page.locator('.pdf-card[data-page="201"]').count()===1,'Page 201 cannot be selected separately');
  await load('tmp/pdfs/many-pages.pdf'); await page.locator('#pdfDpi').selectOption('300'); await page.locator('#pdfConvert').click();
  await page.locator('.pdf-card').first().waitFor({state:'visible'}); await page.locator('#pdfCancel').click(); await idle();
  const partial = await page.locator('.pdf-card').count();
  assert(partial > 0 && partial < 40, 'Cancellation did not preserve partial work');
  assert((await page.locator('#pdfDownloadAll').textContent()).includes('已完成'), 'Partial ZIP mislabeled as all pages');
  await saveZip('pdf-cancelled-partial.zip');
  await page.locator('#pdfClear').click(); await idle();
  assert(await page.locator('.pdf-card').count()===0 && await page.locator('#pdfConvert').isDisabled(),'Clear failed');
  await page.evaluate(() => {
    const transfer=new DataTransfer(); transfer.items.add(window.pdfTestFile);
    document.querySelector('#pdfDrop').dispatchEvent(new DragEvent('drop',{dataTransfer:transfer,bubbles:true,cancelable:true})); delete window.pdfTestFile;
  });
  await idle(); assert((await page.locator('#pdfFileInfo').textContent()).includes('6 页'),'PDF file drop failed');
  await page.locator('#portraitTab').click(); assert(await page.locator('#fileInfo').textContent()===portraitInfo,'PDF drop reached portrait editor');
  await page.locator('#stitchTab').click(); assert(await page.locator('#stitchCount').textContent()==='1 张','PDF drop reached stitch editor');
  await page.locator('#pdfTab').click();
  assert(!errors.length, errors.join(';')); assert(!unexpectedNetwork.length,'Unexpected upload or external request '+unexpectedNetwork.join(','));
  return {passed:true,partialPages:partial,checks:'six full pages, PNG/JPG/ZIP, page ranges and DPI, rotation/crop/form/blank/CJK fixtures, passwords/cancellation/corrupt/oversize, 200-page cap, partial downloads, three-mode state, drag routing, responsive layout, no PDF uploads or external requests'};
}
