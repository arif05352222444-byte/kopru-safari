// Köprü Safari — iPhone tarafı (internet sağlayıcı).
//
// iPad'den gelen istekleri iPhone'daki Safari'nin kendi ağ erişimiyle yerine
// getirir ve yanıtı veri kanalından geri akıtır. Üç yol vardır:
//   kopru:...      iç uç noktalar (ölçüm/ping; internete çıkmaz)
//   doğrudan       iPhone Safari fetch() — yalnızca CORS izni veren adresler
//   röle           kullanıcının kendi röle sunucusu (kopru-role) üzerinden; her site

import { T, CHUNK, WINDOW } from './mux.js';
import {
  Emitter, VERSION, PROTO, utf8, fromUtf8, toJson, fromJson, concat, u32be, readU32,
  prngStream, errText, now,
} from './util.js';
import { log } from './log.js';

// Doğrudan kipte ön kontrol (preflight) gerektirmeyen başlıklar.
const DIRECT_HEADERS = new Set(['accept', 'accept-language', 'content-language', 'content-type']);

export function loadRelay() {
  try {
    const r = JSON.parse(localStorage.getItem('kopru.relay') || 'null');
    if (r && r.url && r.token) return r;
  } catch {
    /* yoksay */
  }
  return null;
}

export function saveRelay(cfg) {
  if (!cfg) localStorage.removeItem('kopru.relay');
  else localStorage.setItem('kopru.relay', JSON.stringify({ url: cfg.url, token: cfg.token }));
}

// QR / bağlantı içeriğinden röle ayarı çıkar: "KR1{json}" veya "...#role={json}".
export function parseRelayConfig(text) {
  let s = String(text || '').trim();
  const i = s.indexOf('#role=');
  if (i >= 0) s = decodeURIComponent(s.slice(i + 6));
  else if (s.startsWith('KR1')) s = s.slice(3);
  const j = JSON.parse(s);
  const url = String(j.u || j.url || '').replace(/\/+$/, '');
  const token = String(j.t || j.token || '');
  if (!/^https?:\/\//i.test(url) || token.length < 16) throw new Error('Röle ayarı eksik veya hatalı');
  return { url, token };
}

// ---------------------------------------------------------------- röle istemcisi

class RelayParser {
  constructor(reader, onBytes) {
    this.r = reader;
    this.buf = new Uint8Array(0);
    this.onBytes = onBytes;
  }

  async need(n) {
    while (this.buf.length < n) {
      const { value, done } = await this.r.read();
      if (done) return false;
      this.onBytes(value.byteLength);
      this.buf = this.buf.length ? concat([this.buf, value]) : value;
    }
    return true;
  }

  take(n) {
    const out = this.buf.subarray(0, n);
    this.buf = this.buf.subarray(n);
    return out;
  }

  async head() {
    if (!(await this.need(8))) throw new Error('Röle yanıtı boş');
    if (fromUtf8(this.take(4)) !== 'KRS1') throw new Error('Röle yanıtı tanınmadı (sürüm uyumsuz?)');
    const n = readU32(this.take(4));
    if (n > 1 << 20 || !(await this.need(n))) throw new Error('Röle başlığı bozuk');
    return fromJson(this.take(n));
  }

  body() {
    const self = this;
    return new ReadableStream({
      async pull(c) {
        if (!(await self.need(4))) {
          c.error(new Error('Röle akışı yarıda kesildi'));
          return;
        }
        const n = readU32(self.take(4));
        if (n === 0) {
          if (!(await self.need(1))) {
            c.error(new Error('Röle akışı yarıda kesildi'));
            return;
          }
          const status = self.take(1)[0];
          if (status === 0) {
            c.close();
            return;
          }
          let msg = 'kaynak hatası';
          if (await self.need(4)) {
            const el = readU32(self.take(4));
            if (el < 65536 && (await self.need(el))) {
              try {
                msg = fromJson(self.take(el)).e || msg;
              } catch {
                /* yoksay */
              }
            }
          }
          c.error(new Error('Kaynak akışı hatayla bitti: ' + msg));
          return;
        }
        if (n > 16 << 20 || !(await self.need(n))) {
          c.error(new Error('Röle akışı yarıda kesildi'));
          return;
        }
        c.enqueue(self.take(n));
      },
      cancel() {
        self.r.cancel().catch(() => {});
      },
    });
  }
}

export async function relayRequest(cfg, meta, bodyParts, signal, stats) {
  const j = toJson({ t: cfg.token, m: meta.m || 'GET', u: meta.u, h: meta.h || [], s: meta.s || '' });
  const blob = new Blob([utf8('KRQ1'), u32be(j.length), j, ...bodyParts]);
  if (stats) stats.netTx += blob.size;
  // Türsüz Blob gövde: Content-Type gönderilmez -> "basit istek", ön kontrol yok.
  const r = await fetch(cfg.url + '/r', {
    method: 'POST', body: blob, mode: 'cors', credentials: 'omit', cache: 'no-store',
    referrerPolicy: 'no-referrer', signal,
  });
  if (r.status === 401) throw new Error('Röle belirteci hatalı (401)');
  if (r.status === 429) throw new Error('Röle meşgul (429): çok fazla eşzamanlı istek');
  if (!r.ok) {
    let t = '';
    try {
      t = (await r.text()).slice(0, 200);
    } catch {
      /* yoksay */
    }
    throw new Error(`Röle hatası HTTP ${r.status} ${t}`);
  }
  const p = new RelayParser(r.body.getReader(), (n) => {
    if (stats) stats.netRx += n;
  });
  const h = await p.head();
  if (h.e) throw new Error('Röle: ' + h.e);
  return { status: h.s, statusText: h.st || '', headers: h.h || [], url: h.u || meta.u, redirected: !!h.r, body: p.body() };
}

export async function relayPing(cfg) {
  const t0 = now();
  const res = await relayRequest(cfg, { m: 'GET', u: 'kopru-relay:ping' }, [], undefined, null);
  const reader = res.body.getReader();
  const parts = [];
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    parts.push(value);
  }
  const info = fromJson(concat(parts));
  return { ms: now() - t0, info };
}

// ---------------------------------------------------------------- sağlayıcı

export class Provider extends Emitter {
  constructor(mux) {
    super();
    this.mux = mux;
    this.streams = new Map();
    this.peer = null;
    this.lastPing = Date.now();
    this.stats = { netRx: 0, netTx: 0, linkTx: 0, linkRx: 0, reqs: 0, errs: 0, active: 0, encRx: 0 };
    this._off = mux.on('frame', (t, sid, p) => this._frame(t, sid, p));
    this._offClose = mux.on('close', () => this._abortAll());
    this._observeResources();
    this.hello();
    this._statsTimer = setInterval(() => this.sendStats(), 1000);
  }

  relay() {
    return loadRelay();
  }

  info() {
    return { app: 'kopru-safari', v: VERSION, proto: PROTO, role: 'provider', ua: navigator.userAgent, relay: !!this.relay() };
  }

  hello() {
    this.mux.trySend(T.HELLO, 0, toJson(this.info()));
  }

  sendStats(extra = {}) {
    const s = this.stats;
    this.mux.trySend(T.STATS, 0, toJson({
      ...s,
      vis: document.visibilityState,
      relay: !!this.relay(),
      ...extra,
      ...(this.extraStats ? this.extraStats() : {}),
    }));
  }

  // iPhone'un hücresel hattan gerçekten indirdiği (sıkıştırılmış) bayt; röle Timing-Allow-Origin gönderir.
  _observeResources() {
    if (typeof PerformanceObserver === 'undefined') return;
    try {
      performance.setResourceTimingBufferSize?.(1000);
      this._po = new PerformanceObserver((list) => {
        for (const e of list.getEntries()) {
          if (e.initiatorType === 'fetch' || e.initiatorType === 'other') {
            this.stats.encRx += e.encodedBodySize || 0;
          }
        }
        performance.clearResourceTimings?.();
      });
      this._po.observe({ type: 'resource', buffered: false });
    } catch {
      /* desteklenmiyor */
    }
  }

  _frame(type, sid, p) {
    switch (type) {
      case T.HELLO:
        try {
          this.peer = fromJson(p);
          log('iPad:', this.peer.role, this.peer.v);
          if (this.peer.proto !== PROTO) log('Uyarı: protokol sürümü farklı', this.peer.proto, PROTO);
          this.emit('hello', this.peer);
        } catch {
          /* yoksay */
        }
        break;
      case T.STATS:
        try {
          const j = fromJson(p);
          if (j.vis && j.vis !== this.peerVis) {
            this.peerVis = j.vis;
            log('iPad sayfası:', j.vis === 'visible' ? 'önde' : 'arka planda (iOS iPad\'deki köprüyü askıya alabilir)');
          }
        } catch {
          /* yoksay */
        }
        break;
      case T.PING:
        this.lastPing = Date.now();
        this.mux.trySend(T.PONG, sid, p);
        break;
      case T.REQ: {
        let meta;
        try {
          meta = fromJson(p);
        } catch {
          this.mux.trySend(T.ERR, sid, toJson({ e: 'istek okunamadı' }));
          return;
        }
        const st = {
          sid, meta, chunks: [], bodyBytes: 0, credit: meta.w || WINDOW, wait: null,
          ac: new AbortController(), cancelled: false, t0: now(),
        };
        this.streams.set(sid, st);
        this.stats.reqs++;
        if (!meta.b) this._run(st);
        break;
      }
      case T.REQ_BODY: {
        const st = this.streams.get(sid);
        if (!st) return;
        st.bodyBytes += p.byteLength;
        this.stats.linkRx += p.byteLength;
        if (st.meta.u !== 'kopru:sink') st.chunks.push(p);
        break;
      }
      case T.REQ_END: {
        const st = this.streams.get(sid);
        if (st) this._run(st);
        break;
      }
      case T.CREDIT: {
        const st = this.streams.get(sid);
        if (!st) return;
        st.credit += readU32(p);
        this._wakeStream(st);
        break;
      }
      case T.CANCEL: {
        const st = this.streams.get(sid);
        if (!st) return;
        st.cancelled = true;
        st.ac.abort();
        this._wakeStream(st);
        break;
      }
      default:
        break;
    }
  }

  _wakeStream(st) {
    if (st.wait) {
      const w = st.wait;
      st.wait = null;
      w();
    }
  }

  _abortAll() {
    for (const st of this.streams.values()) {
      st.cancelled = true;
      st.ac.abort();
      this._wakeStream(st);
    }
  }

  async _run(st) {
    this.stats.active++;
    this.emit('activity');
    try {
      const res = await this._route(st);
      if (st.cancelled) throw new DOMException('iptal', 'AbortError');
      const head = { s: res.status, st: res.statusText || '', h: res.headers || [], u: res.url || st.meta.u, r: !!res.redirected };
      await this.mux.send(T.RES_HEAD, st.sid, toJson(head));
      if (res.body) await this._pump(st, res.body, res.countNet);
      if (!st.cancelled) await this.mux.send(T.RES_END, st.sid);
    } catch (e) {
      if (!st.cancelled) {
        this.stats.errs++;
        log('İstek hatası:', st.meta.m || 'GET', shortUrl(st.meta.u), errText(e));
        this.mux.trySend(T.ERR, st.sid, toJson({ e: errText(e) }));
      }
    } finally {
      this.stats.active--;
      this.streams.delete(st.sid);
      this.emit('activity');
    }
  }

  async _pump(st, body, countNet) {
    const reader = body.getReader();
    try {
      for (;;) {
        if (st.cancelled) {
          reader.cancel().catch(() => {});
          return;
        }
        const { value, done } = await reader.read();
        if (done) return;
        if (countNet) this.stats.netRx += value.byteLength;
        let off = 0;
        while (off < value.byteLength) {
          while (st.credit <= 0 && !st.cancelled && this.mux.open) {
            await new Promise((r) => {
              st.wait = r;
            });
          }
          if (st.cancelled || !this.mux.open) {
            reader.cancel().catch(() => {});
            return;
          }
          const n = Math.min(CHUNK, value.byteLength - off, st.credit);
          await this.mux.send(T.RES_BODY, st.sid, value.subarray(off, off + n));
          st.credit -= n;
          off += n;
          this.stats.linkTx += n;
        }
      }
    } finally {
      try {
        reader.releaseLock();
      } catch {
        /* yoksay */
      }
    }
  }

  async _route(st) {
    const m = st.meta;
    const u = String(m.u || '');
    if (u.startsWith('kopru:')) return this._builtin(st);
    let mode = m.mode || 'auto';
    const relay = this.relay();
    if (mode === 'auto') mode = relay ? 'relay' : 'direct';
    if (mode === 'relay') {
      if (!relay) throw new Error('iPhone\'da röle ayarlı değil');
      return relayRequest(relay, m, st.chunks, st.ac.signal, this.stats);
    }
    if (u.startsWith('kopru-relay:')) throw new Error('Bu adres yalnızca röle kipinde çalışır');
    return this._direct(st);
  }

  async _direct(st) {
    const m = st.meta;
    const method = (m.m || 'GET').toUpperCase();
    const headers = new Headers();
    for (const [k, v] of m.h || []) {
      if (DIRECT_HEADERS.has(String(k).toLowerCase())) {
        try {
          headers.set(k, v);
        } catch {
          /* yoksay */
        }
      }
    }
    const init = {
      method, headers, mode: 'cors', credentials: 'omit', redirect: 'follow',
      cache: m.c || 'default', referrerPolicy: 'no-referrer', signal: st.ac.signal,
    };
    if (st.chunks.length && method !== 'GET' && method !== 'HEAD') {
      init.body = new Blob(st.chunks);
      this.stats.netTx += st.bodyBytes;
    }
    let r;
    try {
      r = await fetch(m.u, init);
    } catch (e) {
      if (e.name === 'AbortError') throw e;
      throw new Error('Doğrudan erişim başarısız: site CORS izni vermiyor ya da ağ hatası (genel siteler için röle kipi gerekir)');
    }
    return {
      status: r.status, statusText: r.statusText, headers: [...r.headers], url: r.url,
      redirected: r.redirected, body: r.body, countNet: true,
    };
  }

  _builtin(st) {
    const u = new URL(st.meta.u);
    const name = u.pathname;
    const json = (o) => ({ status: 200, headers: [['content-type', 'application/json']], body: new Blob([toJson(o)]).stream(), countNet: false });
    if (name === 'ping') return json({ t: Date.now(), v: VERSION });
    if (name === 'info') return json(this.info());
    if (name === 'sink') return json({ bytes: st.bodyBytes, ms: Math.round(now() - st.t0) });
    if (name === 'source') {
      const n = Math.max(0, Math.min(Number(u.searchParams.get('bytes')) || 0, 2 ** 32));
      const seed = Number(u.searchParams.get('seed')) >>> 0;
      return { status: 200, headers: [['content-type', 'application/octet-stream']], body: prngStream(n, seed), countNet: false };
    }
    throw new Error('Bilinmeyen iç adres: ' + st.meta.u);
  }

  dispose() {
    clearInterval(this._statsTimer);
    this._off();
    this._offClose();
    this._abortAll();
    try {
      this._po?.disconnect();
    } catch {
      /* yoksay */
    }
  }
}

export function shortUrl(u) {
  try {
    const x = new URL(u);
    if (x.protocol === 'http:' || x.protocol === 'https:') return x.host + (x.pathname.length > 30 ? x.pathname.slice(0, 30) + '…' : x.pathname);
    return u.slice(0, 60);
  } catch {
    return String(u).slice(0, 60);
  }
}
