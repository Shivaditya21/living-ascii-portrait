// Minimal service worker so Android browsers can install the site as an app.
// Network first, falling back to a cached copy of the app shell when offline.
const SHELL = 'living-portrait-shell-v1';
const FILES = ['./', 'index.html', 'styles.css', 'app.js', 'builder.js', 'wallpaper.js', 'camera.js', 'manifest.webmanifest'];
self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(SHELL).then((c) => c.addAll(FILES)).catch(() => {}));
  self.skipWaiting();
});
self.addEventListener('activate', (e) => { e.waitUntil(self.clients.claim()); });
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;
  // Large model files are cached by the app itself; let them pass straight through
  if (/\.(onnx|wasm|bin|data|tflite)$/.test(new URL(req.url).pathname)) return;
  e.respondWith(
    fetch(req).then((res) => {
      if (res.ok && FILES.some((f) => req.url.endsWith(f.replace('./', '')))) {
        const copy = res.clone();
        caches.open(SHELL).then((c) => c.put(req, copy)).catch(() => {});
      }
      return res;
    }).catch(() => caches.match(req))
  );
});
