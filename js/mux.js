// Köprü Safari — tek veri kanalı üzerinde çoklu akış (çoğullama) ve geri basınç.
//
// Çerçeve: [tip u8][akış no u32][yük]. Gövdeler en fazla 16 KB parçalar halinde
// gider. Gönderici, kanalın tamponu dolunca (bufferedAmount) bekler; alıcı her
// akış için "kredi" verir, böylece yavaş tüketilen bir akış belleği doldurmaz.

import { Emitter } from './util.js';
import { log } from './log.js';

export const T = {
  HELLO: 1,
  REQ: 2,
  REQ_BODY: 3,
  REQ_END: 4,
  RES_HEAD: 5,
  RES_BODY: 6,
  RES_END: 7,
  ERR: 8,
  CANCEL: 9,
  CREDIT: 10,
  PING: 11,
  PONG: 12,
  STATS: 13,
};

export const CHUNK = 16 * 1024;
export const WINDOW = 1024 * 1024;
const HDR = 5;

export class Mux extends Emitter {
  // Küçük kuyruk: ölçümde 1 MB/256 KB eşikleri ilk büyük aktarımda ~3,5 sn duraklamaya ve
  // yük altında ~38 ms ek gecikmeye yol açtı; 256 KB/64 KB'ta duraklama yok, gecikme ~15 ms,
  // aktarım hızı aynı (tests/e2e.py ile Chromium'da ölçüldü).
  constructor(dc, { high = 256 * 1024, low = 64 * 1024 } = {}) {
    super();
    this.dc = dc;
    this.high = high;
    this.low = low;
    this.waiters = [];
    this.closed = false;
    this.tx = 0;
    this.rx = 0;
    this._chain = null;
    dc.binaryType = 'arraybuffer';
    dc.bufferedAmountLowThreshold = low;
    this._onLow = () => this._wake();
    this._onMsg = (e) => this._onMessage(e.data);
    this._onClose = () => this._closed('kanal kapandı');
    dc.addEventListener('bufferedamountlow', this._onLow);
    dc.addEventListener('message', this._onMsg);
    dc.addEventListener('close', this._onClose);
    // Olay kaçarsa diye yedek yoklama.
    this._poll = setInterval(() => {
      if (this.waiters.length && this.dc.bufferedAmount <= this.low) this._wake();
      if (this.dc.readyState === 'closed' && !this.closed) this._closed('kanal kapandı');
    }, 50);
  }

  get open() {
    return !this.closed && this.dc.readyState === 'open';
  }

  _frame(type, sid, payload) {
    const n = payload ? payload.byteLength : 0;
    const b = new Uint8Array(HDR + n);
    b[0] = type;
    b[1] = (sid >>> 24) & 0xff;
    b[2] = (sid >>> 16) & 0xff;
    b[3] = (sid >>> 8) & 0xff;
    b[4] = sid & 0xff;
    if (n) b.set(payload instanceof Uint8Array ? payload : new Uint8Array(payload), HDR);
    return b;
  }

  // Tampon doluysa bekleyerek gönder (veri için).
  async send(type, sid, payload) {
    while (this.open && this.dc.bufferedAmount > this.high) {
      await new Promise((r) => this.waiters.push(r));
    }
    this.sendNow(type, sid, payload);
  }

  // Beklemeden gönder (denetim çerçeveleri için).
  sendNow(type, sid, payload) {
    if (!this.open) throw new Error('Köprü kanalı kapalı');
    const f = this._frame(type, sid, payload);
    this.dc.send(f);
    this.tx += f.byteLength;
  }

  trySend(type, sid, payload) {
    try {
      this.sendNow(type, sid, payload);
      return true;
    } catch {
      return false;
    }
  }

  _wake() {
    const w = this.waiters;
    this.waiters = [];
    for (const f of w) f();
  }

  _onMessage(data) {
    if (data instanceof ArrayBuffer) {
      if (this._chain) this._chain = this._chain.then(() => this._dispatch(data));
      else this._dispatch(data);
      return;
    }
    if (typeof Blob !== 'undefined' && data instanceof Blob) {
      // binaryType desteklenmezse sırayı korumak için zincirle.
      const p = this._chain || Promise.resolve();
      this._chain = p.then(() => data.arrayBuffer()).then((b) => this._dispatch(b));
    }
  }

  _dispatch(buf) {
    const b = new Uint8Array(buf);
    if (b.length < HDR) return;
    this.rx += b.length;
    const sid = ((b[1] << 24) | (b[2] << 16) | (b[3] << 8) | b[4]) >>> 0;
    this.emit('frame', b[0], sid, b.subarray(HDR));
  }

  _closed(why) {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this._poll);
    log('Çoğullayıcı kapandı:', why);
    this._wake();
    this.emit('close', why);
  }

  close() {
    this.dc.removeEventListener('bufferedamountlow', this._onLow);
    this.dc.removeEventListener('message', this._onMsg);
    this.dc.removeEventListener('close', this._onClose);
    this._closed('kapatıldı');
    try {
      this.dc.close();
    } catch {
      /* yoksay */
    }
  }
}
