async (page) => {
  const errors = [], photoRequests = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => { if (request.method() === 'POST' && !/\/api\/(page-close|quit|launch)$/.test(new URL(request.url()).pathname)) photoRequests.push(request.url()); });
  const assert = (value, message) => { if (!value) throw new Error(message); };
  const ready = async () => page.waitForFunction(() => !document.querySelector('#stitchFiles').disabled);
  await page.setViewportSize({ width: 1280, height: 1000 });
  await page.locator('#portraitTab').click();
  await page.locator('#fileInput').setInputFiles('output/playwright/portrait-closeup.jpg');
  await page.waitForFunction(() => !document.querySelector('#download').disabled);
  const portraitName = await page.locator('#fileInfo').textContent();
  await page.locator('#stitchTab').click();
  assert(await page.locator('#stitchExport').isDisabled(), 'Empty export enabled');
  const fixtures = await page.evaluate(() => {
    return [[300,200,'#ff0000'],[150,300,'#00ff00'],[400,100,'#0000ff']].map(([w,h,color], index) => {
      const c = document.createElement('canvas'); c.width=w; c.height=h; const x=c.getContext('2d');
      x.fillStyle=color; x.fillRect(0,0,w,h);
      if (!index) x.clearRect(20,20,40,40);
      return c.toDataURL().split(',')[1];
    });
  });
  const files = fixtures.map((data,index) => ({ name: ['red.png','green.png','blue.png'][index], mimeType:'image/png', buffer:Buffer.from(data,'base64') }));
  await page.locator('#stitchFiles').setInputFiles([...files, {name:'bad.txt',mimeType:'text/plain',buffer:Buffer.from('bad')}, {name:'corrupt.png',mimeType:'image/png',buffer:Buffer.from('not a png')}]);
  await ready();
  assert(await page.locator('#stitchCount').textContent() === '3 张', 'Batch import count');
  assert(await page.locator('#stitchImportErrors li').count() === 2, 'Individual import errors missing');
  assert(await page.locator('#stitchWidth').inputValue() === '400', 'Initial largest width not selected');
  assert(await page.locator('#stitchDimensions').textContent() === '400 × 1167 px', 'Default output geometry');
  await page.locator('#stitchWidth').fill('300'); await page.locator('#stitchGap').fill('10');
  assert(await page.locator('#stitchDimensions').textContent() === '300 × 895 px', 'Scaled heights and gaps');
  const preview = await page.locator('#stitchPreview img').evaluateAll(images => images.map(i => ({w:i.getBoundingClientRect().width,h:i.getBoundingClientRect().height})));
  assert(Math.abs(preview[0].h/preview[0].w-2/3)<.01 && Math.abs(preview[1].h/preview[1].w-2)<.01, 'Preview distorts aspect ratio');

  async function generate() {
    await page.locator('#stitchExport').click(); await page.locator('#stitchDialog').waitFor({state:'visible'});
  }
  async function save(name) {
    assert(!await page.locator('#stitchSave').isDisabled(), 'Save unexpectedly disabled '+name);
    const pending=page.waitForEvent('download'); await page.locator('#stitchSave').click(); const download=await pending;
    await download.saveAs('output/playwright/'+name); await page.locator('#stitchAdjust').click();
  }
  await generate();
  assert(await page.locator('#stitchActualDimensions').textContent()==='300 × 895','Actual PNG dimensions');
  await save('stitch-white.png');
  await page.locator('#stitchTransparent').check(); await generate(); await save('stitch-transparent.png');
  await page.locator('#stitchFormat').selectOption('jpeg');
  assert(await page.locator('#stitchTransparent').isDisabled(), 'JPEG transparency allowed');
  await page.locator('#stitchColor').fill('#123456'); await page.locator('#stitchLimit').check(); await page.locator('#stitchKB').fill('20');
  await generate(); assert(await page.locator('#stitchActualFormat').textContent()==='JPG','JPEG MIME/label');
  await save('stitch-20kb.jpg');
  await page.locator('#stitchKB').fill('1'); await generate();
  assert(await page.locator('#stitchSave').isDisabled(),'Impossible JPEG KB not blocked');
  await page.locator('#stitchAdjust').click();
  await page.locator('#stitchFormat').selectOption('png'); await generate();
  assert(await page.locator('#stitchSave').isDisabled(),'Oversize PNG not blocked');
  await page.locator('#stitchAdjust').click(); await page.locator('#stitchLimit').uncheck();
  for (const value of ['0','1.5','8193','8192']) {
    await page.locator('#stitchWidth').fill(value); assert(await page.locator('#stitchExport').isDisabled(),'Invalid/oversize width allowed '+value);
  }
  await page.locator('#stitchWidth').fill('300');
  for (const value of ['-1','','501','1.5']) {
    await page.locator('#stitchGap').fill(value); assert(await page.locator('#stitchExport').isDisabled(),'Invalid gap '+value);
  }
  await page.locator('#stitchGap').fill('10');
  await page.locator('#stitchList button[data-index="2"][data-action="up"]').click();
  await page.locator('#stitchList button[data-index="1"][data-action="up"]').click();
  assert((await page.locator('.stitch-file-name').allTextContents()).join(',')==='blue.png,red.png,green.png','Reordering failed');
  await generate(); await save('stitch-reordered.png');
  await page.locator('#stitchList button[data-index="1"][data-action="remove"]').click();
  await page.locator('#stitchFiles').setInputFiles(files[0]); await ready();
  assert((await page.locator('.stitch-file-name').allTextContents()).join(',')==='blue.png,green.png,red.png','Remove/append order');
  assert(await page.locator('#stitchWidth').inputValue()==='300','Append reset user width');
  await page.locator('#portraitTab').click();
  assert(await page.locator('#fileInfo').textContent()===portraitName,'Portrait replaced by stitch input');
  assert(!await page.locator('#download').isDisabled(),'Portrait export lost on switch');
  const display=await page.locator('#previewCanvas').evaluate(c=>({w:c.getBoundingClientRect().width,h:c.getBoundingClientRect().height}));
  assert(display.w>50 && display.h>50,'Portrait canvas lost dimensions');
  await page.locator('#stitchTab').click();
  assert(await page.locator('#stitchCount').textContent()==='3 张','Switch lost stitching data');
  for (const width of [375,768,1280]) {
    await page.setViewportSize({width,height:1000});
    assert(!await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),'Layout overflow '+width);
    await page.screenshot({path:'output/playwright/stitch-layout-'+width+'.png',fullPage:true});
  }
  await page.locator('#stitchClear').click();
  assert(await page.locator('#stitchExport').isDisabled(),'Clear did not disable export');
  assert(await page.locator('#stitchList li').count()===0,'Clear list');
  // Dispatch actual file drops to verify the document-level import handlers route to the active tool.
  await page.evaluate(data => {
    const bytes=Uint8Array.from(atob(data),c=>c.charCodeAt(0)), transfer=new DataTransfer();
    transfer.items.add(new File([bytes],'dropped.png',{type:'image/png'}));
    document.querySelector('#stitchDrop').dispatchEvent(new DragEvent('drop',{dataTransfer:transfer,bubbles:true,cancelable:true}));
  },fixtures[0]);
  await ready(); assert(await page.locator('#stitchCount').textContent()==='1 张','File drop failed');
  await page.locator('#portraitTab').click(); assert(await page.locator('#fileInfo').textContent()===portraitName,'Drop leaked into portrait');
  await page.locator('#stitchTab').click(); await page.locator('#stitchClear').click();
  const tall=await page.evaluate(()=>{const c=document.createElement('canvas');c.width=1;c.height=32760;c.getContext('2d').fillRect(0,0,1,32760);return c.toDataURL().split(',')[1]});
  await page.locator('#stitchFiles').setInputFiles([files[0],{name:'tall.png',mimeType:'image/png',buffer:Buffer.from(tall,'base64')}]); await ready();
  await page.locator('#stitchWidth').fill('1');
  assert(await page.locator('#stitchExport').isDisabled(),'Height beyond 32760 not blocked');
  await page.locator('#stitchClear').click();
  assert(!errors.length,errors.join(';')); assert(!photoRequests.length,'Stitching sent photo requests: '+photoRequests.join(','));
  return {passed:true,checks:'batch/partial failure, actual PNG/JPG/KB, geometry/preview, transparency, reorder/remove/append/clear, boundaries, mode state, drag routing, no photo network requests, responsive layouts'};
}
