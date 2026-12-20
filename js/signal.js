// Köprü Safari — sunucusuz eşleşme için SDP'yi QR'a sığacak kadar küçültür.
//
// Tarayıcının ürettiği teklif/yanıt SDP'sinden yalnızca bağlantı için gereken
// alanlar (ICE kimlik bilgileri, DTLS parmak izi, adaylar) ikili biçime
// çevrilir, base45 ile QR'ın alfanümerik kipine uygun metne dönüştürülür.
// Karşı tarafta aynı alanlardan standart bir veri kanalı SDP'si yeniden kurulur.

import { b45Encode, b45Decode, b64uEncode, b64uDecode, utf8, fromUtf8, concat } from './util.js';

export const KIND_OFFER = 0;
export const KIND_ANSWER = 1;

const V_COMPACT = 1;
const V_FULL = 2;
const SETUP = ['actpass', 'active', 'passive'];
const CTYPE = ['host', 'srflx', 'prflx', 'relay'];
const TCPTYPE = ['', 'active', 'passive', 'so'];
const MAX_CANDS = 10;

// ---------------------------------------------------------------- SDP ayrıştırma

export function parseCandidate(line) {
  const p = line.trim().replace(/^a=/, '').replace(/^candidate:/, '').split(/\s+/);
  if (p.length < 8 || p[6] !== 'typ') return null;
  const c = {
    foundation: p[0],
    component: Number(p[1]),
    proto: p[2].toLowerCase(),
    priority: Number(p[3]) >>> 0,
    address: p[4],
    port: Number(p[5]),
    type: p[7],
    tcptype: '',
  };
  for (let i = 8; i + 1 < p.length; i += 2) {
    if (p[i] === 'tcptype') c.tcptype = p[i + 1];
  }
  return c;
}

export function parseSdp(sdp) {
  const out = {
    ufrag: null, pwd: null, fpAlg: null, fp: null, setup: null,
    mid: null, sctpPort: 5000, maxMsg: 0, cands: [],
  };
  for (const raw of sdp.split(/\r?\n/)) {
    const l = raw.trim();
    if (l.startsWith('a=ice-ufrag:')) out.ufrag = out.ufrag || l.slice(12);
    else if (l.startsWith('a=ice-pwd:')) out.pwd = out.pwd || l.slice(10);
    else if (l.startsWith('a=fingerprint:')) {
      const [alg, val] = l.slice(14).split(/\s+/);
      if (!out.fp || alg.toLowerCase() === 'sha-256') {
        out.fpAlg = alg.toLowerCase();
        out.fp = val;
      }
    } else if (l.startsWith('a=setup:')) out.setup = out.setup || l.slice(8);
    else if (l.startsWith('a=mid:')) out.mid = out.mid ?? l.slice(6);
    else if (l.startsWith('a=sctp-port:')) out.sctpPort = parseInt(l.slice(12), 10) || 5000;
    else if (l.startsWith('a=max-message-size:')) out.maxMsg = parseInt(l.slice(19), 10) || 0;
    else if (l.startsWith('a=candidate:')) {
      const c = parseCandidate(l);
      if (c) out.cands.push(c);
    }
  }
  return out;
}

// Bağlantıda işe yarayacak adayları seç: bileşen 1, UDP (ve pasif TCP).
// "tcptype active" adaylar dinlemez (port 9), karşı taraf onlara bağlanamaz.
export function pickCandidates(cands) {
  const seen = new Set();
  const out = [];
  for (const c of cands) {
    if (c.component !== 1) continue;
    if (c.proto === 'tcp' && c.tcptype !== 'passive') continue;
    if (c.proto !== 'udp' && c.proto !== 'tcp') continue;
    const key = c.proto + '|' + c.address + '|' + c.port;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(c);
  }
  // Önce IPv4, sonra IPv6, sonra .local adları; aynı grupta öncelik sırası.
  const rank = (c) => (parseIPv4(c.address) ? 0 : parseIPv6(c.address) ? 1 : 2);
  out.sort((a, b) => rank(a) - rank(b) || b.priority - a.priority);
  return out.slice(0, MAX_CANDS);
}

// ---------------------------------------------------------------- adres kodlama

export function parseIPv4(s) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(s);
  if (!m) return null;
  const b = m.slice(1).map(Number);
  if (b.some((x) => x > 255)) return null;
  return new Uint8Array(b);
}

export function parseIPv6(input) {
  let s = input.split('%')[0];
  if (s.startsWith('[') && s.endsWith(']')) s = s.slice(1, -1);
  if (!s.includes(':')) return null;
  if (s.includes('.')) {
    const i = s.lastIndexOf(':');
    const v4 = parseIPv4(s.slice(i + 1));
    if (!v4) return null;
    s = s.slice(0, i + 1) + ((v4[0] << 8) | v4[1]).toString(16) + ':' + ((v4[2] << 8) | v4[3]).toString(16);
  }
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  let groups;
  if (halves.length === 2) {
    const fill = 8 - head.length - tail.length;
    if (fill < 1) return null;
    groups = [...head, ...new Array(fill).fill('0'), ...tail];
  } else {
    groups = head;
  }
  if (groups.length !== 8) return null;
  const out = new Uint8Array(16);
  for (let i = 0; i < 8; i++) {
    if (!/^[0-9a-fA-F]{1,4}$/.test(groups[i])) return null;
    const v = parseInt(groups[i], 16);
    out[2 * i] = v >> 8;
    out[2 * i + 1] = v & 0xff;
  }
  return out;
}

export function formatIPv6(b) {
  const g = [];
  for (let i = 0; i < 8; i++) g.push((b[2 * i] << 8) | b[2 * i + 1]);
  // RFC 5952: en uzun sıfır dizisini (en az 2 grup) "::" yap.
  let best = -1;
  let bestLen = 0;
  for (let i = 0; i < 8;) {
    if (g[i] !== 0) {
      i++;
      continue;
    }
    let j = i;
    while (j < 8 && g[j] === 0) j++;
    if (j - i > bestLen && j - i >= 2) {
      best = i;
      bestLen = j - i;
    }
    i = j;
  }
  const hexs = g.map((x) => x.toString(16));
  if (best < 0) return hexs.join(':');
  const left = hexs.slice(0, best).join(':');
  const right = hexs.slice(best + bestLen).join(':');
  return left + '::' + right;
}

const UUID_LOCAL = /^([0-9a-f]{8})-([0-9a-f]{4})-([0-9a-f]{4})-([0-9a-f]{4})-([0-9a-f]{12})\.local$/i;

function encodeAddress(addr) {
  const v4 = parseIPv4(addr);
  if (v4) return { t: 0, b: v4 };
  const v6 = parseIPv6(addr);
  if (v6) return { t: 1, b: v6 };
  const m = UUID_LOCAL.exec(addr);
  if (m) {
    const h = m.slice(1).join('');
    const b = new Uint8Array(16);
    for (let i = 0; i < 16; i++) b[i] = parseInt(h.substr(2 * i, 2), 16);
    return { t: 2, b };
  }
  const name = utf8(addr);
  if (name.length > 255) throw new Error('Aday adı çok uzun');
  return { t: 3, b: concat([new Uint8Array([name.length]), name]) };
}

function decodeAddress(t, r) {
  if (t === 0) return Array.from(r.bytes(4)).join('.');
  if (t === 1) return formatIPv6(r.bytes(16));
  if (t === 2) {
    const h = Array.from(r.bytes(16), (x) => x.toString(16).padStart(2, '0')).join('');
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}.local`;
  }
  const n = r.u8();
  return fromUtf8(r.bytes(n));
}

// ---------------------------------------------------------------- ikili okuyucu/yazıcı

class W {
  constructor() {
    this.parts = [];
  }

  u8(v) { this.parts.push(new Uint8Array([v & 0xff])); }

  u16(v) { this.parts.push(new Uint8Array([(v >> 8) & 0xff, v & 0xff])); }

  u32(v) {
    const b = new Uint8Array(4);
    new DataView(b.buffer).setUint32(0, v >>> 0);
    this.parts.push(b);
  }

  bytes(b) { this.parts.push(b); }

  str(s) {
    const b = utf8(s);
    if (b.length > 255) throw new Error('Alan çok uzun');
    this.u8(b.length);
    this.bytes(b);
  }

  done() { return concat(this.parts); }
}

class R {
  constructor(b) {
    this.b = b;
    this.o = 0;
  }

  need(n) {
    if (this.o + n > this.b.length) throw new Error('Kod eksik veya bozuk');
  }

  u8() { this.need(1); return this.b[this.o++]; }

  u16() { this.need(2); const v = (this.b[this.o] << 8) | this.b[this.o + 1]; this.o += 2; return v; }

  u32() {
    this.need(4);
    const v = new DataView(this.b.buffer, this.b.byteOffset + this.o, 4).getUint32(0);
    this.o += 4;
    return v;
  }

  bytes(n) { this.need(n); const v = this.b.subarray(this.o, this.o + n); this.o += n; return v; }

  str() { const n = this.u8(); return fromUtf8(this.bytes(n)); }
}

// ---------------------------------------------------------------- kodlama

function fpToBytes(fp) {
  const parts = fp.split(':');
  if (parts.length !== 32) return null;
  const b = new Uint8Array(32);
  for (let i = 0; i < 32; i++) {
    if (!/^[0-9a-fA-F]{2}$/.test(parts[i])) return null;
    b[i] = parseInt(parts[i], 16);
  }
  return b;
}

function fpFromBytes(b) {
  return Array.from(b, (x) => x.toString(16).toUpperCase().padStart(2, '0')).join(':');
}

export function encodeCompact(info, kind, tag) {
  if (info.fpAlg !== 'sha-256') return null;
  const fp = fpToBytes(info.fp);
  if (!fp || !info.ufrag || !info.pwd) return null;
  const setup = SETUP.indexOf(info.setup || (kind === KIND_OFFER ? 'actpass' : 'active'));
  if (setup < 0) return null;
  const cands = pickCandidates(info.cands);
  const w = new W();
  w.u8(V_COMPACT);
  w.u8((kind & 1) | (setup << 1));
  w.u16(tag);
  w.str(info.ufrag);
  w.str(info.pwd);
  w.bytes(fp);
  w.str(info.mid ?? '0');
  w.u16(info.sctpPort || 5000);
  w.u32(info.maxMsg || 0);
  w.u8(cands.length);
  for (const c of cands) {
    const a = encodeAddress(c.address);
    const ct = Math.max(0, CTYPE.indexOf(c.type));
    const tt = Math.max(0, TCPTYPE.indexOf(c.tcptype));
    w.u8(a.t | ((c.proto === 'tcp' ? 1 : 0) << 2) | (tt << 3) | (ct << 5));
    w.u32(c.priority);
    w.u16(c.port);
    w.bytes(a.b);
  }
  return w.done();
}

export function decodeCompact(bytes) {
  const r = new R(bytes);
  const v = r.u8();
  if (v !== V_COMPACT) throw new Error('Desteklenmeyen kod sürümü');
  const f = r.u8();
  const kind = f & 1;
  const setup = SETUP[(f >> 1) & 3];
  const tag = r.u16();
  const info = {
    ufrag: r.str(),
    pwd: r.str(),
    fpAlg: 'sha-256',
    fp: fpFromBytes(r.bytes(32)),
    setup,
    mid: r.str(),
    sctpPort: r.u16(),
    maxMsg: r.u32(),
    cands: [],
  };
  const n = r.u8();
  for (let i = 0; i < n; i++) {
    const cf = r.u8();
    const priority = r.u32();
    const port = r.u16();
    const address = decodeAddress(cf & 3, r);
    info.cands.push({
      foundation: String(i + 1),
      component: 1,
      proto: (cf >> 2) & 1 ? 'tcp' : 'udp',
      tcptype: TCPTYPE[(cf >> 3) & 3],
      type: CTYPE[(cf >> 5) & 3],
      priority,
      port,
      address,
    });
  }
  if (!setup) throw new Error('Kod bozuk (DTLS rolü)');
  return { kind, tag, info };
}

// Bir veri kanalı oturumu için standart SDP yeniden kur.
export function buildSdp(info) {
  const mid = info.mid ?? '0';
  const sess = String(Math.floor(Math.random() * 1e15) + 1e15);
  const L = [
    'v=0',
    `o=- ${sess} 2 IN IP4 127.0.0.1`,
    's=-',
    't=0 0',
    `a=group:BUNDLE ${mid}`,
    'a=msid-semantic: WMS',
    'm=application 9 UDP/DTLS/SCTP webrtc-datachannel',
    'c=IN IP4 0.0.0.0',
  ];
  info.cands.forEach((c, i) => {
    let line = `a=candidate:${c.foundation || i + 1} 1 ${c.proto} ${c.priority} ${c.address} ${c.port} typ ${c.type}`;
    if (c.proto === 'tcp' && c.tcptype) line += ` tcptype ${c.tcptype}`;
    L.push(line + ' generation 0');
  });
  L.push('a=end-of-candidates');
  L.push(`a=ice-ufrag:${info.ufrag}`);
  L.push(`a=ice-pwd:${info.pwd}`);
  L.push('a=ice-options:trickle');
  L.push(`a=fingerprint:${info.fpAlg || 'sha-256'} ${info.fp}`);
  L.push(`a=setup:${info.setup}`);
  L.push(`a=mid:${mid}`);
  L.push(`a=sctp-port:${info.sctpPort || 5000}`);
  if (info.maxMsg) L.push(`a=max-message-size:${info.maxMsg}`);
  return L.join('\r\n') + '\r\n';
}

// ---------------------------------------------------------------- tam SDP (yedek yol)

async function deflate(bytes) {
  const cs = new CompressionStream('deflate-raw');
  const out = new Response(new Blob([bytes]).stream().pipeThrough(cs));
  return new Uint8Array(await out.arrayBuffer());
}

async function inflate(bytes) {
  const ds = new DecompressionStream('deflate-raw');
  const out = new Response(new Blob([bytes]).stream().pipeThrough(ds));
  return new Uint8Array(await out.arrayBuffer());
}

async function encodeFull(sdp, kind, tag) {
  const z = await deflate(utf8(sdp));
  const w = new W();
  w.u8(V_FULL);
  w.u8(kind & 1);
  w.u16(tag);
  w.bytes(z);
  return w.done();
}

// ---------------------------------------------------------------- dış arayüz

// Yerel SDP'yi QR metnine çevir. qr: base45 (QR alfanümerik), text: base64url (kopyala-yapıştır).
export async function encodeSignal(sdp, kind, tag) {
  const info = parseSdp(sdp);
  let bytes = encodeCompact(info, kind, tag);
  let compact = true;
  if (!bytes) {
    bytes = await encodeFull(sdp, kind, tag);
    compact = false;
  }
  return {
    qr: 'K' + b45Encode(bytes),
    text: 'k.' + b64uEncode(bytes),
    bytes: bytes.length,
    compact,
    info,
    cands: compact ? pickCandidates(info.cands) : info.cands,
  };
}

export async function decodeSignal(input) {
  const s = String(input || '').trim();
  let bytes;
  if (s.startsWith('k.')) bytes = b64uDecode(s.slice(2).replace(/\s+/g, ''));
  else if (s.startsWith('K')) bytes = b45Decode(s.slice(1));
  else throw new Error('Bu bir Köprü eşleşme kodu değil');
  if (bytes[0] === V_COMPACT) {
    const d = decodeCompact(bytes);
    return { kind: d.kind, tag: d.tag, info: d.info, sdp: null };
  }
  if (bytes[0] === V_FULL) {
    const r = new R(bytes);
    r.u8();
    const kind = r.u8() & 1;
    const tag = r.u16();
    const sdp = fromUtf8(await inflate(bytes.subarray(r.o)));
    return { kind, tag, info: parseSdp(sdp), sdp };
  }
  throw new Error('Desteklenmeyen kod sürümü');
}

export function sdpFor(decoded, midOverride) {
  if (decoded.sdp) return decoded.sdp;
  const info = { ...decoded.info };
  if (midOverride != null) info.mid = midOverride;
  return buildSdp(info);
}

// ---------------------------------------------------------------- ortak ağ tahmini

// IPv4 için /24, IPv6 için /64 önek; .local (mDNS) adları için bilinmiyor (null).
export function netKey(addr) {
  const v4 = parseIPv4(addr);
  if (v4) return `4:${v4[0]}.${v4[1]}.${v4[2]}`;
  const v6 = parseIPv6(addr);
  if (v6) return '6:' + Array.from(v6.subarray(0, 8), (x) => x.toString(16).padStart(2, '0')).join('');
  return null;
}

// true: ortak önek var; false: hiç yok (büyük olasılıkla bağlanamaz); null: bilinmiyor (mDNS).
export function shareNetwork(localCands, remoteCands) {
  const a = localCands.map((c) => netKey(c.address)).filter(Boolean);
  const b = new Set(remoteCands.map((c) => netKey(c.address)).filter(Boolean));
  if (!a.length || !b.size) return null;
  return a.some((k) => b.has(k));
}

export function isHotspotAddress(addr) {
  return /^172\.20\.10\./.test(addr);
}

// iPad, iPhone'un adaylarından hiçbiriyle ortak ağda değilse (ör. iPad iPhone'un erişim
// noktasında, Safari iPhone'da yalnızca hücresel adresi vermiş) bu adayları iPad'e hiç vermemek
// gerekir. iPad o hücresel adrese denetim paketi yollarsa iPhone'daki Safari aynı uzak adres için
// ikinci bir UDP akışı açıp ilkinin yerine koyuyor (WebKit NetworkRTCUDPSocketCocoa akışları
// yalnızca uzak adrese göre tutuyor) ve iPhone'un yanıtları iPad'e ulaşmıyor. Adaysız yanıtta
// iPad, iPhone'un erişim noktası adresini iPhone'dan gelen denetimlerden öğrenir (prflx).
export function unreachableRemote(localCands, remoteCands) {
  return shareNetwork(localCands, remoteCands) === false;
}
