async (page) => {
  const root = process.cwd() + '/';
  const paths = ['output/playwright/portrait-closeup.jpg', 'output/playwright/stitch-white.png', 'tmp/pdfs/整页测试.pdf', 'tmp/pdfs/locked.pdf', 'tmp/pdfs/many-pages.pdf'].map(path => root + path);
  const errors = [], uploads = [], assert = (ok, message) => { if (!ok) throw new Error(message); };
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => { if (request.method() === 'POST' && !/\/api\/(page-close|quit|launch)$/.test(new URL(request.url()).pathname)) uploads.push(request.url()); });
  await page.reload(); await page.setViewportSize({width:1280, height:1000});
  await page.evaluate(() => { const input = document.createElement('input'); input.type = 'file'; input.multiple = true; input.id = 'testFiles'; document.body.append(input); });
  await page.locator('#testFiles').setInputFiles(paths);
  await page.evaluate(() => { window.dropFixtures = Array.from(document.querySelector('#testFiles').files); document.querySelector('#testFiles').remove(); window.trustedDrags = []; window.addEventListener('dragenter', event => window.trustedDrags.push(event.isTrusted), true); });
  const browser = page.context().browser().browserType().name();
  const cdp = browser === 'chromium' ? await page.context().newCDPSession(page) : null;
  async function drop(indices, selector = 'body', fallback = false) {
    if (cdp && !fallback) {
      const box = await page.locator(selector).boundingBox();
      const x = selector === 'body' ? 12 : box.x + Math.min(box.width / 2, 100), y = selector === 'body' ? 90 : box.y + Math.min(box.height / 2, 100);
      const data = {items: [], files: indices.map(i => paths[i]), dragOperationsMask:1};
      await cdp.send('Input.dispatchDragEvent', {type:'dragEnter', x, y, data});
      await cdp.send('Input.dispatchDragEvent', {type:'dragOver', x, y, data});
      assert(await page.locator('#fileDropOverlay').isVisible(), 'Native drag overlay missing');
      await cdp.send('Input.dispatchDragEvent', {type:'drop', x, y, data});
    } else {
      await page.evaluate(({indices, selector, fallback}) => {
        const dt = new DataTransfer(); indices.forEach(i => dt.items.add(window.dropFixtures[i]));
        const transfer = fallback ? {types:{0:'Files',length:1}, files:[], items:Array.from(dt.items), dropEffect:'none'} : dt;
        for (const type of ['dragenter','dragover','drop']) {
          const event = new DragEvent(type, {bubbles:true,cancelable:true,dataTransfer:fallback ? null : dt});
          if (fallback) Object.defineProperty(event, 'dataTransfer', {value:transfer});
          document.querySelector(selector).dispatchEvent(event);
        }
      }, {indices, selector, fallback});
    }
    assert(await page.locator('#fileDropOverlay').isHidden(), 'Overlay remains after drop');
    assert(new URL(page.url()).pathname === '/', 'File drop navigated away');
  }
  const portraitReady = () => page.waitForFunction(() => !document.querySelector('#download').disabled);
  const stitchReady = () => page.waitForFunction(() => !document.querySelector('#stitchFiles').disabled);
  const pdfReady = () => page.waitForFunction(() => document.querySelector('#pdfCancel').hidden);
  const feedback = async text => assert((await page.locator('#fileDropFeedback').textContent()).includes(text), 'Missing drop feedback: ' + text);
  await drop([0], '#chooseFile'); await portraitReady();
  const portrait = await page.locator('#fileInfo').textContent();
  assert(portrait.includes('portrait-closeup.jpg'), 'Portrait drop not loaded');
  await drop([2], '#previewCanvas'); await pdfReady();
  assert(await page.locator('#pdfTab').getAttribute('aria-selected') === 'true', 'PDF not routed automatically');
  assert((await page.locator('#pdfFileInfo').textContent()).includes('6 页'), 'PDF not loaded');
  await drop([0,1]); await stitchReady();
  assert(await page.locator('#stitchCount').textContent() === '2 张', 'Multiple images not routed once to stitch');
  await drop([1], '#stitchAdd'); await stitchReady();
  assert(await page.locator('#stitchCount').textContent() === '3 张', 'Single image did not append exactly once');
  await drop([1], '#stitchDrop', true); await stitchReady();
  assert(await page.locator('#stitchCount').textContent() === '4 张', 'Items-only fallback failed');
  await drop([0,2]); await feedback('分开');
  await drop([2,2]); await feedback('一次拖入一个');
  assert(await page.locator('#stitchCount').textContent() === '4 张', 'Rejected files altered stitching');
  await page.evaluate(() => {
    const event = new DragEvent('drop', {bubbles:true,cancelable:true});
    Object.defineProperty(event,'dataTransfer',{value:{types:['Files'],items:[{kind:'file',webkitGetAsEntry:()=>({isDirectory:true})}],files:[]}});
    document.body.dispatchEvent(event);
  }); await feedback('文件夹');
  await page.evaluate(() => {
    const dt = new DataTransfer(); dt.items.add(new File(['not supported'], 'notes.txt', {type:'text/plain'}));
    document.body.dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:dt}));
  }); await feedback('实际的图片或 PDF');
  // Native-input fallback: an unreadable DataTransfer may still reach the file input.
  await page.evaluate(() => {
    const dt = new DataTransfer(), event = new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:dt});
    Object.defineProperty(dt,'types',{value:['Files']}); document.querySelector('#stitchFiles').dispatchEvent(event);
    if (event.defaultPrevented) throw new Error('Native-input fallback was prevented');
  });
  await page.locator('#stitchFiles').setInputFiles(paths[1]); await stitchReady();
  assert(await page.locator('#stitchCount').textContent() === '5 张', 'Native-input fallback duplicate/missing import');
  await page.locator('#stitchFiles').setInputFiles(paths[1]); await stitchReady();
  assert(await page.locator('#stitchCount').textContent() === '6 张', 'Chooser broken by native input');
  await page.locator('#portraitTab').click();
  assert(await page.locator('#fileInfo').textContent() === portrait, 'PDF/stitch imports replaced portrait');
  await page.evaluate(() => {
    const dt = new DataTransfer(); dt.items.add(window.dropFixtures[0]);
    document.body.dispatchEvent(new DragEvent('dragenter',{bubbles:true,cancelable:true,dataTransfer:dt}));
  });
  assert(await page.locator('#fileDropOverlay').isVisible(),'Overlay missing');
  await page.screenshot({path:'output/playwright/file-drop-overlay-'+browser+'.png'});
  await page.keyboard.press('Escape'); assert(await page.locator('#fileDropOverlay').isHidden(),'Escape does not dismiss');
  await page.evaluate(() => {
    const dt = new DataTransfer(); dt.items.add(window.dropFixtures[0]);
    document.body.dispatchEvent(new DragEvent('dragenter',{bubbles:true,cancelable:true,dataTransfer:dt}));
    document.documentElement.dispatchEvent(new DragEvent('dragleave',{bubbles:true,clientX:0,clientY:0,relatedTarget:null}));
  }); assert(await page.locator('#fileDropOverlay').isHidden(),'Leaving page does not dismiss');
  await drop([3]); await page.locator('#pdfPasswordDialog').waitFor({state:'visible'});
  await drop([1], 'body', true); await feedback('先关闭');
  await page.locator('#pdfPasswordCancel').click(); await pdfReady();
  await drop([4]); await pdfReady();
  await page.locator('#pdfDpi').selectOption('300'); await page.locator('#pdfConvert').click();
  await drop([2], 'body', true); await feedback('完成');
  await page.locator('#pdfCancel').click(); await pdfReady();
  assert((await page.locator('#pdfFileInfo').textContent()).includes('40 页'), 'Busy drop replaced document');
  await page.locator('#portraitTab').click();
  await page.evaluate(() => {
    const dt = new DataTransfer(); dt.items.add(window.dropFixtures[1]);
    document.dispatchEvent(new ClipboardEvent('paste',{clipboardData:dt,bubbles:true,cancelable:true}));
  }); await portraitReady();
  assert((await page.locator('#fileInfo').textContent()).includes('stitch-white.png'), 'Paste regression');
  await page.locator('#resizeTab').click();
  await drop([0]);
  await page.waitForFunction(() => document.querySelector('#resizeWidth').value === '852');
  assert(await page.locator('#resizeHeight').inputValue() === '480', 'Resize drop changed the original dimensions');
  await page.evaluate(() => {
    const dt = new DataTransfer();
    dt.items.add(window.dropFixtures[1]);
    document.dispatchEvent(new ClipboardEvent('paste', {clipboardData: dt, bubbles: true, cancelable: true}));
  });
  await page.waitForFunction(() => document.querySelector('#resizeInfo').textContent === 'stitch-white.png');
  await page.locator('#pdfTab').click();
  await page.locator('#pdfComposeMode').click();
  await drop([0, 1]);
  await feedback('已接收 2 张图片');
  await page.waitForFunction(() => document.querySelectorAll('#pdfBookList button').length === 2);
  const names = await page.locator('#pdfBookList button').evaluateAll(buttons => buttons.map(button => button.title));
  assert(names.join(',') === 'portrait-closeup.jpg,stitch-white.png', 'PDF image drop lost file order');
  assert(await page.locator('#stitchCount').textContent() === '6 张', 'PDF image drop also appended to stitch');
  assert(!errors.length, errors.join(';')); assert(!uploads.length, 'Unexpected file upload: '+uploads.join(','));
  if (cdp) { assert((await page.evaluate(() => window.trustedDrags)).includes(true), 'Native drags were not trusted'); await cdp.detach(); }
  await page.screenshot({path:'output/playwright/file-drop-complete-'+browser+'.png',fullPage:true});
  const result = {passed:true, browser, nativeTrustedDrag:!!cdp, checks:'whole-page and button/preview drops; PDF/multi-image routing; append once; items/native-input fallbacks; file input/paste; mixed/unknown/directory rejection; busy/modal feedback; leave/Escape cleanup; state preservation; no uploads'};
  console.log(JSON.stringify(result)); return result;
}
