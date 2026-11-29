const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
function harness(){
  const listeners={};const context={token:'access',busy:false,list:'b',selected:null,showCompleted:false,data:{tasks:{},lists:[{id:'a',title:'First'},{id:'b',title:'Second'}]},esc:s=>s,saveTaskCache(){},render(){context.rendered=true;}};
  const choices=['a','b'].map(id=>({dataset:{list:id},focus(){context.document.activeElement=this;},scrollIntoView(){}}));
  const dialog={open:false,querySelectorAll:()=>choices,showModal(){this.open=true;},close(){this.open=false;}};
  const first={focus(){context.focusedTask=true;}};
  const elements={'#listpicker':dialog,'#listchoices':{},'#picklist':{},'#listswitch':{},'#modal':{open:false,close(){this.open=false;}},
    '#canceldeletelist':{focus(){context.document.activeElement=this;}},'#confirmdeletelist':{},'#okdeletelist':{focus(){context.document.activeElement=this;}}};
  context.$=s=>elements[s];
  // App services the delete flow uses; Google's default list is 'a'.
  Object.assign(context,{notes:[],synced:[],forgot:[],undone:[],apiCalls:[],
    run:async fn=>{await fn();},api:async path=>{context.apiCalls.push(path);return {id:'a'};},remoteId:id=>id,
    modal(html){context.modalHtml=html;elements['#modal'].open=true;},notify:message=>context.notes.push(message),
    enqueueSync:op=>context.synced.push(op),forgetUndoForList:id=>context.forgot.push(id),recordUndo:entry=>context.undone.push(entry)});
  context.document={activeElement:null,querySelector:()=>first,addEventListener:(name,fn)=>listeners[name]=fn};
  vm.createContext(context);vm.runInContext(fs.readFileSync('docs/task-view.js','utf8'),context);vm.runInContext(fs.readFileSync('docs/list-picker.js','utf8'),context);
  const key=(key,extra={})=>{let prevented=false;listeners.keydown({key,preventDefault(){prevented=true;},...extra});return prevented;};
  return {context,dialog,choices,elements,key};
}
test('Ctrl+K opens at the current list; arrows wrap and Enter opens and focuses the selection',()=>{
  const h=harness();assert.equal(h.key('k',{ctrlKey:true}),true);
  assert.equal(h.dialog.open,true);assert.equal(h.context.document.activeElement,h.choices[1]);
  assert.equal(h.key('ArrowRight'),true);assert.equal(h.context.document.activeElement,h.choices[0]);
  h.key('ArrowLeft');assert.equal(h.context.document.activeElement,h.choices[1]);
  h.key('ArrowLeft');assert.equal(h.context.document.activeElement,h.choices[0]);
  h.key('Enter');assert.equal(h.context.list,'a');assert.equal(h.dialog.open,false);
  assert.equal(h.context.rendered,true);assert.equal(h.context.focusedTask,true);
});
test('Cmd+K also opens the picker; Alt+L and other K combinations are left alone',()=>{
  for(const extra of [{altKey:true},{ctrlKey:true,shiftKey:true},{ctrlKey:true,altKey:true}]){
    const h=harness();assert.equal(h.key(extra.altKey&&!extra.ctrlKey?'l':'k',extra),false);assert.equal(h.dialog.open,false);
  }
  const h=harness();assert.equal(h.key('k',{metaKey:true}),true);assert.equal(h.dialog.open,true);
});
test('picker does not interrupt another dialog or an in-flight task change',()=>{
  const h=harness();h.context.busy=true;h.key('k',{ctrlKey:true});assert.equal(h.dialog.open,false);
  h.context.busy=false;h.elements['#modal'].open=true;h.key('k',{ctrlKey:true});assert.equal(h.dialog.open,false);
});

test('columns preview real tasks and subtasks, excluding cleared and hidden completed tasks',()=>{
  const h=harness();
  h.context.data.tasks.a=[{id:'c',parent:'p',title:'Child'},{id:'p',title:'Parent'},
    {id:'x',title:'Cleared',hidden:true},{id:'d',title:'Finished',status:'completed'}];
  const html=h.context.listTaskPreview('a');
  assert.ok(html.indexOf('Parent')<html.indexOf('Child'));
  assert.match(html,/preview-child/);assert.equal(html.includes('Cleared'),false);
  assert.equal(html.includes('Finished'),false);assert.equal(h.context.listTaskPreview('b'),'');
  h.context.showCompleted=true;
  assert.match(h.context.listTaskPreview('a'),/preview-completed/);
  h.key('k',{ctrlKey:true});
  assert.match(h.elements['#listchoices'].innerHTML,/preview-heading/);
  assert.match(h.elements['#listchoices'].innerHTML,/Parent/);
});

test('previews keep the archive grey and respect Show completed for archived subtasks',()=>{
  const h=harness();
  h.context.data.tasks.a=[{id:'p',title:'Active'}, {id:'a',title:'Archive'}, {id:'q',title:'Archived project'},
    {id:'c',title:'Archived completed child',parent:'q',status:'completed',hidden:true},
    {id:'d',title:'Other completed child',parent:'q',status:'completed'},
    {id:'open',title:'Unfinished archived child',parent:'q',status:'needsAction'}];
  const html=h.context.listTaskPreview('a');
  assert.equal((html.match(/archive-group/g)||[]).length,1);
  assert.match(html,/preview-archive-subtask/);assert.match(html,/Unfinished archived child/);
  assert.equal(html.includes('Archived completed child'),false);assert.equal(html.includes('Other completed child'),false);
  assert.ok(html.indexOf('Active')<html.indexOf('archive-group'));
  h.context.showCompleted=true;
  const expanded=h.context.listTaskPreview('a');
  assert.match(expanded,/Archived completed child/);assert.match(expanded,/Other completed child/);
  assert.equal((expanded.match(/archive-group/g)||[]).length,1);
  h.context.showCompleted=false;assert.equal(h.context.listTaskPreview('a'),html);
});

const tick=()=>new Promise(resolve=>setImmediate(resolve));
const plain=value=>JSON.parse(JSON.stringify(value)); // values made inside the vm context have their own prototypes
test('Delete on a list asks first; confirming deletes it, its tasks and undo steps, syncs, and focuses the neighbor',async()=>{
  const h=harness();h.context.data.tasks.b=[{id:'t1',title:'One'},{id:'t2',title:'Two',parent:'t1'}];
  h.key('k',{ctrlKey:true});assert.equal(h.key('Delete'),true);await tick();
  assert.equal(h.elements['#modal'].open,true);
  assert.match(h.context.modalHtml,/Delete “Second”\?/);assert.match(h.context.modalHtml,/All 2 of its tasks/);
  assert.equal(h.context.document.activeElement,h.elements['#canceldeletelist'],'Cancel is the default');
  // Keys pressed in the confirmation must not reach the list switcher behind it.
  assert.equal(h.key('Enter'),false);assert.equal(h.key('Delete'),false);
  assert.equal(h.context.list,'b');assert.equal(h.dialog.open,true);
  h.elements['#confirmdeletelist'].onclick();await tick();
  assert.equal(h.elements['#modal'].open,false);
  assert.deepEqual(plain(h.context.data.lists.map(item=>item.id)),['a']);assert.equal('b' in h.context.data.tasks,false);
  assert.equal(h.context.list,'a');assert.equal(h.context.selected,null);
  assert.deepEqual(plain(h.context.synced),[{kind:'deleteList',listId:'b'}]);
  assert.deepEqual(h.context.forgot,['b']);assert.deepEqual(plain(h.context.undone),[{kind:'deleteList'}]);
  assert.equal(h.context.notes.at(-1),'List deleted');
  assert.equal(h.dialog.open,true,'the switcher stays open');assert.equal(h.context.document.activeElement,h.choices[0]);
});
test('Cancel keeps the list; Cmd+Backspace also asks, plain Backspace does not',async()=>{
  const h=harness();h.key('k',{ctrlKey:true});
  assert.equal(h.key('Backspace'),false);await tick();assert.equal(h.elements['#modal'].open,false);
  assert.equal(h.key('Backspace',{metaKey:true}),true);await tick();assert.equal(h.elements['#modal'].open,true);
  assert.match(h.context.modalHtml,/The list is empty\./);
  h.elements['#canceldeletelist'].onclick();
  assert.equal(h.elements['#modal'].open,false);assert.equal(h.context.data.lists.length,2);assert.deepEqual(h.context.synced,[]);
});
test('the bin button asks about its own list without switching to it',async()=>{
  const h=harness();h.key('k',{ctrlKey:true});
  h.context.data.lists.push({id:'c',title:'Third'});h.context.data.tasks.c=[{id:'x',title:'X'}];
  h.dialog.onclick({target:{closest:selector=>selector==='[data-delete-list]'?{dataset:{deleteList:'c'}}:{dataset:{list:'c'}}}});await tick();
  assert.equal(h.context.list,'b');assert.equal(h.dialog.open,true);
  assert.match(h.context.modalHtml,/Delete “Third”\?/);assert.match(h.context.modalHtml,/Its 1 task will be deleted too\./);
});
test("Google's default list can't be deleted: a dialog explains, nothing is synced, and the check is cached",async()=>{
  const h=harness();h.key('k',{ctrlKey:true});h.key('ArrowLeft');
  h.key('Delete');await tick();
  assert.equal(h.elements['#modal'].open,true);assert.match(h.context.modalHtml,/“First” can’t be deleted/);
  assert.equal(h.context.document.activeElement,h.elements['#okdeletelist']);
  h.elements['#okdeletelist'].onclick();assert.equal(h.elements['#modal'].open,false);
  h.key('Delete');await tick();
  assert.deepEqual(h.context.synced,[]);assert.equal(h.context.data.lists.length,2);
  assert.deepEqual(h.context.apiCalls,['/users/@me/lists/@default']);
});
