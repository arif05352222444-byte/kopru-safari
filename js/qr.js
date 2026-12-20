// Köprü Safari — QR üretme (qrcode-generator, MIT) ve kamera ile okuma (jsQR, Apache-2.0).
// iOS Safari'de BarcodeDetector yok; okuma jsQR ile kamera karelerinden yapılır.

import { log } from './log.js';

const ALNUM = /^[0-9A-Z $%*+\-./:]*$/;

export function renderQr(canvas, text, { ecc = 'M', maxPx = 720 } = {}) {
  /* global qrcode */
  const qr = qrcode(0, ecc);
  qr.addData(text, ALNUM.test(text) ? 'Alphanumeric' : 'Byte');
  qr.make();
  const n = qr.getModuleCount();
  const quiet = 4;
  const cell = Math.max(2, Math.floor(maxPx / (n + quiet * 2)));
  const size = (n + quiet * 2) * cell;
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, size, size);
  ctx.fillStyle = '#000';
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (qr.isDark(r, c)) ctx.fillRect((c + quiet) * cell, (r + quiet) * cell, cell, cell);
    }
  }
  return { modules: n, version: (n - 17) / 4 };
}

// Bir resim kaynağından (video, img, canvas) QR çöz.
const work = document.createElement('canvas');
const wctx = work.getContext('2d', { willReadFrequently: true });

export function decodeFrom(source, sw, sh, maxDim = 800) {
  /* global jsQR */
  if (!sw || !sh) return null;
  const scale = Math.min(1, maxDim / Math.max(sw, sh));
  const w = Math.max(1, Math.round(sw * scale));
  const h = Math.max(1, Math.round(sh * scale));
  work.width = w;
  work.height = h;
  wctx.drawImage(source, 0, 0, w, h);
  const img = wctx.getImageData(0, 0, w, h);
  const res = jsQR(img.data, w, h, { inversionAttempts: 'attemptBoth' });
  return res ? res.data : null;
}

export async function decodeImageUrl(url) {
  const img = new Image();
  img.src = url;
  await img.decode();
  return decodeFrom(img, img.naturalWidth, img.naturalHeight, 1600);
}

// ---------------------------------------------------------------- kamera

let cam = null; // { stream, facing }

export async function openCamera(facing = 'environment') {
  if (cam && cam.facing === facing && cam.stream.getVideoTracks().some((t) => t.readyState === 'live')) {
    return cam.stream;
  }
  closeCamera();
  if (!navigator.mediaDevices?.getUserMedia) throw new Error('Bu tarayıcıda kamera erişimi yok (HTTPS gerekli)');
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: { facingMode: { ideal: facing }, width: { ideal: 1280 }, height: { ideal: 720 } },
  });
  cam = { stream, facing };
  log('Kamera açıldı:', facing);
  return stream;
}

export function closeCamera() {
  if (!cam) return;
  for (const t of cam.stream.getTracks()) t.stop();
  cam = null;
  log('Kamera kapatıldı');
}

export function cameraOpen() {
  return !!cam;
}

// Video öğesinde sürekli tarama. Bulunca onResult(metin) çağrılır; true dönerse durur.
export class Scanner {
  constructor(video) {
    this.video = video;
    this.timer = null;
    this.running = false;
  }

  async start(stream, onResult) {
    this.stop();
    const v = this.video;
    v.setAttribute('playsinline', '');
    v.muted = true;
    v.srcObject = stream;
    try {
      await v.play();
    } catch (e) {
      log('Video oynatılamadı:', e.message);
    }
    this.running = true;
    const tick = () => {
      if (!this.running) return;
      try {
        if (v.readyState >= 2) {
          const data = decodeFrom(v, v.videoWidth, v.videoHeight);
          if (data && onResult(data) === true) {
            this.stop();
            return;
          }
        }
      } catch (e) {
        log('Tarama hatası:', e.message);
      }
      this.timer = setTimeout(tick, 140);
    };
    tick();
  }

  stop() {
    this.running = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
}
