const sidebarToggle=document.querySelector('#sidebar-toggle');
const sidebarBackdrop=document.querySelector('#sidebar-backdrop');
// On phones the sidebar slides over the tasks, so it closes once you've picked something.
const phoneLayout=matchMedia('(max-width: 650px)');
function setSidebar(open){
  document.querySelector('#sidebar').hidden=!open;
  sidebarBackdrop.hidden=!open;
  document.body.classList.toggle('sidebar-collapsed',!open);
  sidebarToggle.setAttribute('aria-expanded',String(open));
  sidebarToggle.setAttribute('aria-label',open?'Hide sidebar':'Show sidebar');
  sidebarToggle.title=open?'Hide sidebar':'Show sidebar';
}
sidebarToggle.onclick=()=>setSidebar(document.querySelector('#sidebar').hidden);
sidebarBackdrop.onclick=()=>setSidebar(false);
document.querySelector('#sidebar').addEventListener('click',event=>{
  if(phoneLayout.matches&&event.target.closest('[data-list],#newlist,#connect,#shortcuts,#installapp'))setSidebar(false);
});
document.addEventListener('keydown',event=>{
  if(event.key==='Escape'&&phoneLayout.matches&&!sidebarBackdrop.hidden&&!document.querySelector('dialog[open]'))setSidebar(false);
});
