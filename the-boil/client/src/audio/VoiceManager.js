/**
 * WebRTC proximity voice chat + raw pre-AGC mic SNR stealth detector.
 *
 * Safeguards:
 * - autoGainControl: false (preserves whisper vs shout stealth dynamic range)
 * - Chrome crbug.com/933677 fix (hidden muted autoplay <audio> activates MediaStream)
 * - Explicit smoothstep distance GainNode clamped strictly to 0.0 during gameplay when out of range
 * - Real per-peer AnalyserNode RMS speech detection for accurate 1–4 kHz surf ducking
 * - Physical Room Cluster muting (zero same-room Larsen feedback in Couch Mode)
 * - Listen-only recvonly peer connections so headphone-only players still hear teammates
 */
export class VoiceManager {
  constructor(socket, soundscape) {
    this.socket = socket;
    this.soundscape = soundscape;
    this.audioMode = 'headphones'; // headphones | couch | nomic
    this.cluster = 'A';
    this.pttActive = false;
    this.usePtt = false;
    this.muted = false;
    this.localStream = null;
    this.peers = new Map(); // peerId -> { pc, audioEl, source, panner, distGain, filter, analyser, rmsBuf }
    this.peerMeta = new Map(); // peerId -> { audioMode, cluster }
    this.noiseFloorDb = -52;
    this.calibrating = false;
    this.micReady = false;
    this.micError = '';
    this.lastLevel = 0;
    this.lastSnrDb = 0;
    this.anyRemoteSpeaking = false;
    this.wakeLock = null;
    this._hiddenBin = null;
    this._meterTimer = null;
    this._analCtx = null;
    this._analyser = null;
    this._freqData = null;

    if (socket && typeof document !== 'undefined') {
      this._bindSignaling();
      this._bindLifecycle();
    }
  }

  _bindSignaling() {
    this.socket.on('rtc_offer', async ({ fromId, sdp }) => {
      if (this.audioMode === 'nomic') return;
      const pc = this._ensurePeer(fromId);
      try {
        await pc.setRemoteDescription(new RTCSessionDescription(sdp));
        const ans = await pc.createAnswer();
        await pc.setLocalDescription(ans);
        this.socket.emit('rtc_answer', { targetId: fromId, sdp: ans });
      } catch {}
    });

    this.socket.on('rtc_answer', async ({ fromId, sdp }) => {
      const entry = this.peers.get(fromId);
      if (!entry) return;
      try {
        await entry.pc.setRemoteDescription(new RTCSessionDescription(sdp));
      } catch {}
    });

    this.socket.on('rtc_ice', async ({ fromId, candidate }) => {
      const entry = this.peers.get(fromId);
      if (!entry || !candidate) return;
      try {
        await entry.pc.addIceCandidate(new RTCIceCandidate(candidate));
      } catch {}
    });
  }

  _bindLifecycle() {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        this._requestWakeLock();
        if (this.soundscape?.ctx && (this.soundscape.ctx.state === 'suspended' || this.soundscape.ctx.state === 'interrupted')) {
          this.soundscape.ctx.resume().catch(() => {});
        }
        if (this._analCtx && (this._analCtx.state === 'suspended' || this._analCtx.state === 'interrupted')) {
          this._analCtx.resume().catch(() => {});
        }
        if (this.localStream) {
          const track = this.localStream.getAudioTracks()[0];
          if (track && track.readyState === 'ended') {
            this.enableMic();
          }
        }
      }
    });
  }

  async _requestWakeLock() {
    try {
      if ('wakeLock' in navigator) {
        this.wakeLock = await navigator.wakeLock.request('screen');
      }
    } catch {}
  }

  setConfig({ audioMode, cluster, usePtt, muted }) {
    if (audioMode) this.audioMode = audioMode;
    if (cluster) this.cluster = cluster;
    if (typeof usePtt === 'boolean') this.usePtt = usePtt;
    if (typeof muted === 'boolean') this.muted = muted;
    this.setPtt(this.pttActive);
    this.socket?.emit('voice_config', {
      audioMode: this.audioMode,
      cluster: this.cluster,
      muted: this.muted,
    });
  }

  setPtt(active) {
    this.pttActive = Boolean(active);
    if (this.localStream) {
      const enabled = !this.muted && (!this.usePtt || this.pttActive) && this.audioMode !== 'nomic';
      this.localStream.getAudioTracks().forEach((t) => {
        t.enabled = enabled;
      });
    }
  }

  async enableMic() {
    if (this.audioMode === 'nomic') return false;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      this.micError = window.isSecureContext
        ? 'No microphone API found in this browser.'
        : 'Browser blocks mic on plain HTTP LAN URLs — scan the HTTPS QR code (or use Couch/Chirp mode)!';
      return false;
    }

    try {
      if (navigator.audioSession) {
        try {
          navigator.audioSession.type = 'play-and-record';
        } catch {}
      }

      // Cleanly stop any prior mic stream tracks before acquiring fresh stream
      if (this.localStream) {
        this.localStream.getTracks().forEach((t) => t.stop());
      }

      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: false,
          channelCount: 1,
        },
        video: false,
      });

      this.localStream = stream;
      this.micReady = true;
      this.micError = '';
      this.setPtt(this.pttActive);
      this._setupMicAnalyser(stream);
      this._requestWakeLock();

      const audioTrack = stream.getAudioTracks()[0];
      for (const entry of this.peers.values()) {
        const sender = entry.pc.getSenders().find((s) => s.track?.kind === 'audio');
        if (sender) sender.replaceTrack(audioTrack).catch(() => {});
        else entry.pc.addTrack(audioTrack, stream);
      }
      return true;
    } catch (err) {
      this.micError = `Mic unavailable (${err.name}). Switch to No-Mic Chirps or grant permission.`;
      this.micReady = false;
      return false;
    }
  }

  _setupMicAnalyser(stream) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    if (!this._analCtx) this._analCtx = new AC();
    if (this._analCtx.state === 'suspended') this._analCtx.resume().catch(() => {});
    const src = this._analCtx.createMediaStreamSource(stream);
    const bp = this._analCtx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 1100;
    bp.Q.value = 0.65;
    this._analyser = this._analCtx.createAnalyser();
    this._analyser.fftSize = 512;
    this._freqData = new Float32Array(this._analyser.fftSize);
    src.connect(bp);
    bp.connect(this._analyser);

    if (this._meterTimer) clearInterval(this._meterTimer);
    this._meterTimer = setInterval(() => this._sampleMic(), 100);
  }

  _sampleMic() {
    if (!this._analyser || !this._freqData) return;
    this._analyser.getFloatTimeDomainData(this._freqData);
    let sum = 0;
    for (let i = 0; i < this._freqData.length; i++) {
      sum += this._freqData[i] * this._freqData[i];
    }
    const rms = Math.sqrt(sum / this._freqData.length);
    const db = rms > 1e-6 ? 20 * Math.log10(rms) : -90;
    const flatline = rms < 1e-5;
    const canSpeak = !this.muted && (!this.usePtt || this.pttActive) && this.audioMode !== 'nomic';
    const snrDb = canSpeak ? Math.max(0, db - this.noiseFloorDb) : 0;
    const level = Math.max(0, Math.min(1, snrDb / 34));

    this.lastLevel = level;
    this.lastSnrDb = snrDb;

    this.socket.emit('voice_level', {
      level: Number(level.toFixed(3)),
      snrDb: Number(snrDb.toFixed(1)),
      flatline: canSpeak && flatline,
    });
  }

  async calibrateNoiseFloor(seconds = 3.0) {
    if (!this._analyser || !this.micReady) {
      const ok = await this.enableMic();
      if (!ok) return this.noiseFloorDb;
    }
    this.calibrating = true;
    const samples = [];
    const start = Date.now();
    while (Date.now() - start < seconds * 1000) {
      this._analyser.getFloatTimeDomainData(this._freqData);
      let sum = 0;
      for (let i = 0; i < this._freqData.length; i++) sum += this._freqData[i] * this._freqData[i];
      const rms = Math.sqrt(sum / this._freqData.length);
      samples.push(rms > 1e-6 ? 20 * Math.log10(rms) : -80);
      await new Promise((r) => setTimeout(r, 120));
    }
    samples.sort((a, b) => a - b);
    const p70 = samples[Math.floor(samples.length * 0.7)] ?? -52;
    this.noiseFloorDb = Math.max(-68, Math.min(-24, p70 + 3.5));
    this.calibrating = false;
    return this.noiseFloorDb;
  }

  syncPeers(playersList, myId) {
    const valid = new Set();
    for (const p of playersList) {
      this.peerMeta.set(p.id, { audioMode: p.audioMode, cluster: p.cluster });
      if (p.id === myId || !p.connected) continue;
      valid.add(p.id);
      if (this.audioMode === 'nomic') continue;
      // Allow initiating even without mic (recvonly transceiver) so headphone listeners hear teammates!
      if (!this.peers.has(p.id) && myId < p.id) {
        this._initiatePeer(p.id);
      }
    }
    for (const [id, entry] of this.peers.entries()) {
      if (!valid.has(id)) {
        entry.pc.close();
        if (entry.audioEl) entry.audioEl.remove();
        this.peers.delete(id);
      }
    }
  }

  _ensurePeer(peerId) {
    const existing = this.peers.get(peerId);
    if (existing) return existing.pc;

    const pc = new RTCPeerConnection({ iceServers: [] });
    if (this.localStream) {
      this.localStream.getAudioTracks().forEach((t) => pc.addTrack(t, this.localStream));
    } else if (typeof pc.addTransceiver === 'function') {
      pc.addTransceiver('audio', { direction: 'recvonly' });
    }

    pc.onicecandidate = (ev) => {
      if (ev.candidate) {
        this.socket.emit('rtc_ice', { targetId: peerId, candidate: ev.candidate });
      }
    };

    const entry = { pc, audioEl: null, panner: null, distGain: null, filter: null, analyser: null, rmsBuf: null };
    pc.ontrack = (ev) => {
      const stream = ev.streams[0];
      if (!stream) return;
      if (!this._hiddenBin) {
        this._hiddenBin = document.createElement('div');
        this._hiddenBin.style.display = 'none';
        document.body.appendChild(this._hiddenBin);
      }
      const audioEl = document.createElement('audio');
      audioEl.srcObject = stream;
      audioEl.muted = true;
      audioEl.autoplay = true;
      audioEl.playsInline = true;
      this._hiddenBin.appendChild(audioEl);
      entry.audioEl = audioEl;

      const ctx = this.soundscape?.ctx;
      if (ctx) {
        const src = ctx.createMediaStreamSource(stream);
        const filter = ctx.createBiquadFilter();
        filter.type = 'lowpass';
        filter.frequency.value = 18000;
        const panner = ctx.createPanner();
        panner.panningModel = 'HRTF';
        panner.distanceModel = 'linear';
        panner.refDistance = 40;
        panner.maxDistance = 380;
        const distGain = ctx.createGain();
        distGain.gain.value = 0;

        // Per-peer analyser for true speech-energy detection (fixes false surf ducking!)
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 256;

        src.connect(filter);
        filter.connect(panner);
        panner.connect(distGain);
        distGain.connect(analyser);
        analyser.connect(this.soundscape.masterGain || ctx.destination);

        entry.filter = filter;
        entry.panner = panner;
        entry.distGain = distGain;
        entry.analyser = analyser;
        entry.rmsBuf = new Float32Array(analyser.fftSize);
      }
    };

    this.peers.set(peerId, entry);
    return pc;
  }

  async _initiatePeer(peerId) {
    const pc = this._ensurePeer(peerId);
    try {
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      this.socket.emit('rtc_offer', { targetId: peerId, sdp: offer });
    } catch {}
  }

  /**
   * Pure smoothstep proximity attenuation helper (exported/testable!).
   */
  static computeProximityGain(dist, carried = false) {
    const maxRange = carried ? 750 : 340;
    const t = Math.max(0, Math.min(1, 1 - dist / maxRange));
    return t * t * (3 - 2 * t);
  }

  /**
   * Update 3D spatial position, smoothstep distance falloff, and same-room cluster muting!
   */
  updateSpatial(listener, remotePositionsMap = new Map(), inMatch = true) {
    const ctx = this.soundscape?.ctx;
    if (!ctx || !listener) return;
    const now = ctx.currentTime;

    if (ctx.listener.positionX) {
      ctx.listener.positionX.setTargetAtTime(listener.x, now, 0.05);
      ctx.listener.positionY.setTargetAtTime(listener.y, now, 0.05);
      ctx.listener.positionZ.setTargetAtTime(listener.z, now, 0.05);
      const fx = Math.sin(listener.yaw || 0);
      const fz = Math.cos(listener.yaw || 0);
      ctx.listener.forwardX.setTargetAtTime(fx, now, 0.05);
      ctx.listener.forwardY.setTargetAtTime(0, now, 0.05);
      ctx.listener.forwardZ.setTargetAtTime(fz, now, 0.05);
    }

    let speaking = false;
    for (const [peerId, entry] of this.peers.entries()) {
      if (!entry.distGain || !entry.panner) continue;
      const meta = this.peerMeta.get(peerId);
      const sameRoom = Boolean(meta && meta.cluster === this.cluster);
      const eitherCouch = this.audioMode === 'couch' || meta?.audioMode === 'couch';

      // Mute if no-mic OR if same physical room has a Couch/speaker user (prevents Larsen feedback!)
      if (this.audioMode === 'nomic' || (sameRoom && eitherCouch)) {
        entry.distGain.gain.setTargetAtTime(0, now, 0.05);
        continue;
      }

      const rp = remotePositionsMap.get(peerId);
      if (!rp) {
        // Strict 0.0 during gameplay when out of range or hidden (fixes anti-ESP & infinite range leak!)
        entry.distGain.gain.setTargetAtTime(inMatch ? 0.0 : 0.35, now, 0.08);
        continue;
      }

      entry.panner.positionX.setTargetAtTime(rp.x, now, 0.05);
      entry.panner.positionY.setTargetAtTime(rp.y, now, 0.05);
      entry.panner.positionZ.setTargetAtTime(rp.z, now, 0.05);

      const d = Math.hypot(rp.x - listener.x, rp.y - listener.y, rp.z - listener.z);
      const gain = VoiceManager.computeProximityGain(d, Boolean(rp.carrying || rp.carried));
      entry.distGain.gain.setTargetAtTime(gain, now, 0.05);
      if (entry.filter) {
        const lpf = rp.state === 8 ? 650 : rp.state === 0 ? 520 : 18000;
        entry.filter.frequency.setTargetAtTime(lpf, now, 0.1);
      }

      // True speech RMS detection (only duck ocean surf when someone is ACTUALLY talking!)
      if (gain > 0.06 && entry.analyser && entry.rmsBuf) {
        entry.analyser.getFloatTimeDomainData(entry.rmsBuf);
        let sum = 0;
        for (let i = 0; i < entry.rmsBuf.length; i++) sum += entry.rmsBuf[i] * entry.rmsBuf[i];
        const rms = Math.sqrt(sum / entry.rmsBuf.length);
        if (rms > 0.015) speaking = true;
      }
    }
    this.anyRemoteSpeaking = speaking;
  }

  destroy() {
    if (this._meterTimer) clearInterval(this._meterTimer);
    for (const entry of this.peers.values()) {
      entry.pc.close();
      if (entry.audioEl) entry.audioEl.remove();
    }
    this.peers.clear();
    if (this.localStream) this.localStream.getTracks().forEach((t) => t.stop());
  }
}
