import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';
import { chromium, firefox, webkit, devices } from 'playwright';

const engine = process.argv[2] || 'chromium';
const browserType = {chromium,firefox,webkit}[engine];
assert(browserType, 'supported engine');
const root=resolve('dist');
const contentType={'.html':'text/html;charset=utf-8','.css':'text/css','.js':'text/javascript','.png':'image/png'};
const server=createServer(async(req,res)=>{
  try{
    const url=new URL(req.url,'http://localhost');
    const p=resolve(root,'.'+(url.pathname==='/'?'/index.html':url.pathname));
    if(!p.startsWith(root+sep))throw Error('Bad path');
    const bytes=await readFile(p);res.writeHead(200,{'content-type':contentType[extname(p)]||'application/octet-stream'});res.end(bytes);
  }catch{res.writeHead(404);res.end('not found');}
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const base='http://127.0.0.1:'+server.address().port;
let browser;
const button=(page,name)=>page.getByRole('button',{name,exact:true});
const imageInput=page=>page.locator('input[accept="image/*"]');
const projectInput=page=>page.locator('input[accept=".json,.photosoap.json,application/json"]');
const canvas=page=>page.locator('canvas.artboard');
const layerCount=page=>page.locator('.layer-row').count();
const pixel=(page,x,y)=>canvas(page).evaluate((c,[a,b])=>Array.from(c.getContext('2d').getImageData(a,b,1,1).data),[x,y]);
const coords=async(page,x,y)=>{
  const box=await canvas(page).boundingBox(),dims=await canvas(page).evaluate(c=>[c.width,c.height]);
  return {x:box.x+box.width*x/dims[0],y:box.y+box.height*y/dims[1]};
};
const pointer=async(page,x1,y1,x2,y2)=>{
  const a=await coords(page,x1,y1),b=await coords(page,x2,y2);
  await page.mouse.move(a.x,a.y);await page.mouse.down();await page.mouse.move(b.x,b.y,{steps:6});await page.mouse.up();
};
const save=async page=>{
  const [dl]=await Promise.all([page.waitForEvent('download'),button(page,'Save project').click()]);
  assert.equal(await dl.failure(),null);return JSON.parse(await readFile(await dl.path(),'utf8'));
};
const extractPixel=(page,data,x,y)=>page.evaluate(async({data,x,y})=>{
  const img=new Image();img.src=data;await img.decode();
  const c=document.createElement('canvas');c.width=img.width;c.height=img.height;c.getContext('2d').drawImage(img,0,0);
  return Array.from(c.getContext('2d').getImageData(x,y,1,1).data);
},{data,x,y});
const open=async(page,data)=>projectInput(page).setInputFiles({name:'fixture.photosoap.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(data))});
const png=async(page,color,width=24,height=16)=>Buffer.from(await page.evaluate(({color,width,height})=>{
  const c=document.createElement('canvas');c.width=width;c.height=height;const ctx=c.getContext('2d');ctx.fillStyle=color;ctx.fillRect(0,0,width,height);return c.toDataURL().split(',')[1];
},{color,width,height}),'base64');
const importImage=async(page,bytes,name='fixture.png')=>{
  await imageInput(page).setInputFiles({name,mimeType:'image/png',buffer:bytes});
  await page.getByText(name,{exact:true}).waitFor();
};
const check=async(page,message,fn)=>{await fn();console.log('PASS',engine,message);};
try{
  const executablePath=engine==='chromium'?process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE:undefined;
  browser=await browserType.launch({headless:true,...(executablePath?{executablePath}:{}),...(engine==='chromium'?{args:['--no-sandbox']}: {})});
  const context=await browser.newContext({viewport:{width:1440,height:900},acceptDownloads:true});
  const page=await context.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.stack));
  await page.goto(base+'/editor.html');await button(page,'Add new layer').waitFor();
  let original;
  await check(page,'import + document-level undo/redo',async()=>{
    await importImage(page,await png(page,'#ff0000'));
    assert.equal(await layerCount(page),2);assert.deepEqual(await pixel(page,550,380),[255,0,0,255]);
    await button(page,'Undo').click();assert.equal(await layerCount(page),1);assert.deepEqual(await pixel(page,550,380),[255,255,255,255]);
    await button(page,'Redo').click();assert.equal(await layerCount(page),2);assert.deepEqual(await pixel(page,550,380),[255,0,0,255]);
    original=await save(page);
  });
  await check(page,'brush history does not flatten other layers or hide edits',async()=>{
    await button(page,'Add new layer').click();await button(page,'Brush').click();await pointer(page,430,380,670,380);
    const painted=await pixel(page,550,380);assert.notDeepEqual(painted,[255,0,0,255]);
    await button(page,'Undo').click();assert.deepEqual(await pixel(page,550,380),[255,0,0,255]);
    let saved=await save(page);assert.equal(saved.layers.length,3);assert.equal((await extractPixel(page,saved.layers[2].pixels,550,380))[3],0,'upper layer remains transparent');
    assert.equal(saved.layers[1].pixels,original.layers[1].pixels,'source pixels unchanged');
    await button(page,'Redo').click();assert.deepEqual(await pixel(page,550,380),painted);
    await button(page,'Hide fixture.png').click();assert.deepEqual(await pixel(page,550,100),[255,255,255,255]);assert.deepEqual(await pixel(page,550,380),painted);
    await button(page,'Undo').click();assert.deepEqual(await pixel(page,550,100),[255,0,0,255]);
    await button(page,'Delete').click();assert.equal(await layerCount(page),2);
    await button(page,'Undo').click();assert.equal(await layerCount(page),3);await button(page,'Redo').click();assert.equal(await layerCount(page),2);
  });
  await check(page,'selected layer adjustment, export pixel parity and lock guard',async()=>{
    await button(page,'Adjustments').click();
    await page.locator('#brightness').fill('50');
    let expected=await pixel(page,550,380);assert(expected[0]>100&&expected[0]<160&&expected[1]===0&&expected[2]===0);
    await button(page,'Export').click();await page.locator('#export-format').selectOption('png');
    const [dl]=await Promise.all([page.waitForEvent('download'),button(page,'Download image').click()]);
    const bytes=await readFile(await dl.path());assert.equal(bytes.subarray(0,8).toString('hex'),'89504e470d0a1a0a');
    assert.deepEqual(await extractPixel(page,'data:image/png;base64,'+bytes.toString('base64'),550,380),expected);
    await button(page,'Layers').click();await button(page,'Lock fixture.png').click();
    await button(page,'Adjustments').click();assert(await page.locator('#brightness').isDisabled());
    await button(page,'Brush').click();await pointer(page,430,380,670,380);assert.deepEqual(await pixel(page,550,380),expected);
    await button(page,'Layers').click();await button(page,'Unlock fixture.png').click();
    const adjusted=await save(page);assert.equal(adjusted.layers[1].brightness,50);assert.equal(adjusted.layers[1].pixels,original.layers[1].pixels);
    await page.reload();await open(page,adjusted);await page.getByText('Editable project opened',{exact:true}).waitFor();assert.deepEqual(await pixel(page,550,380),expected);
  });
  await check(page,'move + crop keep layers, undo restores dimensions, project reopen preserves geometry',async()=>{
    await button(page,'Move').click();await pointer(page,500,380,580,410);
    const moved=await save(page);assert(moved.layers[1].x>60&&moved.layers[1].y>15);
    await button(page,'Undo').click();let restored=await save(page);assert.equal(restored.layers[1].x,0);
    await button(page,'Redo').click();restored=await save(page);assert.equal(restored.layers[1].x,moved.layers[1].x);
    await button(page,'Crop').click();page.once('dialog',d=>d.accept());await pointer(page,100,100,700,500);
    let cropped=await save(page);assert(Math.abs(cropped.width-600)<=3&&Math.abs(cropped.height-400)<=3);assert.equal(cropped.layers.length,2);
    await button(page,'Undo').click();assert.deepEqual(await canvas(page).evaluate(c=>[c.width,c.height]),[1100,760]);
    await button(page,'Redo').click();assert.deepEqual(await canvas(page).evaluate(c=>[c.width,c.height]),[cropped.width,cropped.height]);
    const before=await pixel(page,250,200);
    await page.reload();await open(page,cropped);await page.getByText('Editable project opened',{exact:true}).waitFor();
    assert.deepEqual(await canvas(page).evaluate(c=>[c.width,c.height]),[cropped.width,cropped.height]);assert.deepEqual(await pixel(page,250,200),before);
    const beforeMalformed=await save(page);
    await open(page,{...cropped,width:9000});await page.getByText('Could not open PhotoSoap project. Current work was kept.').waitFor();
    const afterMalformed=await save(page);assert.deepEqual(afterMalformed,beforeMalformed);
  });
  await check(page,'existing v1 project without new metadata opens; format guards',async()=>{
    const older={version:1,name:'Old project',width:original.width,height:original.height,layers:original.layers.map(({id,name,visible,opacity,pixels})=>({id,name,visible,opacity,pixels}))};
    await open(page,older);await page.getByText('Editable project opened',{exact:true}).waitFor();assert.deepEqual(await pixel(page,550,380),[255,0,0,255]);
    await imageInput(page).setInputFiles({name:'unsupported.svg',mimeType:'image/svg+xml',buffer:Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')});await page.getByText('Choose a PNG, JPEG or WebP image').waitFor();assert.equal(await layerCount(page),2);
    for(const [format,header] of [['jpeg','ffd8ff'],['webp','52494646']]){
      await button(page,'Export').click();await page.locator('#export-format').selectOption(format);
      if(format==='webp' && !(await canvas(page).evaluate(c=>c.toDataURL('image/webp').startsWith('data:image/webp')))){
        await button(page,'Download image').click();await page.getByText('This browser cannot export the selected format. Choose PNG instead.').waitFor();await button(page,'Cancel').click();continue;
      }
      const [dl]=await Promise.all([page.waitForEvent('download'),button(page,'Download image').click()]);
      const bytes=await readFile(await dl.path());assert.equal(bytes.subarray(0,header.length/2).toString('hex'),header);
      if(format==='webp')assert.equal(bytes.toString('ascii',8,12),'WEBP');
    }
  });
  await check(page,'filtered quick actions and classic editor built route',async()=>{
    await page.locator('.search[aria-label="Search tools and assets"]').fill('Add text');
    await page.getByRole('button',{name:/Add text Add to your project/}).click();
    assert.equal(await button(page,'Text').getAttribute('aria-pressed'),'true');
    await page.locator('.search[aria-label="Search tools and assets"]').fill('');
    await page.getByRole('link',{name:/Advanced legacy editor/}).click();
    await page.locator('#canvas').waitFor();assert.equal(await page.locator('#canvas').evaluate(c=>c.width),1000);
    assert(await page.locator('#layers').count());
  });
  assert.deepEqual(errors,[],'desktop uncaught browser errors');
  await context.close();
  for(const width of [320,390,430]){
    const ctx=await browser.newContext(engine==='firefox'?{viewport:{width,height:844},hasTouch:true,acceptDownloads:true}:{viewport:{width,height:844},deviceScaleFactor:2,isMobile:true,hasTouch:true,acceptDownloads:true});
    const phone=await ctx.newPage();const mobileErrors=[];phone.on('pageerror',e=>mobileErrors.push(e.message));
    await phone.goto(base+'/editor.html');
    await check(phone,'phone '+width+' reachable import/layers/save/export',async()=>{
      assert(await button(phone,'Image').isVisible());assert(await button(phone,'Export').isVisible());
      assert(await phone.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
      await imageInput(phone).setInputFiles({name:'phone.png',mimeType:'image/png',buffer:await png(phone,'#008000')});
      await phone.getByText('Image added as a layer',{exact:true}).waitFor();
      await button(phone,'Layers panel').click();await phone.getByText('phone.png',{exact:true}).waitFor();
      await button(phone,'Add new layer').click();assert.equal(await layerCount(phone),3);
      await button(phone,'Close editing panel').click();
      await button(phone,'Brush').click();const cp=await coords(phone,550,380);await phone.touchscreen.tap(cp.x,cp.y);
      assert.notDeepEqual(await pixel(phone,550,380),[0,128,0,255]);
      const saved=await save(phone);assert.equal(saved.layers.length,3);
      await button(phone,'Export').click();const [dl]=await Promise.all([phone.waitForEvent('download'),button(phone,'Download image').click()]);assert.equal(await dl.failure(),null);
      assert.deepEqual(mobileErrors,[]);
    });
    await ctx.close();
  }
} finally {if(browser)await browser.close();await new Promise(r=>server.close(r));}
