import { detectPitchHz } from './PitchDetector.js';

function median3(a, b, c) {
  return [a, b, c].sort((x, y) => x - y)[1];
}

/**
 * Analyzes any decoded AudioBuffer (.mp3, .wav, .ogg, .flac) into compact 35ms
 * dual-voice vibration frames containing dominant melody pitch (median-smoothed)
 * plus low-end bass energy for the heavy Left motor!
 */
export function analyzeAudioToVibeFrames(audioBuffer, { frameMs = 35 } = {}) {
  const sampleRate = audioBuffer.sampleRate;
  const len = audioBuffer.length;
  const chCount = audioBuffer.numberOfChannels || 1;
  const mono = new Float32Array(len);

  for (let c = 0; c < chCount; c++) {
    const ch = audioBuffer.getChannelData(c);
    for (let i = 0; i < len; i++) mono[i] += ch[i] / chCount;
  }

  const hop = Math.max(256, Math.round((sampleRate * frameMs) / 1000));
  const win = Math.min(2048, hop * 2);
  const frameBuf = new Float32Array(win);
  const frames = [];

  // Lightweight 1-pole low-pass (~140 Hz) to isolate kick/sub-bass punch for Left motor
  const lpAlpha = Math.min(0.95, (2 * Math.PI * 140) / sampleRate);
  let lp = 0;
  let maxBass = 0.001;
  let maxRms = 0.001;

  for (let pos = 0; pos < len; pos += hop) {
    const end = Math.min(len, pos + win);
    const count = end - pos;
    if (count < 256) break;

    let bassSq = 0;
    let totalSq = 0;
    for (let i = 0; i < count; i++) {
      const s = mono[pos + i];
      frameBuf[i] = s;
      lp += (s - lp) * lpAlpha;
      bassSq += lp * lp;
      totalSq += s * s;
    }
    for (let i = count; i < win; i++) frameBuf[i] = 0;

    const rms = Math.sqrt(totalSq / count);
    const bassRms = Math.sqrt(bassSq / count);
    if (rms > maxRms) maxRms = rms;
    if (bassRms > maxBass) maxBass = bassRms;

    const pitch = detectPitchHz(frameBuf.subarray(0, count), sampleRate, {
      minHz: 45,
      maxHz: 660,
      confidenceMin: 0.62,
      rmsMin: 0.015,
    });

    frames.push({
      timeSec: pos / sampleRate,
      melodyHz: pitch.hz,
      melodyConf: pitch.confidence,
      rms,
      bassRms,
    });
  }

  // Normalize dynamics + median-of-3 smooth melody Hz to kill 1-frame octave glitches!
  const out = frames.map((f, i) => {
    const prevHz = frames[Math.max(0, i - 1)].melodyHz || f.melodyHz;
    const nextHz = frames[Math.min(frames.length - 1, i + 1)].melodyHz || f.melodyHz;
    const smoothHz = f.melodyHz > 0 ? median3(prevHz, f.melodyHz, nextHz) : 0;
    return {
      timeSec: f.timeSec,
      melodyHz: smoothHz,
      melodyConf: f.melodyConf,
      melodyAmp: Math.min(1, f.rms / maxRms),
      bassAmp: Math.min(1, Math.pow(f.bassRms / maxBass, 1.3)),
    };
  });

  return {
    durationSec: len / sampleRate,
    frameMs,
    frames: out,
  };
}

/**
 * Plays any uploaded MP3/WAV/OGG synchronized with extracted vibration frames.
 * Speaker audio defaults to 0% (Pure Controller Buzz Only) and can blend up to 100%!
 */
export class Mp3VibePlayer {
  constructor(motor, onUpdate) {
    this.motor = motor;
    this.onUpdate = onUpdate;
    this.ctx = null;
    this.gainNode = null;
    this.srcNode = null;
    this.buffer = null;
    this.analysis = null;
    this.fileName = '';

    this.mode = 'melody_bass'; // melody_bass | subwoofer
    this.speakerMix = 0.0; // 0 = controller buzz only!
    this.playing = false;
    this.offsetSec = 0;
    this._startedAtCtx = 0;
    this._timer = null;
  }

  async loadFile(file) {
    this.stop();
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!this.ctx) {
      this.ctx = new AudioCtx();
      this.gainNode = this.ctx.createGain();
      this.gainNode.gain.value = this.speakerMix;
      this.gainNode.connect(this.ctx.destination);
    }
    const bytes = await file.arrayBuffer();
    this.buffer = await this.ctx.decodeAudioData(bytes);
    this.fileName = file.name;
    this.analysis = analyzeAudioToVibeFrames(this.buffer, { frameMs: 35 });
    this.offsetSec = 0;
    this.onUpdate?.(this.snapshot());
    return { durationSec: this.analysis.durationSec, frameCount: this.analysis.frames.length };
  }

  setSpeakerMix(v) {
    this.speakerMix = Math.max(0, Math.min(1, v));
    if (this.gainNode && this.ctx) {
      this.gainNode.gain.setTargetAtTime(this.speakerMix, this.ctx.currentTime, 0.02);
    }
  }

  play() {
    if (!this.buffer || !this.analysis || !this.ctx) return;
    if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
    this._stopSource();

    const src = this.ctx.createBufferSource();
    src.buffer = this.buffer;
    src.connect(this.gainNode);
    this.gainNode.gain.value = this.speakerMix;
    src.onended = () => {
      if (this.playing && this.currentTimeSec() >= this.analysis.durationSec - 0.1) {
        this.stop();
      }
    };
    this._startedAtCtx = this.ctx.currentTime;
    src.start(0, Math.max(0, Math.min(this.analysis.durationSec - 0.05, this.offsetSec)));
    this.srcNode = src;
    this.playing = true;
    if (!this._timer) this._timer = setInterval(() => this._tick(), 20);
    this.onUpdate?.(this.snapshot());
  }

  pause() {
    if (!this.playing) return;
    this.offsetSec = this.currentTimeSec();
    this.playing = false;
    this._stopSource();
    this.motor.silence();
    this.onUpdate?.(this.snapshot());
  }

  stop() {
    this.playing = false;
    this.offsetSec = 0;
    this._stopSource();
    this.motor.silence();
    if (this._timer) {
      clearInterval(this._timer);
      this._timer = null;
    }
    this.onUpdate?.(this.snapshot());
  }

  seek(progress01) {
    if (!this.analysis) return;
    const wasPlaying = this.playing;
    this.offsetSec = Math.max(0, Math.min(1, progress01)) * this.analysis.durationSec;
    if (wasPlaying) this.play();
    else this.onUpdate?.(this.snapshot());
  }

  currentTimeSec() {
    if (!this.playing || !this.ctx) return this.offsetSec;
    return this.offsetSec + (this.ctx.currentTime - this._startedAtCtx);
  }

  _stopSource() {
    if (this.srcNode) {
      try {
        this.srcNode.stop();
      } catch {}
      this.srcNode.disconnect();
      this.srcNode = null;
    }
  }

  _tick() {
    if (!this.playing || !this.analysis) return;
    const t = this.currentTimeSec();
    const idx = Math.min(
      this.analysis.frames.length - 1,
      Math.max(0, Math.floor((t * 1000) / this.analysis.frameMs))
    );
    const f = this.analysis.frames[idx];
    if (!f) return;

    let weak = 0;
    let strong = 0;
    const vol = this.motor.volume;
    const bassOn = this.motor.bassEnabled;
    if (vol <= 0.01) {
      this.motor.setTarget(0, 0);
    } else if (this.mode === 'melody_bass') {
      const melCap = this.motor.getMelodyMaxPwm();
      if (f.melodyHz > 0 && f.melodyAmp > 0.14) {
        weak = this.motor.calibration.hzToPwm('weak', f.melodyHz, melCap).pwm;
      } else if (f.melodyAmp > 0.45) {
        weak = Math.min(melCap, f.melodyAmp * 0.45 * vol);
      }
      strong = bassOn && vol >= 0.22 && f.bassAmp > 0.25 ? Math.min(1, f.bassAmp * Math.pow((vol - 0.2) / 0.8, 1.2)) : 0;
      this.motor.setTarget(weak, strong);
    } else {
      strong = bassOn && f.bassAmp > 0.18 ? Math.min(1, f.bassAmp * 1.1 * vol) : 0;
      weak = f.melodyAmp > 0.22 ? Math.min(1, f.melodyAmp * 0.95 * vol) : 0;
      this.motor.setTarget(weak, strong);
    }

    this.onUpdate?.({ ...this.snapshot(), activeHz: f.melodyHz, weak, strong });
  }

  snapshot() {
    const dur = this.analysis?.durationSec || 0;
    const cur = Math.min(dur, this.currentTimeSec());
    return {
      fileName: this.fileName,
      loaded: Boolean(this.analysis),
      playing: this.playing,
      durationSec: dur,
      currentSec: cur,
      progress: dur > 0 ? cur / dur : 0,
      mode: this.mode,
    };
  }
}
