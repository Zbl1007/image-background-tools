async (page) => {
  const errors=[]; page.on('pageerror',error=>errors.push(error.message));
  const idle=()=>page.waitForFunction(()=>document.querySelector('#pdfCancel').hidden);
  await page.locator('#pdfTab').click(); await page.locator('#pdfInput').setInputFiles('tmp/pdfs/整页测试.pdf'); await idle();
  if(await page.locator('#pdfConvert').isDisabled())throw new Error(await page.locator('#pdfError').textContent());
  await page.locator('#pdfConvert').click(); await idle();
  if(await page.locator('.pdf-card').count()!==6)throw new Error('WebKit render failed: '+await page.locator('#pdfError').textContent());
  let pending=page.waitForEvent('download'); await page.locator('#pdfDownloadAll').click(); await (await pending).saveAs('output/playwright/pdf-webkit-all.zip'); await idle();
  await page.setViewportSize({width:1280,height:1000}); await page.screenshot({path:'output/playwright/pdf-webkit-layout.png',fullPage:true});
  await page.setViewportSize({width:375,height:1000});
  if(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth))throw new Error('WebKit mobile overflow');
  await page.locator('#pdfCustomPages').check(); await page.locator('#pdfRange').fill('1'); await page.locator('#pdfFormat').selectOption('jpeg'); await page.locator('#pdfDpi').selectOption('300');
  await page.locator('#pdfConvert').click(); await idle();
  if(!(await page.locator('.pdf-card p').textContent()).startsWith('1500 × 2000 px'))throw new Error('WebKit JPEG dimensions');
  pending=page.waitForEvent('download'); await page.locator('.pdf-card .secondary').click(); await (await pending).saveAs('output/playwright/pdf-webkit-300dpi.jpg');
  await page.locator('#pdfInput').setInputFiles('tmp/pdfs/locked.pdf'); await page.locator('#pdfPasswordDialog').waitFor({state:'visible'});
  await page.locator('#pdfPassword').fill('test-password'); await page.locator('#pdfPasswordForm button[type=submit]').click(); await idle();
  if(await page.locator('#pdfConvert').isDisabled())throw new Error('WebKit password loading');
  if(errors.length)throw new Error(errors.join(';'));
  return {passed:true,browser:'WebKit',checks:'full six-page PNG/ZIP, 300 DPI JPEG, password, mobile layout, no page errors'};
}
