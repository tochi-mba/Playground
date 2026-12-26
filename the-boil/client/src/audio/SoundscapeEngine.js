import { getWaveState } from '@shared/terrain.js';

/**
 * 100% procedural Web Audio soundscape locked to the exact networked wave-phase clock.
 * Features:
 * - Seamless crossfaded stereo pink-noise ocean surf (zero 3s loop clicks!)
 * - ALL world SFX routed cleanly through envFilter (authentic underwater & in-egg muffling)
 * - 3D stereo panning & smoothstep distance attenuation for world events
 * - Organic formant-filtered wildlife vocals (no raw sawtooth alarms!)
 * - Dynamic 1–4 kHz EQ ducking on ocean surf when proximity voice is actively speaking
 */
export class SoundscapeEngine {
  constructor() {
    this.ctx = null;
    this.masterGain = null;
    this.envFilter = null;
    this.surfGain = null;
    this.surfDuckFilter = null;
    this.surfFilter = null;
    this.foamGain = null;
    this.foamFilter = null;
    this.unlocked = false;
    this.volume = 0.8;
    this.zone = 'dry_sand';
    this._heartbeatTimer = 0;
    this._stepTimer = 0;
    this._stepPan = -1;
    this._listener = { x: 0, z: 0, yaw: 0 };
  }

  setListenerPose(x, z, yaw) {
    this._listener.x = x;
    this._listener.z = z;
    this._listener.yaw = yaw;
  }

  /**
   * Compute stereo pan [-1..1] and smoothstep distance gain [0..1] for any world event.
   */
  _spatialParams(wx, wz, maxDist = 420) {
    if (!Number.isFinite(wx) || !Number.isFinite(wz)) return { gain: 1, pan: 0 };
    const dx = wx - this._listener.x;
    const dz = wz - this._listener.z;
    const d = Math.hypot(dx, dz);
    if (d >= maxDist) return { gain: 0, pan: 0 };
    const t = 1 - d / maxDist;
    const gain = t * t * (3 - 2 * t);
    const rx = Math.cos(this._listener.yaw);
    const rz = -Math.sin(this._listener.yaw);
    const rightDot = d > 0.01 ? (dx * rx + dz * rz) / d : 0;
    return { gain, pan: Math.max(-0.92, Math.min(0.92, rightDot)) };
  }

  unlock() {
    if (this.unlocked) {
      if (this.ctx && (this.ctx.state === 'suspended' || this.ctx.state === 'interrupted')) {
        this.ctx.resume().catch(() => {});
      }
      return;
    }
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      this.ctx = new AC();
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.volume;

      // Global environment low-pass filter (muffles ALL world sounds in egg/underwater!)
      this.envFilter = this.ctx.createBiquadFilter();
      this.envFilter.type = 'lowpass';
      this.envFilter.frequency.value = 18000;
      this.envFilter.Q.value = 0.7;

      // Dynamic EQ dip at 2.2 kHz to keep proximity voice crystal clear over ocean surf!
      this.surfDuckFilter = this.ctx.createBiquadFilter();
      this.surfDuckFilter.type = 'peaking';
      this.surfDuckFilter.frequency.value = 2200;
      this.surfDuckFilter.Q.value = 0.85;
      this.surfDuckFilter.gain.value = 0;

      // Seamless crossfaded 8-second stereo decorrelated pink-noise buffer (ZERO loop seam clicks!)
      const sr = this.ctx.sampleRate;
      const durSec = 8;
      const bufSize = sr * durSec;
      const xfade = Math.floor(sr * 0.6);
      const noiseBuf = this.ctx.createBuffer(2, bufSize, sr);
      for (let ch = 0; ch < 2; ch++) {
        const raw = new Float32Array(bufSize + xfade);
        let b0 = 0, b1 = 0, b2 = 0;
        for (let i = 0; i < raw.length; i++) {
          const white = Math.random() * 2 - 1;
          b0 = 0.997 * b0 + white * 0.029;
          b1 = 0.985 * b1 + white * 0.032;
          b2 = 0.950 * b2 + white * 0.048;
          raw[i] = (b0 + b1 + b2 + white * 0.14) * 0.62;
        }
        const out = noiseBuf.getChannelData(ch);
        for (let i = 0; i < bufSize; i++) {
          if (i < xfade) {
            const w = i / xfade;
            out[i] = raw[i] * w + raw[bufSize + i] * (1 - w);
          } else {
            out[i] = raw[i];
          }
        }
      }

      // Layer 1: Deep ocean swell rumble
      const surfSrc = this.ctx.createBufferSource();
      surfSrc.buffer = noiseBuf;
      surfSrc.loop = true;

      this.surfFilter = this.ctx.createBiquadFilter();
      this.surfFilter.type = 'lowpass';
      this.surfFilter.frequency.value = 420;

      this.surfGain = this.ctx.createGain();
      this.surfGain.gain.value = 0.12;

      surfSrc.connect(this.surfFilter);
      this.surfFilter.connect(this.surfDuckFilter);

      // Layer 2: Delicate lacy foam fizz locked to wave surge/backwash
      const foamSrc = this.ctx.createBufferSource();
      foamSrc.buffer = noiseBuf;
      foamSrc.loop = true;
      foamSrc.playbackRate.value = 1.12;

      this.foamFilter = this.ctx.createBiquadFilter();
      this.foamFilter.type = 'bandpass';
      this.foamFilter.frequency.value = 2100;
      this.foamFilter.Q.value = 0.7;

      this.foamGain = this.ctx.createGain();
      this.foamGain.gain.value = 0.02;

      foamSrc.connect(this.foamFilter);
      this.foamFilter.connect(this.foamGain);
      this.foamGain.connect(this.surfDuckFilter);

      this.surfDuckFilter.connect(this.surfGain);
      this.surfGain.connect(this.envFilter);
      this.envFilter.connect(this.masterGain);
      this.masterGain.connect(this.ctx.destination);

      surfSrc.start();
      foamSrc.start();

      this.noiseBuf = noiseBuf;
      this.unlocked = true;
    } catch {
      // Ignore audio init failures in headless environments
    }
  }

  setVolume(v) {
    this.volume = Math.max(0, Math.min(1, v));
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.05);
    }
  }

  update(
    matchTime,
    dt,
    { zone = 'dry_sand', distToShore = 200, voiceSpeaking = false, moving = false, sprinting = false, x = 0 } = {}
  ) {
    if (!this.unlocked || !this.ctx) return;
    if (this.ctx.state === 'suspended' || this.ctx.state === 'interrupted') return;

    this.zone = zone;
    const now = this.ctx.currentTime;
    const wave = getWaveState(matchTime, x);

    let targetCutoff = 16500;
    if (zone === 'egg') targetCutoff = 440;
    else if (zone === 'nest') targetCutoff = 2800;
    else if (zone === 'underwater') targetCutoff = 460;
    else if (zone === 'airborne') targetCutoff = 9800;
    this.envFilter.frequency.setTargetAtTime(targetCutoff, now, zone === 'underwater' ? 0.04 : 0.16);

    const shoreFactor = Math.max(0.18, Math.min(1.0, 1 - distToShore / 780));
    const waveEnergy = 0.25 + wave.intensity * 0.75;
    const targetSurfGain = (zone === 'egg' ? 0.09 : 0.24) * shoreFactor * waveEnergy;
    const targetSurfFreq = zone === 'underwater' ? 300 : 240 + wave.intensity * 1900 * shoreFactor;
    this.surfGain.gain.setTargetAtTime(targetSurfGain, now, 0.08);
    this.surfFilter.frequency.setTargetAtTime(targetSurfFreq, now, 0.08);

    const foamEnergy = wave.isSurging ? 0.12 : wave.isBackwash ? 0.06 : 0.025;
    this.foamGain.gain.setTargetAtTime(foamEnergy * shoreFactor, now, 0.1);

    this.surfDuckFilter.gain.setTargetAtTime(voiceSpeaking ? -9.0 : 0.0, now, voiceSpeaking ? 0.04 : 0.35);

    // Subtle organic heartbeat inside the subterranean egg
    if (zone === 'egg') {
      this._heartbeatTimer -= dt;
      if (this._heartbeatTimer <= 0) {
        this._heartbeatTimer = 1.02;
        this._playTone(58, 0.12, 'sine', 0.20, 44, { bypassEnv: true });
        setTimeout(() => this._playTone(50, 0.10, 'sine', 0.13, 38, { bypassEnv: true }), 190);
      }
    }

    // Alternating left/right flipper sand-scrape or shallow surf-paddle foley (strictly velocity-gated!)
    if (moving && (zone === 'dry_sand' || zone === 'wet_sand' || zone === 'nest' || zone === 'surf' || zone === 'seaweed')) {
      this._stepTimer -= dt;
      if (this._stepTimer <= 0) {
        this._stepTimer = (sprinting ? 0.15 : 0.25) + Math.random() * 0.05;
        this._stepPan = -this._stepPan;
        const freq = zone === 'surf' ? 920 : zone === 'wet_sand' ? 1450 : zone === 'seaweed' ? 1750 : 2500;
        const gain = (sprinting ? 0.048 : 0.028) * (zone === 'surf' ? 1.35 : 1.0);
        this._playNoiseBurst(zone === 'surf' ? 0.11 : 0.055, freq, gain, { pan: this._stepPan * 0.25 });
      }
    }
  }

  _routeNode(node, pan = 0, bypassEnv = false) {
    const dest = bypassEnv ? this.masterGain : this.envFilter;
    if (Math.abs(pan) > 0.01 && typeof this.ctx.createStereoPanner === 'function') {
      const p = this.ctx.createStereoPanner();
      p.pan.value = pan;
      node.connect(p);
      p.connect(dest);
    } else {
      node.connect(dest);
    }
  }

  _playTone(freq, dur, type = 'sine', gainVal = 0.15, freqEnd = null, opts = {}) {
    if (!this.ctx || !this.unlocked || gainVal <= 0.001) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(Math.max(20, freq), now);
    if (freqEnd) osc.frequency.exponentialRampToValueAtTime(Math.max(20, freqEnd), now + dur);

    // Smooth 8ms attack ramp (zero digital clicks!)
    const attack = Math.min(0.012, dur * 0.25);
    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(gainVal, now + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, now + dur);

    if (opts.formantFreq) {
      const bp = this.ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = opts.formantFreq;
      bp.Q.value = opts.formantQ || 2.4;
      osc.connect(bp);
      bp.connect(g);
    } else {
      osc.connect(g);
    }

    this._routeNode(g, opts.pan || 0, Boolean(opts.bypassEnv));
    osc.start(now);
    osc.stop(now + dur + 0.02);
  }

  _playNoiseBurst(dur, filterFreq, gainVal = 0.12, opts = {}) {
    if (!this.ctx || !this.noiseBuf || gainVal <= 0.001) return;
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    const filt = this.ctx.createBiquadFilter();
    filt.type = 'bandpass';
    filt.frequency.value = filterFreq;
    filt.Q.value = opts.q || 1.6;
    const g = this.ctx.createGain();
    const attack = Math.min(0.01, dur * 0.25);
    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(gainVal, now + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, now + dur);
    src.connect(filt);
    filt.connect(g);
    this._routeNode(g, opts.pan || 0, Boolean(opts.bypassEnv));
    src.start(now, Math.random() * 5.0, dur + 0.02);
  }

  playEggCrack() {
    // Organic leathery parchment tear + tumbling sand trickle
    this._playNoiseBurst(0.14, 2800, 0.17, { q: 1.3, bypassEnv: true });
    this._playTone(190, 0.08, 'triangle', 0.07, 105, { bypassEnv: true });
  }

  playChirp(chirpId = 1, loud = false, wx = NaN, wz = NaN) {
    const sp = this._spatialParams(wx, wz, loud ? 560 : 220);
    if (sp.gain <= 0.02) return;
    const baseMap = { 1: 1120, 2: 680, 3: 880, 4: 540 };
    const f = baseMap[chirpId] || 840;
    const g = (loud ? 0.17 : 0.075) * sp.gain;
    this._playTone(f, loud ? 0.26 : 0.13, 'sine', g, f * 1.36, { pan: sp.pan });
    if (chirpId === 1) {
      setTimeout(() => this._playTone(f * 1.15, 0.15, 'sine', g * 0.85, f * 1.48, { pan: sp.pan }), 95);
    }
  }

  playGullScreech(wx = NaN, wz = NaN) {
    const sp = this._spatialParams(wx, wz, 560);
    if (sp.gain <= 0.02) return;
    // Organic formant-filtered Laughing Gull call (two descending cries + breathy air!)
    this._playTone(1780, 0.28, 'sawtooth', 0.085 * sp.gain, 1120, { formantFreq: 1650, formantQ: 3.2, pan: sp.pan });
    this._playNoiseBurst(0.24, 2100, 0.065 * sp.gain, { pan: sp.pan });
    setTimeout(() => {
      this._playTone(1480, 0.22, 'sawtooth', 0.065 * sp.gain, 960, { formantFreq: 1450, formantQ: 3.0, pan: sp.pan });
    }, 180);
  }

  playTelegraphWarning(role, wx = NaN, wz = NaN) {
    const sp = this._spatialParams(wx, wz, 340);
    if (sp.gain <= 0.04) return;
    if (role === 'seagull') {
      // Sharp overhead wing-whoosh + tense high gull warning note
      this._playNoiseBurst(0.32, 950, 0.09 * sp.gain, { q: 1.1, pan: sp.pan });
      this._playTone(1620, 0.18, 'triangle', 0.055 * sp.gain, 1280, { pan: sp.pan });
    } else {
      // Subterranean sand-tremor rumble for crab burrow ambush
      this._playNoiseBurst(0.22, 340, 0.11 * sp.gain, { q: 1.4, pan: sp.pan });
      this._playTone(110, 0.18, 'sine', 0.08 * sp.gain, 74, { pan: sp.pan });
    }
  }

  playSeaLionBark(wx = NaN, wz = NaN) {
    const sp = this._spatialParams(wx, wz, 620);
    if (sp.gain <= 0.02) return;
    // Formant-filtered resonant sea lion bark (no harsh unfiltered buzz!)
    this._playTone(235, 0.26, 'sawtooth', 0.16 * sp.gain, 132, { formantFreq: 520, formantQ: 2.2, pan: sp.pan });
    this._playNoiseBurst(0.18, 680, 0.07 * sp.gain, { pan: sp.pan });
    setTimeout(() => {
      this._playTone(215, 0.24, 'sawtooth', 0.13 * sp.gain, 120, { formantFreq: 480, formantQ: 2.2, pan: sp.pan });
    }, 250);
  }

  playGrabSnap(wx = NaN, wz = NaN) {
    const sp = this._spatialParams(wx, wz, 320);
    if (sp.gain <= 0.03) return;
    this._playNoiseBurst(0.14, 1500, 0.19 * sp.gain, { pan: sp.pan });
    this._playTone(165, 0.17, 'triangle', 0.14 * sp.gain, 72, { pan: sp.pan });
  }

  playCloseCall() {
    // Visceral adrenaline heartbeat + air whoosh!
    this._playNoiseBurst(0.24, 720, 0.12, { q: 1.0, bypassEnv: true });
    this._playTone(72, 0.14, 'sine', 0.18, 48, { bypassEnv: true });
    setTimeout(() => this._playTone(62, 0.12, 'sine', 0.12, 42, { bypassEnv: true }), 140);
  }

  playSplash(wx = NaN, wz = NaN) {
    const sp = this._spatialParams(wx, wz, 320);
    if (sp.gain <= 0.03) return;
    this._playNoiseBurst(0.28, 1250, 0.14 * sp.gain, { q: 0.9, pan: sp.pan });
  }

  playFlipSuccess() {
    this._playTone(440, 0.14, 'sine', 0.10, 760, { bypassEnv: true });
    setTimeout(() => this._playTone(640, 0.18, 'sine', 0.095, 980, { bypassEnv: true }), 80);
  }

  playVictory() {
    [392, 493.88, 587.33, 783.99].forEach((n, i) => {
      setTimeout(() => this._playTone(n, 0.58, 'triangle', 0.10, null, { bypassEnv: true }), i * 140);
    });
  }
}
