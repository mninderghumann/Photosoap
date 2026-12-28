import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';

const hostname = 'https://photosoap.vercel.app';
const paths = [
  '/', '/editor.html', '/guides/add-text-to-photo.html',
  '/guides/export-png-jpg.html', '/guides/save-editable-project.html'
];
const dist = resolve('dist');
const mime = {'.html':'text/html;charset=utf-8','.css':'text/css','.js':'text/javascript','.xml':'application/xml','.txt':'text/plain'};
const server = createServer(async(req,res) => {
  try {
    const pathname = new URL(req.url,'http://localhost').pathname;
    const filename = resolve(dist, '.' + (pathname === '/' ? '/index.html' : pathname));
    if (!filename.startsWith(dist+sep) || !(await stat(filename)).isFile()) throw Error('not a file');
    res.writeHead(200,{'content-type':mime[extname(filename)] || 'application/octet-stream'});
    res.end(await readFile(filename));
  } catch { res.writeHead(404);res.end('Not found'); }
});
await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
const base = 'http://127.0.0.1:'+server.address().port;
let browser;
try {
  const sitemap = await (await fetch(base+'/sitemap.xml')).text();
  const robots = await (await fetch(base+'/robots.txt')).text();
  assert.deepEqual([...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map(m=>m[1]),paths.map(x=>hostname+x));
  assert(robots.includes('Sitemap: '+hostname+'/sitemap.xml'));
  assert(!robots.includes('Disallow: /'));
  const titles = new Set();
  for(const path of paths) {
    const response=await fetch(base+path);assert.equal(response.status,200,path);
    const html=await response.text();
    assert(html.includes('rel="canonical" href="'+hostname+path+'"'),path+' canonical');
    assert(html.includes('name="description"'),path+' description');
    assert(html.includes('property="og:url"'),path+' OG URL');
    const title=html.match(/<title>([^<]+)<\/title>/)?.[1];assert(title);assert(!titles.has(title));titles.add(title);
    if(path.startsWith('/guides')) {
      assert.equal((html.match(/<h1>/g)||[]).length,1);
      assert(html.includes('href="/editor.html"'));
      assert(html.includes('application/ld+json'));
      assert(html.includes('href="/guides/'),path+' related links');
    }
  }
  const home=await (await fetch(base+'/')).text();
  assert(home.includes('AI features are planned'));assert(!home.includes('AI-powered workflows'));
  for(const path of paths.slice(2)) assert(home.includes('href="'+path+'"'));
  console.log('PASS: five crawlable HTML URLs, unique metadata/canonicals, guides and homepage links, sitemap and robots.');

  if(!process.argv.includes('--static-only')) {
  const { chromium } = await import('playwright');
  const executablePath=process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE;
  browser=await chromium.launch({headless:true,...(executablePath?{executablePath}:{}),args:['--no-sandbox']});
  const context=await browser.newContext({viewport:{width:1440,height:900},acceptDownloads:true});
  const page=await context.newPage();
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto(base+'/');await page.getByRole('link',{name:'Add text to a photo'}).click();
  await page.getByRole('heading',{name:'How to add text to a photo online'}).waitFor();
  await page.getByRole('link',{name:'Open editor',exact:true}).click();
  await page.getByRole('button',{name:'Open project',exact:true}).waitFor();
  await page.locator('canvas.artboard').waitFor();
  const png=await page.evaluate(()=>{const c=document.createElement('canvas');c.width=24;c.height=16;const ctx=c.getContext('2d');ctx.fillStyle='#d946ef';ctx.fillRect(0,0,24,16);return c.toDataURL('image/png').split(',')[1]});
  await page.locator('input[type=file][accept="image/*"]').setInputFiles({name:'qa-photo.png',mimeType:'image/png',buffer:Buffer.from(png,'base64')});
  await page.getByText('qa-photo.png',{exact:true}).waitFor();
  assert.equal(await page.locator('canvas.artboard').evaluate(c=>c.width),1100);
  await page.getByRole('button',{name:'Add new layer'}).click();
  await page.getByRole('button',{name:'Text',exact:true}).click();
  page.once('dialog',d=>d.accept('QA caption'));
  await page.locator('canvas.artboard').click({position:{x:100,y:100}});
  await page.getByRole('button',{name:'Save project',exact:true}).click({trial:true});
  const [projectDownload]=await Promise.all([page.waitForEvent('download'),page.getByRole('button',{name:'Save project',exact:true}).click()]);
  const saved=JSON.parse(await readFile(await projectDownload.path(),'utf8'));
  assert.equal(saved.version,1);assert.equal(saved.layers.length,3);assert(saved.layers.every(l=>l.pixels.startsWith('data:image/png;base64,')));
  // Reload and reopen the local project instead of leaving synthetic edits behind.
  await page.reload();
  await page.locator('input[type=file][accept=".json,.photosoap.json,application/json"]').setInputFiles({name:'qa.photosoap.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(saved))});
  await page.getByText('Editable project opened',{exact:true}).waitFor();
  assert.equal(await page.locator('.layer-row').count(),3);
  for(const [format,magic] of [['png','89504e470d0a1a0a'],['jpeg','ffd8ff']]) {
    await page.getByRole('button',{name:'Export',exact:true}).click();
    await page.locator('.modal select').selectOption(format);
    const [download]=await Promise.all([page.waitForEvent('download'),page.getByRole('button',{name:'Download image',exact:true}).click()]);
    const content=await readFile(await download.path());
    assert.equal(content.toString('hex').slice(0,magic.length),magic);
  }
  assert.deepEqual(errors,[],'editor page errors');
  await context.close();
  const phone=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  const mobile=await phone.newPage();
  for(const path of [paths[0],...paths.slice(2)]) {
    await mobile.goto(base+path);
    assert(await mobile.locator('h1').isVisible());
    assert(await mobile.evaluate(()=>document.documentElement.scrollWidth <= innerWidth + 2),path+' mobile overflow');
  }
  await phone.close();
  console.log('PASS: homepage-guide-editor navigation, synthetic image import, text-layer workflow, editable JSON save/reopen, PNG/JPG download signatures, responsive guide pages, no editor page errors.');
  }
} finally {
  if(browser)await browser.close();
  await new Promise(resolve=>server.close(resolve));
}
