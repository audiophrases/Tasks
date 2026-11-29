// Preview every list as a column; Left/Right cycle between lists.
const DELETE_LIST_ICON='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v6M14 11v6"/></svg>';
let defaultListId=null;
function listTaskPreview(id){
  return taskDisplayGroups(data.tasks[id]||[],showCompleted).map((group,index)=>`<div class="preview-group task-group group-${index%7} ${group.archived?'archive-group':''}">${group.tasks.map(task=>`<div class="preview-task ${task.parent||group.archived&&task.id!==group.marker?'preview-child':''} ${group.archived&&task.parent?'preview-archive-subtask':''} ${task.status==='completed'?'preview-completed':''}"><span class="preview-check" aria-hidden="true">${task.status==='completed'?'✓':''}</span><span>${esc(task.title)}</span></div>`).join('')}</div>`).join('');
}
function fillListChoices(){
  $('#listchoices').innerHTML=data.lists.map((item,index)=>`<div role="button" aria-label="${esc(item.title)}" aria-keyshortcuts="Delete" class="list-choice task-group group-${index%7}" data-list="${esc(item.id)}" aria-current="${item.id===list}" tabindex="${item.id===list?0:-1}"><div class="preview-heading"><span class="preview-title">${esc(item.title)}</span><button type="button" class="delete-list" data-delete-list="${esc(item.id)}" tabindex="-1" title="Delete list (Delete)" aria-label="Delete list ${esc(item.title)}">${DELETE_LIST_ICON}</button></div><div class="preview-tasks">${listTaskPreview(item.id)}</div></div>`).join('');
}
function focusListChoice(id){
  const choices=[...$('#listpicker').querySelectorAll('[data-list]')];
  const current=choices.find(choice=>choice.dataset.list===id)||choices[0];
  if(!current)return;
  choices.forEach(choice=>choice.tabIndex=choice===current?0:-1);
  current.focus();
  current.scrollIntoView({block:'nearest',inline:'center'});
}
function openListPicker(){
  if(busy||$('#modal').open||$('#listpicker').open)return;
  if(!token){void connection();return;}
  if(!data.lists.length)return;
  fillListChoices();
  $('#listpicker').showModal();
  focusListChoice(list);
}
function choosePickerList(id){
  if(busy||!token||!data.lists.some(item=>item.id===id))return;
  list=id;selected=null;
  $('#listpicker').close();
  render();
  saveTaskCache();
  if(typeof prefersTouch==='function'&&prefersTouch())return;
  const first=document.querySelector('.row .title');
  (first||$('#quick')).focus();
}
// Google deletes a list together with all its tasks, so ask first. Google won't delete the default list.
function askDeleteList(id){
  const item=data.lists.find(entry=>entry.id===id);
  if(!item||busy||$('#modal').open)return;
  // The confirmation returns focus here when it closes.
  focusListChoice(id);
  void run(async()=>{
    defaultListId??=(await api('/users/@me/lists/@default')).id;
    if(remoteId(id)===defaultListId){
      // A dialog rather than a toast: toasts sit behind the open list switcher.
      modal(`<span class="eyebrow">DELETE LIST</span><h2>“${esc(item.title)}” can’t be deleted</h2><p>It’s your default Google Tasks list, and Google doesn’t allow deleting it.</p><div class="confirm-actions"><button type="button" class="primary" id="okdeletelist">OK</button></div>`);
      $('#okdeletelist').onclick=()=>$('#modal').close();
      $('#okdeletelist').focus();
      return;
    }
    const count=(data.tasks[id]||[]).length;
    const contents=count===0?'The list is empty.':count===1?'Its 1 task will be deleted too.':`All ${count} of its tasks will be deleted too.`;
    modal(`<span class="eyebrow">DELETE LIST</span><h2>Delete “${esc(item.title)}”?</h2><p>${contents} The list is removed from Google Tasks as well, and this can’t be undone.</p><div class="confirm-actions"><button type="button" class="cancel" id="canceldeletelist">Cancel</button><button type="button" class="danger" id="confirmdeletelist">Delete list</button></div>`);
    $('#canceldeletelist').onclick=()=>$('#modal').close();
    $('#confirmdeletelist').onclick=()=>{$('#modal').close();void run(async()=>deleteList(id));};
    $('#canceldeletelist').focus();
  });
}
function deleteList(id){
  const index=data.lists.findIndex(item=>item.id===id);
  if(index<0)return;
  data.lists.splice(index,1);
  delete data.tasks[id];
  const neighbor=(data.lists[index]||data.lists[index-1])?.id;
  if(list===id){list=neighbor??null;selected=null;}
  forgetUndoForList(id);
  recordUndo({kind:'deleteList'});
  // Queued after any pending edits to this list, which Google receives first.
  enqueueSync({kind:'deleteList',listId:id});
  notify('List deleted');
  const dialog=$('#listpicker');
  if(!dialog.open)return;
  if(!data.lists.length){dialog.close();return;}
  fillListChoices();
  focusListChoice(neighbor);
}
$('#picklist').onclick=openListPicker;
$('#listswitch').onclick=openListPicker;
$('#listpicker').onclick=event=>{
  const remove=event.target.closest('[data-delete-list]');
  if(remove){askDeleteList(remove.dataset.deleteList);return;}
  const button=event.target.closest('[data-list]');
  if(button)choosePickerList(button.dataset.list);
  else if(event.target===$('#listpicker')){
    const rect=event.target.getBoundingClientRect();
    if(event.clientX<rect.left||event.clientX>rect.right||event.clientY<rect.top||event.clientY>rect.bottom)event.target.close();
  }
};
document.addEventListener('keydown',event=>{
  if(event.isComposing)return;
  // Ctrl/Cmd + K switches lists from anywhere, even while editing a task.
  if((event.ctrlKey||event.metaKey)&&!event.altKey&&!event.shiftKey&&event.key.toLowerCase()==='k'){
    event.preventDefault();
    if(!event.repeat)openListPicker();
    return;
  }
  const dialog=$('#listpicker');
  // While the delete confirmation is on top, its own buttons handle the keys.
  if(!dialog.open||$('#modal').open)return;
  const choices=[...dialog.querySelectorAll('[data-list]')];
  const index=choices.indexOf(document.activeElement);
  let next;
  if(event.key==='ArrowRight')next=(index+1)%choices.length;
  if(event.key==='ArrowLeft')next=(index-1+choices.length)%choices.length;
  if(event.key==='Home')next=0;
  if(event.key==='End')next=choices.length-1;
  if(next!==undefined&&choices.length){
    event.preventDefault();
    choices.forEach((choice,i)=>choice.tabIndex=i===next?0:-1);
    choices[next].focus();
    choices[next].scrollIntoView({block:'nearest',inline:'center'});
  }
  if((event.key==='ArrowDown'||event.key==='ArrowUp')&&index>=0){
    event.preventDefault();
    choices[index].querySelector('.preview-tasks').scrollBy({top:event.key==='ArrowDown'?120:-120,behavior:'smooth'});
  }
  if((event.key==='Enter'||event.key===' ')&&index>=0){event.preventDefault();choosePickerList(choices[index].dataset.list);}
  const remove=!event.altKey&&!event.shiftKey&&(event.key==='Delete'||(event.metaKey&&event.key==='Backspace'));
  if(remove&&index>=0){
    event.preventDefault();
    if(!event.repeat)askDeleteList(choices[index].dataset.list);
  }
});
