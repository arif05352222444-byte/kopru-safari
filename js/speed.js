// Köprü Safari — gerçek veriyle ölçüm. Simülasyon yok: her test gerçek baytları
// taşır ve içeriği doğrular (sözde rastgele akış karşılaştırması veya SHA-512).

import { now, prngBlock, PrngVerifier, BLOCK, randomU32, sha512b64, concat, fromJson, readAll } from './util.js';
import { log } from './log.js';

// npm kayıt deposundaki değişmez paket arşivleri: herkese açık, CORS izni veriyor
// (Access-Control-Allow-Origin: *), içerikleri SHA-512 ile doğrulanabiliyor.
export const FILES = [
  { url: 'https://registry.npmjs.org/typescript/-/typescript-5.6.3.tgz', size: 4174590, sha512: 'hjcS1mhfuyi4WW8IWtjP7brDrG2cuDZukyrYrSauoXGNgx0S7zceP07adYkJycEr56BOUTNPzbInooiN3fn1qw==' },
  { url: 'https://registry.npmjs.org/typescript/-/typescript-5.8.3.tgz', size: 4250436, sha512: 'p1diW6TqL9L07nNxvRMM7hMMw4c5XOo/1ibL4aAIGmSAt9slTE1Xgw5KWuof2uTOvCg9BY7ZRi+GaF+7sfgPeQ==' },
  { url: 'https://registry.npmjs.org/typescript/-/typescript-5.4.5.tgz', size: 5825770, sha512: 'vcI4UpRgg81oIRUFwR0WSIHKt11nJ7SAVlYNIu+QpqeyXP+gpQJy/Z4+F0aGxSE4MqwjyXvW/TzgkLAx2AGHwQ==' },
  { url: 'https://registry.npmjs.org/typescript/-/typescript-5.0.4.tgz', size: 7051452, sha512: 'cW9T5W9xY37cc+jfEnaUvX91foxtHkza3Nw3wkoF4sSlKn0MONdkdEndig/qPBWXNkmplh3NzayQzCiHM4/hqw==' },
  { url: 'https://registry.npmjs.org/typescript/-/typescript-5.2.2.tgz', size: 7230699, sha512: 'mI4WrpHsbCIcwT9cF4FZvr80QUeKvsUsUvKDoR+X/7XHQH98xYD8YHZg7ANtz2GtZt/CBq2QJ0thkGJMHfqc1w==' },
];

export const PROBE_URL = 'https://registry.npmjs.org/is-number';

const rate = (bytes, ms) => (ms > 0 ? (bytes * 8) / (ms / 1000) : 0);

// Ölçümün ilk üçte birini (TCP/SCTP yavaş başlangıç, ilk kayıpların toparlanması) dışarıda
// bırakarak "kararlı hız" hesaplar; ortalama da ayrıca raporlanır.
class Meter {
  constructor() {
    this.t0 = now();
    this.samples = [[0, 0]];
    this.last = 0;
  }

  add(bytes) {
    const t = now() - this.t0;
    if (t - this.last >= 100) {
      this.samples.push([t, bytes]);
      this.last = t;
    }
    return t;
  }

  steady(bytes, ms) {
    const from = ms / 3;
    const s = this.samples.find(([t]) => t >= from);
    if (!s || ms - s[0] < 300) return rate(bytes, ms);
    return rate(bytes - s[1], ms - s[0]);
  }
}

// iPad <- iPhone yerel bağlantı (internet kullanmaz).
export async function linkDownload(rx, { seconds = 6, onProgress } = {}) {
  const seed = randomU32();
  const res = await rx.fetch({ url: `kopru:source?bytes=${4 * 1024 * 1024 * 1024}&seed=${seed}` });
  const reader = res.body.getReader();
  const v = new PrngVerifier(seed);
  const m = new Meter();
  let bytes = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    v.check(value);
    bytes += value.byteLength;
    const t = m.add(bytes);
    onProgress?.(bytes, t);
    if (t >= seconds * 1000) {
      reader.cancel().catch(() => {});
      break;
    }
  }
  const ms = now() - m.t0;
  const r = { test: 'link-down', bytes, ms, bps: rate(bytes, ms), steadyBps: m.steady(bytes, ms), verified: v.ok, badAt: v.badAt };
  log('Yerel indirme testi:', r);
  return r;
}

// iPad -> iPhone yerel bağlantı (internet kullanmaz). iPhone saydığı baytı bildirir.
export async function linkUpload(rx, { seconds = 6, onProgress } = {}) {
  let sent = 0;
  const m = new Meter();
  async function* gen() {
    let k = 0;
    while (now() - m.t0 < seconds * 1000) {
      const b = prngBlock(7, k++, BLOCK);
      sent += b.byteLength;
      onProgress?.(sent, m.add(sent));
      yield b;
    }
  }
  const res = await rx.fetch({ method: 'POST', url: 'kopru:sink', body: gen() });
  const j = fromJson(await readAll(res.body));
  const ms = now() - m.t0;
  const r = { test: 'link-up', bytes: sent, confirmed: j.bytes, ms, bps: rate(sent, ms), steadyBps: m.steady(sent, ms), verified: j.bytes === sent };
  log('Yerel yükleme testi:', r);
  return r;
}

// İnternetten gerçek dosya indirme; her dosyanın SHA-512'si doğrulanır.
export async function internetDownload(rx, { mode = 'direct', seconds = 12, parallel = 3, maxFiles = FILES.length, onProgress } = {}) {
  const queue = FILES.slice(0, maxFiles);
  const results = [];
  let bytes = 0;
  let firstByte = null;
  const m = new Meter();
  const t0 = m.t0;
  const worker = async () => {
    while (queue.length && now() - t0 < seconds * 1000) {
      const f = queue.shift();
      const ts = now();
      try {
        const res = await rx.fetch({ url: f.url, mode, cache: 'no-store' });
        if (res.status !== 200) throw new Error('HTTP ' + res.status);
        const parts = [];
        const reader = res.body.getReader();
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          if (firstByte == null) firstByte = now() - t0;
          parts.push(value);
          bytes += value.byteLength;
          onProgress?.(bytes, m.add(bytes));
        }
        const all = concat(parts);
        const sha = await sha512b64(all);
        results.push({ url: f.url, bytes: all.length, ms: now() - ts, verified: sha === f.sha512 && all.length === f.size });
      } catch (e) {
        results.push({ url: f.url, error: e.message, ms: now() - ts, verified: false });
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, parallel) }, worker));
  const ms = now() - t0;
  const ok = results.filter((r) => r.verified).length;
  const r = {
    test: 'net-down-' + mode, bytes, ms, bps: rate(bytes, ms), steadyBps: m.steady(bytes, ms), files: results.length, verifiedFiles: ok,
    verified: results.length > 0 && ok === results.length, ttfb: firstByte, results,
  };
  log('İnternet indirme testi:', { ...r, results: undefined });
  return r;
}

// Röle hattı (iPhone <-> röle) ölçümü: röle sözde rastgele veri üretir, iPad doğrular.
export async function relaySource(rx, { seconds = 8, onProgress } = {}) {
  const seed = randomU32();
  const res = await rx.fetch({ url: `kopru-relay:source?bytes=${1024 * 1024 * 1024}&seed=${seed}`, mode: 'relay' });
  const reader = res.body.getReader();
  const v = new PrngVerifier(seed);
  const m = new Meter();
  let bytes = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    v.check(value);
    bytes += value.byteLength;
    const t = m.add(bytes);
    onProgress?.(bytes, t);
    if (t >= seconds * 1000) {
      reader.cancel().catch(() => {});
      break;
    }
  }
  const ms = now() - m.t0;
  const r = { test: 'relay-down', bytes, ms, bps: rate(bytes, ms), steadyBps: m.steady(bytes, ms), verified: v.ok, badAt: v.badAt };
  log('Röle indirme testi:', r);
  return r;
}

// Yükleme: iPad -> iPhone -> röle. Röle saydığı baytı bildirir.
export async function relayUpload(rx, { bytes = 8 * 1024 * 1024, onProgress } = {}) {
  const t0 = now();
  async function* gen() {
    let sent = 0;
    let k = 0;
    while (sent < bytes) {
      const n = Math.min(BLOCK, bytes - sent);
      const b = prngBlock(11, k++, n);
      sent += n;
      onProgress?.(sent, now() - t0);
      yield b;
    }
  }
  const res = await rx.fetch({ method: 'POST', url: 'kopru-relay:sink', mode: 'relay', body: gen() });
  const j = fromJson(await readAll(res.body));
  const ms = now() - t0;
  const r = { test: 'relay-up', bytes, confirmed: j.bytes, ms, bps: rate(bytes, ms), verified: j.bytes === bytes };
  log('Röle yükleme testi:', r);
  return r;
}

// Gecikme: küçük bir gerçek isteğin ilk bayta kadar süresi.
export async function latency(rx, { mode = 'direct', count = 3 } = {}) {
  const url = mode === 'relay' ? 'kopru-relay:ping' : PROBE_URL;
  const samples = [];
  for (let i = 0; i < count; i++) {
    const t0 = now();
    const res = await rx.fetch({ url, mode, cache: 'no-store', headers: [['accept', 'application/vnd.npm.install-v1+json']] });
    const reader = res.body.getReader();
    await reader.read();
    samples.push(now() - t0);
    reader.cancel().catch(() => {});
  }
  samples.sort((a, b) => a - b);
  const r = { test: 'latency-' + mode, ms: samples[Math.floor(samples.length / 2)], samples };
  log('Gecikme:', r);
  return r;
}
