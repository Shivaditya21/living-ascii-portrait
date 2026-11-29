// Builds PORTRAIT_DATA from a photo, entirely in the browser.
// 1. face-api finds the face and 68 landmarks (eyes, jaw, brows, mouth)
// 2. MediaPipe selfie segmentation separates the person from the background
// 3. The photo is normalised so the face is always the same size, then turned
//    into ASCII cells with regions (hair / face / eyes / body) for the engine.
(() => {
  'use strict';

  const W = 720, H = 880;           // portrait units (same as the original build)
  const COLS = 150;
  const CW = W / COLS;
  const ROWS = Math.floor(H / (CW / 0.74));
  const CH = H / ROWS;
  const RAMP = ' .,:;-~=+*!?#%@08&$';
  const R_HAIR = 1, R_FACE = 2, R_EYE_L = 3, R_EYE_R = 4, R_BODY = 7;
  const JAW_TARGET = 190;           // jaw width in portrait units
  const EYE_ANCHOR = [377, 212];    // where the midpoint between the eyes lands

  // ---------------------------------------------------------------- loaders
  let modelsReady = null;
  function loadModels() {
    if (modelsReady) return modelsReady;
    modelsReady = (async () => {
      const fa = window.faceapi;
      const load = async (net, name) => {
        if (net.isLoaded) return;
        const manifest = await (await fetch(`vendor/${name}-weights_manifest.json`)).json();
        const buf = await (await fetch(`vendor/${name}.bin`)).arrayBuffer();
        await net.loadFromWeightMap(fa.tf.io.decodeWeights(buf, manifest[0].weights));
      };
      await load(fa.nets.tinyFaceDetector, 'tiny_face_detector_model');
      await load(fa.nets.faceLandmark68TinyNet, 'face_landmark_68_tiny_model');
    })();
    return modelsReady;
  }

  // ---- Background removal: U²-Net "silueta" (clean cut-outs) via onnxruntime-web,
  //      with MediaPipe Selfie Segmentation as a fallback.
  const SILUETA_URL = 'vendor/silueta/silueta.onnx';
  const MODEL_CACHE = 'living-portrait-models-v1';
  let siluetaSession = null;

  async function fetchModel(onStatus) {
    // Keep the 44 MB model on the device after the first download
    try {
      if ('caches' in window) {
        const cache = await caches.open(MODEL_CACHE);
        const hit = await cache.match(SILUETA_URL);
        if (hit) return new Uint8Array(await hit.arrayBuffer());
      }
    } catch (err) { /* no cache storage */ }
    const res = await fetch(SILUETA_URL);
    if (!res.ok) throw new Error('model ' + res.status);
    const total = +res.headers.get('content-length') || 44173029;
    const reader = res.body.getReader();
    const buf = new Uint8Array(total);
    let got = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (got + value.length > buf.length) throw new Error('size');
      buf.set(value, got);
      got += value.length;
      onStatus(`Downloading background remover… ${Math.round(got / total * 100)}% (first time only)`);
    }
    const data = got === buf.length ? buf : buf.slice(0, got);
    try {
      if ('caches' in window) {
        const cache = await caches.open(MODEL_CACHE);
        await cache.put(SILUETA_URL, new Response(data, { headers: { 'Content-Type': 'application/octet-stream' } }));
      }
    } catch (err) { /* storage full */ }
    return data;
  }

  async function segmentSilueta(canvas, onStatus) {
    const ort = window.ort;
    if (!ort) throw new Error('no ort');
    if (!siluetaSession) {
      ort.env.wasm.wasmPaths = new URL('vendor/silueta/', location.href).href;
      ort.env.wasm.numThreads = 1;
      const bytes = await fetchModel(onStatus);
      onStatus('Separating from the background…');
      siluetaSession = await ort.InferenceSession.create(bytes, { executionProviders: ['wasm'], graphOptimizationLevel: 'all' });
    }
    // Same preprocessing as rembg: 320×320, divide by the image max, ImageNet mean/std
    const S = 320;
    const c = document.createElement('canvas');
    c.width = S; c.height = S;
    const cx = c.getContext('2d', { willReadFrequently: true });
    cx.imageSmoothingQuality = 'high';
    cx.drawImage(canvas, 0, 0, S, S);
    const px = cx.getImageData(0, 0, S, S).data;
    let mx = 1;
    for (let i = 0; i < S * S; i++) mx = Math.max(mx, px[i * 4], px[i * 4 + 1], px[i * 4 + 2]);
    const mean = [0.485, 0.456, 0.406], std = [0.229, 0.224, 0.225];
    const input = new Float32Array(3 * S * S);
    for (let i = 0; i < S * S; i++) {
      for (let ch = 0; ch < 3; ch++) input[ch * S * S + i] = (px[i * 4 + ch] / mx - mean[ch]) / std[ch];
    }
    const feeds = { [siluetaSession.inputNames[0]]: new ort.Tensor('float32', input, [1, 3, S, S]) };
    const out = await siluetaSession.run(feeds);
    const pred = out[siluetaSession.outputNames[0]].data;
    let lo = Infinity, hi = -Infinity;
    for (let i = 0; i < S * S; i++) { if (pred[i] < lo) lo = pred[i]; if (pred[i] > hi) hi = pred[i]; }
    const m = cx.createImageData(S, S);
    for (let i = 0; i < S * S; i++) {
      const v = Math.round((pred[i] - lo) / Math.max(1e-6, hi - lo) * 255);
      m.data[i * 4] = m.data[i * 4 + 1] = m.data[i * 4 + 2] = v;
      m.data[i * 4 + 3] = 255;
    }
    cx.putImageData(m, 0, 0);
    const outC = document.createElement('canvas');
    outC.width = canvas.width; outC.height = canvas.height;
    const oc = outC.getContext('2d');
    oc.imageSmoothingQuality = 'high';
    oc.drawImage(c, 0, 0, outC.width, outC.height);
    return outC;
  }

  let segmenter = null;
  function segmentMediaPipe(canvas) {
    return new Promise((resolve, reject) => {
      if (!segmenter) {
        segmenter = new window.SelfieSegmentation({ locateFile: (f) => 'vendor/mediapipe/' + f });
        segmenter.setOptions({ modelSelection: 0 });
      }
      segmenter.onResults((r) => {
        const c = document.createElement('canvas');
        c.width = canvas.width; c.height = canvas.height;
        c.getContext('2d').drawImage(r.segmentationMask, 0, 0, c.width, c.height);
        resolve(c);
      });
      segmenter.send({ image: canvas }).catch(reject);
    });
  }

  // ---------------------------------------------------------------- image maths
  function boxBlur(src, w, h, r) {
    if (r < 1) return Float32Array.from(src);
    const tmp = new Float32Array(w * h), out = new Float32Array(w * h);
    const n = 2 * r + 1;
    for (let y = 0; y < h; y++) {
      let acc = 0; const row = y * w;
      for (let k = -r; k <= r; k++) acc += src[row + Math.min(w - 1, Math.max(0, k))];
      for (let x = 0; x < w; x++) {
        tmp[row + x] = acc / n;
        acc += src[row + Math.min(w - 1, x + r + 1)] - src[row + Math.max(0, x - r)];
      }
    }
    for (let x = 0; x < w; x++) {
      let acc = 0;
      for (let k = -r; k <= r; k++) acc += tmp[Math.min(h - 1, Math.max(0, k)) * w + x];
      for (let y = 0; y < h; y++) {
        out[y * w + x] = acc / n;
        acc += tmp[Math.min(h - 1, y + r + 1) * w + x] - tmp[Math.max(0, y - r) * w + x];
      }
    }
    return out;
  }
  // ~Gaussian: three box passes
  function blur(src, w, h, sigma) {
    const r = Math.max(0, Math.round(sigma * 0.9));
    return boxBlur(boxBlur(boxBlur(src, w, h, r), w, h, r), w, h, r);
  }
  // Adaptive local contrast (stand-in for CLAHE): local mean/std normalisation
  function localContrast(src, w, h, radius, gain) {
    const mean = blur(src, w, h, radius);
    const sq = new Float32Array(src.length);
    for (let i = 0; i < src.length; i++) sq[i] = src[i] * src[i];
    const meanSq = blur(sq, w, h, radius);
    const out = new Float32Array(src.length);
    for (let i = 0; i < src.length; i++) {
      const sd = Math.sqrt(Math.max(0, meanSq[i] - mean[i] * mean[i]));
      const v = mean[i] * 0.55 + 57 + (src[i] - mean[i]) / (sd + 14) * gain;
      out[i] = v < 0 ? 0 : v > 255 ? 255 : v;
    }
    return out;
  }
  function percentile(vals, p) {
    if (!vals.length) return 0;
    const a = Float32Array.from(vals).sort();
    return a[Math.min(a.length - 1, Math.max(0, Math.floor(p * (a.length - 1))))];
  }

  // ---------------------------------------------------------------- main
  async function build(img, onStatus) {
    const fa = window.faceapi;
    onStatus('Loading face models…');
    await loadModels();

    // Work canvas (longest side ≤ 1400)
    const k0 = Math.min(1, 1400 / Math.max(img.naturalWidth, img.naturalHeight));
    const src = document.createElement('canvas');
    src.width = Math.round(img.naturalWidth * k0);
    src.height = Math.round(img.naturalHeight * k0);
    src.getContext('2d').drawImage(img, 0, 0, src.width, src.height);

    onStatus('Finding the face…');
    let det = await fa.detectSingleFace(src, new fa.TinyFaceDetectorOptions({ inputSize: 416, scoreThreshold: 0.35 }))
      .withFaceLandmarks(true);
    if (!det) {
      // Second, finer pass for photos where the face is small
      det = await fa.detectSingleFace(src, new fa.TinyFaceDetectorOptions({ inputSize: 800, scoreThreshold: 0.25 }))
        .withFaceLandmarks(true);
    }
    if (!det) throw new Error('NO_FACE');
    const P = det.landmarks.positions;

    onStatus('Separating from the background…');
    let maskCanvas;
    try {
      maskCanvas = await segmentSilueta(src, onStatus);
    } catch (err) {
      console.warn('silueta failed, using MediaPipe', err);
      onStatus('Separating from the background…');
      maskCanvas = await segmentMediaPipe(src);
    }

    // ---- normalise: scale so the jaw is JAW_TARGET wide, eyes at EYE_ANCHOR
    const avg = (a, b) => { let x = 0, y = 0; for (let i = a; i <= b; i++) { x += P[i].x; y += P[i].y; } const n = b - a + 1; return { x: x / n, y: y / n }; };
    const eyeLraw = avg(36, 41), eyeRraw = avg(42, 47);
    const jaw = Math.hypot(P[16].x - P[0].x, P[16].y - P[0].y);
    const s = JAW_TARGET / jaw;
    const emx = (eyeLraw.x + eyeRraw.x) / 2, emy = (eyeLraw.y + eyeRraw.y) / 2;
    const tx = (x) => (x - emx) * s + EYE_ANCHOR[0];
    const ty = (y) => (y - emy) * s + EYE_ANCHOR[1];

    const norm = document.createElement('canvas');
    norm.width = W; norm.height = H;
    const nctx = norm.getContext('2d', { willReadFrequently: true });
    nctx.fillStyle = '#000'; nctx.fillRect(0, 0, W, H);
    nctx.setTransform(s, 0, 0, s, EYE_ANCHOR[0] - emx * s, EYE_ANCHOR[1] - emy * s);
    nctx.drawImage(src, 0, 0);
    const rgb = nctx.getImageData(0, 0, W, H).data;
    nctx.setTransform(1, 0, 0, 1, 0, 0);
    nctx.fillRect(0, 0, W, H);
    nctx.setTransform(s, 0, 0, s, EYE_ANCHOR[0] - emx * s, EYE_ANCHOR[1] - emy * s);
    nctx.drawImage(maskCanvas, 0, 0);
    const mk = nctx.getImageData(0, 0, W, H).data;

    onStatus('Drawing in ASCII…');
    await new Promise((r) => setTimeout(r, 30));

    const N = W * H;
    const L = new Float32Array(N), V = new Float32Array(N), mask = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      const r = rgb[i * 4], g = rgb[i * 4 + 1], b = rgb[i * 4 + 2];
      L[i] = 0.299 * r + 0.587 * g + 0.114 * b;
      V[i] = Math.max(r, g, b);
      mask[i] = mk[i * 4] / 255;            // MediaPipe mask lives in the red channel
    }
    // Erode the mask a little so background halo is dropped
    const mBlur = blur(mask, W, H, 1.5);
    for (let i = 0; i < N; i++) mask[i] = mBlur[i] > 0.62 ? 1 : 0;

    const Lc = localContrast(L, W, H, 22, 52);
    const Lsm = blur(L, W, H, 1.6);
    const Lcsm = blur(Lc, W, H, 1.2);
    const Vc = localContrast(V, W, H, 18, 46);
    const VsRaw = new Float32Array(N);
    for (let i = 0; i < N; i++) VsRaw[i] = 0.35 * V[i] + 0.15 * L[i] + 0.5 * Vc[i];
    const Vs = blur(VsRaw, W, H, 1.3);
    const LcBlur = blur(Lc, W, H, 5);
    const detail = new Float32Array(N);
    for (let i = 0; i < N; i++) detail[i] = Lc[i] - LcBlur[i];

    // ---- landmarks in portrait units
    const pt = (i) => ({ x: tx(P[i].x), y: ty(P[i].y) });
    const eyeFrom = (a, b) => {
      const c1 = pt(a), c2 = pt(a + 3);
      let cx = 0, cy = 0;
      for (let i = a; i <= b; i++) { const q = pt(i); cx += q.x; cy += q.y; }
      cx /= (b - a + 1); cy /= (b - a + 1);
      const hw = Math.hypot(c2.x - c1.x, c2.y - c1.y) / 2;
      const rx = hw * 1.24;
      return { cx, cy, rx, ry: rx * 0.5, tilt: Math.atan2(c2.y - c1.y, c2.x - c1.x) };
    };
    const EYE_L = eyeFrom(36, 41);
    const EYE_R = eyeFrom(42, 47);
    const chin = pt(8);
    let browTop = Infinity;
    for (let i = 17; i <= 26; i++) browTop = Math.min(browTop, pt(i).y);
    const top = browTop - (chin.y - browTop) * 0.42;
    const FACE = { cx: (pt(0).x + pt(16).x) / 2, cy: (top + chin.y) / 2, rx: Math.hypot(pt(16).x - pt(0).x, pt(16).y - pt(0).y) / 2 * 1.03, ry: (chin.y - top) / 2 };
    const mouth = pt(57);
    const FOCUS = [(EYE_L.cx + EYE_R.cx) / 2, ((EYE_L.cy + EYE_R.cy) / 2 * 0.55 + mouth.y * 0.45)];
    const CHIN_Y = chin.y;

    const eyeLocal = (x, y, e) => {
      const dx = x - e.cx, dy = y - e.cy, ct = Math.cos(e.tilt), st = Math.sin(e.tilt);
      const u = (dx * ct + dy * st) / e.rx, vr = (-dx * st + dy * ct) / e.ry;
      if (Math.abs(u) >= 1) return null;
      return Math.abs(vr) <= Math.pow(1 - u * u, 0.7) ? { u, vr } : null;
    };
    const faceD = (x, y) => Math.hypot((x - FACE.cx) / FACE.rx, (y - FACE.cy) / FACE.ry);

    const cellMean = (arr, x0, y0, x1, y1) => {
      let sum = 0, n = 0;
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { sum += arr[y * W + x]; n++; }
      return n ? sum / n : 0;
    };

    // ---- adapt tone to this photo: stretch skin brightness inside the face oval
    const skinSamples = [], hairSamples = [], detSamples = [];
    for (let y = 0; y < H; y += 3) for (let x = 0; x < W; x += 3) {
      const i = y * W + x;
      if (!mask[i]) continue;
      if (faceD(x, y) < 0.8 && Lsm[i] >= 70) skinSamples.push(Vs[i]);
      else if (Lsm[i] < 88) { hairSamples.push(Lcsm[i]); detSamples.push(detail[i]); }
    }
    const sk5 = percentile(skinSamples, 0.08), sk95 = percentile(skinSamples, 0.97);
    // Match the tone statistics the original (hand-tuned) portrait was built with
    const skinMap = (v) => 124 + (v - sk5) / Math.max(20, sk95 - sk5) * 95;
    const h25 = percentile(hairSamples, 0.25), h50 = percentile(hairSamples, 0.5), h75 = percentile(hairSamples, 0.75);
    const hairMap = (v) => 42 + (v - h50) / Math.max(8, h75 - h25) * 43;
    let dsd = 0;
    for (const d of detSamples) dsd += d * d;
    dsd = Math.sqrt(dsd / Math.max(1, detSamples.length)) || 19.3;
    const detGain = 19.3 / dsd;

    const cells = [];
    for (let r = 0; r < ROWS; r++) {
      const y0 = Math.floor(r * CH), y1 = Math.max(y0 + 1, Math.floor((r + 1) * CH));
      const cy = (r + 0.5) * CH;
      for (let c = 0; c < COLS; c++) {
        const x0 = Math.floor(c * CW), x1 = Math.max(x0 + 1, Math.floor((c + 1) * CW));
        const cx = (c + 0.5) * CW;
        if (eyeLocal(cx, cy, EYE_L) || eyeLocal(cx, cy, EYE_R)) continue;   // fine eye grid below
        if (cellMean(mask, x0, y0, x1, y1) < 0.5) continue;

        const lum = cellMean(Lsm, x0, y0, x1, y1);
        const lumc = hairMap(cellMean(Lcsm, x0, y0, x1, y1));
        const sk = skinMap(cellMean(Vs, x0, y0, x1, y1));
        const det = cellMean(detail, x0, y0, x1, y1) * detGain;
        const fd = faceD(cx, cy);

        let region;
        if (lum < (fd <= 0.92 ? 58 : 88)) region = R_HAIR;
        else if (fd <= 1.0) region = R_FACE;
        else if (cy < CHIN_Y - 10) region = R_HAIR;          // light hair beside / above the face
        else region = R_BODY;

        let v, thr;
        if (region === R_HAIR) {
          v = Math.min(232, 38 + lumc * 0.95 + det * 2.4 + Math.max(0, lum - 28) * 0.9 * (lum < 88 ? 1 : 0.35));
          thr = 44;
        } else if (region === R_FACE) {
          v = 255 * Math.pow(Math.min(1, Math.max(0, (sk - 92) / 132)), 1.15);
          thr = 12;
        } else {
          v = 255 * Math.pow(Math.min(1, Math.max(0, (sk - 80) / 140)), 1.25);
          thr = 12;
        }
        if (v < thr) continue;

        let hw = 0, hs = 0, hz = 0, edge = 0;
        if (region === R_HAIR) {
          const dFace = Math.max(0, fd - 1) * FACE.rx;
          const wDist = Math.min(1, dFace / 80);
          const wVert = Math.min(1, Math.max(0, (cy - 20) / 420));
          hw = Math.max(0.08, Math.min(1, 0.25 * wDist + 0.75 * Math.pow(wDist, 0.65) * (0.38 + 0.62 * wVert)));
          if (cy > CHIN_Y + 40) hw = Math.min(1, hw * 1.2);
          if (cy < FACE.cy - FACE.ry * 0.75 && Math.abs(cx - FACE.cx) < 130) {
            hz = 0; hs = ((Math.floor((cx - 250) / 32) % 8) + 8) % 8;
          } else if (cx <= FACE.cx) {
            hz = cy > CHIN_Y + 60 ? 3 : 1;
            hs = ((Math.floor((cx + Math.sin(cy * 0.012) * 26) / 34) % 10) + 10) % 10;
          } else {
            hz = cy > CHIN_Y + 60 ? 4 : 2;
            hs = (((10 + Math.floor(((cx - FACE.cx) + Math.sin(cy * 0.014 + 1.2) * 20) / 28)) % 16) + 16) % 16;
          }
          const oc = cx < FACE.cx ? Math.max(0, c - 2) : Math.min(COLS - 1, c + 2);
          const ox0 = Math.floor(oc * CW), ox1 = Math.max(ox0 + 1, Math.floor((oc + 1) * CW));
          edge = cellMean(mask, ox0, y0, ox1, y1) < 0.3 && cy > 30 ? 1 : 0;
        }
        const idx = v < 10 ? 0 : Math.min(RAMP.length - 1, Math.max(1, Math.floor(Math.pow(v / 255, 0.9) * (RAMP.length - 1))));
        const lumo = Math.min(255, v < 10 ? 0 : Math.floor(50 + v * 0.82));
        cells.push([c, r, idx, lumo, region, Math.round(hw * 100), hs, hz, edge, 0]);
      }
    }
    if (cells.length < 500) throw new Error('NO_PERSON');

    // ---- fine eye grid (2× resolution), drawn procedurally by the engine
    const EYE_FINE = 2, fcw = CW / EYE_FINE, fch = CH / EYE_FINE;
    const eyeCells = [];
    [[R_EYE_L, EYE_L], [R_EYE_R, EYE_R]].forEach(([reg, e]) => {
      const ext = e.rx + e.ry;
      for (let fy = e.cy - ext; fy < e.cy + ext; fy += fch) {
        for (let fx = e.cx - ext; fx < e.cx + ext; fx += fcw) {
          const q = eyeLocal(fx, fy, e);
          if (!q) continue;
          const x0 = Math.max(0, Math.floor(fx - fcw / 2)), y0 = Math.max(0, Math.floor(fy - fch / 2));
          const x1 = Math.min(W, Math.max(x0 + 1, Math.floor(fx + fcw / 2))), y1 = Math.min(H, Math.max(y0 + 1, Math.floor(fy + fch / 2)));
          const sk = skinMap(cellMean(Vs, x0, y0, x1, y1));
          const v = 255 * Math.pow(Math.min(1, Math.max(0, (sk - 92) / 132)), 1.15);
          const idx = v < 10 ? 0 : Math.min(RAMP.length - 1, Math.max(1, Math.floor(Math.pow(v / 255, 0.9) * (RAMP.length - 1))));
          const lumo = Math.min(255, v < 10 ? 0 : Math.floor(50 + v * 0.82));
          eyeCells.push([+fx.toFixed(1), +fy.toFixed(1), idx, lumo, reg, Math.round(q.u * 1000), Math.round(q.vr * 1000)]);
        }
      }
    });

    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const cl of cells) {
      const x = (cl[0] + 0.5) * CW, y = (cl[1] + 0.5) * CH;
      if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y;
    }
    const eyesOut = (e) => ({ cx: e.cx / W, cy: e.cy / H, rx: e.rx / W, ry: e.ry / H });
    return {
      cols: COLS, rows: ROWS, srcW: W, srcH: H, ramp: RAMP,
      faceCenter: [FOCUS[0] / W, FOCUS[1] / H],
      frame: [minX - CW, minY - CH, maxX + CW, maxY + CH].map((v) => Math.round(v * 10) / 10),
      closeup: [400, 540],
      eyes: { left: eyesOut(EYE_L), right: eyesOut(EYE_R) },
      cells, eyeFine: EYE_FINE, eyeCells,
    };
  }

  window.PortraitBuilder = { build };
})();
