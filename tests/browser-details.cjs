// Standalone browser regression for task details (Google's notes): node --test tests/browser-details.cjs
// Requires Playwright and Chromium. Test data and Google responses are isolated mocks.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const http=require('node:http');
const {chromium,devices}=require('playwright');

const LONG='Use reader view; sync highlights across devices and keep offline copies for the train.\nAlso think about a weekly digest email and how to rank sources.\nThen test it with real feeds for a week.';

test('task details in a browser',async t=>{
  const server=http.createServer(async(req,res)=>{
    const file=path.basename(new URL(req.url,'http://localhost').pathname)||'index.html';
    const types={'.html':'text/html','.js':'text/javascript','.css':'text/css'};
    try{
      const body=await fs.readFile(path.join(__dirname,'../docs',file));
      res.writeHead(200,{'Content-Type':types[path.extname(file)]||'application/octet-stream'});res.end(body);
    }catch{res.writeHead(404);res.end();}
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const url=`http://127.0.0.1:${server.address().port}/`;
  const browser=await chromium.launch({headless:true});
  t.after(async()=>{await browser.close();await new Promise(resolve=>server.close(resolve));});

  async function open(options){
    const context=await browser.newContext({serviceWorkers:'block',...options});
    const page=await context.newPage();
    const writes=[],errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    await page.route('https://api.pinplay.win/**',route=>route.fulfill({json:{persistentSessions:false}}));
    await page.route(/accounts\.google\.com|fonts\.googleapis\.com/,route=>route.abort());
    await page.route('https://tasks.googleapis.com/**',async route=>{
      const request=route.request();
      if(request.method()!=='GET')writes.push({method:request.method(),url:request.url(),body:request.postDataJSON()});
      await route.fulfill({json:{}});
    });
    await page.goto(url,{waitUntil:'networkidle'});
    const load=()=>page.evaluate(long=>{
      token='browser-test-only';expires=Date.now()+3600000;list='L';busy=false;selected=null;expandedTask=null;detailsTask=null;
      data={lists:[{id:'L',title:'Details test'}],tasks:{L:[
        {id:'a',title:'Has details',status:'needsAction',notes:long},
        {id:'b',title:'Plain task',status:'needsAction'},
        {id:'c',title:'Next task',status:'needsAction'},
      ]}};
      clearUndoHistory();$('#modal').close();render();
    },LONG);
    const row=id=>page.locator(`.row[data-id="${id}"]`);
    const notesWrites=id=>writes.filter(write=>write.method==='PATCH'&&write.url.endsWith('/tasks/'+id)&&'notes' in (write.body||{}));
    t.after(()=>context.close());
    return {page,writes,errors,load,row,notesWrites};
  }

  await t.test('desktop',async t=>{
    const {page,errors,load,row,notesWrites}=await open({viewport:{width:1100,height:800}});

    await t.test('details show under the title, two lines until you edit them',async()=>{
      await load();
      assert.equal(await row('b').locator('.details').count(),0,'tasks without details look as before');
      const details=row('a').locator('.details');
      assert.equal(await details.inputValue(),LONG);
      const lineHeight=await details.evaluate(field=>parseFloat(getComputedStyle(field).lineHeight));
      const reading=(await details.boundingBox()).height;
      assert.ok(reading<lineHeight*2+12,`reading height ${reading}`);
      assert.equal(await details.evaluate(field=>field.classList.contains('clamped')),true);
      await details.click();
      const editing=(await details.boundingBox()).height;
      assert.ok(editing>reading+lineHeight/2,`editing height ${editing} vs ${reading}`);
    });

    await t.test('Shift+Enter adds details, Enter is a new line, and typing saves to Google',async()=>{
      await load();
      await row('b').locator('.title').click();
      await page.keyboard.press('Shift+Enter');
      assert.equal(await page.evaluate(()=>document.activeElement.matches('.row[data-id="b"] .details')),true);
      await page.keyboard.type('First line');
      await page.keyboard.press('Enter');
      await page.keyboard.type('Second line');
      assert.equal(await page.locator('.row').count(),3,'Enter in details does not add a task');
      await page.waitForFunction(()=>!syncPending(),null,{timeout:5000});
      assert.deepEqual(notesWrites('b').at(-1).body,{notes:'First line\nSecond line'});
      assert.equal(notesWrites('b').length,1,'typing is sent as one write');
    });

    await t.test('Esc and ↑ at the start go back to the title; ↓ at the end goes to the next task',async()=>{
      await load();
      await row('a').locator('.details').click();
      await page.keyboard.press('Escape');
      assert.equal(await page.evaluate(()=>document.activeElement.matches('.row[data-id="a"] .title')),true);
      await page.keyboard.press('Shift+Enter');
      await page.keyboard.press('Control+Home');
      await page.keyboard.press('ArrowUp');
      assert.equal(await page.evaluate(()=>document.activeElement.matches('.row[data-id="a"] .title')),true);
      await page.keyboard.press('Shift+Enter');
      await page.keyboard.press('Control+End');
      await page.keyboard.press('ArrowDown');
      assert.equal(await page.evaluate(()=>document.activeElement.matches('.row[data-id="b"] .title')),true);
    });

    await t.test('details left empty disappear without a write',async()=>{
      await load();
      const before=notesWrites('b').length;
      await row('b').locator('.title').click();
      await page.keyboard.press('Shift+Enter');
      assert.equal(await row('b').locator('.details').count(),1);
      await row('c').locator('.title').click();
      assert.equal(await row('b').locator('.details').count(),0);
      assert.equal(notesWrites('b').length,before);
    });

    await t.test('clearing details removes them in Google, and undo brings them back',async()=>{
      await load();
      await row('a').locator('.details').click();
      await page.keyboard.press('Control+A');
      await page.keyboard.press('Delete');
      await row('c').locator('.title').click();
      assert.equal(await row('a').locator('.details').count(),0);
      await page.waitForFunction(()=>!syncPending(),null,{timeout:5000});
      assert.deepEqual(notesWrites('a').at(-1).body,{notes:''});
      await page.evaluate(()=>document.activeElement.blur());
      await page.keyboard.press('Control+z');
      await page.waitForFunction(()=>!syncPending(),null,{timeout:5000});
      assert.equal(await row('a').locator('.details').inputValue(),LONG);
      assert.deepEqual(notesWrites('a').at(-1).body,{notes:LONG});
      assert.equal(await page.locator('#toast').textContent(),'Details restored');
    });

    await t.test('undo after adding details clears them in Google too',async()=>{
      await load();
      await row('b').locator('.title').click();
      await page.keyboard.press('Shift+Enter');
      await page.keyboard.type('Temporary');
      await row('c').locator('.title').click();
      await page.evaluate(()=>document.activeElement.blur());
      await page.keyboard.press('Control+z');
      await page.waitForFunction(()=>!syncPending(),null,{timeout:5000});
      assert.deepEqual(notesWrites('b').at(-1).body,{notes:''});
      assert.equal(await row('b').locator('.details').count(),0);
    });

    await t.test('the details button opens them with the mouse',async()=>{
      await load();
      await row('b').hover();
      await row('b').locator('[data-action="details"]').click();
      assert.equal(await page.evaluate(()=>document.activeElement.matches('.row[data-id="b"] .details')),true);
      assert.deepEqual(errors,[]);
    });
  });

  await t.test('phone: the ⋯ bar has a details button',async()=>{
    const {page,errors,load,row,notesWrites}=await open({...devices['Pixel 7']});
    await load();
    await row('b').locator('.more').tap();
    await row('b').locator('[data-action="details"]').tap();
    assert.equal(await page.evaluate(()=>document.activeElement.matches('.row[data-id="b"] .details')),true);
    assert.equal(await row('b').locator('.actions').isVisible(),true,'actions stay while typing details');
    await page.keyboard.type('From the phone');
    await page.waitForFunction(()=>!syncPending(),null,{timeout:5000});
    assert.deepEqual(notesWrites('b').at(-1).body,{notes:'From the phone'});
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    assert.deepEqual(errors,[]);
  });
});
