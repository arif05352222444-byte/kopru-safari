// Köprü Safari — ekranı açık tutma (Screen Wake Lock API).
// iOS Safari arka plandaki veya kilitli ekrandaki sayfanın ağ/WebRTC işlerini askıya alır;
// iPhone sayfası çalışırken ekran açık ve Safari önde kalmalıdır.

import { log } from './log.js';

let sentinel = null;
let wanted = false;
const subs = new Set();

function notify() {
  for (const f of subs) f(!!sentinel);
}

async function acquire() {
  if (!('wakeLock' in navigator)) return false;
  if (sentinel) return true;
  try {
    sentinel = await navigator.wakeLock.request('screen');
    sentinel.addEventListener('release', () => {
      sentinel = null;
      notify();
    });
    log('Ekran açık tutuluyor (Wake Lock)');
    notify();
    return true;
  } catch (e) {
    log('Wake Lock alınamadı:', e.name, e.message);
    notify();
    return false;
  }
}

export async function keepAwake(on) {
  wanted = on;
  if (on) return acquire();
  if (sentinel) {
    try {
      await sentinel.release();
    } catch {
      /* yoksay */
    }
  }
  sentinel = null;
  notify();
  return false;
}

export function awake() {
  return !!sentinel;
}

export function supported() {
  return 'wakeLock' in navigator;
}

export function onAwake(f) {
  subs.add(f);
  return () => subs.delete(f);
}

document.addEventListener('visibilitychange', () => {
  if (wanted && document.visibilityState === 'visible') acquire();
});
