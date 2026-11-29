// Camera follow: the portrait's eyes (and a slight lean of the head) follow the
// person in front of the screen. Runs fully on the device: video frames never
// leave the browser. Uses @vladmandic/face-api's tiny face detector.
(() => {
  'use strict';
  const W = window.__WALLPAPER__;
  if (!W || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return;

  // ---- UI: one small pill button, shown after the intro ---------------------
  const css = document.createElement('style');
  css.textContent = `
  #followBtn{position:fixed;left:50%;bottom:max(18px,env(safe-area-inset-bottom));transform:translateX(-50%) translateY(12px);
    display:flex;align-items:center;gap:9px;min-height:44px;padding:0 18px;border-radius:999px;
    border:1px solid rgba(255,255,255,.28);background:rgba(10,10,12,.62);color:#e9eef5;
    font:500 14px/1 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;letter-spacing:.01em;
    backdrop-filter:blur(8px);-webkit-backdrop-filter:blur(8px);cursor:pointer;opacity:0;pointer-events:none;
    transition:opacity .9s ease,transform .9s ease;z-index:5;white-space:nowrap}
  #followBtn.show{opacity:1;pointer-events:auto;transform:translateX(-50%)}
  #followBtn.on{opacity:.38}
  #followBtn.on:hover,#followBtn.on:focus-visible{opacity:.9}
  #followBtn:focus-visible{outline:2px solid #fff;outline-offset:3px}
  #followBtn svg{flex:none}
  #followBtn .dot{width:8px;height:8px;border-radius:50%;background:#53e08a;box-shadow:0 0 8px #53e08a;display:none}
  #followBtn.on .dot{display:block}#followBtn.on svg{display:none}
  @media (prefers-reduced-motion:reduce){#followBtn{transition:none}}`;
  document.head.appendChild(css);

  const btn = document.createElement('button');
  btn.id = 'followBtn';
  btn.type = 'button';
  btn.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg><span class="dot"></span><span class="lbl">Let the eyes follow you</span>';
  document.body.appendChild(btn);
  const lbl = btn.querySelector('.lbl');
  // Prevent taps on the button from also rippling the portrait
  btn.addEventListener('pointerdown', (e) => e.stopPropagation());
  setTimeout(() => btn.classList.add('show'), 10800);

  // ---- face-api loading (inline copy in the single-file build, else vendor/) --
  function loadScript() {
    if (window.faceapi) return Promise.resolve();
    return new Promise((res, rej) => {
      const s = document.createElement('script');
      const inline = document.getElementById('faceapi-src');
      s.src = inline ? URL.createObjectURL(new Blob([inline.textContent], { type: 'text/javascript' })) : 'vendor/face-api.js';
      s.onload = () => res();
      s.onerror = () => rej(new Error('face-api failed to load'));
      document.head.appendChild(s);
    });
  }

  async function loadModel() {
    const fa = window.faceapi;
    if (fa.nets.tinyFaceDetector.isLoaded) return;
    let manifest, buf;
    const mEl = document.getElementById('tfd-manifest');
    const bEl = document.getElementById('tfd-bin');
    if (mEl && bEl) {
      manifest = JSON.parse(mEl.textContent);
      const bin = atob(bEl.textContent.trim());
      const u8 = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
      buf = u8.buffer;
    } else {
      manifest = await (await fetch('vendor/tiny_face_detector_model-weights_manifest.json')).json();
      buf = await (await fetch('vendor/tiny_face_detector_model.bin')).arrayBuffer();
    }
    const weightMap = fa.tf.io.decodeWeights(buf, manifest[0].weights);
    await fa.nets.tinyFaceDetector.loadFromWeightMap(weightMap);
  }

  // ---- tracking loop ----------------------------------------------------------
  let stream = null, video = null, running = false, opts = null;
  let sx = 0.5, sy = 0.45, seen = false;

  async function detectLoop() {
    if (!running) return;
    try {
      if (video.readyState >= 2) {
        const det = await window.faceapi.detectSingleFace(video, opts);
        if (det) {
          const b = det.box;
          const cx = (b.x + b.width / 2) / video.videoWidth;
          const cy = (b.y + b.height * 0.42) / video.videoHeight;   // roughly eye height
          // light smoothing on top of the portrait's own eye damping
          sx += (cx - sx) * (seen ? 0.55 : 1);
          sy += (cy - sy) * (seen ? 0.55 : 1);
          seen = true;
          // Camera image is not mirrored: a viewer moving to their right appears
          // on the image's left, so the portrait looks toward smaller x.
          W.setViewer((0.5 - sx) * 2.4, (sy - 0.45) * 2.2, true);
        } else {
          W.setViewer(0, 0, false);
        }
      }
    } catch (err) { /* skip a frame */ }
    setTimeout(detectLoop, 70);
  }

  async function start() {
    lbl.textContent = 'Starting camera…';
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: { ideal: 320 }, height: { ideal: 240 } }, audio: false });
    } catch (err) {
      lbl.textContent = 'Camera not available here';
      setTimeout(() => btn.classList.remove('show'), 2600);
      return;
    }
    try {
      video = document.createElement('video');
      video.setAttribute('playsinline', '');
      video.muted = true;
      video.srcObject = stream;
      await video.play();
      lbl.textContent = 'Loading…';
      await loadScript();
      await loadModel();
      opts = new window.faceapi.TinyFaceDetectorOptions({ inputSize: 224, scoreThreshold: 0.4 });
    } catch (err) {
      stop();
      lbl.textContent = 'Face tracking could not start';
      return;
    }
    running = true;
    btn.classList.add('on');
    lbl.textContent = 'Camera on · tap to stop';
    btn.setAttribute('aria-pressed', 'true');
    detectLoop();
  }

  function stop() {
    running = false;
    seen = false;
    if (stream) stream.getTracks().forEach((t) => t.stop());
    stream = null;
    W.setViewer(0, 0, false);
    btn.classList.remove('on');
    btn.setAttribute('aria-pressed', 'false');
    lbl.textContent = 'Let the eyes follow you';
  }

  btn.addEventListener('click', () => { if (running) stop(); else if (!stream) start(); });
  document.addEventListener('visibilitychange', () => { if (document.hidden && running) stop(); });
})();
