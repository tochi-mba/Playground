import { getWaveState } from '@shared/terrain.js';

/**
 * 100% procedural Web Audio soundscape locked to the exact networked wave-phase clock.
 * Features:
 * - Seamless crossfaded stereo pink-noise ocean surf + gull aerial slipstream wind
 * - Continuous underwaterBlend low-pass filter (authentic diving, egg, & crab burrow acoustics)
 * - Proximity-driven turtle anxiety heartbeat (accelerating LUB-DUB under threat)
 * - Normandy beach mine click-beeps, falling Doppler artillery whistles, classic layered explosions
 * - Distinct per-species predator foley, vocalizations, senses, and attack impacts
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
    this.windGain = null;
    this.windFilter = null;
    this.unlocked = false;
    this.volume = 0.8;
    this.zone = 'dry_sand';
    this._heartbeatTimer = 0;
    this._anxietyBeatTimer = 0;
    this._stepTimer = 0;
    this._wingTimer = 0;
    this._stepPan = -1;
    this._listener = { x: 0, z: 0, yaw: 0 };
  }

  setListenerPose(x, z, yaw) {
    this._listener.x = x;
    this._listener.z = z;
    this._listener.yaw = yaw;
  }

  _spatialParams(wx, wz, maxDist = 420) {
    if (!Number.isFinite(wx) || !Number.isFinite(wz)) return { gain: 1, pan: 0 };
    const dx = wx - this._listener.x;
    const dz = wz - this._listener.z;
    const d = Math.hypot(dx, dz);
    if (d >= maxDist) return { gain: 0, pan: 0 };
    const t = 1 - d / maxDist;
    const gain = t * t * (3 - 2 * t);
    const rx = -Math.cos(this._listener.yaw);
    const rz = Math.sin(this._listener.yaw);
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

      this.envFilter = this.ctx.createBiquadFilter();
      this.envFilter.type = 'lowpass';
      this.envFilter.frequency.value = 18000;
      this.envFilter.Q.value = 0.7;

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

      // Layer 3: Gull aerial slipstream wind rush (silent on ground, exhilarating in stoop dive!)
      const windSrc = this.ctx.createBufferSource();
      windSrc.buffer = noiseBuf;
      windSrc.loop = true;
      windSrc.playbackRate.value = 1.28;

      this.windFilter = this.ctx.createBiquadFilter();
      this.windFilter.type = 'bandpass';
      this.windFilter.frequency.value = 720;
      this.windFilter.Q.value = 1.1;

      this.windGain = this.ctx.createGain();
      this.windGain.gain.value = 0.0001;

      windSrc.connect(this.windFilter);
      this.windFilter.connect(this.windGain);
      this.windGain.connect(this.masterGain);

      this.surfDuckFilter.connect(this.surfGain);
      this.surfGain.connect(this.envFilter);
      this.envFilter.connect(this.masterGain);
      this.masterGain.connect(this.ctx.destination);

      surfSrc.start();
      foamSrc.start();
      windSrc.start();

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
   * Proximity-driven survival anxiety heartbeat for hatchlings (threat01 in [0..1]).
   */
  updateHeartbeat(dt, threat01 = 0) {
    if (!this.unlocked || !this.ctx || this.ctx.state !== 'running') return;
    if (threat01 <= 0.12) {
      this._anxietyBeatTimer = Math.min(this._anxietyBeatTimer, 0.2);
      return;
    }
    this._anxietyBeatTimer -= dt;
    if (this._anxietyBeatTimer <= 0) {
      // Accelerates from ~68 BPM (0.88s) to frantic ~152 BPM (0.39s) as danger closes in!
      const interval = Math.max(0.39, 0.90 - threat01 * 0.51);
      this._anxietyBeatTimer = interval;
      const vol = 0.065 + threat01 * 0.18;
      const lubPitch = 56 + threat01 * 14;
      const dubDelay = Math.round((0.14 + (1 - threat01) * 0.06) * 1000);
      this._playTone(lubPitch, 0.11, 'sine', vol, 40, { bypassEnv: true });
      setTimeout(() => this._playTone(lubPitch * 0.86, 0.095, 'sine', vol * 0.72, 34, { bypassEnv: true }), dubDelay);
    }
  }

  update(
    matchTime,
    dt,
    {
      zone = 'dry_sand',
      distToShore = 200,
      voiceSpeaking = false,
      moving = false,
      sprinting = false,
      x = 0,
      role = 'turtle',
      speed = 0,
      diving = false,
      underwaterBlend = 0,
    } = {}
  ) {
    if (!this.unlocked || !this.ctx) return;
    if (this.ctx.state === 'suspended' || this.ctx.state === 'interrupted') return;

    this.zone = zone;
    const now = this.ctx.currentTime;
    const wave = getWaveState(matchTime, x);

    // Smooth continuous environmental filter (zero abrupt snap for surface-cruising Shark!)
    let targetCutoff = 16500;
    if (zone === 'egg') targetCutoff = 440;
    else if (zone === 'burrowed') targetCutoff = 1120;
    else if (underwaterBlend > 0.04) {
      const u = Math.max(0, Math.min(1, underwaterBlend));
      targetCutoff = 16500 * Math.pow(460 / 16500, u);
    } else if (zone === 'underwater') targetCutoff = 460;
    else if (zone === 'nest') targetCutoff = 2800;
    else if (zone === 'airborne') targetCutoff = 11500;
    this.envFilter.frequency.setTargetAtTime(targetCutoff, now, underwaterBlend > 0.2 ? 0.05 : 0.15);

    const shoreFactor = Math.max(0.18, Math.min(1.0, 1 - distToShore / 780));
    const waveEnergy = 0.25 + wave.intensity * 0.75;
    const surfZoneScale = zone === 'egg' ? 0.09 : zone === 'burrowed' ? 0.13 : 0.24;
    const targetSurfGain = surfZoneScale * shoreFactor * waveEnergy;
    const targetSurfFreq = underwaterBlend > 0.5 ? 300 : 240 + wave.intensity * 1900 * shoreFactor;
    this.surfGain.gain.setTargetAtTime(targetSurfGain, now, 0.08);
    this.surfFilter.frequency.setTargetAtTime(targetSurfFreq, now, 0.08);

    const foamEnergy = wave.isSurging ? 0.12 : wave.isBackwash ? 0.06 : 0.025;
    this.foamGain.gain.setTargetAtTime(foamEnergy * shoreFactor * (1 - underwaterBlend * 0.75), now, 0.1);
    this.surfDuckFilter.gain.setTargetAtTime(voiceSpeaking ? -9.0 : 0.0, now, voiceSpeaking ? 0.04 : 0.35);

    // Continuous Gull aerial slipstream wind rush
    if (this.windGain && this.windFilter) {
      if (role === 'seagull') {
        const sp01 = Math.max(0, Math.min(1.4, speed / 150));
        const wGain = 0.03 + sp01 * 0.085 + (diving ? 0.11 : 0);
        const wFreq = 520 + sp01 * 620 + (diving ? 540 : 0);
        this.windGain.gain.setTargetAtTime(wGain, now, 0.08);
        this.windFilter.frequency.setTargetAtTime(wFreq, now, 0.08);
      } else {
        this.windGain.gain.setTargetAtTime(0.0001, now, 0.12);
      }
    }

    // Subtle organic heartbeat inside the subterranean egg
    if (zone === 'egg') {
      this._heartbeatTimer -= dt;
      if (this._heartbeatTimer <= 0) {
        this._heartbeatTimer = 1.02;
        this._playTone(58, 0.12, 'sine', 0.20, 44, { bypassEnv: true });
        setTimeout(() => this._playTone(50, 0.10, 'sine', 0.13, 38, { bypassEnv: true }), 190);
      }
    }

    // Gull soft wingbeat whooshes while flapping/climbing
    if (role === 'seagull' && !diving) {
      this._wingTimer -= dt;
      if (this._wingTimer <= 0) {
        this._wingTimer = sprinting ? 0.42 : 0.72;
        this._playNoiseBurst(0.18, 420, sprinting ? 0.065 : 0.038, { q: 0.9, bypassEnv: true });
      }
    }

    // Role-specific locomotion foley
    if (moving && zone !== 'egg' && zone !== 'burrowed') {
      this._stepTimer -= dt;
      if (this._stepTimer <= 0) {
        this._stepPan = -this._stepPan;
        if (role === 'crab') {
          // Rapid chitinous multi-leg stereo scuttle clicks!
          const spScale = Math.max(0.55, Math.min(1.8, speed / 48));
          this._stepTimer = (sprinting ? 0.055 : 0.085) / spScale + Math.random() * 0.015;
          this._playNoiseBurst(0.024, 3800 + Math.random() * 900, sprinting ? 0.052 : 0.034, {
            q: 2.8,
            pan: this._stepPan * 0.36,
          });
        } else if (role === 'raccoon') {
          // Soft padded paw sand thumps + dry sand rustle
          this._stepTimer = (sprinting ? 0.13 : 0.21) + Math.random() * 0.03;
          this._playNoiseBurst(0.05, 1150, sprinting ? 0.05 : 0.032, { q: 1.2, pan: this._stepPan * 0.28 });
          this._playTone(105, 0.045, 'sine', sprinting ? 0.038 : 0.022, 62, { pan: this._stepPan * 0.25 });
        } else if (role === 'shark') {
          // Deep hydrofoil water-displacement tail sweeps!
          const spScale = Math.max(0.6, Math.min(1.8, speed / 72));
          this._stepTimer = (sprinting ? 0.26 : 0.44) / spScale;
          this._playNoiseBurst(0.22, 340, sprinting ? 0.085 : 0.048, { q: 0.85, pan: this._stepPan * 0.32 });
        } else if (
          zone === 'dry_sand' ||
          zone === 'wet_sand' ||
          zone === 'nest' ||
          zone === 'surf' ||
          zone === 'seaweed'
        ) {
          this._stepTimer = (sprinting ? 0.15 : 0.25) + Math.random() * 0.05;
          const freq = zone === 'surf' ? 920 : zone === 'wet_sand' ? 1450 : zone === 'seaweed' ? 1750 : 2500;
          const gain = (sprinting ? 0.048 : 0.028) * (zone === 'surf' ? 1.35 : 1.0);
          this._playNoiseBurst(zone === 'surf' ? 0.11 : 0.055, freq, gain, { pan: this._stepPan * 0.25 });
        }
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
    filt.type = opts.filterType || 'bandpass';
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

  // --- NORMANDY CHAOS SFX ---
  playMineClick(wx = NaN, wz = NaN) {
    const sp = this._spatialParams(wx, wz, 420);
    if (sp.gain <= 0.02) return;
    // Crisp metallic Hertz-horn trigger click + rapid warning beep!
    this._playNoiseBurst(0.035, 4200, 0.22 * sp.gain, { q: 2.2, pan: sp.pan });
    this._playTone(1960, 0.075, 'square', 0.085 * sp.gain, 1820, { formantFreq: 2100, formantQ: 3.0, pan: sp.pan });
    setTimeout(() => {
      this._playTone(2380, 0.085, 'square', 0.10 * sp.gain, 2240, { formantFreq: 2400, formantQ: 3.0, pan: sp.pan });
    }, 145);
  }

  playArtilleryWhistle(wx = NaN, wz = NaN, dur = 1.85) {
    const sp = this._spatialParams(wx, wz, 640);
    if (sp.gain <= 0.02) return;
    // Classic falling Doppler mortar/shell whistle!
    const d = Math.max(0.6, Math.min(2.4, dur));
    this._playTone(1480, d * 0.92, 'sine', 0.095 * sp.gain, 360, { pan: sp.pan });
    this._playNoiseBurst(d * 0.85, 1180, 0.06 * sp.gain, { q: 2.6, pan: sp.pan });
  }

  playExplosion(wx = NaN, wz = NaN, scale = 1.0) {
    const sp = this._spatialParams(wx, wz, 820);
    if (sp.gain <= 0.02) return;
    const g = sp.gain * Math.min(1.35, 0.85 + scale * 0.28);
    // 1) Sub-bass shockwave punch
    this._playTone(96, 0.52, 'sine', 0.34 * g, 24, { pan: sp.pan, bypassEnv: true });
    this._playTone(145, 0.26, 'triangle', 0.19 * g, 38, { pan: sp.pan });
    // 2) Thunderous deep detonation rumble
    this._playNoiseBurst(1.15, 240, 0.36 * g, { filterType: 'lowpass', q: 0.8, pan: sp.pan });
    // 3) Classic fireball mid-roar crackle
    this._playNoiseBurst(0.74, 920, 0.24 * g, { q: 0.9, pan: sp.pan });
    // 4) Raining sand & shell debris shower
    setTimeout(() => {
      this._playNoiseBurst(0.55, 2600, 0.10 * g, { q: 1.1, pan: sp.pan });
    }, 340);
  }

  playFlareLaunch(wx = NaN, wz = NaN) {
    const sp = this._spatialParams(wx, wz, 760);
    if (sp.gain <= 0.02) return;
    this._playTone(150, 0.18, 'sine', 0.14 * sp.gain, 58, { pan: sp.pan });
    this._playNoiseBurst(0.32, 1650, 0.075 * sp.gain, { q: 1.8, pan: sp.pan });
  }

  // --- DEDICATED PREDATOR SFX ---
  playGullScreech(wx = NaN, wz = NaN) {
    const sp = this._spatialParams(wx, wz, 580);
    if (sp.gain <= 0.02) return;
    // Authentic 5-pulse descending "ha-ha-ha-ha-haah!" Laughing Gull call
    const notes = [
      { delay: 0, f0: 1920, f1: 1580, dur: 0.11, g: 0.085 },
      { delay: 115, f0: 1840, f1: 1460, dur: 0.11, g: 0.085 },
      { delay: 230, f0: 1720, f1: 1340, dur: 0.11, g: 0.08 },
      { delay: 345, f0: 1580, f1: 1180, dur: 0.13, g: 0.075 },
      { delay: 485, f0: 1480, f1: 940, dur: 0.28, g: 0.09 },
    ];
    for (const n of notes) {
      setTimeout(() => {
        this._playTone(n.f0, n.dur, 'sawtooth', n.g * sp.gain, n.f1, {
          formantFreq: (n.f0 + n.f1) * 0.5,
          formantQ: 3.1,
          pan: sp.pan,
        });
        this._playNoiseBurst(n.dur * 0.9, n.f0 * 1.1, n.g * 0.65 * sp.gain, { pan: sp.pan });
      }, n.delay);
    }
  }

  playBeakSnap(wx = NaN, wz = NaN) {
    const sp = this._spatialParams(wx, wz, 280);
    if (sp.gain <= 0.03) return;
    this._playNoiseBurst(0.045, 3100, 0.16 * sp.gain, { q: 2.5, pan: sp.pan });
    this._playTone(420, 0.045, 'triangle', 0.10 * sp.gain, 160, { pan: sp.pan });
  }

  playBurrowDig(entering = true, wx = NaN, wz = NaN) {
    const sp = this._spatialParams(wx, wz, 340);
    if (sp.gain <= 0.03) return;
    if (entering) {
      this._playNoiseBurst(0.24, 1800, 0.16 * sp.gain, { q: 1.1, pan: sp.pan });
      this._playTone(135, 0.18, 'sine', 0.11 * sp.gain, 58, { pan: sp.pan });
    } else {
      // Explosive sand eruption!
      this._playNoiseBurst(0.28, 2200, 0.24 * sp.gain, { q: 0.9, pan: sp.pan });
      this._playTone(95, 0.16, 'triangle', 0.17 * sp.gain, 210, { pan: sp.pan });
    }
  }

  playCrabClack(hit = true, wx = NaN, wz = NaN) {
    const sp = this._spatialParams(wx, wz, 300);
    if (sp.gain <= 0.03) return;
    // Hollow chitinous pincer clack!
    this._playTone(hit ? 680 : 820, 0.055, 'triangle', (hit ? 0.18 : 0.13) * sp.gain, 240, {
      formantFreq: 1350,
      formantQ: 4.0,
      pan: sp.pan,
    });
    this._playNoiseBurst(0.05, 2900, (hit ? 0.17 : 0.11) * sp.gain, { q: 2.8, pan: sp.pan });
  }

  playKeenEars(hitCount = 0) {
    // Raccoon subtle ear-perk shimmer + crisp wood-tick echo if prey sensed
    this._playNoiseBurst(0.16, 2400, 0.06, { q: 2.0, bypassEnv: true });
    this._playTone(540, 0.18, 'sine', 0.075, 860, { bypassEnv: true });
    if (hitCount > 0) {
      setTimeout(() => this._playTone(1120, 0.16, 'triangle', 0.095, 1340, { bypassEnv: true }), 130);
    }
  }

  playCoverFlush(wx = NaN, wz = NaN) {
    const sp = this._spatialParams(wx, wz, 340);
    if (sp.gain <= 0.03) return;
    this._playNoiseBurst(0.26, 1550, 0.18 * sp.gain, { q: 1.0, pan: sp.pan });
  }

  playDriftwoodFlip(wx = NaN, wz = NaN) {
    const sp = this._spatialParams(wx, wz, 360);
    if (sp.gain <= 0.03) return;
    this._playTone(148, 0.18, 'triangle', 0.22 * sp.gain, 52, { pan: sp.pan });
    this._playNoiseBurst(0.18, 680, 0.15 * sp.gain, { q: 1.2, pan: sp.pan });
  }

  playLanternToggle(active = true, wx = NaN, wz = NaN) {
    const sp = this._spatialParams(wx, wz, 380);
    if (sp.gain <= 0.03) return;
    this._playNoiseBurst(0.04, 3600, 0.16 * sp.gain, { q: 2.6, pan: sp.pan });
    this._playTone(active ? 520 : 380, 0.14, 'sine', 0.11 * sp.gain, active ? 780 : 210, { pan: sp.pan });
  }

  playElectroSense(hitCount = 0) {
    // Sub-aquatic ampullae of Lorenzini bio-electric sonar pulse!
    this._playTone(185, 0.34, 'sine', 0.14, 92, { bypassEnv: true });
    this._playTone(620, 0.22, 'triangle', 0.065, 310, { bypassEnv: true });
    if (hitCount > 0) {
      setTimeout(() => this._playTone(940, 0.22, 'sine', 0.11, 1280, { bypassEnv: true }), 160);
    }
  }

  playSharkBite(hit = true, wx = NaN, wz = NaN) {
    const sp = this._spatialParams(wx, wz, 380);
    if (sp.gain <= 0.03) return;
    // Heavy hydro-snap + jaw crunch + surf surge
    this._playTone(135, 0.22, 'sawtooth', (hit ? 0.22 : 0.14) * sp.gain, 42, {
      formantFreq: 380,
      formantQ: 1.8,
      pan: sp.pan,
    });
    this._playNoiseBurst(0.24, hit ? 1150 : 880, (hit ? 0.24 : 0.16) * sp.gain, { q: 1.0, pan: sp.pan });
  }

  playTelegraphWarning(role, wx = NaN, wz = NaN) {
    const sp = this._spatialParams(wx, wz, 360);
    if (sp.gain <= 0.04) return;
    if (role === 'seagull') {
      this._playNoiseBurst(0.32, 950, 0.095 * sp.gain, { q: 1.1, pan: sp.pan });
      this._playTone(1620, 0.18, 'triangle', 0.055 * sp.gain, 1280, { pan: sp.pan });
    } else if (role === 'shark') {
      // Spine-tingling directional 2-pulse JAWS sub-bass warning (E1 -> F1) audible even underwater!
      this._playTone(41.2, 0.34, 'sawtooth', 0.16 * sp.gain, 43.65, {
        formantFreq: 110,
        formantQ: 1.4,
        pan: sp.pan,
        bypassEnv: true,
      });
      this._playTone(82.4, 0.30, 'sine', 0.20 * sp.gain, 87.3, { pan: sp.pan, bypassEnv: true });
      setTimeout(() => {
        this._playTone(43.65, 0.38, 'sawtooth', 0.19 * sp.gain, 41.2, {
          formantFreq: 130,
          formantQ: 1.5,
          pan: sp.pan,
          bypassEnv: true,
        });
        this._playTone(87.3, 0.34, 'sine', 0.22 * sp.gain, 82.4, { pan: sp.pan, bypassEnv: true });
      }, 310);
      this._playNoiseBurst(0.42, 480, 0.12 * sp.gain, { q: 0.9, pan: sp.pan });
    } else {
      this._playNoiseBurst(0.22, 340, 0.11 * sp.gain, { q: 1.4, pan: sp.pan });
      this._playTone(110, 0.18, 'sine', 0.08 * sp.gain, 74, { pan: sp.pan });
    }
  }

  playSeaLionBark(wx = NaN, wz = NaN) {
    const sp = this._spatialParams(wx, wz, 620);
    if (sp.gain <= 0.02) return;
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
    this._playNoiseBurst(0.24, 720, 0.12, { q: 1.0, bypassEnv: true });
    this._playTone(72, 0.14, 'sine', 0.18, 48, { bypassEnv: true });
    setTimeout(() => this._playTone(62, 0.12, 'sine', 0.12, 42, { bypassEnv: true }), 140);
  }

  playSplash(wx = NaN, wz = NaN) {
    const sp = this._spatialParams(wx, wz, 340);
    if (sp.gain <= 0.03) return;
    this._playNoiseBurst(0.28, 1250, 0.15 * sp.gain, { q: 0.9, pan: sp.pan });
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
