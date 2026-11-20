// Exercise the public controls and decoded file, independently of the layout generator.
async (page) => {
  const assert = require('node:assert/strict');
  const fs = require('node:fs/promises');
  const path = require('node:path');
  const id = name => page.locator('#' + name);
  const tpl = name => page.locator('[data-template="' + name + '"]');
  await id('collageTab').click();
  assert.equal(await page.locator('.coll-pick:visible').count(), 31);
  await id('collGroup').selectOption('影棚写真');
  await id('collQuantity').selectOption('4');
  assert.deepEqual(await page.locator('.coll-pick:visible').evaluateAll(bs => bs.map(b => b.dataset.template)), ['strip','portrait-notes']);
  await tpl('portrait-notes').click(); await id('collQuantity').selectOption('9');
  assert.equal(await id('collNoTemplates').isVisible(), true);
  assert.equal(await id('collCurrentTemplate').textContent(), '肖像与花絮');
  await id('collShowAll').click(); await id('collGroup').selectOption('创意拼贴'); await tpl('slant-duo').click();
  const before = await tpl('slant-duo').locator('canvas').evaluate(c => c.toDataURL());
  const colors = ['#db3545','#269576','#7361c9'];
  const files = await page.evaluate(async colors => {
    return colors.map(color => {const c=document.createElement('canvas');c.width=c.height=160;const ctx=c.getContext('2d');ctx.fillStyle=color;ctx.fillRect(0,0,160,160);return c.toDataURL().split(',')[1];});
  }, colors);
  const dir = await fs.mkdtemp(path.join(require('node:os').tmpdir(),'gallery-'));
  const names = colors.map((_,i) => path.join(dir, 'color-'+i+'.png'));
  try {
    await Promise.all(names.map((name,i) => fs.writeFile(name,Buffer.from(files[i],'base64'))));
    await id('collInput').setInputFiles(names.slice(0,2)); await page.waitForFunction(()=>!document.querySelector('#collSave').disabled);
    assert.notEqual(await tpl('slant-duo').locator('canvas').evaluate(c => c.toDataURL()),before);
    await id('collSheet').scrollIntoViewIfNeeded(); const box=await id('collSheet').boundingBox();
    const x=box.x+box.width/2; const up=box.y+box.height*.2, down=box.y+box.height*.8;
    for(const [y,slot] of [[up,'0'],[down,'1']]) {
      await page.mouse.click(x,y);
      assert.equal(await page.locator('.coll-slot[aria-pressed=true]').getAttribute('data-index'),slot);
    }
    const cdp=await page.context().newCDPSession(page), data={items:[],files:[names[2]],dragOperationsMask:1};
    for(const [type,y] of [['dragEnter',up],['dragOver',up],['dragOver',down]]) await cdp.send('Input.dispatchDragEvent',{type,x,y,data});
    assert.equal(await page.locator('.coll-drop-target').getAttribute('data-index'),'1');
    await cdp.send('Input.dispatchDragEvent',{type:'drop',x,y:down,data});
    await page.waitForFunction(()=>!document.querySelector('#collSave').disabled && document.querySelectorAll('.coll-slot')[1].getAttribute('aria-label').includes('color-2.png'));
    await id('collSize').selectOption('1080'); await id('collFormat').selectOption('png');
    const download=page.waitForEvent('download'); await id('collSave').click();
    const png=await fs.readFile(await (await download).path());
    const pixels=await page.evaluate(async base64=>{
      const im=new Image();im.src='data:image/png;base64,'+base64;await im.decode();const c=document.createElement('canvas');c.width=im.width;c.height=im.height;const ctx=c.getContext('2d');ctx.drawImage(im,0,0);
      const preview=document.querySelector('#collCanvas'); return [.2,.5,.8].map(y=>[c,preview].map(canvas=>Array.from(canvas.getContext('2d').getImageData(Math.floor(canvas.width*.5),Math.floor(canvas.height*y),1,1).data).slice(0,3)));
    },png.toString('base64'));
    for(const [i,expected] of [[0,[219,53,69]],[1,[248,244,236]],[2,[115,97,201]]]) for(const pixel of pixels[i]) assert.deepEqual(pixel,expected);
    await page.setViewportSize({width:375,height:800});await id('collQuantity').selectOption('5');await tpl('pinwheel').click();
    assert.equal(await page.locator('.coll-slot').count(),5); assert.equal(await id('collCount').textContent(),'2 张');assert.equal(await id('collSave').isEnabled(),false);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    return '31 templates, intersecting filters, empty/reset state, photo previews, exact slanted file drop and decoded PNG pixels passed';
  } finally { await fs.rm(dir,{recursive:true,force:true}); }
}
