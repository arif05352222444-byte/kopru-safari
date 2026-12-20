// Köprü Safari — iPad'deki deneysel tarayıcı (sayfa tarafı).
// Servis çalışanından gelen istekleri köprü üzerinden iPhone'a iletir.

import { log } from './log.js';
import { errText } from './util.js';

let getReceiver = () => null;
let getMode = () => 'auto';
const stats = { requests: 0, bytes: 0, errors: 0 };

export function browserStats() {
  return { ...stats };
}

export async function initServiceWorker(role, onUpdate) {
  if (!('serviceWorker' in navigator)) {
    log('Servis çalışanı desteklenmiyor');
    return null;
  }
  // İlk ziyarette denetleyici yokken gelen devralma "güncelleme" değildir.
  const hadController = !!navigator.serviceWorker.controller;
  try {
    const reg = await navigator.serviceWorker.register('sw.js', { scope: './' });
    await navigator.serviceWorker.ready;
    const hello = () => navigator.serviceWorker.controller?.postMessage({ k: 'hello', role });
    hello();
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      hello();
      if (hadController && onUpdate) onUpdate();
    });
    setInterval(hello, 15000);
    return reg;
  } catch (e) {
    log('Servis çalışanı kaydedilemedi:', e.message);
    return null;
  }
}

export function attachBridge(receiverGetter, modeGetter) {
  getReceiver = receiverGetter;
  getMode = modeGetter;
  if (!('serviceWorker' in navigator)) return;
  navigator.serviceWorker.addEventListener('message', (e) => {
    const d = e.data;
    if (d && d.k === 'req' && e.ports && e.ports[0]) serve(d, e.ports[0]);
    else if (d && d.k === 'version') log('Servis çalışanı sürümü:', d.v);
  });
  // addEventListener tek başına mesaj kuyruğunu açmayabilir (Safari); açıkça başlat.
  navigator.serviceWorker.startMessages?.();
}

async function serve(d, port) {
  const rx = getReceiver();
  let reader = null;
  let cancelled = false;
  let wanted = 0;
  let pumping = false;
  stats.requests++;
  const pump = async () => {
    if (pumping || !reader) return;
    pumping = true;
    try {
      while (wanted > 0 && !cancelled) {
        wanted--;
        const { value, done } = await reader.read();
        if (done) {
          port.postMessage({ k: 'end' });
          cancelled = true;
          break;
        }
        stats.bytes += value.byteLength;
        port.postMessage({ k: 'chunk', d: value });
      }
    } catch (e) {
      stats.errors++;
      port.postMessage({ k: 'err', e: errText(e) });
      cancelled = true;
    } finally {
      pumping = false;
    }
  };
  port.onmessage = (ev) => {
    const m = ev.data || {};
    if (m.k === 'pull') {
      wanted++;
      pump();
    } else if (m.k === 'cancel') {
      cancelled = true;
      reader?.cancel().catch(() => {});
    }
  };
  if (!rx) {
    stats.errors++;
    port.postMessage({ k: 'err', e: 'Köprü bağlı değil' });
    return;
  }
  try {
    const headers = (d.h || []).filter(([k]) => k !== 'user-agent');
    headers.push(['user-agent', navigator.userAgent]);
    if (!headers.some(([k]) => k === 'accept-language')) headers.push(['accept-language', (navigator.languages || ['tr-TR']).join(',')]);
    const res = await rx.fetch({ method: d.m, url: d.u, headers, body: d.body || null, mode: getMode() });
    port.postMessage({ k: 'head', s: res.status, st: res.statusText, h: res.headers, u: res.url });
    reader = res.body.getReader();
    if (cancelled) {
      reader.cancel().catch(() => {});
      return;
    }
    pump();
  } catch (e) {
    stats.errors++;
    log('Tarayıcı isteği başarısız:', d.m, d.u.slice(0, 80), errText(e));
    port.postMessage({ k: 'err', e: errText(e) });
  }
}

// Kullanıcının yazdığını adrese çevir (adres değilse arama).
export function toUrl(input) {
  const s = String(input || '').trim();
  if (!s) return null;
  if (/^https?:\/\//i.test(s)) return s;
  if (/^[\w-]+(\.[\w-]+)+(:\d+)?(\/.*)?$/.test(s)) return 'https://' + s;
  return 'https://html.duckduckgo.com/html/?q=' + encodeURIComponent(s);
}

export function gatewayUrl(url) {
  return new URL('g/?u=' + encodeURIComponent(url), document.baseURI).href;
}
