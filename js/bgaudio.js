// Köprü Safari — arka planda açık tutma denemesi (duyulmayacak kadar kısık ses çalarak).
// iOS, Safari arka plandayken ya da ekran kilitliyken sayfayı askıya alır. Ses çalan sayfaya bazı
// iOS sürümlerinde arka planda süre tanınıyor; bu sayfada çalışıp çalışmadığı cihazda denenmeli.
// Safari tamamen kapatılırsa (uygulama değiştiriciden kaydırılırsa) hiçbir şey sayfayı açık tutamaz.

import { log } from './log.js';

let audio = null;
let hiddenAt = 0;
const subs = new Set();

function notify() {
  for (const f of subs) f(active());
}

// 1 sn, 8 kHz, 16 bit, tek kanal. Örnekler ±1 (−90 dBFS): duyulmaz ama tam sessizlik de değil.
function makeWav() {
  const rate = 8000;
  const n = rate;
  const buf = new ArrayBuffer(44 + n * 2);
  const v = new DataView(buf);
  const str = (o, s) => {
    for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i));
  };
  str(0, 'RIFF');
  v.setUint32(4, 36 + n * 2, true);
  str(8, 'WAVE');
  str(12, 'fmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); // PCM
  v.setUint16(22, 1, true); // tek kanal
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  str(36, 'data');
  v.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) v.setInt16(44 + i * 2, i & 1 ? 1 : -1, true);
  return new Blob([buf], { type: 'audio/wav' });
}

export function active() {
  return !!audio && !audio.paused;
}

export function onBgAudio(f) {
  subs.add(f);
  return () => subs.delete(f);
}

// Bir dokunuşun içinden çağrılmalı (iOS sesi ancak kullanıcı dokununca başlatır).
export async function startBgAudio(title) {
  if (active()) return true;
  try {
    if (navigator.audioSession) navigator.audioSession.type = 'playback';
  } catch {
    /* yoksay */
  }
  if (!audio) {
    audio = new Audio(URL.createObjectURL(makeWav()));
    audio.loop = true;
    audio.setAttribute('playsinline', '');
    audio.addEventListener('playing', notify);
    audio.addEventListener('pause', () => {
      log('Arka plan sesi durdu');
      notify();
    });
    audio.addEventListener('error', () => log('Arka plan sesi hatası:', audio.error?.message || audio.error?.code));
  }
  try {
    await audio.play();
    if ('mediaSession' in navigator && typeof MediaMetadata === 'function') {
      navigator.mediaSession.metadata = new MediaMetadata({ title: 'Köprü', artist: title || 'Bağlantı açık tutuluyor' });
    }
    log('Arka planda açık tutma denemesi başladı (ses çalıyor)');
    notify();
    return true;
  } catch (e) {
    log('Arka plan sesi başlatılamadı:', e.name, e.message);
    notify();
    return false;
  }
}

export function stopBgAudio() {
  if (!audio || audio.paused) return;
  audio.pause();
  log('Arka planda açık tutma denemesi kapatıldı');
  notify();
}

// Arka planda ne kadar kalındığını ve dönüşte sesin hâlâ çalıp çalmadığını günlüğe yaz.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') {
    hiddenAt = Date.now();
  } else if (hiddenAt) {
    if (audio) log(`Arka planda ${Math.round((Date.now() - hiddenAt) / 1000)} sn kalındı; arka plan sesi ${active() ? 'hâlâ çalıyor' : 'durmuş'}`);
    hiddenAt = 0;
  }
});
