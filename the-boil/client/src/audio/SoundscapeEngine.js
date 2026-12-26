import { getWaveState } from '@shared/terrain.js';

/**
 * 100% procedural Web Audio soundscape locked to the exact networked wave-phase clock.
 * Features:
 * - Continuous 6-zone environmental filtering (egg, nest, dry_sand, wet_sand, underwater, airborne)
 * - Dynamic 1–4 kHz EQ ducking on ocean surf when proximity voice is active!
 * - Zero broken external MP3 dependencies
 */
export class SoundscapeEngine {
  constructor() {
    this.ctx = null;
    this.masterGain = null;
    this.envFilter = null;
    this.surfGain = null;
    this.surfDuckFilter = null;
    this.surfFilter = null;
    this.unlocked = false;
    this.volume = 0.8;
    this.zone = 'dry_sand';
    this._heartbeatTimer = 0;
    this._stepTimer = 0;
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

      // Global environment low-pass filter (muffles cleanly in egg/underwater!)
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

      // Pink-ish noise buffer for continuous surf + breeze
      const bufSize = this.ctx.sampleRate * 3;
      const noiseBuf = this.ctx.createBuffer(1, bufSize, this.ctx.sampleRate);
      const data = noiseBuf.getChannelData(0);
      let b0 = 0, b1 = 0, b2 = 0;
      for (let i = 0; i < bufSize; i++) {
        const white = Math.random() * 2 - 1;
        b0 = 0.997 * b0 + white * 0.029;
        b1 = 0.985 * b1 + white * 0.032;
        b2 = 0.950 * b2 + white * 0.048;
        data[i] = (b0 + b1 + b2 + white * 0.14) * 0.65;
      }

      const surfSrc = this.ctx.createBufferSource();
      surfSrc.buffer = noiseBuf;
      surfSrc.loop = true;

      this.surfFilter = this.ctx.createBiquadFilter();
      this.surfFilter.type = 'lowpass';
      this.surfFilter.frequency.value = 480;

      this.surfGain = this.ctx.createGain();
      this.surfGain.gain.value = 0.12;

      surfSrc.connect(this.surfFilter);
      this.surfFilter.connect(this.surfDuckFilter);
      this.surfDuckFilter.connect(this.surfGain);
      this.surfGain.connect(this.envFilter);
      this.envFilter.connect(this.masterGain);
      this.masterGain.connect(this.ctx.destination);
      surfSrc.start();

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

  /**
   * Update continuous environmental acoustics & wave-locked surf every frame.
   */
  update(matchTime, dt, { zone = 'dry_sand', distToShore = 200, voiceSpeaking = false, moving = false } = {}) {
    if (!this.unlocked || !this.ctx) return;
    if (this.ctx.state === 'suspended' || this.ctx.state === 'interrupted') return;

    this.zone = zone;
    const now = this.ctx.currentTime;
    const wave = getWaveState(matchTime, 0);

    // 6-Zone target LPF frequency
    let targetCutoff = 16000;
    if (zone === 'egg') targetCutoff = 420;
    else if (zone === 'nest') targetCutoff = 2600;
    else if (zone === 'underwater') targetCutoff = 460;
    else if (zone === 'airborne') targetCutoff = 9500;
    this.envFilter.frequency.setTargetAtTime(targetCutoff, now, zone === 'underwater' ? 0.04 : 0.18);

    // Wave-clock-locked surf swell + proximity attenuation
    const shoreFactor = Math.max(0.18, Math.min(1.0, 1 - distToShore / 780));
    const waveEnergy = 0.25 + wave.intensity * 0.75;
    const targetSurfGain = (zone === 'egg' ? 0.08 : 0.26) * shoreFactor * waveEnergy;
    const targetSurfFreq = zone === 'underwater' ? 320 : 280 + wave.intensity * 2600 * shoreFactor;
    this.surfGain.gain.setTargetAtTime(targetSurfGain, now, 0.08);
    this.surfFilter.frequency.setTargetAtTime(targetSurfFreq, now, 0.08);

    // Dynamic 1–4 kHz wave ducking when anyone talks on proximity voice!
    this.surfDuckFilter.gain.setTargetAtTime(voiceSpeaking ? -9.0 : 0.0, now, voiceSpeaking ? 0.04 : 0.35);

    // Subtle heartbeat inside egg
    if (zone === 'egg') {
      this._heartbeatTimer -= dt;
      if (this._heartbeatTimer <= 0) {
        this._heartbeatTimer = 1.05;
        this._playTone(58, 0.11, 'sine', 0.22);
        setTimeout(() => this._playTone(50, 0.09, 'sine', 0.14), 190);
      }
    }

    // Soft flipper sand rustle while crawling
    if (moving && (zone === 'dry_sand' || zone === 'wet_sand' || zone === 'nest')) {
      this._stepTimer -= dt;
      if (this._stepTimer <= 0) {
        this._stepTimer = 0.24 + Math.random() * 0.06;
        this._playNoiseBurst(0.06, zone === 'wet_sand' ? 1400 : 2200, 0.035);
      }
    }
  }

  _playTone(freq, dur, type = 'sine', gainVal = 0.15, freqEnd = null) {
    if (!this.ctx || !this.unlocked) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    if (freqEnd) osc.frequency.exponentialRampToValueAtTime(freqEnd, now + dur);
    g.gain.setValueAtTime(gainVal, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + dur);
    osc.connect(g);
    g.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + dur + 0.02);
  }

  _playNoiseBurst(dur, filterFreq, gainVal = 0.12) {
    if (!this.ctx || !this.noiseBuf) return;
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    const filt = this.ctx.createBiquadFilter();
    filt.type = 'bandpass';
    filt.frequency.value = filterFreq;
    filt.Q.value = 1.6;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(gainVal, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + dur);
    src.connect(filt);
    filt.connect(g);
    g.connect(this.masterGain);
    src.start(now, Math.random() * 1.5, dur);
  }

  playEggCrack() {
    this._playNoiseBurst(0.11, 3200, 0.18);
    this._playTone(210, 0.07, 'triangle', 0.08, 120);
  }

  playChirp(chirpId = 1, loud = false) {
    const baseMap = { 1: 1120, 2: 680, 3: 880, 4: 540 };
    const f = baseMap[chirpId] || 840;
    const g = loud ? 0.19 : 0.08;
    this._playTone(f, loud ? 0.28 : 0.13, 'sine', g, f * 1.38);
    if (chirpId === 1) setTimeout(() => this._playTone(f * 1.15, 0.16, 'sine', g * 0.85, f * 1.5), 95);
  }

  playGullScreech() {
    this._playTone(1850, 0.42, 'sawtooth', 0.09, 1180);
    this._playNoiseBurst(0.28, 2200, 0.08);
  }

  playSeaLionBark() {
    this._playTone(240, 0.28, 'sawtooth', 0.16, 135);
    setTimeout(() => this._playTone(210, 0.26, 'sawtooth', 0.13, 120), 260);
  }

  playGrabSnap() {
    this._playNoiseBurst(0.14, 1500, 0.22);
    this._playTone(160, 0.18, 'triangle', 0.16, 70);
  }

  playFlipSuccess() {
    this._playTone(420, 0.14, 'sine', 0.11, 760);
    setTimeout(() => this._playTone(620, 0.18, 'sine', 0.1, 980), 80);
  }

  playVictory() {
    [392, 493.88, 587.33, 783.99].forEach((n, i) => {
      setTimeout(() => this._playTone(n, 0.55, 'triangle', 0.11), i * 140);
    });
  }
}
