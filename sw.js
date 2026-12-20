/* Köprü Safari — servis çalışanı.
 *
 * 1) Uygulama kabuğunu önbellekte tutar: iPad'in interneti yokken de sayfa açılır.
 * 2) Deneysel tarayıcı: g/?u=<adres> altında açılan belgelerin ve bu belgelerden
 *    yapılan TÜM isteklerin (resim, stil, betik, fetch) iPad'deki köprü sayfasına
 *    iletilip veri kanalı üzerinden iPhone'a gönderilmesini sağlar.
 */

const VERSION = '0.2.3';
const SHELL_CACHE = 'kopru-kabuk-' + VERSION;
const SHELL = [
  './', './index.html', './app.css', './manifest.webmanifest', './inject.js',
  './js/app.js', './js/util.js', './js/log.js', './js/signal.js', './js/qr.js', './js/link.js',
  './js/mux.js', './js/provider.js', './js/receiver.js', './js/speed.js', './js/browser.js',
  './js/wakelock.js', './js/bgaudio.js', './vendor/jsQR.js', './vendor/qrcode.js',
  './icons/icon-192.png', './icons/icon-512.png', './icons/apple-touch-icon.png',
];

const SCOPE = self.registration.scope; // sonu '/' ile biter
const GW = SCOPE + 'g/';
const INJECT = SCOPE + 'inject.js';

self.addEventListener('install', (e) => {
  // HTTP önbelleğini atla: yeni sürümde eski dosyalar önbelleğe girmesin.
  e.waitUntil(caches.open(SHELL_CACHE).then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) {
      if (k.startsWith('kopru-kabuk-') && k !== SHELL_CACHE) await caches.delete(k);
    }
    await self.clients.claim();
  })());
});

let ownerId = null;
const bypass = new Set(); // Köprü uygulamasının üst sayfaları: istekleri olduğu gibi ağa gider
const proxied = new Map(); // vekil belge istemci kimliği -> gerçek adres

self.addEventListener('message', (e) => {
  const d = e.data || {};
  const id = e.source && e.source.id;
  if (d.k === 'hello' && id) {
    bypass.add(id);
    if (d.role === 'receiver') ownerId = id;
    e.source.postMessage({ k: 'version', v: VERSION });
  }
});

// ------------------------------------------------------------------ yönlendirme

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);
  const same = url.origin === self.location.origin;
  if (same && url.href.startsWith(GW)) {
    event.respondWith(gateway(event));
    return;
  }
  if (event.clientId && bypass.has(event.clientId)) {
    if (same && url.href.startsWith(SCOPE) && req.method === 'GET') event.respondWith(shell(req));
    return; // ağa olduğu gibi
  }
  if (same && url.href.startsWith(SCOPE) && req.mode === 'navigate') {
    event.respondWith(shell(req));
    return;
  }
  if (event.clientId && proxied.has(event.clientId)) {
    event.respondWith(proxiedRequest(event, proxied.get(event.clientId)));
    return;
  }
  event.respondWith(route(event));
});

// İstemci tanınmıyorsa (ör. servis çalışanı yeniden başladı) eşzamansız karar ver.
async function route(event) {
  const req = event.request;
  const url = new URL(req.url);
  const client = event.clientId ? await self.clients.get(event.clientId) : null;
  const real = client ? realOf(client.url) : null;
  if (real) {
    proxied.set(client.id, real);
    return proxiedRequest(event, real);
  }
  if (url.origin === self.location.origin && url.href.startsWith(SCOPE) && req.method === 'GET') return shell(req);
  return fetch(req);
}

async function proxiedRequest(event, real) {
  const req = event.request;
  const url = new URL(req.url);
  if (url.href === INJECT) return shell(req);
  let target = url.href;
  if (url.origin === self.location.origin) {
    // Betik "location.origin + '/yol'" kullanmış: gerçek siteye eşle.
    target = new URL(url.pathname + url.search, real).href;
  }
  try {
    const r = await bridge(req, target, real);
    return makeResponse(r, req);
  } catch (e) {
    return new Response('', { status: 502, statusText: 'Kopru' });
  }
}

function remember(id, real) {
  if (!id) return;
  proxied.set(id, real);
  if (proxied.size > 64) {
    (async () => {
      for (const k of [...proxied.keys()]) if (!(await self.clients.get(k))) proxied.delete(k);
    })();
  }
}

async function shell(req) {
  const c = await caches.open(SHELL_CACHE);
  const hit = await c.match(req, { ignoreSearch: true });
  if (hit) return hit;
  try {
    return await fetch(req);
  } catch (e) {
    const idx = await c.match('./index.html');
    if (idx && req.mode === 'navigate') return idx;
    return new Response('Çevrimdışı', { status: 503 });
  }
}

function realOf(clientUrl) {
  if (!clientUrl || !clientUrl.startsWith(GW)) return null;
  try {
    const u = new URL(clientUrl).searchParams.get('u');
    return u && /^https?:\/\//i.test(u) ? u : null;
  } catch {
    return null;
  }
}

// ------------------------------------------------------------------ köprüye iletme

async function findOwner() {
  if (ownerId) {
    const c = await self.clients.get(ownerId);
    if (c) return c;
  }
  const all = await self.clients.matchAll({ type: 'window' });
  return all.find((c) => (c.frameType === undefined || c.frameType === 'top-level') && !c.url.startsWith(GW)) || null;
}

const FWD = new Set(['accept', 'accept-language', 'content-type', 'range', 'if-none-match', 'if-modified-since', 'if-range', 'cache-control', 'pragma', 'x-requested-with', 'authorization']);

async function bridge(req, target, referer) {
  const owner = await findOwner();
  if (!owner) throw new Error('Köprü sayfası açık değil');
  const headers = [];
  for (const [k, v] of req.headers) if (FWD.has(k)) headers.push([k, v]);
  if (referer) {
    headers.push(['referer', referer]);
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      try {
        headers.push(['origin', new URL(referer).origin]);
      } catch { /* yoksay */ }
    }
  }
  let body = null;
  if (req.method !== 'GET' && req.method !== 'HEAD') body = await req.arrayBuffer();
  const ch = new MessageChannel();
  const port = ch.port1;
  let ctrl = null;
  let headDone = false;
  const stream = new ReadableStream({
    start(c) { ctrl = c; },
    pull() { port.postMessage({ k: 'pull' }); },
    cancel() { port.postMessage({ k: 'cancel' }); },
  }, { highWaterMark: 4 });
  const head = new Promise((resolve, reject) => {
    port.onmessage = (e) => {
      const d = e.data;
      if (d.k === 'head') {
        headDone = true;
        resolve({ status: d.s, statusText: d.st, headers: d.h || [], url: d.u, body: stream });
      } else if (d.k === 'chunk') {
        try { ctrl.enqueue(new Uint8Array(d.d)); } catch { /* iptal */ }
      } else if (d.k === 'end') {
        try { ctrl.close(); } catch { /* yoksay */ }
        port.close();
      } else if (d.k === 'err') {
        const err = new Error(d.e);
        if (!headDone) reject(err);
        else try { ctrl.error(err); } catch { /* yoksay */ }
        port.close();
      }
    };
  });
  owner.postMessage({ k: 'req', m: req.method, u: target, h: headers, body, dest: req.destination }, body ? [ch.port2, body] : [ch.port2]);
  return head;
}

const DROP = new Set([
  'content-encoding', 'content-length', 'transfer-encoding', 'connection', 'keep-alive', 'set-cookie',
  'content-security-policy', 'content-security-policy-report-only', 'x-frame-options',
  'cross-origin-opener-policy', 'cross-origin-embedder-policy', 'cross-origin-resource-policy',
  'strict-transport-security', 'clear-site-data', 'alt-svc', 'report-to', 'nel', 'permissions-policy',
  'access-control-allow-origin', 'access-control-allow-credentials', 'access-control-expose-headers',
]);

function respHeaders(list) {
  const h = new Headers();
  for (const [k, v] of list) {
    const n = String(k).toLowerCase();
    if (DROP.has(n)) continue;
    try { h.append(n, v); } catch { /* geçersiz başlık */ }
  }
  return h;
}

function makeResponse(r, req) {
  const h = respHeaders(r.headers);
  if (req.mode === 'cors') {
    h.set('access-control-allow-origin', self.location.origin);
    h.set('access-control-allow-credentials', 'true');
    const names = [...h.keys()].filter((n) => !n.startsWith('access-control-'));
    if (names.length) h.set('access-control-expose-headers', names.join(', '));
  }
  let status = r.status;
  if (!(status >= 200 && status <= 599)) status = 502;
  const nullBody = [101, 103, 204, 205, 304].includes(status) || req.method === 'HEAD';
  if (nullBody) {
    r.body.cancel().catch(() => {});
    return new Response(null, { status, statusText: r.statusText || '', headers: h });
  }
  return new Response(r.body, { status, statusText: r.statusText || '', headers: h });
}

// ------------------------------------------------------------------ belge (gezinme) kapısı

async function gateway(event) {
  const req = event.request;
  const target = new URL(req.url).searchParams.get('u');
  const isNav = req.mode === 'navigate';
  if (!target || !/^https?:\/\//i.test(target)) {
    return isNav ? page('Geçersiz adres', 'Adres http:// veya https:// ile başlamalı.') : new Response('', { status: 400 });
  }
  try {
    const client = event.clientId ? await self.clients.get(event.clientId) : null;
    const r = await bridge(req, target, isNav ? null : realOf(client?.url));
    if (isNav) remember(event.resultingClientId, r.url || target);
    const ct = (r.headers.find(([k]) => String(k).toLowerCase() === 'content-type') || [])[1] || '';
    if (isNav && (/text\/html|application\/xhtml\+xml/i.test(ct) || !ct) && req.method !== 'HEAD') {
      return await injectHtml(r, ct);
    }
    return makeResponse(r, req);
  } catch (e) {
    return isNav
      ? page('Sayfa açılamadı', `${escapeHtml(target)}<br><br>${escapeHtml(e.message || String(e))}<br><br>Köprü bağlı mı? Genel siteler için iPhone'da röle ayarlı olmalı.`)
      : new Response('', { status: 502, statusText: 'Kopru' });
  }
}

const latin1 = (b) => {
  let s = '';
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000));
  return s;
};

function concatBytes(a, b) {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

async function injectHtml(r, contentType) {
  const reader = r.body.getReader();
  const finalUrl = r.url;
  let buf = new Uint8Array(0);
  let ended = false;
  while (buf.length < 65536) {
    const { value, done } = await reader.read();
    if (done) {
      ended = true;
      break;
    }
    buf = concatBytes(buf, value);
    const t = latin1(buf);
    if (/<head(\s[^>]*)?>/i.test(t) || /<body[\s>]/i.test(t)) break;
  }
  const s = latin1(buf);
  let at = 0;
  let m = /<head(\s[^>]*)?>/i.exec(s);
  if (m) at = m.index + m[0].length;
  else if ((m = /<html(\s[^>]*)?>/i.exec(s))) at = m.index + m[0].length;
  else if ((m = /<!doctype[^>]*>/i.exec(s))) at = m.index + m[0].length;
  else if (s.charCodeAt(0) === 0xef && s.charCodeAt(1) === 0xbb && s.charCodeAt(2) === 0xbf) at = 3;
  let base = finalUrl;
  const bm = /<base\s[^>]*href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(s);
  if (bm) {
    try {
      base = new URL(bm[1] ?? bm[2] ?? bm[3], finalUrl).href;
    } catch { /* yoksay */ }
  }
  // Eklenen etiketler <meta charset> taramasını (ilk 1024 bayt) kaydırabilir; karakter
  // kümesini belgeden okuyup HTTP başlığına koy (başlık meta etiketinden önceliklidir).
  const h = respHeaders(r.headers);
  let charset = (/charset\s*=\s*["']?([\w.:-]+)/i.exec(contentType) || [])[1];
  if (!charset) {
    const cm = /<meta[^>]+charset\s*=\s*["']?\s*([\w.:-]+)/i.exec(s.slice(0, 8192));
    if (cm) charset = cm[1];
  }
  if (charset) h.set('content-type', 'text/html; charset=' + charset);
  else if (!h.has('content-type')) h.set('content-type', 'text/html');
  const inj = new TextEncoder().encode(`<base href="${escapeHtml(base)}"><script src="${escapeHtml(INJECT)}"></script>`);
  const stream = new ReadableStream({
    start(c) {
      c.enqueue(buf.subarray(0, at));
      c.enqueue(inj);
      c.enqueue(buf.subarray(at));
      if (ended) c.close();
    },
    async pull(c) {
      if (ended) return;
      const { value, done } = await reader.read();
      if (done) {
        ended = true;
        c.close();
      } else c.enqueue(value);
    },
    cancel() {
      reader.cancel().catch(() => {});
    },
  });
  const status = r.status >= 200 && r.status <= 599 ? r.status : 502;
  return new Response(stream, { status, statusText: r.statusText || '', headers: h });
}

function page(title, html) {
  const doc = `<!doctype html><html lang="tr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(title)}</title><style>body{font:16px -apple-system,system-ui,sans-serif;padding:24px;color:#222}h1{font-size:20px}</style></head>
<body><h1>${escapeHtml(title)}</h1><p>${html}</p><p><a href="javascript:location.reload()">Tekrar dene</a></p></body></html>`;
  return new Response(doc, { status: 502, headers: { 'content-type': 'text/html; charset=utf-8' } });
}
