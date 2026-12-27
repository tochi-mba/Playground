/**
 * YIN Pitch Detector & musical frequency helpers for mic-calibrating
 * spinning ERM controller rumble motors (typically 30–200 Hz fundamental).
 */

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

export function hzToMidi(hz) {
  if (!hz || hz <= 0) return -1;
  return 69 + 12 * Math.log2(hz / 440);
}

export function midiToHz(midi) {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

export function midiToNoteName(midi) {
  const r = Math.round(midi);
  if (r < 0) return '—';
  const name = NOTE_NAMES[((r % 12) + 12) % 12];
  const octave = Math.floor(r / 12) - 1;
  return `${name}${octave}`;
}

export function centsOff(actualHz, targetHz) {
  if (!actualHz || !targetHz || actualHz <= 0 || targetHz <= 0) return 0;
  return 1200 * Math.log2(actualHz / targetHz);
}

/**
 * Folds any song/piano note cleanly by exact octaves into the calibrated motor range.
 */
export function foldHzIntoRange(hz, minHz, maxHz) {
  if (!hz || hz <= 0) return { foldedHz: 0, octavesShifted: 0 };
  if (!minHz || !maxHz || maxHz <= minHz) return { foldedHz: hz, octavesShifted: 0 };
  let f = hz;
  let oct = 0;
  while (f > maxHz && oct > -6) {
    f /= 2;
    oct--;
  }
  while (f < minHz && oct < 6) {
    f *= 2;
    oct++;
  }
  return { foldedHz: Math.max(minHz, Math.min(maxHz, f)), octavesShifted: oct };
}

/**
 * Pure YIN cumulative-mean normalized difference pitch detector.
 * Robust against harmonic-rich motor buzz and desk resonance!
 */
export function detectPitchHz(samples, sampleRate, opts = {}) {
  const minHz = opts.minHz ?? 32;
  const maxHz = opts.maxHz ?? 620;
  const yinThreshold = opts.yinThreshold ?? 0.16;
  const confidenceMin = opts.confidenceMin ?? 0.70;
  const rmsMin = opts.rmsMin ?? 0.008;

  const n = samples?.length || 0;
  if (n < 256 || !sampleRate) return { hz: 0, confidence: 0, rms: 0 };

  let sumSq = 0;
  for (let i = 0; i < n; i++) sumSq += samples[i] * samples[i];
  const rms = Math.sqrt(sumSq / n);
  if (rms < rmsMin) return { hz: 0, confidence: 0, rms };

  const minTau = Math.max(2, Math.floor(sampleRate / maxHz));
  const maxTau = Math.min(Math.floor(n / 2), Math.ceil(sampleRate / minHz));
  if (maxTau <= minTau + 2) return { hz: 0, confidence: 0, rms };

  const yinLen = maxTau + 2;
  const diff = new Float32Array(yinLen);
  const cmnd = new Float32Array(yinLen);
  cmnd[0] = 1;

  let runningSum = 0;
  for (let tau = 1; tau <= maxTau + 1; tau++) {
    let s = 0;
    const limit = n - tau;
    for (let i = 0; i < limit; i += 2) {
      const d = samples[i] - samples[i + tau];
      s += d * d;
    }
    diff[tau] = s;
    runningSum += s;
    cmnd[tau] = runningSum > 0 ? (s * tau) / runningSum : 1;
  }

  // Absolute threshold search: first local minimum below yinThreshold
  let bestTau = -1;
  for (let tau = minTau; tau <= maxTau; tau++) {
    if (cmnd[tau] < yinThreshold) {
      while (tau + 1 <= maxTau && cmnd[tau + 1] < cmnd[tau]) tau++;
      bestTau = tau;
      break;
    }
  }

  // Fallback to global minimum inside search range
  if (bestTau === -1) {
    let minVal = Infinity;
    for (let tau = minTau; tau <= maxTau; tau++) {
      if (cmnd[tau] < minVal) {
        minVal = cmnd[tau];
        bestTau = tau;
      }
    }
  }

  if (bestTau <= 0) return { hz: 0, confidence: 0, rms };
  const confidence = Math.max(0, Math.min(1, 1 - cmnd[bestTau]));
  if (confidence < confidenceMin) return { hz: 0, confidence, rms };

  // Parabolic interpolation for sub-sample frequency precision
  const y0 = cmnd[Math.max(1, bestTau - 1)];
  const y1 = cmnd[bestTau];
  const y2 = cmnd[Math.min(maxTau + 1, bestTau + 1)];
  const denom = y0 - 2 * y1 + y2;
  const shift = Math.abs(denom) > 1e-6 ? 0.5 * (y0 - y2) / denom : 0;
  const refinedTau = Math.max(minTau, bestTau + Math.max(-0.5, Math.min(0.5, shift)));

  return { hz: sampleRate / refinedTau, confidence, rms };
}

/**
 * Live browser microphone pitch listener with AGC/NS/echo cancellation disabled
 * so Chrome never suppresses steady controller buzz as "background noise".
 */
export class MicListener {
  constructor() {
    this.ctx = null;
    this.stream = null;
    this.analyser = null;
    this.buf = null;
    this.active = false;
  }

  async start() {
    if (this.active) return { ok: true };
    if (!navigator?.mediaDevices?.getUserMedia) {
      return { ok: false, error: 'Microphone API unavailable in this browser.' };
    }
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
      });
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AudioCtx();
      const src = this.ctx.createMediaStreamSource(this.stream);
      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 4096;
      src.connect(this.analyser);
      this.buf = new Float32Array(this.analyser.fftSize);
      this.active = true;
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err?.message || 'Microphone permission denied.' };
    }
  }

  stop() {
    if (this.stream) {
      for (const t of this.stream.getTracks()) t.stop();
      this.stream = null;
    }
    if (this.ctx) {
      this.ctx.close().catch(() => {});
      this.ctx = null;
    }
    this.analyser = null;
    this.active = false;
  }

  samplePitch(opts = {}) {
    if (!this.active || !this.analyser || !this.buf || !this.ctx) {
      return { hz: 0, confidence: 0, rms: 0, waveform: null };
    }
    this.analyser.getFloatTimeDomainData(this.buf);
    const res = detectPitchHz(this.buf, this.ctx.sampleRate, {
      minHz: 28,
      maxHz: 420,
      confidenceMin: 0.62,
      rmsMin: opts.rmsMin ?? 0.005,
    });
    return { ...res, waveform: this.buf };
  }
}
