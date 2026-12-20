// Köprü Safari — arayüz ve akış yönetimi.

import { VERSION, fmtBytes, fmtRate, fmtMs, errText, sha256hex, concat, now } from './util.js';
import { log, logText, onLog } from './log.js';
import { renderQr, openCamera, closeCamera, Scanner, decodeImageUrl } from './qr.js';
import { Link } from './link.js';
import { shareNetwork, isHotspotAddress } from './signal.js';
import { Mux } from './mux.js';
import { Provider, loadRelay, saveRelay, parseRelayConfig, relayPing } from './provider.js';
import { Receiver } from './receiver.js';
import * as speed from './speed.js';
import { initServiceWorker, attachBridge, toUrl, gatewayUrl, browserStats } from './browser.js';
import { keepAwake, awake, supported as wakeSupported, onAwake } from './wakelock.js';
import { startBgAudio, stopBgAudio, active as bgActive, onBgAudio } from './bgaudio.js';

const $ = (id) => document.getElementById(id);

const S = {
  role: null,
  link: null,
  mux: null,
  rx: null,
  tx: null,
  offerSig: null,
  answerSig: null,
  facing: 'user',
  scanner: null,
  results: [],
  path: null,
  timer: null,
  relayReturn: 'scr-pair-tx',
  disconnectReason: '',
};

// ------------------------------------------------------------------ yardımcılar

function show(id) {
  for (const s of document.querySelectorAll('.screen')) s.hidden = s.id !== id;
  window.scrollTo(0, 0);
}

function status(id, text, kind = '') {
  const el = $(id);
  el.textContent = text;
  el.className = 'status' + (kind ? ' ' + kind : '');
}

function badge(text, kind) {
  const b = $('badge');
  b.textContent = text;
  b.className = 'badge ' + kind;
}

async function copy(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  }
}

function isIpad() {
  return /iPad/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
}

function isIphone() {
  return /iPhone/.test(navigator.userAgent);
}

function iosVersion() {
  const m = /OS (\d+)[._](\d+)/.exec(navigator.userAgent);
  if (m && (isIphone() || /iPad/.test(navigator.userAgent))) return `${m[1]}.${m[2]}`;
  const v = /Version\/(\d+(?:\.\d+)?)/.exec(navigator.userAgent);
  return v && isIpad() ? v[1] + ' (Safari)' : null;
}

function pathText(p) {
  if (!p || !p.local || !p.remote) return 'bilinmiyor';
  const f = (c) => `${c.address}:${c.port} (${c.type || '?'}/${c.protocol || '?'}${c.networkType ? '/' + c.networkType : ''})`;
  return `${f(p.local)}\n⇄ ${f(p.remote)}`;
}

// iki cihazın adayları aynı ağda mı? Değilse kullanıcıya ne yapacağını söyle.
function networkAdvice(ipadCands, iphoneCands) {
  const same = shareNetwork(ipadCands, iphoneCands);
  if (same !== false) return '';
  // Erişim noktası: Safari iPhone'da yalnızca hücresel adresi verir ama bağlantı iPhone'dan gelen
  // denetimlerle kurulur (20.12.2026 cihaz testi); uyarı gerekmez.
  if (ipadCands.some((c) => isHotspotAddress(c.address))) return '';
  const list = (cs) => cs.map((c) => c.address).join(', ') || '-';
  return `Farklı ağlarda görünüyorsunuz: iPad ${list(ipadCands)}, iPhone ${list(iphoneCands)}. Yine de deneniyor. `
    + 'Kurulamazsa iPad\'i iPhone\'un Kişisel Erişim Noktası\'na bağlayın ya da iki cihazı aynı Wi‑Fi\'a bağlayın.';
}

// Safari kamera izni yoksa gerçek adresi gizler (yalnızca .local adları verir).
function hiddenAddressNote(cands, camErr) {
  const notes = [];
  if (camErr) notes.push(`Kamera açılamadı (${camErr}).`);
  if (cands.length && cands.every((c) => c.address.endsWith('.local'))) {
    notes.push('Adres gizli (.local): bu sekmede kamera izni yok. Bağlanmazsa başka Köprü sekmelerini kapatın, Safari\'de adres çubuğundaki menü › Web Sitesi Ayarları › Kamera › İzin Ver deyip sayfayı yenileyin.');
  }
  return notes.join(' ');
}

function remoteHiddenNote(cands) {
  return cands.length && cands.every((c) => c.address.endsWith('.local'))
    ? 'iPad\'in adresi gizli (.local). Bağlanmazsa iPad\'de kamera iznini verip yeni kod üretin.' : '';
}

// Tanılama: bağlantı açıkken aday çiftlerini günlüğe yaz (ilk dakika 5 sn'de bir, sonra 30 sn'de bir).
function startDiag(link) {
  stopDiag();
  const t0 = Date.now();
  const tick = () => {
    if (link !== S.link) return;
    link.pairsText().then((t) => t && log('ICE:', t)).catch(() => {});
    S.diagTimer = setTimeout(tick, Date.now() - t0 < 60000 ? 5000 : 30000);
  };
  S.diagTimer = setTimeout(tick, 2000);
}

function stopDiag() {
  clearTimeout(S.diagTimer);
  S.diagTimer = null;
}

// ------------------------------------------------------------------ ortam kontrolü

function envChecks() {
  const items = [];
  const add = (ok, text) => items.push([!!ok, text]);
  add(window.isSecureContext, 'Güvenli bağlam (HTTPS)');
  add('RTCPeerConnection' in window, 'WebRTC veri kanalı');
  add(navigator.mediaDevices?.getUserMedia, 'Kamera erişimi');
  add('serviceWorker' in navigator, 'Servis çalışanı (çevrimdışı açılış, tarayıcı)');
  let streams = false;
  try {
    streams = !!new Response(new ReadableStream()).body;
  } catch {
    /* yok */
  }
  add(streams, 'Akış (ReadableStream)');
  add(wakeSupported(), 'Ekranı açık tutma (Wake Lock)');
  add('CompressionStream' in window, 'Sıkıştırma akışı');
  add(matchMedia('(display-mode: standalone)').matches || navigator.standalone, 'Ana ekran uygulaması olarak açık (isteğe bağlı)');
  const v = iosVersion();
  const ul = $('env');
  ul.innerHTML = '';
  for (const [ok, text] of items) {
    const li = document.createElement('li');
    li.className = ok ? 'y' : 'n';
    li.textContent = text;
    ul.appendChild(li);
  }
  const li = document.createElement('li');
  li.textContent = 'Sistem: ' + (v ? 'iOS/iPadOS ' + v : navigator.platform || 'bilinmiyor');
  ul.appendChild(li);
  return items;
}

// ------------------------------------------------------------------ rol

function pickRole(role) {
  S.role = role;
  localStorage.setItem('kopru.role', role);
  navigator.serviceWorker?.controller?.postMessage({ k: 'hello', role });
  if (role === 'receiver') {
    show('scr-pair-rx');
    status('rx-pair-status', 'Başlamak için “Eşleşme kodu üret”e dokunun.');
  } else {
    show('scr-pair-tx');
    status('tx-pair-status', 'iPad eşleşme kodunu gösterince “iPad kodunu okut”a dokunun.');
    relayState();
  }
}

function resetLink() {
  S.scanner?.stop();
  teardownSession();
  S.link?.close();
  S.link = null;
  S.offerSig = null;
  S.answerSig = null;
}

function newLink() {
  resetLink();
  const link = new Link();
  S.link = link;
  link.on('state', (s) => onLinkState(link, s));
  link.on('path', (p) => {
    S.path = p;
    log('Seçilen yol:', pathText(p).replace('\n', ' '));
    renderPath();
  });
  return link;
}

function onLinkState(link, s) {
  if (link !== S.link) return;
  const map = {
    idle: ['Bağlı değil', 'off'], gathering: ['Hazırlanıyor', 'mid'], offered: ['Eşleşme bekleniyor', 'mid'],
    answered: ['Eşleşme bekleniyor', 'mid'], connecting: ['Bağlanıyor', 'mid'], open: ['Bağlı', 'on'],
    unstable: ['Bağlantı zayıf', 'mid'], failed: ['Bağlantı kurulamadı', 'off'], closed: ['Bağlantı koptu', 'off'],
  };
  const [t, k] = map[s] || [s, 'mid'];
  badge(t, k);
  if (s === 'open') startDiag(link);
  if (s === 'unstable') link.pairsText().then((t) => t && log('ICE (zayıf):', t)).catch(() => {});
  if (s === 'open' && !S.mux) onConnected();
  if ((s === 'failed' || s === 'closed') && (S.mux || s === 'failed')) onDisconnected(s === 'failed' ? 'bağlantı kurulamadı ya da düştü' : 'kanal kapandı');
}

// ------------------------------------------------------------------ iPad eşleşme

async function startRxPairing() {
  S.scanner?.stop();
  $('rx-start').disabled = true;
  status('rx-pair-status', 'Kamera izni isteniyor…');
  let stream = null;
  let camErr = null;
  try {
    stream = await openCamera(S.facing);
  } catch (e) {
    camErr = errText(e);
    log('Kamera açılamadı:', camErr);
    status('rx-pair-status', 'Kamera açılamadı: ' + camErr + ' — yine de deneniyor (yanıt kodunu yapıştırabilirsiniz).', 'err');
  }
  try {
    status('rx-pair-status', 'Ağ adresleri toplanıyor…');
    const link = newLink();
    const sig = await link.makeOffer();
    S.offerSig = sig;
    const qi = renderQr($('rx-qr'), sig.qr);
    $('rx-qr-info').textContent = `QR sürüm ${qi.version}, ${sig.bytes} bayt, ${sig.cands.length} adres: ${sig.cands.map((c) => c.address).join(', ')}`;
    const note = hiddenAddressNote(sig.cands, camErr);
    if (note) status('rx-pair-status', '⚠︎ ' + note, 'warn');
    else status('rx-pair-status', 'iPhone bu QR\'ı okutsun; ardından iPhone\'un gösterdiği yanıt QR\'ını bu kameraya gösterin.');
    if (stream) startRxScanner(stream);
  } catch (e) {
    log('Teklif üretilemedi:', errText(e));
    status('rx-pair-status', errText(e), 'err');
  } finally {
    $('rx-start').disabled = false;
  }
}

function startRxScanner(stream) {
  S.scanner?.stop();
  S.scanner = new Scanner($('rx-video'));
  $('rx-video').classList.toggle('mirror', S.facing === 'user');
  S.scanner.start(stream, (text) => {
    if (!/^(K|k\.)/.test(text)) return false;
    if (S.offerSig && text === S.offerSig.qr) return false; // kendi kodunu (yansıma) görmüş
    applyAnswer(text);
    return true;
  });
}

async function applyAnswer(text) {
  try {
    await S.link.acceptAnswer(text);
    const adv = networkAdvice(S.link.localCands, S.link.remoteCands);
    if (adv) {
      log('Ağ uyarısı:', adv);
      status('rx-pair-status', '⚠︎ ' + adv, 'warn');
    } else {
      status('rx-pair-status', 'Yanıt alındı, bağlanılıyor…');
    }
    return true;
  } catch (e) {
    log('Yanıt uygulanamadı:', errText(e));
    status('rx-pair-status', errText(e), 'err');
    if (S.link?.state === 'offered' && S.scanner) {
      openCamera(S.facing).then((st) => startRxScanner(st)).catch(() => {});
    }
    return false;
  }
}

// ------------------------------------------------------------------ iPhone eşleşme

async function startTxScan() {
  $('tx-qr').hidden = true;
  $('tx-copy').hidden = true;
  $('tx-video').hidden = false;
  $('tx-qr-info').textContent = '';
  status('tx-pair-status', 'Kamera açılıyor…');
  let stream;
  try {
    stream = await openCamera('environment');
  } catch (e) {
    status('tx-pair-status', 'Kamera açılamadı: ' + errText(e), 'err');
    return;
  }
  status('tx-pair-status', 'iPad\'deki eşleşme QR\'ını kameraya gösterin.');
  S.scanner?.stop();
  S.scanner = new Scanner($('tx-video'));
  S.scanner.start(stream, (text) => {
    if (text.startsWith('KR1') || text.includes('#role=')) {
      try {
        saveRelay(parseRelayConfig(text));
        relayState();
        status('tx-pair-status', 'Röle ayarı kaydedildi. Şimdi iPad\'in eşleşme QR\'ını gösterin.', 'ok');
      } catch (e) {
        status('tx-pair-status', errText(e), 'err');
      }
      return false;
    }
    if (!/^(K|k\.)/.test(text)) return false;
    acceptOfferText(text);
    return true;
  });
}

async function acceptOfferText(text) {
  try {
    status('tx-pair-status', 'Kod okundu, yanıt hazırlanıyor…');
    // Kamera izni yoksa (kod yapıştırıldıysa) yerel adresler için izin iste.
    let camErr = null;
    try {
      await openCamera('environment');
    } catch (e) {
      camErr = errText(e);
      log('Kamera izni yok; yalnızca .local adresleri kullanılabilir:', camErr);
    }
    const link = newLink();
    const sig = await link.acceptOffer(text);
    S.answerSig = sig;
    S.scanner?.stop();
    $('tx-video').hidden = true;
    $('tx-qr').hidden = false;
    $('tx-copy').hidden = false;
    const qi = renderQr($('tx-qr'), sig.qr);
    $('tx-qr-info').textContent = `QR sürüm ${qi.version}, ${sig.bytes} bayt, ${sig.cands.length} adres: ${sig.cands.map((c) => c.address).join(', ')}`;
    const adv = [networkAdvice(link.remoteCands, sig.cands), hiddenAddressNote(sig.cands, camErr), remoteHiddenNote(link.remoteCands)].filter(Boolean).join(' ');
    if (adv) {
      log('Ağ uyarısı:', adv);
      status('tx-pair-status', '⚠︎ ' + adv, 'warn');
    } else {
      status('tx-pair-status', 'Bu QR\'ı iPad\'in kamerasına gösterin.');
    }
    closeCamera();
    return sig;
  } catch (e) {
    log('Teklif işlenemedi:', errText(e));
    status('tx-pair-status', errText(e), 'err');
    return null;
  }
}

// ------------------------------------------------------------------ oturum

function teardownSession() {
  clearInterval(S.timer);
  S.timer = null;
  S.rx?.dispose();
  S.tx?.dispose();
  S.mux?.close();
  S.rx = null;
  S.tx = null;
  S.mux = null;
  S.path = null;
}

function onConnected() {
  S.scanner?.stop();
  closeCamera();
  const mux = new Mux(S.link.dc);
  S.mux = mux;
  if (S.role === 'receiver') {
    S.rx = new Receiver(mux);
    S.rx.on('stall', (ms) => warnRx(`iPhone ${Math.round(ms / 1000)} sn'dir yanıt vermiyor. iPhone'da sayfa önde ve ekran açık mı?`));
    S.rx.on('rtt', () => warnRx(''));
    show('scr-rx');
    S.timer = setInterval(renderRx, 1000);
    renderRx();
  } else {
    S.tx = new Provider(mux);
    S.tx.extraStats = () => ({ wl: awake() });
    keepAwake(true);
    show('scr-tx');
    S.timer = setInterval(renderTx, 1000);
    renderTx();
  }
  log('Köprü kuruldu');
  setTimeout(() => S.link?.path().then((p) => {
    if (p) {
      S.path = p;
      renderPath();
    }
  }), 1500);
}

function onDisconnected(why) {
  if (!S.mux && !S.link) return;
  if (!S.mux && S.link) {
    const l = S.link;
    const adv = S.role === 'receiver' ? networkAdvice(l.localCands, l.remoteCands) : networkAdvice(l.remoteCands, l.localCands);
    if (adv) why += ' — ' + adv;
  }
  S.disconnectReason = why;
  log('Köprü kapandı:', why);
  stopDiag();
  teardownSession();
  keepAwake(false);
  stopBgAudio();
  const link = S.link;
  S.link = null;
  // Kapatmadan önce son durumu günlüğe al (tanılama).
  Promise.race([link?.pairsText(), new Promise((r) => setTimeout(r, 1500))])
    .then((t) => t && log('ICE (son):', t)).catch(() => {}).finally(() => link?.close());
  if (S.role === 'receiver') {
    show('scr-pair-rx');
    status('rx-pair-status', `Bağlantı yok (${why}). Yeniden eşleştirmek için “Eşleşme kodu üret”e dokunun.`, 'err');
  } else if (S.role === 'provider') {
    show('scr-pair-tx');
    $('tx-qr').hidden = true;
    $('tx-copy').hidden = true;
    $('tx-video').hidden = false;
    status('tx-pair-status', `Bağlantı yok (${why}). iPad'de yeni kod üretip yeniden okutun.`, 'err');
  }
}

function renderPath() {
  const t = pathText(S.path);
  if ($('rx-path')) $('rx-path').textContent = t;
  if ($('tx-path')) $('tx-path').textContent = t;
}

function warnRx(text) {
  const el = $('rx-warn');
  el.hidden = !text;
  el.textContent = text;
}

function renderRx() {
  const rx = S.rx;
  if (!rx) return;
  $('rx-rtt').textContent = rx.rtt == null ? '-' : fmtMs(rx.rtt);
  $('rx-bg-btn').textContent = bgActive() ? 'Arka plan sesini kapat' : 'Arka planda da açık tut (deneme)';
  const p = rx.peerStats;
  const peer = [];
  if (p) {
    peer.push(p.vis === 'visible' ? 'Sayfa önde ✓' : '⚠︎ Sayfa arka planda');
    peer.push(p.wl ? 'Ekran açık tutuluyor ✓' : 'Ekran kilidi engellenmiyor');
    peer.push(p.relay ? 'Röle ayarlı ✓' : 'Röle yok (yalnızca CORS izinli adresler)');
    peer.push(`İnternetten: ${fmtBytes(p.netRx)}${p.encRx ? ` (hattan ölçülen ${fmtBytes(p.encRx)})` : ''} · gönderilen: ${fmtBytes(p.netTx)}`);
    peer.push(`Etkin istek: ${p.active} · toplam: ${p.reqs} · hata: ${p.errs}`);
    if (p.vis !== 'visible') warnRx('iPhone\'da Köprü sayfası arka planda; iOS bağlantıyı askıya alabilir.');
  } else {
    peer.push('bilgi bekleniyor…');
  }
  $('rx-peer').innerHTML = peer.map((x) => `<div>${x}</div>`).join('');
  $('rx-bytes').textContent = fmtBytes(rx.stats.rx);
  const b = browserStats();
  $('rx-bytes2').textContent = `Gönderilen: ${fmtBytes(rx.stats.tx)} · istek: ${rx.stats.reqs} · tarayıcı isteği: ${b.requests}`;
  $('br-stats').textContent = `Tarayıcı: ${b.requests} istek, ${fmtBytes(b.bytes)}, ${b.errors} hata`;
}

let lastTx = { t: 0, bytes: 0 };
function renderTx() {
  const tx = S.tx;
  if (!tx) return;
  const st = tx.stats;
  const t = now();
  const bytes = st.linkTx;
  const rate = lastTx.t ? ((bytes - lastTx.bytes) * 8) / ((t - lastTx.t) / 1000) : 0;
  lastTx = { t, bytes };
  $('tx-rate').textContent = fmtRate(rate);
  $('tx-totals').textContent = `iPad'e: ${fmtBytes(st.linkTx)} · iPad'den: ${fmtBytes(st.linkRx)} · internetten: ${fmtBytes(st.netRx)}${st.encRx ? ` (hattan ölçülen ${fmtBytes(st.encRx)})` : ''}`;
  $('tx-reqs').textContent = `Etkin: ${st.active} · toplam: ${st.reqs} · hata: ${st.errs}`;
  const pv = S.tx.peerVis === 'hidden';
  $('tx-warn').hidden = !pv;
  if (pv) $('tx-warn').textContent = 'iPad\'de Köprü sayfası arka planda; iPad\'de Safari\'ye dönün.';
  $('tx-bg').textContent = bgActive() ? 'Arka plan sesi çalıyor: Safari\'den çıkınca bağlantının sürüp sürmediğini günlükte görürsünüz.' : '';
  $('tx-bg-btn').textContent = bgActive() ? 'Arka plan sesini kapat' : 'Arka planda da açık tut (deneme)';
  $('tx-wake').textContent = awake() ? 'Açık tutuluyor ✓' : (wakeSupported() ? 'Etkin değil — düğmeye dokunun' : 'Desteklenmiyor: Ayarlar › Ekran ve Parlaklık › Otomatik Kilit › Asla');
  const quiet = Date.now() - tx.lastPing;
  $('tx-hero').textContent = quiet > 8000 ? `iPad'den ${Math.round(quiet / 1000)} sn'dir ses yok` : 'iPad\'e internet veriliyor';
}

function relayState() {
  const r = loadRelay();
  const t = r ? `Ayarlı: ${r.url}` : 'Ayarlı değil — yalnızca CORS izni veren adresler (ör. hız testi) çalışır.';
  $('tx-relay-state').textContent = t;
  if ($('tx-relay-state2')) $('tx-relay-state2').textContent = r ? 'Ayarlı ✓' : 'Ayarlı değil';
}

// ------------------------------------------------------------------ hız testi

const TEST_NAMES = {
  'link-down': 'Yerel · iPhone→iPad', 'link-up': 'Yerel · iPad→iPhone',
  'net-down-direct': 'İnternet indirme · doğrudan', 'net-down-relay': 'İnternet indirme · röle',
  'relay-down': 'Röle hattı · indirme', 'relay-up': 'Röle hattı · yükleme',
  'latency-direct': 'Gecikme · doğrudan', 'latency-relay': 'Gecikme · röle',
};

function addResult(r) {
  S.results.push(r);
  const tr = document.createElement('tr');
  const verified = r.verified === undefined ? '-' : r.verified ? '✓ doğrulandı' : '✗ ' + (r.error || (r.results ? r.results.filter((x) => !x.verified).map((x) => x.error || 'özet uyuşmadı').join('; ') : 'uyuşmazlık'));
  const extra = r.files != null ? ` (${r.verifiedFiles}/${r.files} dosya)` : '';
  const rateCell = r.bps == null ? '-' : fmtRate(r.bps) + (r.steadyBps ? `<br><span class="muted small">kararlı ${fmtRate(r.steadyBps)}</span>` : '');
  tr.innerHTML = `<td>${TEST_NAMES[r.test] || r.test}</td><td>${rateCell}</td>`
    + `<td>${r.bytes != null ? fmtBytes(r.bytes) : '-'}</td><td>${fmtMs(r.ms)}${r.ttfb != null ? `<br><span class="muted small">ilk bayt ${fmtMs(r.ttfb)}</span>` : ''}</td>`
    + `<td class="${r.verified === false ? 'bad' : r.verified ? 'ok' : ''}">${verified}${extra}</td>`;
  $('speed-results').prepend(tr);
}

async function runTest(kind) {
  const rx = S.rx;
  if (!rx) return;
  const buttons = document.querySelectorAll('[data-test]');
  buttons.forEach((b) => {
    b.disabled = true;
  });
  const live = $('speed-live');
  const progress = (bytes, ms) => {
    live.textContent = `${fmtBytes(bytes)} · ${fmtRate((bytes * 8) / Math.max(0.001, ms / 1000))}`;
  };
  try {
    if (kind === 'link') {
      addResult(await speed.linkDownload(rx, { seconds: 6, onProgress: progress }));
      addResult(await speed.linkUpload(rx, { seconds: 6, onProgress: progress }));
    } else if (kind === 'net-short') {
      addResult(await speed.internetDownload(rx, { mode: 'direct', maxFiles: 1, parallel: 1, seconds: 60, onProgress: progress }));
    } else if (kind === 'net-long') {
      addResult(await speed.internetDownload(rx, { mode: 'direct', seconds: 12, parallel: 3, onProgress: progress }));
    } else if (kind === 'relay-net') {
      if (!rx.providerHasRelay) throw new Error('iPhone\'da röle ayarlı değil');
      addResult(await speed.internetDownload(rx, { mode: 'relay', seconds: 12, parallel: 3, onProgress: progress }));
    } else if (kind === 'relay-line') {
      if (!rx.providerHasRelay) throw new Error('iPhone\'da röle ayarlı değil');
      addResult(await speed.relaySource(rx, { seconds: 8, onProgress: progress }));
      addResult(await speed.relayUpload(rx, { bytes: 8 * 1024 * 1024, onProgress: progress }));
    } else if (kind === 'latency') {
      addResult(await speed.latency(rx, { mode: 'direct' }));
      if (rx.providerHasRelay) addResult(await speed.latency(rx, { mode: 'relay' }));
    }
    live.textContent = 'Tamamlandı';
  } catch (e) {
    log('Test başarısız:', kind, errText(e));
    live.textContent = 'Hata: ' + errText(e);
  } finally {
    buttons.forEach((b) => {
      b.disabled = false;
    });
  }
}

// ------------------------------------------------------------------ tarayıcı ve indirme

function browse(input) {
  const url = toUrl(input);
  if (!url) return;
  if (!navigator.serviceWorker?.controller) {
    $('br-note').textContent = 'Servis çalışanı bu sayfayı henüz denetlemiyor. Sayfayı bir kez yenileyip tekrar deneyin.';
    return;
  }
  $('br-url').value = url;
  $('br-frame').src = gatewayUrl(url);
}

async function download(url, mode) {
  const rx = S.rx;
  const out = $('dl-result');
  out.innerHTML = '';
  if (!rx) return;
  const prog = $('dl-progress');
  const t0 = now();
  try {
    const res = await rx.fetch({ url, mode });
    const total = Number(res.header('content-length')) || 0;
    const reader = res.body.getReader();
    const parts = [];
    let n = 0;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      parts.push(value);
      n += value.byteLength;
      const ms = now() - t0;
      prog.textContent = `${fmtBytes(n)}${total ? ' / ' + fmtBytes(total) : ''} · ${fmtRate((n * 8) / Math.max(0.001, ms / 1000))}`;
    }
    const all = concat(parts);
    const type = res.header('content-type') || 'application/octet-stream';
    let name = decodeURIComponent(new URL(res.url || url).pathname.split('/').pop() || 'dosya');
    const cd = res.header('content-disposition');
    const m = cd && /filename\*?=(?:UTF-8'')?"?([^";]+)/i.exec(cd);
    if (m) name = decodeURIComponent(m[1]);
    const blob = new Blob([all], { type });
    const sha = await sha256hex(all);
    const href = URL.createObjectURL(blob);
    const ms = now() - t0;
    out.innerHTML = '';
    const info = document.createElement('div');
    info.className = 'card';
    info.innerHTML = `<div><b></b></div><div class="muted small"></div><div class="mono small"></div>`;
    info.querySelector('b').textContent = name;
    info.querySelector('.muted').textContent = `HTTP ${res.status} · ${fmtBytes(all.length)} · ${fmtMs(ms)} · ${type}`;
    info.querySelector('.mono').textContent = 'SHA-256: ' + sha;
    const row = document.createElement('div');
    row.className = 'row';
    const a = document.createElement('a');
    a.href = href;
    a.download = name;
    a.textContent = 'Kaydet';
    a.className = 'primary';
    a.setAttribute('role', 'button');
    row.appendChild(a);
    if (navigator.canShare) {
      const file = new File([blob], name, { type });
      if (navigator.canShare({ files: [file] })) {
        const b = document.createElement('button');
        b.textContent = 'Paylaş / Dosyalar\'a kaydet';
        b.onclick = () => navigator.share({ files: [file] }).catch(() => {});
        row.appendChild(b);
      }
    }
    info.appendChild(row);
    out.appendChild(info);
    log('İndirildi:', name, all.length, 'bayt', 'sha256', sha.slice(0, 16));
  } catch (e) {
    prog.textContent = 'Hata: ' + errText(e);
  }
}

function report() {
  const r = {
    surum: VERSION, rol: S.role, ua: navigator.userAgent, zaman: new Date().toISOString(),
    durum: S.link?.state, yol: S.path, yerelAdaylar: S.link?.localCands?.map((c) => `${c.proto}:${c.address}:${c.port}:${c.type}`),
    rtt: S.rx?.rtt, iphone: S.rx?.peerStats, ipad: S.rx?.stats, saglayici: S.tx?.stats,
    testler: S.results.map((x) => ({ ...x, results: undefined })),
    ortam: envChecks().map(([ok, t]) => `${ok ? '✓' : '✗'} ${t}`),
  };
  return JSON.stringify(r, null, 2);
}

// ------------------------------------------------------------------ röle ekranı

function openRelay(from) {
  S.relayReturn = from;
  const r = loadRelay();
  $('relay-url').value = r?.url || '';
  $('relay-token').value = r?.token || '';
  status('relay-status', '');
  show('scr-relay');
}

function relayFromInputs() {
  const url = $('relay-url').value.trim().replace(/\/+$/, '');
  const token = $('relay-token').value.trim();
  if (!/^https?:\/\//i.test(url)) throw new Error('Adres https:// ile başlamalı');
  if (token.length < 16) throw new Error('Belirteç eksik');
  return { url, token };
}

// ------------------------------------------------------------------ başlangıç

function bind() {
  $('pick-rx').onclick = () => pickRole('receiver');
  $('pick-tx').onclick = () => pickRole('provider');
  $('rx-start').onclick = () => startRxPairing();
  $('rx-copy').onclick = async () => {
    if (S.offerSig && (await copy(S.offerSig.text))) status('rx-pair-status', 'Kod kopyalandı (Evrensel Pano ile iPhone\'a yapıştırılabilir).', 'ok');
  };
  $('rx-answer-apply').onclick = () => applyAnswer($('rx-answer-text').value);
  $('rx-cam-flip').onclick = async () => {
    S.facing = S.facing === 'user' ? 'environment' : 'user';
    try {
      const st = await openCamera(S.facing);
      if (S.link?.state === 'offered') startRxScanner(st);
      else {
        $('rx-video').srcObject = st;
        $('rx-video').classList.toggle('mirror', S.facing === 'user');
      }
    } catch (e) {
      status('rx-pair-status', errText(e), 'err');
    }
  };
  $('rx-back').onclick = () => {
    resetLink();
    closeCamera();
    show('scr-role');
  };
  $('tx-scan').onclick = () => startTxScan();
  $('tx-offer-apply').onclick = () => acceptOfferText($('tx-offer-text').value);
  $('tx-copy').onclick = async () => {
    if (S.answerSig && (await copy(S.answerSig.text))) status('tx-pair-status', 'Yanıt kodu kopyalandı.', 'ok');
  };
  $('tx-back').onclick = () => {
    resetLink();
    closeCamera();
    show('scr-role');
  };
  $('tx-relay-open').onclick = () => openRelay('scr-pair-tx');
  $('tx-relay-open2').onclick = () => openRelay('scr-tx');
  $('tx-wake-btn').onclick = () => keepAwake(true);
  $('tx-disconnect').onclick = () => {
    S.link?.close();
    onDisconnected('kullanıcı kesti');
  };
  $('tx-log-copy').onclick = () => copy(logText());
  const bgToggle = (title) => () => (bgActive() ? stopBgAudio() : startBgAudio(title));
  $('tx-bg-btn').onclick = bgToggle('iPad\'e internet veriliyor');
  $('rx-bg-btn').onclick = bgToggle('iPhone\'a bağlı');
  onBgAudio(() => (S.role === 'receiver' ? renderRx() : renderTx()));
  $('rx-disconnect').onclick = () => {
    S.link?.close();
    onDisconnected('kullanıcı kesti');
  };
  $('rx-repair').onclick = () => {
    S.link?.close();
    onDisconnected('yeniden eşleştirme');
    startRxPairing();
  };
  $('rx-log-copy').onclick = () => copy(logText());
  for (const id of ['rx-plog-copy', 'tx-plog-copy']) $(id).onclick = () => copy(logText());
  $('rx-report').onclick = async () => {
    const t = report();
    await copy(t);
    $('rx-log').textContent = t + '\n\n' + logText();
  };
  for (const b of document.querySelectorAll('#rx-tabs button')) {
    b.onclick = () => {
      for (const x of document.querySelectorAll('#rx-tabs button')) x.classList.toggle('on', x === b);
      for (const t of document.querySelectorAll('#scr-rx .tab')) t.hidden = t.dataset.tab !== b.dataset.tab;
    };
  }
  for (const b of document.querySelectorAll('[data-test]')) b.onclick = () => runTest(b.dataset.test);
  $('br-form').onsubmit = (e) => {
    e.preventDefault();
    browse($('br-url').value);
  };
  $('br-back').onclick = () => $('br-frame').contentWindow?.history.back();
  $('br-fwd').onclick = () => $('br-frame').contentWindow?.history.forward();
  $('br-reload').onclick = () => $('br-frame').contentWindow?.location.reload();
  window.addEventListener('message', (e) => {
    if (e.origin !== location.origin || !e.data || e.data.kopru !== 'nav') return;
    if (document.activeElement !== $('br-url')) $('br-url').value = e.data.url;
  });
  $('dl-form').onsubmit = (e) => {
    e.preventDefault();
    const u = toUrl($('dl-url').value);
    if (u) download(u, $('dl-mode').value);
  };
  // Röle ekranı
  $('relay-back').onclick = () => {
    S.scanner?.stop();
    closeCamera();
    $('relay-video').hidden = true;
    relayState();
    show(S.relayReturn);
  };
  $('relay-save').onclick = () => {
    try {
      saveRelay(relayFromInputs());
      relayState();
      S.tx?.hello();
      status('relay-status', 'Kaydedildi.', 'ok');
    } catch (e) {
      status('relay-status', errText(e), 'err');
    }
  };
  $('relay-clear').onclick = () => {
    saveRelay(null);
    $('relay-url').value = '';
    $('relay-token').value = '';
    relayState();
    S.tx?.hello();
    status('relay-status', 'Röle ayarı silindi.');
  };
  $('relay-test').onclick = async () => {
    try {
      const cfg = relayFromInputs();
      status('relay-status', 'Deneniyor…');
      const r = await relayPing(cfg);
      status('relay-status', `Röle çalışıyor ✓ sürüm ${r.info.surum || r.info.v || '?'}, ${fmtMs(r.ms)}`, 'ok');
    } catch (e) {
      status('relay-status', 'Röleye ulaşılamadı: ' + errText(e), 'err');
    }
  };
  $('relay-scan').onclick = async () => {
    try {
      const st = await openCamera('environment');
      $('relay-video').hidden = false;
      S.scanner?.stop();
      const sc = new Scanner($('relay-video'));
      S.scanner = sc;
      sc.start(st, (text) => {
        try {
          const cfg = parseRelayConfig(text);
          $('relay-url').value = cfg.url;
          $('relay-token').value = cfg.token;
          status('relay-status', 'QR okundu. “Test et” ve “Kaydet”.', 'ok');
          $('relay-video').hidden = true;
          closeCamera();
          return true;
        } catch {
          return false;
        }
      });
    } catch (e) {
      status('relay-status', errText(e), 'err');
    }
  };
  onLog((line) => {
    for (const id of ['rx-log', 'tx-log', 'rx-plog', 'tx-plog']) {
      const el = $(id);
      if (!el) continue;
      el.textContent += line + '\n';
      if (el.textContent.length > 200000) el.textContent = el.textContent.slice(-150000);
      el.scrollTop = el.scrollHeight;
    }
  });
  onAwake(() => S.tx && renderTx());
  document.addEventListener('visibilitychange', () => {
    log('Görünürlük:', document.visibilityState);
    S.tx?.sendStats();
    S.rx?.sendVis();
  });
}

async function boot() {
  $('ver').textContent = 'v' + VERSION;
  envChecks();
  bind();
  if (isIpad()) $('pick-rx').classList.add('suggest');
  else if (isIphone()) $('pick-tx').classList.add('suggest');
  attachBridge(() => S.rx, () => $('br-mode').value);
  initServiceWorker(localStorage.getItem('kopru.role') || 'unknown', () => {
    // Yeni sürüm devraldı: eşleşme/bağlantı yoksa sayfayı yenile, varsa dokunma.
    if (!S.link && !S.mux) location.reload();
    else log('Yeni sürüm hazır; bağlantı bitince sayfayı yenileyin.');
  });
  // Röle kurulum QR'ı iPhone kamerasıyla okutulduysa ayar adres çubuğunda gelir (#role=…).
  if (location.hash.startsWith('#role=')) {
    try {
      saveRelay(parseRelayConfig(location.hash));
      history.replaceState(null, '', location.pathname + location.search);
      S.role = 'provider';
      localStorage.setItem('kopru.role', 'provider');
      openRelay('scr-pair-tx');
      status('relay-status', 'Röle ayarı QR\'dan alındı ✓ “Test et”e dokunun.', 'ok');
      return;
    } catch (e) {
      log('Röle bağlantısı okunamadı:', errText(e));
    }
  }
  const saved = localStorage.getItem('kopru.role');
  if (saved === 'receiver' || saved === 'provider') pickRole(saved);
  else show('scr-role');
  log('Köprü Safari', VERSION, 'açıldı');
}

// Test ve tanılama için dışa açık kancalar.
window.__kopru = {
  S, VERSION, pickRole, startRxPairing, applyAnswer, acceptOfferText, decodeImageUrl, speed, report,
  saveRelay, loadRelay, logText, browse, download,
};

boot();
