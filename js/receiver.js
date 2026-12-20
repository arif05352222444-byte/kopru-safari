// Köprü Safari — iPad tarafı (internet alıcı): veri kanalı üzerinden fetch benzeri istemci.

import { T, CHUNK, WINDOW } from './mux.js';
import { Emitter, VERSION, PROTO, toJson, fromJson, now, randomId } from './util.js';
import { log } from './log.js';

const GRANT_STEP = 64 * 1024;

export function sessionId() {
  let s = localStorage.getItem('kopru.session');
  if (!s) {
    s = randomId(16);
    localStorage.setItem('kopru.session', s);
  }
  return s;
}

async function* chunksOf(body) {
  if (!body) return;
  if (body instanceof Blob) {
    body = body.stream();
  }
  if (body instanceof ArrayBuffer) body = new Uint8Array(body);
  if (ArrayBuffer.isView(body)) {
    const u8 = new Uint8Array(body.buffer, body.byteOffset, body.byteLength);
    for (let o = 0; o < u8.length; o += CHUNK) yield u8.subarray(o, Math.min(u8.length, o + CHUNK));
    return;
  }
  if (body instanceof ReadableStream) {
    const r = body.getReader();
    for (;;) {
      const { value, done } = await r.read();
      if (done) return;
      for (let o = 0; o < value.length; o += CHUNK) yield value.subarray(o, Math.min(value.length, o + CHUNK));
    }
  }
  if (body[Symbol.asyncIterator]) {
    for await (const v of body) {
      for (let o = 0; o < v.length; o += CHUNK) yield v.subarray(o, Math.min(v.length, o + CHUNK));
    }
  }
}

export class Receiver extends Emitter {
  constructor(mux) {
    super();
    this.mux = mux;
    this.nextSid = 1;
    this.streams = new Map();
    this.peer = null;
    this.peerStats = null;
    this.rtt = null;
    this.lastPong = Date.now();
    this.stats = { rx: 0, tx: 0, reqs: 0, errs: 0 };
    this._seq = 0;
    this._off = mux.on('frame', (t, sid, p) => this._frame(t, sid, p));
    this._offClose = mux.on('close', () => this._failAll(new Error('Köprü bağlantısı kapandı')));
    mux.trySend(T.HELLO, 0, toJson({ app: 'kopru-safari', v: VERSION, proto: PROTO, role: 'receiver', ua: navigator.userAgent }));
    this.sendVis();
    this._pingTimer = setInterval(() => this._ping(), 2000);
    this._ping();
  }

  // iPhone'a bu sayfanın önde mi arka planda mı olduğunu bildir (iPhone günlüğünde görünür).
  sendVis() {
    this.mux.trySend(T.STATS, 0, toJson({ vis: document.visibilityState }));
  }

  get providerHasRelay() {
    return !!(this.peerStats?.relay ?? this.peer?.relay);
  }

  _ping() {
    const b = new Uint8Array(12);
    const dv = new DataView(b.buffer);
    dv.setUint32(0, ++this._seq);
    dv.setFloat64(4, now());
    this.mux.trySend(T.PING, 0, b);
    if (Date.now() - this.lastPong > 8000) this.emit('stall', Date.now() - this.lastPong);
  }

  _frame(type, sid, p) {
    switch (type) {
      case T.HELLO:
        try {
          this.peer = fromJson(p);
          log('iPhone:', this.peer.role, this.peer.v, this.peer.relay ? '(röle ayarlı)' : '(röle yok)');
          if (this.peer.proto !== PROTO) log('Uyarı: protokol sürümü farklı', this.peer.proto, PROTO);
          this.emit('hello', this.peer);
        } catch {
          /* yoksay */
        }
        return;
      case T.PONG: {
        const dv = new DataView(p.buffer, p.byteOffset, p.byteLength);
        if (p.byteLength >= 12) {
          const rtt = now() - dv.getFloat64(4);
          this.rtt = this.rtt == null ? rtt : this.rtt * 0.7 + rtt * 0.3;
          this.lastPong = Date.now();
          this.emit('rtt', rtt, this.rtt);
        }
        return;
      }
      case T.STATS:
        try {
          this.peerStats = fromJson(p);
          this.emit('peerstats', this.peerStats);
        } catch {
          /* yoksay */
        }
        return;
      default:
        break;
    }
    const st = this.streams.get(sid);
    if (!st) return;
    if (type === T.RES_HEAD) {
      const h = fromJson(p);
      st.head = h;
      st.resolve({
        status: h.s, statusText: h.st, headers: h.h || [], url: h.u, redirected: !!h.r, body: st.stream, sid,
        header(name) {
          const n = name.toLowerCase();
          const f = (h.h || []).find(([k]) => String(k).toLowerCase() === n);
          return f ? f[1] : null;
        },
      });
    } else if (type === T.RES_BODY) {
      st.received += p.byteLength;
      this.stats.rx += p.byteLength;
      try {
        st.ctrl.enqueue(p);
      } catch {
        /* akış iptal edilmiş */
      }
    } else if (type === T.RES_END) {
      try {
        st.ctrl.close();
      } catch {
        /* yoksay */
      }
      this.streams.delete(sid);
    } else if (type === T.ERR) {
      let msg = 'iPhone tarafında hata';
      try {
        msg = fromJson(p).e || msg;
      } catch {
        /* yoksay */
      }
      this.stats.errs++;
      const e = new Error(msg);
      if (!st.head) st.reject(e);
      else {
        try {
          st.ctrl.error(e);
        } catch {
          /* yoksay */
        }
      }
      this.streams.delete(sid);
    }
  }

  _grant(st) {
    const queued = WINDOW - (st.ctrl.desiredSize ?? 0);
    const consumed = st.received - Math.max(0, queued);
    const target = consumed + WINDOW;
    const delta = target - st.granted;
    if (delta >= GRANT_STEP && this.mux.open && this.streams.has(st.sid)) {
      const b = new Uint8Array(4);
      new DataView(b.buffer).setUint32(0, delta);
      if (this.mux.trySend(T.CREDIT, st.sid, b)) st.granted += delta;
    }
  }

  _failAll(e) {
    for (const st of this.streams.values()) {
      if (!st.head) st.reject(e);
      else {
        try {
          st.ctrl.error(e);
        } catch {
          /* yoksay */
        }
      }
    }
    this.streams.clear();
  }

  // fetch benzeri istek. mode: 'auto' | 'direct' | 'relay'
  async fetch({ method = 'GET', url, headers = [], body = null, mode = 'auto', cache, signal } = {}) {
    if (!this.mux.open) throw new Error('Köprü bağlı değil');
    const sid = this.nextSid;
    this.nextSid += 2;
    this.stats.reqs++;
    const st = { sid, received: 0, granted: WINDOW, head: null, ctrl: null };
    st.stream = new ReadableStream({
      start: (c) => {
        st.ctrl = c;
      },
      pull: () => this._grant(st),
      cancel: () => {
        if (this.streams.has(sid)) {
          this.mux.trySend(T.CANCEL, sid);
          this.streams.delete(sid);
        }
      },
    }, { highWaterMark: WINDOW, size: (c) => c.byteLength });
    const headPromise = new Promise((resolve, reject) => {
      st.resolve = resolve;
      st.reject = reject;
    });
    this.streams.set(sid, st);
    if (signal) {
      const abort = () => {
        if (this.streams.has(sid)) {
          this.mux.trySend(T.CANCEL, sid);
          this.streams.delete(sid);
          const e = new DOMException('iptal', 'AbortError');
          if (!st.head) st.reject(e);
          else {
            try {
              st.ctrl.error(e);
            } catch {
              /* yoksay */
            }
          }
        }
      };
      if (signal.aborted) abort();
      else signal.addEventListener('abort', abort, { once: true });
    }
    const meta = { m: method, u: url, h: headers, mode, w: WINDOW, b: !!body, s: sessionId() };
    if (cache) meta.c = cache;
    await this.mux.send(T.REQ, sid, toJson(meta));
    if (body) {
      (async () => {
        try {
          for await (const c of chunksOf(body)) {
            if (!this.streams.has(sid)) return;
            await this.mux.send(T.REQ_BODY, sid, c);
            this.stats.tx += c.byteLength;
          }
          if (this.streams.has(sid)) await this.mux.send(T.REQ_END, sid);
        } catch (e) {
          log('Gövde gönderilemedi:', e.message);
          if (!st.head) st.reject(e);
        }
      })();
    }
    return headPromise;
  }

  dispose() {
    clearInterval(this._pingTimer);
    this._off();
    this._offClose();
    this._failAll(new Error('Köprü kapatıldı'));
  }
}
