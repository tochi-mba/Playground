import { midiToHz, midiToNoteName } from './PitchDetector.js';

/**
 * 6 iconic dual-voice songs tuned for singing rumble controllers.
 * Each note tuple: [midiNote (0 = rest), beats]
 */
export const BUILT_IN_SONGS = [
  {
    id: 'seven_nation',
    title: 'Seven Nation Army',
    artist: 'The White Stripes',
    bpm: 124,
    melody: [
      [52, 1.5], [52, 0.5], [55, 0.75], [52, 0.75], [50, 0.5], [48, 2.0], [47, 2.0],
      [52, 1.5], [52, 0.5], [55, 0.75], [52, 0.75], [50, 0.5], [48, 0.75], [50, 0.75], [48, 0.5], [47, 2.0],
    ],
    bass: [
      [40, 1.5], [40, 0.5], [43, 0.75], [40, 0.75], [38, 0.5], [36, 2.0], [35, 2.0],
      [40, 1.5], [40, 0.5], [43, 0.75], [40, 0.75], [38, 0.5], [36, 0.75], [38, 0.75], [36, 0.5], [35, 2.0],
    ],
  },
  {
    id: 'imperial_march',
    title: 'Imperial March',
    artist: 'Star Wars',
    bpm: 104,
    melody: [
      [55, 1], [55, 1], [55, 1], [51, 0.75], [58, 0.25], [55, 1], [51, 0.75], [58, 0.25], [55, 2],
      [62, 1], [62, 1], [62, 1], [63, 0.75], [58, 0.25], [54, 1], [51, 0.75], [58, 0.25], [55, 2],
    ],
    bass: [
      [43, 1], [0, 1], [43, 1], [0, 1], [43, 1], [0, 1], [43, 2],
      [43, 1], [0, 1], [39, 1], [0, 1], [43, 1], [0, 1], [43, 2],
    ],
  },
  {
    id: 'megalovania',
    title: 'Megalovania',
    artist: 'Undertale',
    bpm: 120,
    melody: [
      [50, 0.25], [50, 0.25], [62, 0.5], [57, 0.75], [56, 0.5], [55, 0.5], [53, 0.5], [50, 0.25], [53, 0.25], [55, 0.25],
      [48, 0.25], [48, 0.25], [62, 0.5], [57, 0.75], [56, 0.5], [55, 0.5], [53, 0.5], [50, 0.25], [53, 0.25], [55, 0.25],
      [47, 0.25], [47, 0.25], [62, 0.5], [57, 0.75], [56, 0.5], [55, 0.5], [53, 0.5], [50, 0.25], [53, 0.25], [55, 0.25],
    ],
    bass: [
      [38, 1], [38, 1], [38, 1], [38, 1],
      [36, 1], [36, 1], [36, 1], [36, 1],
      [35, 1], [35, 1], [35, 1], [35, 1],
    ],
  },
  {
    id: 'mario_theme',
    title: 'Super Mario Bros.',
    artist: 'Koji Kondo',
    bpm: 150,
    melody: [
      [64, 0.5], [64, 0.5], [0, 0.5], [64, 0.5], [0, 0.5], [60, 0.5], [64, 1], [67, 1], [0, 1], [55, 1], [0, 1],
      [60, 1], [0, 0.5], [55, 1], [0, 0.5], [52, 1], [0, 0.5], [57, 0.75], [59, 0.75], [58, 0.5], [57, 1],
    ],
    bass: [
      [48, 1], [0, 1], [43, 1], [0, 1], [43, 1], [0, 1], [48, 1], [0, 1],
      [45, 1], [0, 1], [40, 1], [0, 1], [41, 1], [43, 1], [48, 1], [0, 1],
    ],
  },
  {
    id: 'nokia_ringtone',
    title: 'Nokia Ringtone',
    artist: 'Classic 3310',
    bpm: 152,
    melody: [
      [64, 0.5], [62, 0.5], [54, 1], [56, 1],
      [61, 0.5], [59, 0.5], [50, 1], [52, 1],
      [59, 0.5], [57, 0.5], [49, 1], [52, 1], [57, 2.5], [0, 0.5],
    ],
    bass: [
      [45, 1], [45, 2], [42, 1], [42, 2], [40, 1], [40, 2], [45, 3],
    ],
  },
  {
    id: 'tetris_theme',
    title: 'Tetris (Korobeiniki)',
    artist: 'Traditional',
    bpm: 138,
    melody: [
      [64, 1], [59, 0.5], [60, 0.5], [62, 1], [60, 0.5], [59, 0.5],
      [57, 1], [57, 0.5], [60, 0.5], [64, 1], [62, 0.5], [60, 0.5],
      [59, 1.5], [60, 0.5], [62, 1], [64, 1], [60, 1], [57, 1], [57, 1.5], [0, 0.5],
    ],
    bass: [
      [40, 1], [44, 1], [40, 1], [44, 1],
      [45, 1], [48, 1], [45, 1], [48, 1],
      [44, 1], [40, 1], [45, 1], [48, 1], [45, 2],
    ],
  },
];

function expandTrack(track) {
  const out = [];
  let beat = 0;
  for (const [midi, dur] of track || []) {
    out.push({ startBeat: beat, endBeat: beat + dur, midi });
    beat += dur;
  }
  return { events: out, totalBeats: beat };
}

export class SongPlayer {
  constructor(motor, onUpdate) {
    this.motor = motor;
    this.onUpdate = onUpdate;
    this.song = BUILT_IN_SONGS[0];
    this.tempoScale = 1.0;
    this.transpose = 0;
    this.monitorVol = 0.0; // 0 = pure controller buzz only!
    this.playing = false;
    this.beatPos = 0;

    this._timer = null;
    this._lastTs = 0;
    this._audioCtx = null;
    this._melOsc = null;
    this._melGain = null;
    this._melTrack = expandTrack(this.song.melody);
    this._bassTrack = expandTrack(this.song.bass);
    this._totalBeats = Math.max(this._melTrack.totalBeats, this._bassTrack.totalBeats);
  }

  setSong(songId) {
    const found = BUILT_IN_SONGS.find((s) => s.id === songId);
    if (!found) return;
    this.song = found;
    this._melTrack = expandTrack(found.melody);
    this._bassTrack = expandTrack(found.bass);
    this._totalBeats = Math.max(this._melTrack.totalBeats, this._bassTrack.totalBeats);
    this.beatPos = 0;
    this.onUpdate?.(this.snapshot());
  }

  setMonitorVolume(v) {
    this.monitorVol = Math.max(0, Math.min(1, v));
    if (this._melGain && this._audioCtx) {
      this._melGain.gain.setTargetAtTime(this.playing ? this.monitorVol * 0.16 : 0, this._audioCtx.currentTime, 0.02);
    }
  }

  _ensureAudio() {
    if (this._audioCtx || typeof window === 'undefined') return;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    this._audioCtx = new AudioCtx();
    this._melOsc = this._audioCtx.createOscillator();
    this._melOsc.type = 'sawtooth';
    const lp = this._audioCtx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 640;
    this._melGain = this._audioCtx.createGain();
    this._melGain.gain.value = 0;
    this._melOsc.connect(lp).connect(this._melGain).connect(this._audioCtx.destination);
    this._melOsc.start();
  }

  play() {
    this._ensureAudio();
    if (this._audioCtx?.state === 'suspended') this._audioCtx.resume().catch(() => {});
    this.playing = true;
    this._lastTs = performance.now();
    if (!this._timer) this._timer = setInterval(() => this._tick(), 16);
    this.onUpdate?.(this.snapshot());
  }

  pause() {
    this.playing = false;
    this.motor.silence();
    if (this._melGain && this._audioCtx) {
      this._melGain.gain.setTargetAtTime(0, this._audioCtx.currentTime, 0.02);
    }
    this.onUpdate?.(this.snapshot());
  }

  stop() {
    this.pause();
    this.beatPos = 0;
    if (this._timer) {
      clearInterval(this._timer);
      this._timer = null;
    }
    this.onUpdate?.(this.snapshot());
  }

  _findNote(events, beat) {
    for (const ev of events) {
      if (beat >= ev.startBeat && beat < ev.endBeat) {
        // Tiny 12% tail articulation gap so repeated notes pulse distinctly on spinning motors!
        const gap = Math.min(0.08, (ev.endBeat - ev.startBeat) * 0.14);
        if (beat > ev.endBeat - gap) return 0;
        return ev.midi;
      }
    }
    return 0;
  }

  _tick() {
    if (!this.playing) return;
    const now = performance.now();
    const dt = Math.min(0.1, (now - this._lastTs) / 1000);
    this._lastTs = now;

    const effBpm = this.song.bpm * this.tempoScale;
    this.beatPos += (dt * effBpm) / 60;
    if (this.beatPos >= this._totalBeats) this.beatPos = 0;

    const melMidi = this._findNote(this._melTrack.events, this.beatPos);
    const bassMidi = this._findNote(this._bassTrack.events, this.beatPos);

    const melHz = melMidi > 0 ? midiToHz(melMidi + this.transpose) : 0;
    const bassHz = bassMidi > 0 ? midiToHz(bassMidi + this.transpose) : 0;
    const out = this.motor.playHz(melHz, bassHz, 1.0, 0.9);

    if (this._melOsc && this._melGain && this._audioCtx) {
      if (melHz > 0 && this.monitorVol > 0.01) {
        this._melOsc.frequency.setTargetAtTime(melHz, this._audioCtx.currentTime, 0.01);
        this._melGain.gain.setTargetAtTime(this.monitorVol * 0.16, this._audioCtx.currentTime, 0.015);
      } else {
        this._melGain.gain.setTargetAtTime(0, this._audioCtx.currentTime, 0.015);
      }
    }

    this.onUpdate?.({
      ...this.snapshot(),
      activeNote: melMidi > 0 ? midiToNoteName(melMidi + this.transpose) : '—',
      activeHz: melHz,
      weak: out.weak,
      strong: out.strong,
    });
  }

  snapshot() {
    return {
      songId: this.song.id,
      playing: this.playing,
      progress: this._totalBeats > 0 ? this.beatPos / this._totalBeats : 0,
      beatPos: this.beatPos,
      totalBeats: this._totalBeats,
    };
  }
}
