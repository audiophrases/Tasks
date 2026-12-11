const $=s=>document.querySelector(s), uid=()=>crypto.randomUUID();
let data={lists:[],tasks:{}},list=null,selected=null,showCompleted=false,token=null,expires=0,busy=false,refreshTimer,cacheVisible=false,expandedTask=null,detailsTask=null;
const tasks=()=>data.tasks[list]||[], base=()=>`/lists/${encodeURIComponent(list)}/tasks`, esc=s=>String(s||'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function notify(s){$('#toast').textContent=s;$('#toast').style.display='block';clearTimeout(notify.timer);notify.timer=setTimeout(()=>$('#toast').style.display='none',4500)}
function ordered(){const t=tasks(),out=[];for(const p of t.filter(x=>!x.parent)){out.push(p);out.push(...t.filter(x=>x.parent===p.id))}out.push(...t.filter(x=>x.parent&&!t.some(p=>p.id===x.parent)));return out}
// Phones show a task's actions only when it's open (⋯) or being edited. Tab isn't on phone keyboards, so they get indent buttons.
function levelButton(t){return t.parent?'<button class="touch-only" data-action="outdent" title="Make it a task, not a subtask (Shift + Tab)" aria-label="Make it a task, not a subtask">⇤</button>':'<button class="touch-only" data-action="indent" title="Make it a subtask of the task above (Tab)" aria-label="Make it a subtask of the task above">⇥</button>';}
// Google Tasks calls notes "Details". They show under the title only when there are some, or while being added.
const DETAILS_ICON='<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M4 6h16M4 11h16M4 16h10"/></svg>';
function detailsField(t){
  // The leading newline keeps a details text that starts with a blank line; HTML drops the first one.
  return t.notes||detailsTask===t.id?`<textarea class="details" aria-label="Task details" placeholder="Details" ${!token&&cacheVisible?'readonly':''} rows="1" wrap="soft" autocapitalize="sentences">\n${esc(t.notes)}</textarea>`:'';
}
function renderTaskRow(t,archiveChild=false){const deleteLabel=isDeletedList()?'Permanently delete task':'Move task to Deleted',open=expandedTask===t.id;return `<div class="row ${t.parent||archiveChild?'child':''} ${archiveChild?(t.parent?'archive-subtask':'archive-project'):''} ${selected===t.id?'selected':''} ${open?'expanded':''} ${t.status==='completed'?'completed':''}" data-id="${esc(t.id)}"><button type="button" class="grip" tabindex="-1" aria-hidden="true" title="Drag to move · drag right to make it a subtask, left to make it a task">⠿</button><button class="check ${t.status==='completed'?'done':''}" data-action="check" title="Complete / reopen (Alt + Enter)" aria-label="${t.status==='completed'?'Reopen':'Complete'} task">${t.status==='completed'?'✓':''}</button><div class="task-text"><textarea class="title" aria-label="Task title" ${!token&&cacheVisible?'readonly':''} rows="1" wrap="soft" autocapitalize="sentences" enterkeyhint="next">${esc(t.title)}</textarea>${detailsField(t)}</div><button class="more" data-action="more" aria-expanded="${open}" title="Task actions" aria-label="Task actions">⋯</button><div class="actions"><button data-action="copy" title="Copy task text (Ctrl/Cmd + C without a selection)" aria-label="Copy task text">⧉</button><button data-action="sub" title="Add subtask (Ctrl/Cmd + Enter)" aria-label="Add subtask">↳</button><button data-action="details" title="${t.notes?'Edit':'Add'} details (Shift + Enter)" aria-label="${t.notes?'Edit':'Add'} details">${DETAILS_ICON}</button>${levelButton(t)}<button data-action="up" title="Move up (Alt + Up)" aria-label="Move up">↑</button><button data-action="down" title="Move down (Alt + Down)" aria-label="Move down">↓</button><button data-action="delete" title="${deleteLabel} (Ctrl/Cmd + Delete)" aria-label="${deleteLabel}">×</button></div></div>`;}
function renderTaskGroups(items){
  return taskDisplayGroups(items,showCompleted).map((group,index)=>`<div class="task-group group-${index%7} ${group.archived?'archive-group':''}">${group.tasks.map(task=>renderTaskRow(task,group.archived&&task.id!==group.marker)).join('')}</div>`).join('');
}
function render(){if(detailsTask&&document.activeElement?.closest?.('.row')?.dataset.id!==detailsTask)detailsTask=null;if(!token&&!syncPending()&&!cacheVisible){data={lists:[],tasks:{}};list=null;selected=null;}$('#quick').disabled=!token||!list;$('#newlist').disabled=!token;$('#connection').textContent=token?'Google Tasks connected':'Not signed in';$('#connect').innerHTML=token?'Google connection <span>✓</span>':'Connect Google Tasks <span>↗</span>';updateSyncStatus();$('#lists').innerHTML=data.lists.map(l=>`<button data-list="${esc(l.id)}" class="${l.id===list?'active':''}"><span>☷</span>${esc(l.title)}<span>${(data.tasks[l.id]||[]).filter(t=>t.status!=='completed').length}</span></button>`).join('');$('#listtitle').textContent=data.lists.find(l=>l.id===list)?.title||'Tasks';$('#count').textContent=tasks().filter(t=>t.status!=='completed').length;const visible=visibleTasks();$('#empty').hidden=!token||visible.length>0;$('#tasks').innerHTML=renderTaskGroups(tasks());$('#togglecompleted').textContent=showCompleted?'Hide completed':'Show completed';resizeTaskTitles();}
function focus(id){selected=id;if(detailsTask!==id)detailsTask=null;render();const input=[...document.querySelectorAll('.row')].find(r=>r.dataset.id===id)?.querySelector('.title');input?.focus()}
// On touch screens, focusing a task would open the keyboard, so only a tap does that.
function prefersTouch(){return typeof matchMedia==='function'&&matchMedia('(hover: none) and (pointer: coarse)').matches;}
function focusTaskList(){
  if(prefersTouch())return;
  if(!token||!list||$('#modal').open||$('#listpicker').open||document.activeElement?.matches('input,textarea,[contenteditable="true"]'))return;
  const first=visibleTasks()[0];
  if(first)focus(first.id);
  else $('#quick').focus();
}
async function api(path,method='GET',body){await ensureGoogleSession();const r=await fetch('https://tasks.googleapis.com/tasks/v1'+path,{method,signal:AbortSignal.timeout(20000),headers:{Authorization:'Bearer '+token,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});if(r.status===204)return null;const j=await r.json();if(!r.ok)throw Object.assign(Error(j.error?.message||'Google Tasks request failed'),{status:r.status});return j}
async function all(path){let items=[],page;do{const j=await api(path+(path.includes('?')?'&':'?')+'maxResults=100'+(page?'&pageToken='+encodeURIComponent(page):''));items.push(...(j.items||[]));page=j.nextPageToken}while(page);return items}
let backgroundRead=null;
async function reload(){
  if(backgroundRead)return backgroundRead;
  if(syncPending()){taskCacheRefreshing=false;updateSyncStatus();return;}
  const revision=syncRevision;
  const workspace=data;
  const read=(async()=>{
    const lists=await all('/users/@me/lists');
    const entries=await Promise.all(lists.map(async item=>[item.id,(await all(`/lists/${encodeURIComponent(item.id)}/tasks?showCompleted=true&showHidden=true`)).sort((a,b)=>(a.position||'').localeCompare(b.position||''))]));
    if(syncRevision!==revision||syncPending()||data!==workspace||!token||(typeof taskDragActive==='function'&&taskDragActive()))return;
    // A clean focused title must not block updates to the cached workspace.
    const active=document.activeElement,field=textField(active),editing=Boolean(field);
    const activeId=editing?active.closest?.('.row')?.dataset.id:null;
    const activeTask=editing?tasks().find(item=>item.id===activeId):null;
    if(editing&&(!activeTask||active.value!==(activeTask[field]||'')))return;
    const focusId=activeTask?remoteId(activeTask.id):null,start=active?.selectionStart,end=active?.selectionEnd;
    const next={lists,tasks:Object.fromEntries(entries)};
    data=restoreSyncDraft(next)||next;
    if(!data.lists.some(item=>item.id===list))list=data.lists[0]?.id;
    cacheVisible=false;
    render();
    saveTaskCache();
    if(focusId){
      const input=[...document.querySelectorAll('.row')].find(row=>row.dataset.id===focusId)?.querySelector(field==='notes'?'.details':'.title');
      if(input){input.focus();input.setSelectionRange(start,end);}
      else focusTaskList();
    }
  })();
  backgroundRead=read;
  try{await read;}finally{if(backgroundRead===read)backgroundRead=null;taskCacheRefreshing=false;updateSyncStatus();}
}
async function backgroundRefresh(){
  try{await reload();}catch(error){updateSyncStatus();if(!token&&!syncPending()&&!savedGoogleSession()){render();void connection();}else notify('Could not refresh Google Tasks. Your edits are unchanged.');}
}
async function run(fn){
  if(busy)return;
  if(!token){void connection();return;}
  busy=true;
  try{
    await fn();
    const active=document.activeElement,field=textField(active),editing=Boolean(field),id=active?.closest('.row')?.dataset.id,start=active?.selectionStart,end=active?.selectionEnd,draft=editing?active.value:null;
    render();
    if(editing&&id){const input=[...document.querySelectorAll('.row')].find(row=>row.dataset.id===id)?.querySelector(field==='notes'?'.details':'.title');if(input){input.value=draft;resizeTaskTitle(input);input.focus();input.setSelectionRange(start,end);}}
  }catch(error){notify(error.message);}
  finally{busy=false;}
}
// Subtasks still open under a task; Google completes these when the task is completed.
function openSubtasks(task){return tasks().filter(item=>item.parent===task.id&&!item.deleted&&item.status!=='completed');}
async function patch(task,changes,options){
  const closing=changes.status==='completed'&&task.status!=='completed'?openSubtasks(task):[];
  recordPatchUndo(task,changes,closing);Object.assign(task,changes);
  if(changes.status==='completed'){
    const now=Date.now();task.completed=new Date(now).toISOString();
    // Google completes them on its side, so show it now rather than after the next refresh.
    // A moment earlier, so reopening the latest completion picks the task itself first.
    for(const child of closing){child.status='completed';child.completed=new Date(now-1).toISOString();}
  }else if(changes.status){delete task.completed;if(changes.status==='needsAction')task.hidden=false;}enqueueSync({kind:'patch',listId:list,id:task.id,changes:{...changes}},options);}
// Which task field a text box edits: 'title', 'notes' (details) or null.
function textField(element){
  if(!element?.matches)return null;
  return element.matches('.title')?'title':element.matches('.details')?'notes':null;
}
function saveTaskTitle(event){
  const field=textField(event.target);
  if(event.isComposing||!token||!field)return;
  const task=tasks().find(item=>item.id===event.target.closest('.row')?.dataset.id);
  if(task&&(task[field]||'')!==event.target.value)void patch(task,{[field]:event.target.value},{delay:700});
}
function taskRow(id){return [...document.querySelectorAll('.row')].find(row=>row.dataset.id===id);}
function placeCaret(field,position){field.focus();field.setSelectionRange(position,position);}
// Open the task's details under its title, adding an empty box if it has none yet.
function openDetails(task,row=taskRow(task?.id)){
  if(!task||!row||(!token&&cacheVisible))return;
  let field=row.querySelector('.details');
  if(!field){
    detailsTask=task.id;
    row.querySelector('.title').insertAdjacentHTML('afterend',detailsField(task));
    field=row.querySelector('.details');
    resizeTaskTitle(field);
  }
  placeCaret(field,field.value.length);
}
// Empty details disappear once you leave the task, so it looks plain again.
function dropEmptyDetails(field){
  if(!field?.isConnected||field.value.trim())return;
  const task=tasks().find(item=>item.id===field.closest('.row')?.dataset.id);
  if(task?.notes&&token)void patch(task,{notes:''});
  if(detailsTask===task?.id)detailsTask=null;
  if(!task?.notes)field.remove();
}
function closeEmptyDetails(event){
  const row=event.target.closest?.('.row');
  if(row&&!row.contains(event.relatedTarget))dropEmptyDetails(row.querySelector('.details'));
}
function focusNextTask(task){
  const visible=visibleTasks(),next=visible[visible.indexOf(task)+1];
  if(next)focus(next.id);
}
function createList(title,{select=true}={}){
  const item={id:'pending:'+uid(),title};
  data.lists.push(item);data.tasks[item.id]=[];if(select)list=item.id;
  enqueueSync({kind:'createList',id:item.id,title});
  return item;
}
function isDeletedList(id=list){
  return data.lists.find(item=>item.id===id)?.title.trim().toLowerCase()==='deleted';
}
function deleteTask(task){
  const listId=list;
  if(isDeletedList(listId)){
    data.tasks[listId]=tasks().filter(item=>item.id!==task.id&&item.parent!==task.id);
    selected=null;
    recordUndo({kind:'permanentDelete'});
    enqueueSync({kind:'permanentDelete',listId,id:task.id});
    notify('Permanently deleted');return;
  }
  const destination=data.lists.find(item=>item.title.trim().toLowerCase()==='deleted')||createList('Deleted',{select:false});
  recordUndo({kind:'delete',listId,id:task.id,deletedListId:destination.id,parent:task.parent,previous:taskAnchor(task)});
  const family=tasks().filter(item=>item.id===task.id||item.parent===task.id);
  data.tasks[listId]=tasks().filter(item=>item.id!==task.id&&item.parent!==task.id);
  delete task.parent;
  (data.tasks[destination.id]??=[]).unshift(...family);
  selected=null;
  enqueueSync({kind:'moveToList',listId,id:task.id,destinationListId:destination.id});
  notify('Moved to Deleted');
}
function modal(html){$('#modalbody').innerHTML=html;$('#modal').showModal()}
function shortcuts(){modal('<span class="eyebrow">KEEP YOUR HANDS IN FLOW</span><h2>A shortcut to simple.</h2>'+[['Switch list','Ctrl / ⌘ + K'],['Delete list (in the list switcher)','Delete'],['New task','N'],['Add next task','Enter'],['Empty subtask → task','Enter'],['Add subtask','Ctrl / ⌘ + Enter'],['Add / edit details','Shift + Enter'],['Back to the title (in details)','Esc'],['Indent / outdent','Tab / Shift + Tab'],['Reorder task','Alt + ↑ / ↓'],['Navigate tasks','↑ / ↓'],['Complete / reopen task','Alt + Enter'],['Also complete / reopen','Ctrl / ⌘ + Shift + Enter'],['Reopen last completed in this group','Alt + Shift + Enter'],['Select a task range','Shift + click'],['Add / remove a selected task','Ctrl / ⌘ + click'],['Copy selected tasks / task text','Ctrl / ⌘ + C'],['Delete task / move to Deleted','Ctrl / ⌘ + Delete'],['Undo last action','Ctrl / ⌘ + Z'],['Show shortcuts','?'],['Leave task / close dialog','Esc']].map(([a,b])=>`<div class="shortcut"><span>${a}</span><kbd>${b}</kbd></div>`).join('')+'<p>Task shortcuts work while editing a task. Alt + Shift + Enter reopens the most recently completed item in the task group you are editing, even with completed tasks hidden. Press again to reopen the next one. Outside a task, it uses the whole list. Tab and Shift + Tab change the task’s level from anywhere in its title. In details, Enter starts a new line; ↑ at the start or Esc returns to the title, and ↓ at the end moves to the next task. Details left empty disappear. In Deleted, the delete action permanently removes the task and its subtasks without confirmation. On Mac, ⌘ + Backspace performs the same action. Undo reverses typing in the field you are editing first, then earlier task changes; permanent deletes can’t be undone. Press Esc to leave the title.</p>')}
$('#connect').onclick=connection;$('#shortcuts').onclick=shortcuts;$('#help').onclick=shortcuts;$('#tipclose').onclick=()=>$('.tip').remove();$('#togglecompleted').onclick=()=>{showCompleted=!showCompleted;render()};$('#refresh').onclick=()=>syncFailure?retrySync():refreshGoogleConnection();$('#retrysync').onclick=retrySync;
$('#quick').onkeydown=e=>{if(e.key==='Enter'&&!e.altKey&&!e.isComposing&&list){e.preventDefault();const title=e.target.value;run(async()=>{await add(title,null,tasks().filter(t=>!t.parent&&!t.hidden&&!t.deleted).at(-1)?.id,{allowEmpty:true});$('#quick').value=''})}};
$('#lists').onclick=e=>{const b=e.target.closest('[data-list]');if(b&&!busy){list=b.dataset.list;selected=null;render();saveTaskCache()}};
$('#newlist').onclick=()=>{if(!token){void connection();return;}modal('<h2>A fresh list</h2><label for="listname">List name</label><input id="listname" placeholder="What’s on your mind?"><button id="createlist" class="primary">Create list</button>');$('#listname').focus();const create=()=>{const title=$('#listname').value.trim();if(!title)return;$('#modal').close();run(async()=>{createList(title)})};$('#createlist').onclick=create;$('#listname').onkeydown=e=>{if(e.key==='Enter')create()}};
$('#tasks').addEventListener('focusin',e=>{const r=e.target.closest('.row');if(r){selected=r.dataset.id;if(expandedTask!==r.dataset.id)expandedTask=null;document.querySelectorAll('.row').forEach(x=>{x.classList.toggle('selected',x===r);if(x!==r)x.classList.remove('expanded')})}});
$('#tasks').addEventListener('input',saveTaskTitle);
$('#tasks').addEventListener('compositionend',saveTaskTitle);
$('#tasks').addEventListener('focusout',closeEmptyDetails);
$('#tasks').addEventListener('change',e=>{const field=textField(e.target);if(!field)return;const t=tasks().find(t=>t.id===e.target.closest('.row').dataset.id);if(!t)return;flushTextSync(list,t.id);if(field==='notes')return;const title=e.target.value.trim();if(title&&title!==t.title)run(()=>patch(t,{title}));else e.target.value=t.title});
$('#tasks').onclick=e=>{const b=e.target.closest('[data-action]'),r=e.target.closest('.row');if(!b||!r)return;const t=tasks().find(t=>t.id===r.dataset.id);if(b.dataset.action==='copy'){void copyTaskText(r,t);return}if(b.dataset.action==='details'){openDetails(t,r);return}if(b.dataset.action==='more'){expandedTask=expandedTask===t?.id?null:t?.id??null;render();return}run(async()=>{switch(b.dataset.action){case 'indent':await indent(t);break;case 'outdent':await indent(t,true);break;case 'check':await patch(t,{status:t.status==='completed'?'needsAction':'completed'});break;case 'sub':await add('',t.parent||t.id,tasks().filter(x=>x.parent===(t.parent||t.id)&&!x.hidden&&!x.deleted).at(-1)?.id,{allowEmpty:true});break;case 'up':await reorder(t,-1);break;case 'down':await reorder(t,1);break;case 'delete':deleteTask(t);break}})};
function detailsKey(e,r,t){
  const field=e.target,plain=!e.ctrlKey&&!e.metaKey&&!e.altKey&&!e.shiftKey,start=field.selectionStart,end=field.selectionEnd;
  if(e.key==='Escape'||(plain&&e.key==='ArrowUp'&&start===0&&end===0)){
    e.preventDefault();const title=r.querySelector('.title');placeCaret(title,title.value.length);return true;
  }
  if(plain&&e.key==='ArrowDown'&&start===field.value.length&&end===start){e.preventDefault();dropEmptyDetails(field);focusNextTask(t);return true;}
  // Alt + arrows still reorder and Ctrl/Cmd + Enter still adds a subtask; everything else is normal typing.
  return !(e.altKey&&['ArrowUp','ArrowDown'].includes(e.key))&&!(e.key==='Enter'&&(e.ctrlKey||e.metaKey)&&!e.shiftKey&&!e.altKey);
}
$('#tasks').onkeydown=e=>{if(handleTaskShortcut(e))return;const r=e.target.closest('.row');if(!r||busy)return;const t=tasks().find(t=>t.id===r.dataset.id),mod=e.ctrlKey||e.metaKey;if(e.target.matches('.details')&&detailsKey(e,r,t))return;if(e.key==='Enter'&&e.shiftKey&&!mod&&!e.altKey&&e.target.matches('.title')){e.preventDefault();openDetails(t,r);return}const isInput=e.target.matches('.title,.details'),inTitle=e.target.matches('.title');if(e.key==='Tab'&&inTitle&&!mod&&!e.altKey){e.preventDefault();run(async()=>{const title=e.target.value.trim();if(title&&title!==t.title)await patch(t,{title});await indent(t,e.shiftKey)})}else if(e.altKey&&['ArrowUp','ArrowDown'].includes(e.key)){e.preventDefault();run(async()=>{const title=inTitle?e.target.value.trim():'';if(title&&title!==t.title)await patch(t,{title});await reorder(t,e.key==='ArrowUp'?-1:1)})}else if(e.key==='Enter'&&isInput){e.preventDefault();run(async()=>{const title=inTitle?e.target.value.trim():'';if(title&&title!==t.title)await patch(t,{title});if(mod&&e.shiftKey)await patch(t,{status:t.status==='completed'?'needsAction':'completed'});else if(mod)await add('',t.parent||t.id,tasks().filter(x=>x.parent===(t.parent||t.id)&&!x.hidden&&!x.deleted).at(-1)?.id,{allowEmpty:true});else if(inTitle&&t.parent&&!title&&!t.notes)await indent(t,true);else await add('',t.parent,t.id,{allowEmpty:true})})}else if(['ArrowUp','ArrowDown'].includes(e.key)&&!mod){e.preventDefault();const a=visibleTasks(),i=a.indexOf(t)+(e.key==='ArrowUp'?-1:1);if(a[i])focus(a[i].id)}else if(e.key==='Escape'){e.target.blur();$('#quick').focus()}};
// Tapping a task's buttons while typing keeps the cursor, and the phone keyboard, in the text.
$('#tasks').addEventListener('mousedown',e=>{const active=document.activeElement;if(e.target.closest('.actions button,.more')&&active?.matches?.('.title,.details')&&e.target.closest('.row').contains(active))e.preventDefault();});
document.addEventListener('keydown',e=>{if(e.key!=='Enter'||!e.altKey||!e.shiftKey||e.ctrlKey||e.metaKey||e.isComposing||e.defaultPrevented||!token||!list||$('#modal').open||$('#listpicker').open||e.target.closest?.('.row'))return;e.preventDefault();if(!e.repeat)run(()=>reopenLastCompleted(null))});
document.addEventListener('keydown',e=>{if($('#modal').open||$('#listpicker').open||e.target.matches('input,textarea,[contenteditable="true"]')||e.ctrlKey||e.metaKey||e.altKey||e.isComposing||e.defaultPrevented)return;if(e.key==='?'){e.preventDefault();shortcuts()}else if(!e.shiftKey&&e.key.toLowerCase()==='n'){e.preventDefault();$('#quick').focus()}else if(!e.shiftKey&&e.key.toLowerCase()==='h'&&!e.repeat){e.preventDefault();showCompleted=!showCompleted;render()}});document.addEventListener('visibilitychange',()=>{if((token||savedGoogleSession())&&!busy&&document.visibilityState==='visible')void refreshGoogleConnection()});
window.addEventListener('online',()=>{if(token||savedGoogleSession())void refreshGoogleConnection()});render();
async function initialize(){const retrying=await restoreGoogleSession();if(!token){if(!cacheVisible&&!retrying)await connection();}else focusTaskList();}
void initialize();
