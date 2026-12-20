// Köprü Safari — iki tarayıcı arasında doğrudan WebRTC veri kanalı (sunucusuz, QR ile eşleşme).
//
// STUN/TURN sunucusu kullanılmaz (iceServers boş). Bu yüzden yalnızca yerel ağ
// adayları (host) toplanır ve bağlantı ancak iki cihaz aynı IP ağındaysa kurulur.
// Safari, yerel IP adreslerini sayfaya yalnızca kamera/mikrofon izni verilmişse
// açar; bu nedenle eşleşmeden önce kamera açılır (QR okumak için zaten gerekli).

import { Emitter, randomU32, sleep } from './util.js';
import { encodeSignal, decodeSignal, sdpFor, unreachableRemote, KIND_OFFER, KIND_ANSWER } from './signal.js';
import { log } from './log.js';

const RTC = { iceServers: [], bundlePolicy: 'max-bundle', rtcpMuxPolicy: 'require' };

function waitGathering(pc, ms) {
  return new Promise((resolve) => {
    if (pc.iceGatheringState === 'complete') {
      resolve();
      return;
    }
    let timer = null;
    const done = () => {
      clearTimeout(timer);
      pc.removeEventListener('icegatheringstatechange', onState);
      pc.removeEventListener('icecandidate', onCand);
      resolve();
    };
    const onState = () => {
      if (pc.iceGatheringState === 'complete') done();
    };
    const onCand = (e) => {
      if (!e.candidate) done();
    };
    timer = setTimeout(done, ms);
    pc.addEventListener('icegatheringstatechange', onState);
    pc.addEventListener('icecandidate', onCand);
  });
}

export class Link extends Emitter {
  constructor() {
    super();
    this.pc = null;
    this.dc = null;
    this.state = 'idle';
    this.tag = 0;
    this.offerMid = null;
    this.localCands = [];
    this.remoteCands = [];
  }

  _setState(s) {
    if (this.state === s) return;
    this.state = s;
    log('Köprü durumu:', s);
    this.emit('state', s);
  }

  _newPc() {
    const pc = new RTCPeerConnection(RTC);
    pc.addEventListener('iceconnectionstatechange', () => {
      if (this.pc !== pc) return;
      log('ICE:', pc.iceConnectionState);
      this.emit('ice', pc.iceConnectionState);
      if (pc.iceConnectionState === 'failed') this._setState('failed');
    });
    pc.addEventListener('connectionstatechange', () => {
      if (this.pc !== pc) return;
      const s = pc.connectionState;
      log('Bağlantı:', s);
      if (s === 'connected') {
        if (this.dc && this.dc.readyState === 'open') this._setState('open');
      } else if (s === 'disconnected') this._setState('unstable');
      else if (s === 'failed') this._setState('failed');
      else if (s === 'closed') this._setState('closed');
    });
    pc.addEventListener('icegatheringstatechange', () => log('Aday toplama:', pc.iceGatheringState));
    return pc;
  }

  _bindDc(dc) {
    this.dc = dc;
    dc.binaryType = 'arraybuffer';
    dc.addEventListener('open', () => {
      if (this.dc !== dc) return;
      log('Veri kanalı açık');
      this._setState('open');
      this.emit('open', dc);
      this.path().then((p) => p && this.emit('path', p)).catch(() => {});
    });
    dc.addEventListener('close', () => {
      if (this.dc !== dc) return;
      log('Veri kanalı kapandı');
      if (this.state !== 'idle') this._setState('closed');
      this.emit('close');
    });
    dc.addEventListener('error', (e) => log('Veri kanalı hatası:', e.error?.message || 'bilinmiyor'));
  }

  async _gather(pc) {
    await waitGathering(pc, 3500);
    // Bazı sürümlerde "complete" olayı gecikir; elde olanla devam edilir.
    const sdp = pc.localDescription.sdp;
    return sdp;
  }

  _checkCands(sig) {
    this.localCands = sig.cands;
    log('Yerel adaylar:', sig.cands.map((c) => `${c.proto}:${c.address}:${c.port}`).join(' , ') || '(yok)');
    if (!sig.cands.length) {
      throw new Error('Yerel ağ adresi bulunamadı. Wi-Fi açık mı, iki cihaz aynı ağda mı? (Kamera izni verilmediyse Safari adresleri gizler.)');
    }
    if (sig.cands.every((c) => c.address.endsWith('.local'))) {
      log('Uyarı: yalnızca .local (mDNS) adayları var; kamera izni verilmemiş olabilir.');
    }
  }

  // iPad (alıcı): teklif üret.
  async makeOffer() {
    this.close();
    const pc = (this.pc = this._newPc());
    this._bindDc(pc.createDataChannel('kopru', { ordered: true }));
    this._setState('gathering');
    await pc.setLocalDescription(await pc.createOffer());
    const sdp = await this._gather(pc);
    this.tag = (randomU32() & 0xffff) || 1;
    const sig = await encodeSignal(sdp, KIND_OFFER, this.tag);
    this.offerMid = sig.info.mid ?? '0';
    this._checkCands(sig);
    log(`Teklif kodu hazır: ${sig.bytes} bayt, ${sig.compact ? 'kompakt' : 'tam SDP'}`);
    this._setState('offered');
    return sig;
  }

  // iPhone (verici): teklifi oku, yanıt üret.
  async acceptOffer(text) {
    const d = await decodeSignal(text);
    if (d.kind !== KIND_OFFER) throw new Error('Bu bir yanıt kodu; iPad\'in gösterdiği eşleşme kodunu okutun.');
    this.remoteCands = d.info.cands;
    log('Uzak adaylar:', d.info.cands.map((c) => `${c.proto}:${c.address}:${c.port}`).join(' , '));
    this.close();
    const pc = (this.pc = this._newPc());
    pc.addEventListener('datachannel', (e) => this._bindDc(e.channel));
    this._setState('gathering');
    await pc.setRemoteDescription({ type: 'offer', sdp: sdpFor(d) });
    await pc.setLocalDescription(await pc.createAnswer());
    const sdp = await this._gather(pc);
    const sig = await encodeSignal(sdp, KIND_ANSWER, d.tag);
    this._checkCands(sig);
    log(`Yanıt kodu hazır: ${sig.bytes} bayt`);
    this._setState('answered');
    return sig;
  }

  // iPad: iPhone'un yanıtını uygula.
  async acceptAnswer(text) {
    if (!this.pc || this.state !== 'offered') throw new Error('Önce eşleşme kodu üretilmeli');
    const d = await decodeSignal(text);
    if (d.kind !== KIND_ANSWER) throw new Error('Bu, iPad\'in kendi kodu; iPhone\'un gösterdiği yanıt kodunu okutun.');
    if (d.tag !== this.tag) throw new Error('Bu yanıt kodu bu eşleşmeye ait değil (eski kod). iPhone\'da iPad kodunu yeniden okutun.');
    this.remoteCands = d.info.cands;
    log('Uzak adaylar:', d.info.cands.map((c) => `${c.proto}:${c.address}:${c.port}`).join(' , '));
    this._setState('connecting');
    let sdp = sdpFor(d, this.offerMid);
    this.prflxOnly = false;
    // __kopruForcePrflx: uçtan uca testte erişim noktası durumunu taklit etmek için.
    if (!d.sdp && (unreachableRemote(this.localCands, d.info.cands) || globalThis.__kopruForcePrflx)) {
      // Ayrıntı: signal.js › unreachableRemote. iPhone'un adresi iPhone'dan gelen denetimlerden öğrenilir.
      sdp = sdpFor({ ...d, info: { ...d.info, cands: [] } }, this.offerMid).replace(/a=end-of-candidates\r?\n/g, '');
      this.prflxOnly = true;
      log('iPhone\'un adresi iPad\'in ağında değil; adres verilmeden, iPhone\'dan gelen denetimlerle bağlanılıyor (prflx).');
    }
    await this.pc.setRemoteDescription({ type: 'answer', sdp });
    // Süre sınırı: 20 sn içinde kanal açılmazsa başarısız say.
    sleep(20000).then(() => {
      if (this.state === 'connecting') {
        log('Bağlantı 20 sn içinde kurulamadı');
        this._setState('failed');
      }
    });
  }

  // Tanılama: tüm aday çiftleri ve sayaçları tek satırda (* = seçili çift).
  async pairsText() {
    if (!this.pc || this.pc.signalingState === 'closed') return '';
    const stats = await this.pc.getStats();
    let tr = null;
    const pairs = [];
    stats.forEach((s) => {
      if (s.type === 'transport') tr = s;
      else if (s.type === 'candidate-pair') pairs.push(s);
    });
    const d = (c) => (c ? `${c.candidateType || '?'}:${c.address || c.ip || '?'}:${c.port ?? '?'}` : '?');
    const v = (x) => (x == null ? '-' : x);
    const list = pairs.map((p) => `${tr && p.id === tr.selectedCandidatePairId ? '*' : ''}${d(stats.get(p.localCandidateId))}⇄${d(stats.get(p.remoteCandidateId))} `
      + `${p.state}${p.nominated ? '/N' : ''} gö=${v(p.bytesSent)} al=${v(p.bytesReceived)} istek=${v(p.requestsSent)}→${v(p.responsesReceived)} gelen=${v(p.requestsReceived)}→${v(p.responsesSent)}`);
    return `${tr ? `dtls=${v(tr.dtlsState)} çift değişimi=${v(tr.selectedCandidatePairChanges)} · ` : ''}${list.join(' | ') || 'çift yok'}`;
  }

  async path() {
    if (!this.pc) return null;
    const stats = await this.pc.getStats();
    let pair = null;
    stats.forEach((s) => {
      if (s.type === 'transport' && s.selectedCandidatePairId) pair = stats.get(s.selectedCandidatePairId) || pair;
    });
    if (!pair) {
      stats.forEach((s) => {
        if (s.type === 'candidate-pair' && s.state === 'succeeded' && (s.nominated || s.selected)) pair = pair || s;
      });
    }
    if (!pair) return null;
    const pick = (c) => c && {
      address: c.address || c.ip || '?',
      port: c.port,
      type: c.candidateType,
      protocol: c.protocol,
      networkType: c.networkType || '',
    };
    return {
      local: pick(stats.get(pair.localCandidateId)),
      remote: pick(stats.get(pair.remoteCandidateId)),
      rtt: pair.currentRoundTripTime,
      bytesSent: pair.bytesSent,
      bytesReceived: pair.bytesReceived,
    };
  }

  close() {
    const pc = this.pc;
    const dc = this.dc;
    this.pc = null;
    this.dc = null;
    try {
      dc?.close();
    } catch {
      /* yoksay */
    }
    try {
      pc?.close();
    } catch {
      /* yoksay */
    }
    this._setState('idle');
  }
}
