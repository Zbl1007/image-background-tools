// Pass a Chromium Playwright page opened on the tool (local HTML or local server).
async (page) => {
  const assert = require('node:assert/strict');
  const fs = require('node:fs/promises');
  const path = require('node:path');
  const dir = await fs.mkdtemp(path.join(require('node:os').tmpdir(), 'collage-'));
  const byId = id => page.locator('#' + id);
  const slot = i => page.locator('.coll-slot').nth(i);
  const ready = () => page.waitForFunction(() => !document.getElementById('collInput').disabled);
  const tick = () => page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  const cdp = await page.context().newCDPSession(page);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  const labels = () => page.locator('.coll-slot').evaluateAll(bs => bs.map(b => b.getAttribute('aria-label')));
  const count = () => byId('collCount').textContent();
  const A = [222,30,40], B = [32,180,75], C = [48,75,215], D = [230,195,32], grey = [115,123,131], paper = [248,244,236];
  async function file(name, colors) {
    const png = await page.evaluate(colors => {
      const c = document.createElement('canvas'); c.width = 1800; c.height = 1400;
      const ctx = c.getContext('2d'); colors.forEach((rgb, i) => {
        ctx.fillStyle = 'rgb(' + rgb.join(',') + ')'; ctx.fillRect(i%2*900, Math.floor(i/2)*700, 900, 700);
      }); return c.toDataURL().split(',')[1];
    }, colors);
    const target = path.join(dir, name); await fs.writeFile(target, Buffer.from(png, 'base64')); return target;
  }
  async function drop(i, paths, hint) {
    const target = slot(i); await target.scrollIntoViewIfNeeded(); const box = await target.boundingBox();
    const x = box.x + box.width/2, y = box.y + box.height/2, data = {items:[], files:paths, dragOperationsMask:1};
    for (const type of ['dragEnter','dragOver']) await cdp.send('Input.dispatchDragEvent', {type,x,y,data});
    assert.equal(await target.getAttribute('data-drop-label'), hint);
    assert.match(await target.getAttribute('class'), /coll-drop-target/);
    await cdp.send('Input.dispatchDragEvent', {type:'drop',x,y,data}); await ready();
    assert.equal(await page.locator('.coll-drop-target').count(), 0);
  }
  async function verify(samples, saveFormat) {
    // Positions are fractions of the visible slot, independent of the application's placement formula.
    let source = null;
    if (saveFormat) {
      await byId('collFormat').selectOption(saveFormat);
      const download = page.waitForEvent('download'); await byId('collSave').click();
      const downloaded = await download; const buffer = await fs.readFile(await downloaded.path());
      const mime = saveFormat === 'png' ? 'image/png' : 'image/jpeg';
      assert.equal(saveFormat === 'png' ? buffer.subarray(1,4).toString() : buffer.readUInt16BE(0), saveFormat === 'png' ? 'PNG' : 0xffd8);
      source = 'data:'+mime+';base64,'+buffer.toString('base64'); await ready();
    }
    await tick();
    const results = await page.evaluate(async ({samples,source}) => {
      const preview = document.getElementById('collCanvas'); let saved;
      if (source) {const img = new Image(); img.src = source; await img.decode(); saved = document.createElement('canvas'); saved.width=img.width; saved.height=img.height; saved.getContext('2d').drawImage(img,0,0);}
      const rect = preview.getBoundingClientRect();
      const sample = (c,x,y) => Array.from(c.getContext('2d').getImageData(Math.floor(x*c.width),Math.floor(y*c.height),1,1).data).slice(0,3);
      return {width:saved?.width, height:saved?.height, pixels:samples.map(([i,u,v]) => {
        const b = document.querySelectorAll('.coll-slot')[i].getBoundingClientRect(); const x=(b.left-rect.left+u*b.width)/rect.width, y=(b.top-rect.top+v*b.height)/rect.height;
        return [sample(preview,x,y), ...(saved ? [sample(saved,x,y)] : [])];
      })};
    }, {samples,source});
    if (source) assert.deepEqual([results.width,results.height],[2160,1620]);
    for (const [i, matches] of results.pixels.entries()) for (const rgb of matches) {
      assert.ok(rgb.every((v,j) => Math.abs(v-samples[i][3][j]) <= 5), `${saveFormat || 'preview'} ${samples[i].slice(0,3)}: saw ${rgb}, wanted ${samples[i][3]}`);
    }
  }
  try {
    await byId('collageTab').click(); await page.locator('[data-template=duo]').click(); await byId('collSize').selectOption('2160');
    const quad=await file('quadrants.png',[A,B,C,D]), other=await file('grey.png',Array(4).fill(grey)), spare=await file('green.png',Array(4).fill(B));
    await drop(1,[other],'放入照片'); assert.match((await labels())[1],/grey.png/); assert.equal(await count(),'1 张');
    await drop(0,[quad],'放入照片'); assert.equal(await count(),'2 张'); await slot(0).click();
    for (const [dir,x,y,color] of [['ArrowLeft',.49,.25,B],['ArrowRight',.51,.25,A],['ArrowUp',.35,.49,C],['ArrowDown',.35,.51,A]]) {
      await byId('collCenter').click(); await page.locator(`[data-dir=${dir}]`).click(); await verify([[0,x,y,color],[1,.5,.5,grey]]);
    }
    await byId('collCenter').click(); await byId('collTurnLeft').click();
    await verify([[0,.25,.25,B],[0,.75,.75,C]]); await byId('collTurnRight').click(); await byId('collTurnRight').click();
    await slot(0).press('Shift+ArrowRight'); const box=await slot(0).boundingBox(); const x=box.x+box.width/2,y=box.y+box.height/2;
    await page.mouse.move(x,y); await page.mouse.down(); await page.mouse.move(x,y+box.height*.2,{steps:4}); await page.mouse.up();
    const rotated = [[0,.4,.45,C],[0,.65,.45,A],[0,.45,.75,D],[0,.65,.75,B],[0,.52,.55,C],[0,.5,.01,paper],[1,.02,.5,grey]];
    await verify(rotated,'png'); await verify(rotated,'jpeg');
    await byId('collCenter').click(); await byId('collAngle').fill('35'); await byId('collZoom').fill('140');
    await verify([[0,.2,.45,C],[0,.8,.55,B],[0,.5,.2,A],[0,.5,.8,D],[1,.8,.2,grey]],'png');
    await page.locator('.coll-thumb').nth(0).dragTo(slot(1)); assert.match((await labels())[1],/quadrants.png/); assert.equal(await byId('collAngle').inputValue(),'35');
    assert.equal(await byId('collZoom').inputValue(),'140'); assert.equal(await count(),'2 张');
    const bad=path.join(dir,'corrupt.png'); await fs.writeFile(bad,'not an image'); await drop(1,[bad],'替换照片');
    assert.match((await labels())[1],/quadrants.png/); assert.equal(await byId('collAngle').inputValue(),'35');
    await drop(1,[spare,quad],'替换照片'); assert.match((await labels())[0],/grey.png/); assert.match((await labels())[1],/green.png/); assert.equal(await count(),'3 张'); assert.equal(await byId('collAngle').inputValue(),'0');
    const chooser=page.waitForEvent('filechooser'); await byId('collReplace').click(); await (await chooser).setFiles(quad); await ready();
    assert.match((await labels())[1],/quadrants.png/); assert.equal(await count(),'3 张');
    await page.locator('[data-template=grid4]').click(); await page.locator('.coll-thumb').nth(0).dragTo(slot(3));
    assert.match((await labels())[3],/grey.png/); assert.match((await labels())[0],/添加照片/); assert.equal(await count(),'3 张');
    await page.setViewportSize({width:375,height:800}); await slot(3).click(); await byId('collTurnRight').click();
    assert.equal(await byId('collAngle').inputValue(),'90'); assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    assert.deepEqual(errors,[]); return 'Passed: real OS file drags, tray swaps, picker, failed replacement, pan/rotate/zoom, preview and decoded PNG/JPEG, 375px controls';
  } finally { await fs.rm(dir,{recursive:true,force:true}); }
}
