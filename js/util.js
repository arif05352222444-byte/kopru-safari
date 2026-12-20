// Köprü Safari — ortak yardımcılar (bayt işlemleri, biçimlendirme, olay yayıcı).

export const VERSION = '0.2.2';
export const PROTO = 1;

const te = new TextEncoder();
const td = new TextDecoder();
export const utf8 = (s) => te.encode(s);
export const fromUtf8 = (b) => td.decode(b);
export const toJson = (o) => te.encode(JSON.stringify(o));
export const fromJson = (b) => JSON.parse(td.decode(b));

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const now = () => performance.now();

export function concat(parts) {
  let n = 0;
  for (const p of parts) n += p.byteLength;
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) {
    out.set(p instanceof Uint8Array ? p : new Uint8Array(p), o);
    o += p.byteLength;
  }
  return out;
}

export function u32be(n) {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, n >>> 0);
  return b;
}

export function readU32(b, off = 0) {
  return ((b[off] << 24) | (b[off + 1] << 16) | (b[off + 2] << 8) | b[off + 3]) >>> 0;
}

export function randomBytes(n) {
  const b = new Uint8Array(n);
  crypto.getRandomValues(b);
  return b;
}

export function randomU32() {
  return crypto.getRandomValues(new Uint32Array(1))[0] >>> 0;
}

// --- base64 / base64url ---
export function b64Encode(bytes) {
  let s = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    s += String.fromCharCode.apply(null, bytes.subarray(i, i + step));
  }
  return btoa(s);
}

export function b64Decode(str) {
  const s = atob(str);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

export function b64uEncode(bytes) {
  return b64Encode(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function b64uDecode(str) {
  let s = str.replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4) s += '=';
  return b64Decode(s);
}

export function randomId(n = 16) {
  return b64uEncode(randomBytes(n));
}

// --- base45 (RFC 9285): QR "alfanümerik" kipine uygun, base64'ten yoğun ---
const B45 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ $%*+-./:';

export function b45Encode(bytes) {
  let out = '';
  for (let i = 0; i + 1 < bytes.length; i += 2) {
    const x = bytes[i] * 256 + bytes[i + 1];
    const e = Math.floor(x / 2025);
    const r = x % 2025;
    out += B45[r % 45] + B45[Math.floor(r / 45)] + B45[e];
  }
  if (bytes.length % 2) {
    const x = bytes[bytes.length - 1];
    out += B45[x % 45] + B45[Math.floor(x / 45)];
  }
  return out;
}

export function b45Decode(str) {
  const vals = [];
  for (const ch of str) {
    const v = B45.indexOf(ch);
    if (v < 0) throw new Error('Kod okunamadı (geçersiz karakter)');
    vals.push(v);
  }
  const out = [];
  for (let i = 0; i < vals.length; i += 3) {
    const rem = vals.length - i;
    if (rem >= 3) {
      const x = vals[i] + vals[i + 1] * 45 + vals[i + 2] * 2025;
      if (x > 0xffff) throw new Error('Kod okunamadı (bozuk blok)');
      out.push(x >> 8, x & 0xff);
    } else if (rem === 2) {
      const x = vals[i] + vals[i + 1] * 45;
      if (x > 0xff) throw new Error('Kod okunamadı (bozuk son blok)');
      out.push(x);
    } else {
      throw new Error('Kod okunamadı (eksik)');
    }
  }
  return new Uint8Array(out);
}

export function hex(bytes) {
  let s = '';
  for (const b of bytes) s += b.toString(16).padStart(2, '0');
  return s;
}

// --- biçimlendirme (Türkçe) ---
const nf1 = new Intl.NumberFormat('tr-TR', { maximumFractionDigits: 1, minimumFractionDigits: 1 });
const nf0 = new Intl.NumberFormat('tr-TR', { maximumFractionDigits: 0 });

export function fmtBytes(n) {
  if (!Number.isFinite(n)) return '-';
  if (n < 1024) return nf0.format(n) + ' B';
  if (n < 1024 * 1024) return nf1.format(n / 1024) + ' KB';
  if (n < 1024 * 1024 * 1024) return nf1.format(n / 1048576) + ' MB';
  return nf1.format(n / 1073741824) + ' GB';
}

export function fmtRate(bitsPerSec) {
  if (!Number.isFinite(bitsPerSec)) return '-';
  if (bitsPerSec >= 1e6) return nf1.format(bitsPerSec / 1e6) + ' Mbit/sn';
  return nf1.format(bitsPerSec / 1e3) + ' kbit/sn';
}

export function fmtMs(ms) {
  if (!Number.isFinite(ms)) return '-';
  return nf0.format(ms) + ' ms';
}

export function errText(e) {
  if (!e) return 'bilinmeyen hata';
  if (e.name === 'AbortError') return 'iptal edildi';
  return String(e.message || e);
}

// --- deterministik sözde rastgele veri (iki uç da aynı baytları üretir; doğrulama için) ---
export const BLOCK = 64 * 1024;

export function prngBlock(seed, k, len = BLOCK) {
  const words = Math.ceil(len / 4);
  const a = new Uint32Array(words);
  let x = (seed ^ Math.imul(k + 1, 0x9e3779b9)) | 0;
  if (x === 0) x = 0x1234567;
  for (let i = 0; i < words; i++) {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    a[i] = x;
  }
  return new Uint8Array(a.buffer, 0, len);
}

export function prngStream(total, seed) {
  let k = 0;
  let sent = 0;
  return new ReadableStream({
    pull(c) {
      if (sent >= total) {
        c.close();
        return;
      }
      const n = Math.min(BLOCK, total - sent);
      c.enqueue(prngBlock(seed, k++, n));
      sent += n;
    },
  }, { highWaterMark: 2 });
}

// Alınan parçaları beklenen sözde rastgele akışla karşılaştırır.
export class PrngVerifier {
  constructor(seed) {
    this.seed = seed;
    this.pos = 0;
    this.k = -1;
    this.block = null;
    this.ok = true;
    this.badAt = -1;
  }

  check(chunk) {
    let i = 0;
    while (i < chunk.length) {
      const k = Math.floor(this.pos / BLOCK);
      if (k !== this.k) {
        this.k = k;
        this.block = prngBlock(this.seed, k);
      }
      const off = this.pos - k * BLOCK;
      const n = Math.min(chunk.length - i, BLOCK - off);
      if (this.ok) {
        const b = this.block;
        for (let j = 0; j < n; j++) {
          if (chunk[i + j] !== b[off + j]) {
            this.ok = false;
            this.badAt = this.pos + j;
            break;
          }
        }
      }
      i += n;
      this.pos += n;
    }
    return this.ok;
  }
}

// --- küçük olay yayıcı ---
export class Emitter {
  constructor() {
    this._h = new Map();
  }

  on(ev, fn) {
    if (!this._h.has(ev)) this._h.set(ev, new Set());
    this._h.get(ev).add(fn);
    return () => this._h.get(ev)?.delete(fn);
  }

  emit(ev, ...args) {
    const hs = this._h.get(ev);
    if (!hs) return;
    for (const fn of [...hs]) {
      try {
        fn(...args);
      } catch (e) {
        console.error(e);
      }
    }
  }
}

export async function sha512b64(bytes) {
  const d = await crypto.subtle.digest('SHA-512', bytes);
  return b64Encode(new Uint8Array(d));
}

export async function sha256hex(bytes) {
  const d = await crypto.subtle.digest('SHA-256', bytes);
  return hex(new Uint8Array(d));
}

export async function readAll(stream, onChunk) {
  const reader = stream.getReader();
  const parts = [];
  let n = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    parts.push(value);
    n += value.byteLength;
    if (onChunk) onChunk(n, value);
  }
  return concat(parts);
}
