async (page) => {
  const errors=[], requests=[];
  page.on('pageerror',error=>errors.push(error.message));
  page.on('request',r=>{if(r.method()==='POST'&&!/\/api\/(page-close|launch|quit)$/.test(new URL(r.url()).pathname))requests.push(r.url());});
  const assert=(ok,why)=>{if(!ok)throw new Error(why);};
  const byId=id=>page.locator('#'+id);
  const ready=()=>page.waitForFunction(()=>!document.querySelector('#collInput').disabled);
  const pick=id=>page.locator('[data-template="'+id+'"]').click();
  const slot=i=>page.locator('.coll-slot').nth(i);
  const photo=i=>page.locator('.coll-thumb').nth(i);
  async function save(path){const download=page.waitForEvent('download');await byId('collSave').click();await (await download).saveAs('output/playwright/'+path);await ready();}
  await page.reload();await page.setViewportSize({width:1280,height:1000});await byId('collageTab').click();
  assert(await byId('collSave').isDisabled(),'Empty export enabled');
  await pick('cover');assert(await page.locator('.coll-slot').count()===3,'Wrong template');
  // Synthetic file drop verifies routing when the collage tab is active.
  await page.evaluate(async()=>{
    const dt=new DataTransfer();
    for(const [i,color] of ['#d32639','#1c9d60','#275bc5'].entries()){
      const c=document.createElement('canvas');c.width=600;c.height=150;const ctx=c.getContext('2d');ctx.fillStyle=color;ctx.fillRect(0,0,600,150);
      if(i===0){ctx.fillStyle='#e1ac3d';ctx.fillRect(0,0,194,150);ctx.fillStyle='#8834bd';ctx.fillRect(406,0,194,150);}
      dt.items.add(new File([await new Promise(ok=>c.toBlob(ok))],'color-'+i+'.png',{type:'image/png'}));
    }
    document.body.dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:dt}));
  });await ready();
  assert(await byId('collageTab').getAttribute('aria-selected')==='true' && (await byId('stitchCount').textContent())==='0 张','Collage drop routed to stitch');
  assert(await byId('collCount').textContent()==='3 张' && await byId('collSave').isEnabled(),'Valid import');
  await byId('collSize').selectOption('1080');await byId('collFormat').selectOption('png');await byId('collCaption').fill('周末合影');
  await save('collage-before.png');
  await slot(0).click();await byId('collZoom').fill('180');
  const box=await slot(0).boundingBox();let x=box.x+box.width*.25,y=box.y+box.height/2;
  for(let i=0;i<3;i++){await page.mouse.move(x,y);await page.mouse.down();await page.mouse.move(x+box.width*.7,y,{steps:6});await page.mouse.up();}
  await save('collage-after.png');
  await photo(1).click();await save('collage-swapped.png');
  assert((await slot(0).getAttribute('aria-label')).includes('color-1.png'),'Swap failed');
  await pick('duo');assert(await byId('collCount').textContent()==='3 张' && (await byId('collHint').textContent()).includes('1 张备选'),'Template switch lost spare');
  await photo(2).click();assert((await slot(0).getAttribute('aria-label')).includes('color-2.png'),'Spare cannot replace photo');
  await pick('grid9');assert(await byId('collSave').isDisabled(),'Incomplete grid can save');
  await pick('auto');assert(await page.locator('.coll-slot.filled').count()===3 && await byId('collSave').isEnabled(),'Auto layout');
  await byId('collInput').setInputFiles([{name:'bad.txt',mimeType:'text/plain',buffer:Buffer.from('bad')}]);await ready();assert((await byId('collStatus').textContent()).includes('请选择'),'Bad type not reported');
  await pick('strip');await byId('collInput').setInputFiles('output/playwright/portrait-closeup.jpg');await ready();
  await page.locator('[data-look="film"]').click();await byId('collFormat').selectOption('jpeg');await save('collage-strip.jpg');
  await byId('stitchTab').click();await byId('collageTab').click();assert(await byId('collCount').textContent()==='4 张','Lost editor state');
  await pick('auto');await byId('collRatio').selectOption('0.75');assert((await byId('collDimensions').textContent()).includes('810 × 1080'),'Ratio incorrect');
  for(const w of [375,768,1280]){await page.setViewportSize({width:w,height:900});assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'Horizontal overflow at '+w);}
  await byId('collRemove').click();assert(await byId('collCount').textContent()==='3 张','Remove did not update count');
  assert(!errors.length,errors.join(';'));assert(!requests.length,'Unexpected uploads: '+requests.join(','));
  return {passed:true,checks:'raw PNG/JPG downloads, automatic and fixed templates, drag import routing, pan/zoom, swap/replace, spare photos, invalid import, incomplete template, tab state, output ratio, responsive width and no photo uploads'};
}
