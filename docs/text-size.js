const TEXT_SIZE_KEY = 'taskflow-text-size';
const TEXT_SIZE_MIN = 12, TEXT_SIZE_MAX = 26;
// Phones start a little larger. Only a size you choose is saved, so the default can follow the screen.
const TEXT_SIZE_DEFAULT = typeof matchMedia === 'function' && matchMedia('(max-width: 650px)').matches ? 15 : 13;

function setTextSize(value, save = true) {
  const size = Number.isFinite(Number(value))
    ? Math.max(TEXT_SIZE_MIN, Math.min(TEXT_SIZE_MAX, Math.round(Number(value))))
    : TEXT_SIZE_DEFAULT;
  document.documentElement.style.setProperty('--task-font-size', size + 'px');
  if(typeof resizeTaskTitles==='function')resizeTaskTitles();
  document.querySelector('#textsize').value = size + ' px';
  document.querySelector('#fontminus').disabled = size === TEXT_SIZE_MIN;
  document.querySelector('#fontplus').disabled = size === TEXT_SIZE_MAX;
  if (save) try { localStorage.setItem(TEXT_SIZE_KEY, String(size)); } catch { /* Keep the control usable without storage. */ }
  return size;
}

let storedTextSize;
try { storedTextSize = localStorage.getItem(TEXT_SIZE_KEY); } catch {}
let textSize = setTextSize(storedTextSize === null || storedTextSize === undefined ? TEXT_SIZE_DEFAULT : storedTextSize, false);
document.querySelector('#fontminus').onclick = () => { textSize = setTextSize(textSize - 1); };
document.querySelector('#fontplus').onclick = () => { textSize = setTextSize(textSize + 1); };
