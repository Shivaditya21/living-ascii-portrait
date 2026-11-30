// Start screen → build portrait from the chosen photo → run the engine.
{
  const $ = (id) => document.getElementById(id);
  const start = $('start'), busy = $('busy'), fail = $('fail'), bar = $('bar');
  let spinTimer = null;
  let portraitData = null;

  function show(el) { [start, busy, fail].forEach((s) => { s.hidden = s !== el; }); }

  function setBusy(text) {
    show(busy);
    $('msg').textContent = text;
    if (!spinTimer) {
      const f = ['|', '/', '-', '\\'];
      let k = 0;
      spinTimer = setInterval(() => { $('spin').textContent = f[k++ % 4]; }, 110);
    }
  }
  function stopSpin() { clearInterval(spinTimer); spinTimer = null; }

  function showError(err) {
    stopSpin();
    const m = String(err && err.message || err);
    $('errMsg').textContent = m === 'NO_FACE'
      ? "Couldn't find a face in that photo. Try a clear, front-facing photo with both eyes visible."
      : m === 'NO_PERSON'
        ? "Couldn't separate the person from the background. Try a photo where the person fills more of the frame."
        : 'Something went wrong while making the portrait. Try another photo.';
    show(fail);
  }

  function loadScript(src) {
    return new Promise((res, rej) => {
      const s = document.createElement('script');
      s.src = src; s.onload = res; s.onerror = () => rej(new Error('load ' + src));
      document.body.appendChild(s);
    });
  }

  const KEY = 'living-ascii-portrait:v1';
  async function run(data) {
    [start, busy, fail].forEach((s) => { s.hidden = true; });
    window.PORTRAIT_DATA = data;
    await loadScript('wallpaper.js');
    await loadScript('camera.js');
    setTimeout(() => bar.classList.add('show'), 10500);
  }

  async function handleFile(file) {
    if (!file || !/^image\//.test(file.type)) return;
    setBusy('Reading photo…');
    try {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.src = url;
      await img.decode();
      portraitData = await window.PortraitBuilder.build(img, setBusy);
      URL.revokeObjectURL(url);
    } catch (err) {
      console.error(err);
      showError(err);
      return;
    }
    stopSpin();
    // Remember it on this device only, so a home-screen icon opens straight into it
    try { localStorage.setItem(KEY, JSON.stringify(portraitData)); } catch (err) { /* storage full or blocked */ }
    run(portraitData);
  }

  // Reopen the last portrait made on this device
  try {
    const saved = localStorage.getItem(KEY);
    if (saved) { portraitData = JSON.parse(saved); run(portraitData); }
  } catch (err) { /* ignore */ }

  $('file').addEventListener('change', (e) => handleFile(e.target.files[0]));
  $('retry').addEventListener('click', () => { $('file').value = ''; show(start); });
  $('newBtn').addEventListener('click', () => {
    try { localStorage.removeItem(KEY); } catch (err) { /* ignore */ }
    location.href = location.pathname;
  });

  // Drag & drop on desktop
  ['dragenter', 'dragover'].forEach((t) => window.addEventListener(t, (e) => { e.preventDefault(); if (!start.hidden) document.body.classList.add('dragging'); }));
  ['dragleave', 'drop'].forEach((t) => window.addEventListener(t, (e) => { e.preventDefault(); document.body.classList.remove('dragging'); }));
  window.addEventListener('drop', (e) => { if (!start.hidden && e.dataTransfer.files[0]) handleFile(e.dataTransfer.files[0]); });

  // Keep taps on the toolbar from rippling the portrait
  bar.addEventListener('pointerdown', (e) => e.stopPropagation());

  // ---- Save as one self-contained HTML file (to send as a surprise) --------------
  async function text(url) { return (await fetch(url)).text(); }
  async function b64(url) {
    const buf = new Uint8Array(await (await fetch(url)).arrayBuffer());
    let s = '';
    for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
    return btoa(s);
  }
  $('saveBtn').addEventListener('click', async () => {
    const btn = $('saveBtn');
    const label = btn.textContent;
    btn.textContent = 'Preparing…';
    btn.disabled = true;
    try {
      const [css, engine, cam, fa, man, bin] = await Promise.all([
        text('styles.css'), text('wallpaper.js'), text('camera.js'), text('vendor/face-api.js'),
        text('vendor/tiny_face_detector_model-weights_manifest.json'), b64('vendor/tiny_face_detector_model.bin'),
      ]);
      const esc = (s) => s.replace(/<\/script/gi, '<\\/script');
      const html = `<!DOCTYPE html>
<html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no">
<title>For you ✨</title><meta name="theme-color" content="#000000"><style>${css}</style></head>
<body><canvas id="wallpaper" aria-label="Living ASCII Portrait"></canvas>
<script>window.PORTRAIT_DATA=${JSON.stringify(portraitData)};<\/script>
<script>${esc(engine)}<\/script>
<script type="text/plain" id="faceapi-src">${esc(fa)}<\/script>
<script type="application/json" id="tfd-manifest">${esc(man)}<\/script>
<script type="text/plain" id="tfd-bin">${bin}<\/script>
<script>${esc(cam)}<\/script>
</body></html>`;
      const blob = new Blob([html], { type: 'text/html' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'Living-Portrait.html';
      document.body.appendChild(a);
      a.click();
      setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 4000);
      btn.textContent = 'Saved';
    } catch (err) {
      console.error(err);
      btn.textContent = 'Could not save';
    }
    setTimeout(() => { btn.textContent = label; btn.disabled = false; }, 2500);
  });

  // Installable app on Android (Install / Add to Home screen opens full screen)
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => { navigator.serviceWorker.register('sw.js').catch(() => {}); });
  }
}
