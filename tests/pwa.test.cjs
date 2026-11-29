const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');

const html=fs.readFileSync('docs/index.html','utf8');
const pngSize=file=>{const b=fs.readFileSync(file);assert.equal(b.toString('ascii',1,4),'PNG',file);return [b.readUInt32BE(16),b.readUInt32BE(20)];};

test('the page links a manifest that Android can install',()=>{
  const href=html.match(/<link rel="manifest" href="([^"?]+)/)[1];
  const manifest=JSON.parse(fs.readFileSync('docs/'+href,'utf8'));
  assert.equal(manifest.display,'standalone');
  assert.equal(manifest.start_url,'./');assert.equal(manifest.scope,'./');
  assert.ok(manifest.name&&manifest.short_name);
  for(const size of ['192x192','512x512'])assert.ok(manifest.icons.some(icon=>icon.sizes===size&&icon.purpose==='any'),size);
  assert.ok(manifest.icons.some(icon=>icon.purpose==='maskable'));
  for(const icon of manifest.icons)assert.deepEqual(pngSize('docs/'+icon.src).join('x'),icon.sizes);
  assert.match(html,/<meta name="theme-color"/);
});

test('the service worker is registered and every page asset it caches exists',()=>{
  assert.match(fs.readFileSync('docs/pwa.js','utf8'),/serviceWorker\.register\('sw\.js'\)/);
  assert.match(html,/<script src="pwa\.js\?v=[^"]+" defer>/);
  for(const [,file] of html.matchAll(/(?:href|src)="(?!https?:)([^"?#]+)/g))if(file!=='./')assert.ok(fs.existsSync('docs/'+file),file);
});
