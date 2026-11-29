// Drag a task by its handle (⠿) with a finger, pen or mouse. Up and down reorders.
// While dragging, moving right makes it a subtask of the task above; moving left makes it a task again.
// A line shows where it will land and at which level. Its subtasks move with it.
const DRAG_THRESHOLD = 6, LEVEL_SHIFT = 28, SCROLL_EDGE = 70, SCROLL_SPEED = 16;
let dragState = null;

function taskDragActive() {
  return Boolean(dragState?.started);
}

function dragTask(id) {
  return tasks().find(task => task.id === id);
}

// The rows the dragged task could land between, top to bottom, without its own family.
function dragTargets() {
  return [...document.querySelectorAll('#tasks .row')]
    .filter(row => !dragState.family.has(row.dataset.id))
    .map(row => ({row, task: dragTask(row.dataset.id), rect: row.getBoundingClientRect()}))
    .filter(target => target.task);
}

// Where the task would go, as move() arguments, for an insertion point between above and below.
function dropPlace(above, below, level) {
  const task = dragState.task;
  const visible = new Set(visibleTasks().map(item => item.id));
  // Google Tasks allows one level: a task with subtasks can't become a subtask.
  const parent = above && (above.parent || above.id);
  const canNest = Boolean(parent && visible.has(parent) && !tasks().some(item => item.parent === task.id && !item.deleted));
  // A task can't sit between a parent and its subtasks.
  const canTop = !(below?.parent && visible.has(below.parent));
  if (level === 1 && !canNest) level = canTop ? 0 : -1;
  if (level === 0 && !canTop) level = canNest ? 1 : -1;
  if (level < 0) return null;
  if (level === 1) return {level, parent, previous: above.parent ? above.id : undefined};
  return {level, parent: undefined, previous: above ? (above.parent || above.id) : undefined};
}

function updateDrag() {
  const state = dragState, dx = state.x - state.startX;
  const listRect = document.querySelector('#tasks').getBoundingClientRect();
  // The copy shifts with the finger to hint at the level, narrowing so it stays on screen.
  const shift = Math.max(-24, Math.min(40, dx));
  state.ghost.style.left = `${Math.max(4, state.rect.left + shift)}px`;
  state.ghost.style.width = `${state.rect.width - Math.max(0, shift)}px`;
  state.ghost.style.transform = `translateY(${state.y - state.startY}px)`;
  const targets = dragTargets();
  const index = targets.findIndex(target => state.y < target.rect.top + target.rect.height / 2);
  const above = targets[index < 0 ? targets.length - 1 : index - 1], below = index < 0 ? undefined : targets[index];
  const base = state.task.parent ? 1 : 0;
  const level = dx > LEVEL_SHIFT ? 1 : dx < -LEVEL_SHIFT ? 0 : base;
  state.place = dropPlace(above?.task, below?.task, level);
  const line = state.indicator;
  line.hidden = !state.place;
  if (!state.place) return;
  const y = above && below ? (above.rect.bottom + below.rect.top) / 2 : below ? below.rect.top - 5 : above.rect.bottom + 5;
  const left = listRect.left + (state.place.level ? 46 : 16);
  line.style.top = `${y - 1.5}px`;
  line.style.left = `${left}px`;
  line.style.width = `${Math.max(40, listRect.right - 16 - left)}px`;
}

// Near the top or bottom edge, scroll the page so the task can travel further.
function autoScroll() {
  if (!dragState?.started) return;
  const heading = document.querySelector('.board-heading').getBoundingClientRect();
  const top = Math.max(0, getComputedStyle(document.querySelector('.board-heading')).position === 'sticky' ? heading.bottom : 0);
  const step = dragState.y < top + SCROLL_EDGE ? -Math.ceil(SCROLL_SPEED * (1 - (dragState.y - top) / SCROLL_EDGE))
    : dragState.y > innerHeight - SCROLL_EDGE ? Math.ceil(SCROLL_SPEED * (1 - (innerHeight - dragState.y) / SCROLL_EDGE)) : 0;
  if (step) {
    // The dragged copy is fixed on screen under the finger; only the rows move.
    const before = scrollY;
    scrollBy(0, step);
    if (scrollY !== before) updateDrag();
  }
  dragState.frame = requestAnimationFrame(autoScroll);
}

function startDrag() {
  const state = dragState, rect = state.row.getBoundingClientRect();
  state.started = true;
  state.rect = rect;
  state.family = new Set([state.task.id, ...tasks().filter(item => item.parent === state.task.id).map(item => item.id)]);
  for (const row of document.querySelectorAll('#tasks .row')) if (state.family.has(row.dataset.id)) row.classList.add('drag-source');
  const ghost = state.ghost = state.row.cloneNode(true);
  const style = getComputedStyle(state.row);
  ghost.classList.add('drag-ghost');
  ghost.classList.remove('selected', 'expanded', 'multi-selected', 'drag-source');
  ghost.setAttribute('inert', '');
  ghost.style.cssText = `left:${rect.left}px;top:${rect.top}px;width:${rect.width}px;--group-color:${style.getPropertyValue('--group-color')};--group-bg:${style.getPropertyValue('--group-bg')}`;
  const children = state.family.size - 1;
  if (children) ghost.insertAdjacentHTML('beforeend', `<span class="drag-count">+${children} subtask${children === 1 ? '' : 's'}</span>`);
  document.body.append(ghost);
  state.indicator = document.createElement('div');
  state.indicator.className = 'drop-indicator';
  document.body.append(state.indicator);
  document.body.classList.add('task-dragging');
  navigator.vibrate?.(8);
  state.frame = requestAnimationFrame(autoScroll);
}

function endDrag(drop) {
  const state = dragState;
  dragState = null;
  if (!state?.started) return;
  cancelAnimationFrame(state.frame);
  state.ghost.remove();
  state.indicator.remove();
  document.body.classList.remove('task-dragging');
  for (const row of document.querySelectorAll('#tasks .row.drag-source')) row.classList.remove('drag-source');
  const place = drop && state.place, task = state.task;
  if (!place) return;
  // Dropping a task where it already is changes nothing.
  try {
    if ((task.parent || '') === (place.parent || '') && taskAnchor(task) === previousAnchor(place.parent, place.previous, task.id)) return;
  } catch { /* move() reports a changed order. */ }
  void run(() => move(task, place.parent, place.previous));
}

$('#tasks').addEventListener('pointerdown', event => {
  const grip = event.target.closest('.grip');
  if (!grip || dragState || busy || event.button !== 0 || !token) return;
  const row = grip.closest('.row'), task = dragTask(row.dataset.id);
  if (!task || task.hidden) return;
  // No text selection or scrolling starts from the handle.
  event.preventDefault();
  dragState = {pointerId: event.pointerId, row, task, startX: event.clientX, startY: event.clientY, x: event.clientX, y: event.clientY, started: false};
});
document.addEventListener('pointermove', event => {
  if (!dragState || event.pointerId !== dragState.pointerId) return;
  dragState.x = event.clientX;
  dragState.y = event.clientY;
  if (!dragState.started) {
    if (Math.hypot(dragState.x - dragState.startX, dragState.y - dragState.startY) < DRAG_THRESHOLD) return;
    startDrag();
  }
  event.preventDefault();
  updateDrag();
}, {passive: false});
document.addEventListener('pointerup', event => {
  if (dragState && event.pointerId === dragState.pointerId) endDrag(true);
});
document.addEventListener('pointercancel', event => {
  if (dragState && event.pointerId === dragState.pointerId) endDrag(false);
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && dragState?.started) {
    event.preventDefault();
    event.stopPropagation();
    endDrag(false);
  }
}, true);
