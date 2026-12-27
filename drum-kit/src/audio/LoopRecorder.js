/**
 * Pure quantization helper (exported for unit tests).
 * Snaps a normalized beat offset inside a loop to the nearest 1/16th step.
 */
export function quantizeBeatOffset(beatPos, loopBeats, subdivisionsPerBeat = 4) {
  const totalSteps = loopBeats * subdivisionsPerBeat;
  const step = Math.round((beatPos / loopBeats) * totalSteps) % totalSteps;
  return (step < 0 ? step + totalSteps : step) / subdivisionsPerBeat;
}

/**
 * Lookahead Metronome + Multi-Layer Live Loop Recorder (Rec / Overdub / Play / Stop / Clear).
 */
export class LoopRecorder {
  constructor(engine, callbacks = {}) {
    this.engine = engine;
    this.callbacks = callbacks;

    this.bpm = 112;
    this.bars = 2;
    this.beatsPerBar = 4;
    this.metronomeOn = false;
    this.quantize = true;

    this.mode = 'stopped'; // stopped | playing | recording | overdubbing
    this.events = []; // [{ beat, padId, velocity }]
    this.playheadBeat = 0;

    this._timer = null;
    this._lastTs = 0;
    this._lastStep = -1;
    this._tapTimes = [];
  }

  get loopBeats() {
    return this.bars * this.beatsPerBar;
  }

  setBpm(val) {
    this.bpm = Math.max(40, Math.min(220, Math.round(Number(val) || 112)));
  }

  tapTempo(nowMs = performance.now()) {
    this._tapTimes = this._tapTimes.filter((t) => nowMs - t < 2400);
    this._tapTimes.push(nowMs);
    if (this._tapTimes.length >= 2) {
      let sum = 0;
      for (let i = 1; i < this._tapTimes.length; i++) {
        sum += this._tapTimes[i] - this._tapTimes[i - 1];
      }
      const avgMs = sum / (this._tapTimes.length - 1);
      if (avgMs > 180) this.setBpm(60000 / avgMs);
    }
    return this.bpm;
  }

  recordHit(padId, velocity = 0.85) {
    if (this.mode !== 'recording' && this.mode !== 'overdubbing') return;
    const rawBeat = this.playheadBeat % this.loopBeats;
    const beat = this.quantize ? quantizeBeatOffset(rawBeat, this.loopBeats, 4) : rawBeat;
    this.events.push({ beat, padId, velocity });
    this.callbacks.onStateChange?.(this.snapshot());
  }

  toggleMetronome() {
    this.metronomeOn = !this.metronomeOn;
    if (this.metronomeOn && this.mode === 'stopped') {
      this._ensureLoop();
    } else if (!this.metronomeOn && this.mode === 'stopped') {
      this._stopTimer();
    }
    this.callbacks.onStateChange?.(this.snapshot());
    return this.metronomeOn;
  }

  startRecord(overdub = false) {
    if (!overdub) {
      this.events = [];
      this.playheadBeat = 0;
      this._lastStep = -1;
    }
    this.mode = overdub ? 'overdubbing' : 'recording';
    this._ensureLoop();
    this.callbacks.onStateChange?.(this.snapshot());
  }

  togglePlay() {
    if (this.mode === 'playing' || this.mode === 'recording' || this.mode === 'overdubbing') {
      this.stop();
      return;
    }
    this.mode = 'playing';
    this.playheadBeat = 0;
    this._lastStep = -1;
    this._ensureLoop();
    this.callbacks.onStateChange?.(this.snapshot());
  }

  stop() {
    this.mode = 'stopped';
    this.playheadBeat = 0;
    this._lastStep = -1;
    if (!this.metronomeOn) this._stopTimer();
    this.callbacks.onStateChange?.(this.snapshot());
  }

  clear() {
    this.events = [];
    this.callbacks.onStateChange?.(this.snapshot());
  }

  snapshot() {
    return {
      mode: this.mode,
      bpm: this.bpm,
      bars: this.bars,
      metronomeOn: this.metronomeOn,
      quantize: this.quantize,
      eventCount: this.events.length,
      beatInBar: Math.floor(this.playheadBeat) % this.beatsPerBar,
      progress: (this.playheadBeat % this.loopBeats) / this.loopBeats,
    };
  }

  _ensureLoop() {
    if (this._timer) return;
    this._lastTs = performance.now();
    this._timer = setInterval(() => this._tick(), 12);
  }

  _stopTimer() {
    if (this._timer) {
      clearInterval(this._timer);
      this._timer = null;
    }
  }

  _tick() {
    const now = performance.now();
    const dtSec = Math.min(0.1, Math.max(0, (now - this._lastTs) / 1000));
    this._lastTs = now;

    const prevBeat = this.playheadBeat;
    const deltaBeats = (dtSec * this.bpm) / 60;
    this.playheadBeat = (this.playheadBeat + deltaBeats) % this.loopBeats;

    const curBeatInt = Math.floor(this.playheadBeat);
    const prevBeatInt = Math.floor(prevBeat);
    if (curBeatInt !== prevBeatInt || deltaBeats > 0 && this._lastStep === -1) {
      this._lastStep = curBeatInt;
      if (this.metronomeOn) {
        this.engine.playMetronomeClick(curBeatInt % this.beatsPerBar === 0);
      }
      this.callbacks.onBeat?.(curBeatInt % this.beatsPerBar);
    }

    if (this.mode === 'playing' || this.mode === 'recording' || this.mode === 'overdubbing') {
      const wrapped = this.playheadBeat < prevBeat;
      for (const ev of this.events) {
        const hit = wrapped
          ? ev.beat >= prevBeat || ev.beat < this.playheadBeat
          : ev.beat >= prevBeat && ev.beat < this.playheadBeat;
        if (hit) {
          this.engine.trigger(ev.padId, ev.velocity, null, { source: 'loop' });
        }
      }
      if (wrapped && this.mode === 'recording' && this.events.length > 0) {
        this.mode = 'overdubbing';
      }
    }

    this.callbacks.onProgress?.((this.playheadBeat % this.loopBeats) / this.loopBeats);
  }

  destroy() {
    this._stopTimer();
  }
}
