const {test, beforeEach} = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const {pathToFileURL} = require('node:url');

const env = {GOOGLE_CLIENT_ID:'id',GOOGLE_CLIENT_SECRET:'secret',GOOGLE_REFRESH_TOKEN:'refresh',URL_SECRET:'s3cret'};
const workerUrl = pathToFileURL(path.join(__dirname,'..','MCP','src','worker.js')).href;

// A fake Google Tasks API holding one task per id; records every call.
let tasks, calls;
beforeEach(()=>{
  tasks = {
    t1:{id:'t1',title:'Buy milk',status:'needsAction',position:'1'},
    t2:{id:'t2',title:'Call Ana',notes:'Ask about Friday\n',status:'needsAction',position:'2',
      links:[{type:'email',description:'Re: Friday',link:'https://mail.google.com/x'}],webViewLink:'https://tasks.google.com/t2'},
    s1:{id:'s1',title:'Oat milk',status:'needsAction',parent:'t1',position:'1'},
  };
  calls = [];
  global.fetch = async (url,init={})=>{
    url = String(url);
    if(url.startsWith('https://oauth2.googleapis.com/token'))return Response.json({access_token:'at',expires_in:3600});
    const {pathname} = new URL(url);
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({method:init.method,pathname,body});
    const m = pathname.match(/\/lists\/([^/]+)\/tasks\/([^/]+)$/);
    if(m && !tasks[m[2]])return Response.json({error:{message:'Task not found'}},{status:404});
    if(m && init.method==='GET')return Response.json(tasks[m[2]]);
    if(m && init.method==='PATCH'){
      const t = tasks[m[2]];
      for(const [k,v] of Object.entries(body)){ if(v===null||v==='')delete t[k]; else t[k]=v; }
      return Response.json(t);
    }
    if(/\/lists\/[^/]+\/tasks$/.test(pathname)&&init.method==='POST'){
      const id = 'n'+calls.length;
      tasks[id] = {id,status:'needsAction',...body};
      return Response.json(tasks[id]);
    }
    if(/\/lists\/[^/]+\/tasks$/.test(pathname))return Response.json({items:Object.values(tasks)});
    throw new Error('Unexpected request '+init.method+' '+url);
  };
});

async function call(name,args){
  const worker = (await import(workerUrl)).default;
  const res = await worker.fetch(new Request('https://w.example/mcp/s3cret',{method:'POST',
    body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}})}),env);
  const {result} = await res.json();
  const text = result.content[0].text;
  if(result.isError)throw new Error(text);
  return JSON.parse(text);
}
const patches = ()=>calls.filter(c=>c.method==='PATCH');

test('tools describe notes as the task Details field and offer get_task',async()=>{
  const worker = (await import(workerUrl)).default;
  const res = await worker.fetch(new Request('https://w.example/mcp/s3cret',{method:'POST',body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/list'})}),env);
  const {tools} = (await res.json()).result;
  const byName = Object.fromEntries(tools.map(t=>[t.name,t]));
  assert.ok(byName.get_task, 'get_task is listed');
  assert.match(byName.update_task.inputSchema.properties.notes.description,/Details/);
  assert.ok(byName.update_task.inputSchema.properties.append_notes);
  assert.match(byName.add_tasks.inputSchema.properties.tasks.items.properties.notes.description,/Details/);
  assert.match(byName.add_tasks.inputSchema.properties.tasks.items.properties.subtasks.items.properties.notes.description,/Details/);
});

test('update_task sets details on a task that has none',async()=>{
  const r = await call('update_task',{tasklist_id:'L',task_id:'t1',notes:'2 litres'});
  assert.equal(r.notes,'2 litres');
  assert.deepEqual(patches()[0],{method:'PATCH',pathname:'/tasks/v1/lists/L/tasks/t1',body:{notes:'2 litres'}});
});

test('update_task sets details on a subtask',async()=>{
  const r = await call('update_task',{tasklist_id:'L',task_id:'s1',notes:'Barista edition'});
  assert.equal(r.notes,'Barista edition');
  assert.equal(tasks.s1.parent,'t1','subtask keeps its parent');
});

test('append_notes adds to the existing details on a new line',async()=>{
  const r = await call('update_task',{tasklist_id:'L',task_id:'t2',append_notes:'Bring the contract'});
  assert.equal(r.notes,'Ask about Friday\nBring the contract');
  assert.equal(calls[0].method,'GET','reads the current details first');
});

test('append_notes on a task without details just sets them',async()=>{
  const r = await call('update_task',{tasklist_id:'L',task_id:'t1',append_notes:'Semi-skimmed'});
  assert.equal(r.notes,'Semi-skimmed');
});

test('notes "" clears the details',async()=>{
  const r = await call('update_task',{tasklist_id:'L',task_id:'t2',notes:''});
  assert.equal(r.notes,undefined);
  assert.deepEqual(patches()[0].body,{notes:''});
});

test('notes and append_notes together are rejected before any write',async()=>{
  await assert.rejects(call('update_task',{tasklist_id:'L',task_id:'t2',notes:'a',append_notes:'b'}),/not both/);
  assert.equal(calls.length,0);
});

test('details over Google\'s 8192-character limit are rejected with a clear message',async()=>{
  await assert.rejects(call('update_task',{tasklist_id:'L',task_id:'t1',notes:'x'.repeat(8193)}),/8193 characters.*8192/);
  tasks.t1.notes = 'x'.repeat(8000);
  await assert.rejects(call('update_task',{tasklist_id:'L',task_id:'t1',append_notes:'y'.repeat(500)}),/at most 8192/);
  assert.equal(patches().length,0);
  await assert.rejects(call('add_tasks',{tasklist_id:'L',tasks:[{title:'A',subtasks:[{title:'B',notes:'z'.repeat(9000)}]}]}),/8192/);
  assert.equal(calls.filter(c=>c.method==='POST').length,0);
});

test('an update with nothing to change is rejected',async()=>{
  await assert.rejects(call('update_task',{tasklist_id:'L',task_id:'t1'}),/Nothing to change/);
  assert.equal(calls.length,0);
});

test('add_tasks sends details for tasks and subtasks',async()=>{
  await call('add_tasks',{tasklist_id:'L',tasks:[{title:'Trip',notes:'Book by May',subtasks:[{title:'Train',notes:'Window seat'}]}]});
  const posts = calls.filter(c=>c.method==='POST');
  assert.equal(posts[0].body.notes,'Book by May');
  assert.equal(posts[1].body.notes,'Window seat');
});

test('get_task returns one task with its details and links',async()=>{
  const r = await call('get_task',{tasklist_id:'L',task_id:'t2'});
  assert.equal(r.notes,'Ask about Friday\n');
  assert.equal(r.links[0].type,'email');
  assert.equal(r.web_view_link,'https://tasks.google.com/t2');
  assert.equal(r.parent,null);
  assert.equal((await call('get_task',{tasklist_id:'L',task_id:'s1'})).parent,'t1');
});

test('list_tasks shows details on tasks and subtasks',async()=>{
  tasks.s1.notes = 'Barista edition';
  const [milk,ana] = await call('list_tasks',{tasklist_id:'L'});
  assert.equal(ana.notes,'Ask about Friday\n');
  assert.equal(milk.subtasks[0].notes,'Barista edition');
});
