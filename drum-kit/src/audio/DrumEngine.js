import {
  BUILT_IN_KITS,
  createDefaultPads,
  createStudioReverbIR,
  getKitPreset,
  synthesizeVoice,
} from './KitPresets.js';

export function getSampleKey(kitId, voiceId) {
  return `${kitId}:${voiceId}`;
}

/**
 * Low-latency Web Audio drum mixer with:
 * - Real studio-recorded open-source drum samples for all 6 kits x 12 voices
 * - Velocity-coupled dynamic tone filter so soft hits sound warm and hard hits crack open
 * - Per-pad hybrid kit/voice selection + Real Audio / Synth toggle
 * - Custom uploaded AudioBuffer playback, choke groups, studio convolver reverb & analyser
 */
export class DrumEngine {
  constructor() {
    this.ctx = null;
    this.masterGain = null;
    this.compressor = null;
    this.reverb = null;
    this.reverbGain = null;
    this.analyser = null;
    this.timeData = null;

    this.pads = createDefaultPads('acoustic_maple').map((p) => ({ ...p, useSynth: false }));
    this.activeKitId = 'acoustic_maple';
    this.masterVolume = 0.88;
    this.reverbSize = 'studio';
    this.reverbWet = 0.24;
    this.humanize = true;

    this.sampleManifest = null;
    this.rawSampleBytes = new Map(); // key -> ArrayBuffer (for fast decode on AudioContext unlock)
    this.builtInBuffers = new Map(); // key -> AudioBuffer
    this._pendingLoads = new Map();
    this.sampleBuffers = new Map(); // customSampleId -> AudioBuffer
    this.chokeVoices = new Map(); // chokeGroup -> active handle[]
    this.onHitListeners = new Set();
    this.onSamplesReadyListeners = new Set();
  }

  ensureContext() {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') {
        this.ctx.resume().catch(() => {});
      }
      return this.ctx;
    }
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return null;

    this.ctx = new AudioCtx({ latencyHint: 'interactive' });
    this.masterGain = this.ctx.createGain();
    this.masterGain.gain.value = this.masterVolume;

    this.compressor = this.ctx.createDynamicsCompressor();
    this.compressor.threshold.value = -10;
    this.compressor.knee.value = 14;
    this.compressor.ratio.value = 3.5;
    this.compressor.attack.value = 0.004;
    this.compressor.release.value = 0.14;

    const limiter = this.ctx.createDynamicsCompressor();
    limiter.threshold.value = -1.5;
    limiter.knee.value = 0;
    limiter.ratio.value = 20;
    limiter.attack.value = 0.001;
    limiter.release.value = 0.06;

    this.reverb = this.ctx.createConvolver();
    this.reverb.buffer = createStudioReverbIR(this.ctx, this.reverbSize);
    this.reverbGain = this.ctx.createGain();
    this.reverbGain.gain.value = this.reverbWet;

    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 1024;
    this.timeData = new Uint8Array(this.analyser.fftSize);

    this.reverb.connect(this.reverbGain);
    this.reverbGain.connect(this.compressor);
    this.compressor.connect(limiter);
    limiter.connect(this.masterGain);
    this.masterGain.connect(this.analyser);
    this.analyser.connect(this.ctx.destination);

    // Immediately decode any eagerly preloaded raw sample buffers
    this._decodePendingRawBuffers();
    return this.ctx;
  }

  onHit(fn) {
    this.onHitListeners.add(fn);
    return () => this.onHitListeners.delete(fn);
  }

  onSamplesReady(fn) {
    this.onSamplesReadyListeners.add(fn);
    return () => this.onSamplesReadyListeners.delete(fn);
  }

  _notifySamplesReady() {
    for (const fn of this.onSamplesReadyListeners) fn();
  }

  hasRealSample(kitId, voiceId) {
    const key = getSampleKey(kitId, voiceId);
    return this.builtInBuffers.has(key) || this.rawSampleBytes.has(key);
  }

  getKitSampleCount(kitId) {
    let ready = 0;
    const total = this.sampleManifest?.kits?.[kitId]
      ? Object.keys(this.sampleManifest.kits[kitId]).length
      : 12;
    for (const p of this.pads) {
      if (this.hasRealSample(kitId, p.voiceId)) ready++;
    }
    return { ready, total };
  }

  async loadSampleManifest(url = './samples/manifest.json') {
    try {
      const res = await fetch(url);
      if (!res.ok) return false;
      this.sampleManifest = await res.json();
      await this.preloadKitSamples(this.activeKitId);
      this._notifySamplesReady();
      // Background-preload remaining 5 kits so switching & hybrid mixing feel instant
      setTimeout(() => {
        for (const kit of BUILT_IN_KITS) {
          if (kit.id !== this.activeKitId) {
            this.preloadKitSamples(kit.id).then(() => this._notifySamplesReady());
          }
        }
      }, 150);
      return true;
    } catch {
      return false;
    }
  }

  async preloadKitSamples(kitId) {
    const kitEntries = this.sampleManifest?.kits?.[kitId];
    if (!kitEntries) return 0;
    const tasks = Object.keys(kitEntries).map((voiceId) => this.ensurePadSample(kitId, voiceId));
    await Promise.all(tasks);
    return tasks.length;
  }

  async ensurePadSample(kitId, voiceId) {
    const key = getSampleKey(kitId, voiceId);
    if (this.builtInBuffers.has(key)) return this.builtInBuffers.get(key);
    const url = this.sampleManifest?.kits?.[kitId]?.[voiceId];
    if (!url) return null;

    if (this.rawSampleBytes.has(key) && this.ctx) {
      try {
        const decoded = await this.ctx.decodeAudioData(this.rawSampleBytes.get(key).slice(0));
        this.builtInBuffers.set(key, decoded);
        return decoded;
      } catch {
        return null;
      }
    }

    if (this._pendingLoads.has(key)) return this._pendingLoads.get(key);
    const task = (async () => {
      try {
        const res = await fetch(url);
        if (!res.ok) return null;
        const bytes = await res.arrayBuffer();
        this.rawSampleBytes.set(key, bytes);
        if (this.ctx) {
          const decoded = await this.ctx.decodeAudioData(bytes.slice(0));
          this.builtInBuffers.set(key, decoded);
          return decoded;
        }
        return null;
      } catch {
        return null;
      } finally {
        this._pendingLoads.delete(key);
      }
    })();
    this._pendingLoads.set(key, task);
    return task;
  }

  _decodePendingRawBuffers() {
    if (!this.ctx) return;
    for (const [key, bytes] of this.rawSampleBytes.entries()) {
      if (this.builtInBuffers.has(key)) continue;
      this.ctx
        .decodeAudioData(bytes.slice(0))
        .then((decoded) => {
          this.builtInBuffers.set(key, decoded);
          this._notifySamplesReady();
        })
        .catch(() => {});
    }
  }

  getPad(padId) {
    return this.pads.find((p) => p.id === padId) || null;
  }

  setMasterVolume(v) {
    this.masterVolume = Math.max(0, Math.min(1.5, v));
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(this.masterVolume, this.ctx.currentTime, 0.01);
    }
  }

  setReverb(size, wet) {
    if (size && size !== this.reverbSize) {
      this.reverbSize = size;
      if (this.ctx && this.reverb) {
        this.reverb.buffer = createStudioReverbIR(this.ctx, size);
      }
    }
    if (Number.isFinite(wet)) {
      this.reverbWet = Math.max(0, Math.min(1, wet));
      if (this.ctx && this.reverbGain) {
        this.reverbGain.gain.setTargetAtTime(this.reverbWet, this.ctx.currentTime, 0.02);
      }
    }
  }

  loadBuiltInKit(kitId) {
    const kit = getKitPreset(kitId);
    this.activeKitId = kit.id;
    const prevPads = new Map(this.pads.map((p) => [p.id, p]));
    this.pads = createDefaultPads(kit.id).map((next) => {
      const prev = prevPads.get(next.id);
      return { ...next, useSynth: false, chokeGroup: prev?.chokeGroup ?? next.chokeGroup };
    });
    this.setReverb(kit.reverbSize, kit.reverbWet);
    this.preloadKitSamples(kit.id).then(() => this._notifySamplesReady());
    return kit;
  }

  applyCustomKit(kitObj) {
    if (!kitObj || !Array.isArray(kitObj.pads)) return;
    this.activeKitId = kitObj.id || 'custom';
    const byId = new Map(kitObj.pads.map((p) => [p.id, p]));
    this.pads = createDefaultPads('acoustic_maple').map((def) => {
      const ov = byId.get(def.id);
      return ov ? { ...def, useSynth: false, ...ov } : { ...def, useSynth: false };
    });
    for (const p of this.pads) {
      if (!p.customSampleId && !p.useSynth) this.ensurePadSample(p.kitId, p.voiceId);
    }
    if (kitObj.reverbSize || Number.isFinite(kitObj.reverbWet)) {
      this.setReverb(kitObj.reverbSize || this.reverbSize, kitObj.reverbWet ?? this.reverbWet);
    }
  }

  exportKitSnapshot(name = 'My Custom Kit') {
    return {
      name,
      reverbSize: this.reverbSize,
      reverbWet: this.reverbWet,
      pads: this.pads.map((p) => ({ ...p })),
    };
  }

  updatePad(padId, patch) {
    const pad = this.getPad(padId);
    if (!pad) return null;
    Object.assign(pad, patch);
    if ((patch.kitId || patch.voiceId) && !pad.useSynth) {
      this.ensurePadSample(pad.kitId, pad.voiceId).then(() => this._notifySamplesReady());
    }
    return pad;
  }

  async loadCustomSample(sampleId, arrayBuffer) {
    const ctx = this.ensureContext();
    if (!ctx) return null;
    const decoded = await ctx.decodeAudioData(arrayBuffer.slice(0));
    this.sampleBuffers.set(sampleId, decoded);
    return decoded;
  }

  chokeGroup(groupName, fadeSec = 0.032) {
    if (!groupName || groupName === 'none') return;
    const active = this.chokeVoices.get(groupName);
    if (!active || active.length === 0) return;
    for (const h of active) h.stop(fadeSec);
    this.chokeVoices.set(groupName, []);
  }

  chokeAllCymbals() {
    this.chokeGroup('cymbal', 0.05);
    this.chokeGroup('hihat', 0.03);
  }

  _playBuffer(buf, pad, vel, humanizePitch, now, dryGain, wetGain) {
    const ctx = this.ctx;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = Math.pow(2, (pad.pitchSemi || 0) / 12) * humanizePitch;

    // Velocity-coupled dynamic tone filter: soft hits stay warm, hard hits crack bright!
    const toneFilter = ctx.createBiquadFilter();
    toneFilter.type = 'lowpass';
    toneFilter.frequency.setValueAtTime(2200 + vel * 17800, now);
    toneFilter.Q.setValueAtTime(0.65, now);

    const env = ctx.createGain();
    const dynGain = Math.pow(vel, 1.25);
    const maxDur = Math.max(0.08, buf.duration * (pad.decayMult || 1));
    env.gain.setValueAtTime(dynGain, now);
    if (pad.decayMult < 0.99) {
      env.gain.setValueAtTime(dynGain, now + maxDur * 0.45);
      env.gain.exponentialRampToValueAtTime(0.001, now + maxDur);
    }

    src.connect(toneFilter).connect(env);
    env.connect(dryGain);
    env.connect(wetGain);
    src.start(now);
    if (pad.decayMult < 0.99) src.stop(now + maxDur + 0.02);

    return {
      stop(fade = 0.03) {
        try {
          const t = ctx.currentTime;
          env.gain.cancelScheduledValues(t);
          env.gain.setValueAtTime(Math.max(0.0001, env.gain.value), t);
          env.gain.exponentialRampToValueAtTime(0.0001, t + fade);
          src.stop(t + fade + 0.01);
        } catch {}
      },
    };
  }

  trigger(padId, velocity = 0.88, when = null, meta = {}) {
    const pad = this.getPad(padId);
    if (!pad) return false;
    const ctx = this.ensureContext();
    const vel = Math.max(0.1, Math.min(1.0, velocity));

    for (const fn of this.onHitListeners) {
      fn({ padId, velocity: vel, source: meta.source || 'ui', label: pad.label });
    }
    if (!ctx) return false;

    const now = when ?? ctx.currentTime;
    if (pad.chokeGroup && pad.chokeGroup !== 'none') {
      this.chokeGroup(pad.chokeGroup, 0.028);
    }

    const dryGain = ctx.createGain();
    dryGain.gain.value = pad.volume;
    const wetGain = ctx.createGain();
    wetGain.gain.value = pad.volume * pad.reverbSend;

    const panner = ctx.createStereoPanner();
    panner.pan.value = Math.max(-1, Math.min(1, pad.pan || 0));

    dryGain.connect(panner);
    panner.connect(this.compressor);
    wetGain.connect(this.reverb);

    const humanizePitch = this.humanize ? 1 + (Math.random() - 0.5) * 0.022 : 1;
    let handle = null;

    const sampleKey = getSampleKey(pad.kitId, pad.voiceId);
    if (pad.customSampleId && this.sampleBuffers.has(pad.customSampleId)) {
      handle = this._playBuffer(this.sampleBuffers.get(pad.customSampleId), pad, vel, humanizePitch, now, dryGain, wetGain);
    } else if (!pad.useSynth && this.builtInBuffers.has(sampleKey)) {
      handle = this._playBuffer(this.builtInBuffers.get(sampleKey), pad, vel, humanizePitch, now, dryGain, wetGain);
    } else {
      if (!pad.useSynth && this.sampleManifest?.kits?.[pad.kitId]?.[pad.voiceId]) {
        this.ensurePadSample(pad.kitId, pad.voiceId).then(() => this._notifySamplesReady());
      }
      handle = synthesizeVoice(ctx, dryGain, wetGain, pad.kitId, pad.voiceId, {
        velocity: vel,
        pitchSemi: pad.pitchSemi,
        decayMult: pad.decayMult,
        humanizePitch,
        now,
      });
    }

    if (handle && pad.chokeGroup && pad.chokeGroup !== 'none') {
      const list = this.chokeVoices.get(pad.chokeGroup) || [];
      list.push(handle);
      this.chokeVoices.set(pad.chokeGroup, list.slice(-4));
    }
    return true;
  }

  playMetronomeClick(isAccent = false, when = null) {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = when ?? ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(isAccent ? 1480 : 980, now);
    const env = ctx.createGain();
    env.gain.setValueAtTime(isAccent ? 0.24 : 0.14, now);
    env.gain.exponentialRampToValueAtTime(0.001, now + 0.035);
    osc.connect(env).connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.04);
  }

  getWaveformSamples() {
    if (!this.analyser || !this.timeData) return null;
    this.analyser.getByteTimeDomainData(this.timeData);
    return this.timeData;
  }

  static listBuiltInKits() {
    return BUILT_IN_KITS;
  }
}
