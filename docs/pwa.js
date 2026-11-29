// Installable app: register the service worker and offer an Install button where the browser allows it.
let installPrompt = null;
const installButton = document.querySelector('#installapp');
const standalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;

function showInstall(visible) {
  installButton.hidden = !visible || standalone();
}

if ('serviceWorker' in navigator && isSecureContext) {
  addEventListener('load', () => {
    navigator.serviceWorker.register('sw.js').catch(() => { /* The app works without offline support. */ });
  });
}

// Chrome on Android still shows its own install banner; this keeps an Install button in the menu too.
addEventListener('beforeinstallprompt', event => {
  installPrompt = event;
  showInstall(true);
});
addEventListener('appinstalled', () => {
  installPrompt = null;
  showInstall(false);
  if (typeof notify === 'function') notify('Taskflow is installed. Open it from your home screen.');
});
installButton.onclick = async () => {
  if (!installPrompt) return;
  const prompt = installPrompt;
  installPrompt = null;
  showInstall(false);
  // A prompt works once; if it's dismissed, the browser fires beforeinstallprompt again when it can still be installed.
  await prompt.prompt();
};
