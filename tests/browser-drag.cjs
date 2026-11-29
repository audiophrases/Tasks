// Standalone browser regression for dragging tasks and making subtasks without a keyboard:
// node --test tests/browser-drag.cjs. Requires Playwright and Chromium; Google responses are mocks.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const http=require('node:http');
const {chromium,devices}=require('playwright');

test('dragging tasks and phone subtasks',async t=>{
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
    t.after(()=>context.close());
    const page=await context.newPage();
    const writes=[],errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    await page.route('https://api.pinplay.win/**',route=>route.fulfill({json:{persistentSessions:false}}));
    await page.route(/accounts\.google\.com|fonts\.googleapis\.com/,route=>route.abort());
    await page.route('https://tasks.googleapis.com/**',async route=>{
      const request=route.request();
      if(request.method()!=='GET')writes.push(request.method()+' '+decodeURIComponent(request.url().split('/tasks/v1')[1]));
      await route.fulfill({json:{}});
    });
    await page.goto(url,{waitUntil:'networkidle'});
    const cdp=await context.newCDPSession(page);
    const load=()=>page.evaluate(()=>{
      token='browser-test-only';expires=Date.now()+3600000;list='L';busy=false;selected=null;expandedTask=null;detailsTask=null;
      data={lists:[{id:'L',title:'Drag test'}],tasks:{L:[
        {id:'a',title:'Parent',status:'needsAction'},
        {id:'a1',title:'Child',status:'needsAction',parent:'a'},
        {id:'b',title:'Second',status:'needsAction'},
        {id:'c',title:'Third',status:'needsAction'},
      ]}};
      clearUndoHistory();$('#modal').close();render();
    }).then(()=>{writes.length=0;});
    const order=()=>page.evaluate(()=>visibleTasks().map(task=>(task.parent?'  ':'')+task.title));
    const box=selector=>page.locator(selector).boundingBox();
    const middle=async selector=>{const b=await box(selector);return {x:b.x+b.width/2,y:b.y+b.height/2};};
    async function touchDrag(from,to){
      const send=(type,point)=>cdp.send('Input.dispatchTouchEvent',{type,touchPoints:point?[point]:[]});
      await send('touchStart',from);
      for(let step=1;step<=10;step++){
        await send('touchMove',{x:from.x+(to.x-from.x)*step/10,y:from.y+(to.y-from.y)*step/10});
        await page.waitForTimeout(16);
      }
      await send('touchEnd');
      await page.waitForTimeout(50);
    }
    return {page,writes,errors,load,order,box,middle,touchDrag,cdp};
  }

  await t.test('phone',async t=>{
    const {page,writes,errors,load,order,box,middle,touchDrag,cdp}=await open({...devices['Pixel 7']});

    await t.test('dragging up reorders, and the keyboard stays closed',async()=>{
      await load();
      const from=await middle('.row[data-id="c"] .grip'),to=await box('.row[data-id="b"]');
      await touchDrag(from,{x:from.x,y:to.y+4});
      assert.deepEqual(await order(),['Parent','  Child','Third','Second']);
      assert.deepEqual(writes,['POST /lists/L/tasks/c/move?previous=a']);
      assert.equal(await page.evaluate(()=>document.activeElement.matches('textarea,input')),false);
      assert.equal(await page.locator('.drag-ghost,.drop-indicator').count(),0);
    });

    await t.test('dragging right makes a subtask; dragging left makes it a task again',async()=>{
      await load();
      let from=await middle('.row[data-id="b"] .grip');
      await touchDrag(from,{x:from.x+50,y:from.y-6});
      assert.deepEqual(await order(),['Parent','  Child','  Second','Third']);
      from=await middle('.row[data-id="b"] .grip');
      await touchDrag(from,{x:from.x-50,y:from.y+6});
      assert.deepEqual(await order(),['Parent','  Child','Second','Third']);
      assert.deepEqual(writes,['POST /lists/L/tasks/b/move?parent=a&previous=a1','POST /lists/L/tasks/b/move?previous=a']);
    });

    await t.test('a task with subtasks moves with them and can’t become a subtask',async()=>{
      await load();
      const from=await middle('.row[data-id="a"] .grip'),to=await box('.row[data-id="c"]');
      await touchDrag(from,{x:from.x+60,y:to.y+to.height-4});
      assert.deepEqual(await order(),['Second','Third','Parent','  Child']);
      assert.deepEqual(writes,['POST /lists/L/tasks/a/move?previous=c']);
    });

    await t.test('a tap on the handle or a drop in place changes nothing',async()=>{
      await load();
      const grip=await middle('.row[data-id="b"] .grip');
      await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[grip]});
      await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
      await touchDrag(grip,{x:grip.x,y:grip.y+8});
      await page.waitForTimeout(50);
      assert.deepEqual(await order(),['Parent','  Child','Second','Third']);
      assert.deepEqual(writes,[]);
    });

    await t.test('while typing, ↳ adds a subtask and keeps the keyboard in the text',async()=>{
      await load();
      await page.locator('.row[data-id="b"] .title').tap();
      await page.locator('.row[data-id="b"] [data-action="sub"]').tap();
      assert.deepEqual(await order(),['Parent','  Child','Second','  ','Third']);
      assert.equal(await page.evaluate(()=>document.activeElement.matches('.row.child .title')),true);
      await page.keyboard.type('First step');
      await page.keyboard.press('Enter');
      await page.keyboard.type('Second step');
      await page.keyboard.press('Enter');
      assert.deepEqual(await order(),['Parent','  Child','Second','  First step','  Second step','  ','Third']);
      // Enter on an empty subtask turns it into a task, like a bullet list.
      await page.keyboard.press('Enter');
      assert.deepEqual(await order(),['Parent','  Child','Second','  First step','  Second step','','Third']);
      assert.equal(await page.evaluate(()=>document.activeElement.matches('.row:not(.child) .title')&&document.activeElement.value===''),true);
    });

    await t.test('↑ and ⇥ buttons don’t open the keyboard',async()=>{
      await load();
      await page.locator('.row[data-id="c"] .more').tap();
      await page.locator('.row[data-id="c"] [data-action="up"]').tap();
      await page.locator('.row[data-id="c"] [data-action="indent"]').tap();
      assert.deepEqual(await order(),['Parent','  Child','  Third','Second']);
      assert.equal(await page.evaluate(()=>document.activeElement.matches('textarea,input')),false);
      assert.deepEqual(errors,[]);
    });
  });

  await t.test('desktop mouse drag',async()=>{
    const {page,writes,errors,load,order,box,middle}=await open({viewport:{width:1100,height:800}});
    await load();
    const from=await middle('.row[data-id="c"] .grip'),to=await box('.row[data-id="a1"]');
    await page.mouse.move(from.x,from.y);
    await page.mouse.down();
    for(let step=1;step<=8;step++)await page.mouse.move(from.x+50*step/8,from.y+(to.y+to.height-6-from.y)*step/8);
    await page.mouse.up();
    assert.deepEqual(await order(),['Parent','  Child','  Third','Second']);
    assert.deepEqual(writes,['POST /lists/L/tasks/c/move?parent=a&previous=a1']);
    await page.keyboard.press('Control+z');
    await page.waitForTimeout(50);
    assert.deepEqual(await order(),['Parent','  Child','Second','Third']);
    assert.deepEqual(errors,[]);
  });
});
