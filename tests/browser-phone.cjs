// Standalone browser regression for phones and installing: node --test tests/browser-phone.cjs
// Requires Playwright and Chromium. Emulates a Pixel 7; test data and Google responses are mocks.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const http=require('node:http');
const {chromium,devices}=require('playwright');

const types={'.html':'text/html','.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml','.png':'image/png','.ico':'image/x-icon','.webmanifest':'application/manifest+json'};

test('phone layout and installable app',async t=>{
  const server=http.createServer(async(req,res)=>{
    const file=path.basename(new URL(req.url,'http://localhost').pathname)||'index.html';
    try{
      const body=await fs.readFile(path.join(__dirname,'../docs',file));
      res.writeHead(200,{'Content-Type':types[path.extname(file)]||'application/octet-stream'});res.end(body);
    }catch{res.writeHead(404);res.end();}
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const url=`http://127.0.0.1:${server.address().port}/`;
  const browser=await chromium.launch({headless:true});
  t.after(async()=>{await browser.close();await new Promise(resolve=>server.close(resolve));});
  const context=await browser.newContext({...devices['Pixel 7']});
  const page=await context.newPage();
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.route('https://api.pinplay.win/**',route=>route.fulfill({json:{persistentSessions:false}}));
  await page.route(/accounts\.google\.com|fonts\.googleapis\.com/,route=>route.abort());
  await page.route('https://tasks.googleapis.com/**',route=>route.fulfill({json:{}}));
  await page.goto(url,{waitUntil:'networkidle'});

  await t.test('Chrome finds nothing stopping installation',async()=>{
    const cdp=await context.newCDPSession(page);
    assert.deepEqual((await cdp.send('Page.getAppManifest')).errors,[]);
    assert.deepEqual((await cdp.send('Page.getInstallabilityErrors')).installabilityErrors,[]);
  });

  await t.test('the app opens without a connection once it has loaded',async()=>{
    await page.evaluate(()=>navigator.serviceWorker.ready);
    await page.waitForFunction(async()=>(await (await caches.open('taskflow-shell-v1')).keys()).some(request=>request.url.includes('style.css')));
    await context.setOffline(true);
    try{
      await page.reload({waitUntil:'load'});
      assert.equal(await page.locator('#listswitch').count(),1);
      assert.equal(await page.evaluate(()=>getComputedStyle(document.querySelector('.board')).borderRadius),'0px','phone styles load offline');
    }finally{await context.setOffline(false);}
  });

  const load=()=>page.evaluate(()=>{
    token='browser-test-only';expires=Date.now()+3600000;list='L';busy=false;selected=null;expandedTask=null;
    data={lists:[{id:'L',title:'Phone test'},{id:'M',title:'Second list'}],tasks:{
      L:[{id:'a',title:'First task',status:'needsAction'},{id:'b',title:'Second task',status:'needsAction'},{id:'c',title:'Child',status:'needsAction',parent:'a'}],
      M:[{id:'m',title:'Other',status:'needsAction'}]}};
    $('#modal').close();render();
  });

  await t.test('rows are one line, ⋯ opens the actions, and indent / outdent work without a Tab key',async()=>{
    await load();
    const row=id=>page.locator(`.row[data-id="${id}"]`);
    assert.equal(await row('b').locator('.actions').isVisible(),false);
    assert.equal(await row('b').locator('.grip').isVisible(),true,'drag handle shows on phones');
    const box=await row('b').boundingBox();
    assert.ok(box.height<60,`row height ${box.height}`);
    await row('b').locator('.more').tap();
    assert.equal(await row('b').locator('.actions').isVisible(),true);
    assert.equal(await row('b').locator('[data-action="outdent"]').count(),0);
    for(const button of await row('b').locator('.actions button').all()){
      const size=await button.boundingBox();
      assert.ok(size.height>=40&&size.width>=40,`tap target ${size.width}×${size.height}`);
    }
    await row('b').locator('[data-action="indent"]').tap();
    await page.waitForFunction(()=>tasks().find(task=>task.id==='b').parent==='a');
    assert.equal(await row('b').locator('.actions').isVisible(),true,'stays open after the move');
    await row('b').locator('[data-action="outdent"]').tap();
    await page.waitForFunction(()=>!tasks().find(task=>task.id==='b').parent);
    await row('b').locator('.more').tap();
    assert.equal(await row('b').locator('.actions').isVisible(),false);
    await row('a').locator('.more').tap();
    await row('c').locator('.title').tap();
    assert.equal(await row('a').locator('.actions').isVisible(),false,'only one task is open at a time');
    assert.equal(await row('c').locator('.actions').isVisible(),true,'the task being edited shows its actions');
  });

  await t.test('tapping the list title switches lists without opening the keyboard',async()=>{
    await load();
    await page.locator('#listswitch').tap();
    await page.locator('#listpicker .list-choice[data-list="M"]').tap();
    assert.equal(await page.locator('#listtitle').textContent(),'Second list');
    assert.equal(await page.evaluate(()=>document.activeElement.matches('textarea,input')),false);
  });

  await t.test('the menu slides over the tasks and closes after choosing a list',async()=>{
    await load();
    await page.locator('#sidebar-toggle').tap();
    assert.equal(await page.locator('#sidebar-backdrop').isVisible(),true);
    assert.equal(await page.locator('#newlist').isVisible(),true);
    await page.locator('#lists [data-list="M"]').tap();
    assert.equal(await page.locator('#sidebar').isVisible(),false);
    assert.equal(await page.locator('#listtitle').textContent(),'Second list');
    await page.locator('#sidebar-toggle').tap();
    await page.locator('#sidebar-backdrop').tap({position:{x:390,y:400}});
    assert.equal(await page.locator('#sidebar').isVisible(),false);
  });

  await t.test('nothing overflows the screen sideways',async()=>{
    await load();
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    assert.deepEqual(errors,[]);
  });
});
