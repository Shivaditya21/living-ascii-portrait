# Living ASCII Portrait (upload your own photo)

Turn any photo into a living ASCII portrait: characters fall into place, the camera zooms in on the face, hair flows in the breeze, and the eyes blink and follow your finger, mouse or, with the camera turned on, your head.

**Your photo never leaves your device.** Face detection, background removal and the ASCII conversion all run in the browser. Nothing is uploaded.

## Use it

1. Open the site and tap **Choose a photo** (a clear, front-facing photo with both eyes visible works best).
2. Watch it build, then:
   - drag a finger or move the mouse, and the eyes follow;
   - pinch (phone) or scroll / trackpad-pinch (computer) to zoom in up to 8× or out to the whole photo, drag to move around when zoomed, double-tap or double-click to switch between the close-up and the whole photo (`+`, `-` keys zoom, `0` shows the whole photo);
   - tap **Let the eyes follow you** to use the front camera, and the eyes follow your head;
   - **Save as file** downloads one self-contained `.html` you can send to someone (works offline, just double-click it);
   - **New photo** starts over.
3. On a phone: Share → **Add to Home Screen**. The icon opens straight into your last portrait, full screen, like a live wallpaper. The screen stays awake after the first tap.

The camera needs `https` (GitHub Pages is fine) and permission from the browser.

The first portrait downloads the 44 MB background-removal model once; after that it is kept on the device and works instantly.

## How it works

| File | What it does |
|---|---|
| `index.html`, `app.js` | Start screen, photo picker, saving, home-screen persistence |
| `builder.js` | Photo → portrait data: face + 68 landmarks (face-api), background removal (U²-Net "silueta" via onnxruntime-web, MediaPipe Selfie Segmentation as fallback), local contrast, regions (hair / face / eyes / body) |
| `wallpaper.js` | Animation engine: reveal, zoom, flowing hair, blinking eyes with a moving iris, ripples, head lean |
| `camera.js` | Optional camera follow, all on-device |
| `vendor/` | face-api (MIT) with tiny face-detector and landmark models, U²-Net silueta model (Apache-2.0) with onnxruntime-web (MIT), MediaPipe Selfie Segmentation (Apache-2.0) |

## Run locally

Any static server works, for example `python3 -m http.server` in this folder, then open http://localhost:8000. (Opening `index.html` directly from disk won't work, because the models are loaded with `fetch`.)

## Credits

Animation engine adapted from [Living ASCII Portrait](https://github.com/mishratanya2311/Living-ASCII-Portrait) by mishratanya2311.
Face detection: [@vladmandic/face-api](https://github.com/vladmandic/face-api) (MIT). Background removal: U²-Net ([xuebinqin/U-2-Net](https://github.com/xuebinqin/U-2-Net), Apache-2.0) in the "silueta" build from [rembg](https://github.com/danielgatis/rembg), run with [onnxruntime-web](https://github.com/microsoft/onnxruntime) (MIT); fallback [MediaPipe Selfie Segmentation](https://github.com/google-ai-edge/mediapipe) (Apache-2.0).
