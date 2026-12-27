import { midiToHz, midiToNoteName } from '../audio/PitchDetector.js';

const PIANO_KEYS = [
  { midi: 40, black: false, key: '' },
  { midi: 41, black: false, key: '' },
  { midi: 42, black: true, key: '' },
  { midi: 43, black: false, key: '' },
  { midi: 44, black: true, key: '' },
  { midi: 45, black: false, key: '' },
  { midi: 46, black: true, key: '' },
  { midi: 47, black: false, key: '' },
  { midi: 48, black: false, key: 'A' },
  { midi: 49, black: true, key: 'W' },
  { midi: 50, black: false, key: 'S' },
  { midi: 51, black: true, key: 'E' },
  { midi: 52, black: false, key: 'D' },
  { midi: 53, black: false, key: 'F' },
  { midi: 54, black: true, key: 'T' },
  { midi: 55, black: false, key: 'G' },
  { midi: 56, black: true, key: 'Y' },
  { midi: 57, black: false, key: 'H' },
  { midi: 58, black: true, key: 'U' },
  { midi: 59, black: false, key: 'J' },
  { midi: 60, black: false, key: 'K' },
];

const CODE_TO_MIDI = {
  KeyA: 48, KeyW: 49, KeyS: 50, KeyE: 51, KeyD: 52, KeyF: 53,
  KeyT: 54, KeyG: 55, KeyY: 56, KeyH: 57, KeyU: 58, KeyJ: 59, KeyK: 60,
};

/**
 * Clickable & keyboard-playable piano bench highlighting which keys sit natively
 * inside the calibrated controller motor frequency range!
 */
export class PianoBench {
  constructor(el, { onNoteOn, onNoteOff } = {}) {
    this.el = el;
    this.onNoteOn = onNoteOn;
    this.onNoteOff = onNoteOff;
    this._keyEls = new Map();
    this._activeCodes = new Set();
    this._bindKeyboard();
  }

  render(calibration) {
    const range = calibration.getRange('weak');
    this.el.innerHTML = '';
    this._keyEls.clear();

    for (const k of PIANO_KEYS) {
      const hz = midiToHz(k.midi);
      const isNative = hz >= range.minHz && hz <= range.maxHz;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `${k.black ? 'pkey-black' : 'pkey-white'}${isNative ? ' native' : ''}`;
      btn.title = `${midiToNoteName(k.midi)} · ${hz.toFixed(1)} Hz${isNative ? ' (Native)' : ' (Octave-folded)'}`;
      btn.innerHTML = `<span>${midiToNoteName(k.midi)}</span>${k.key ? `<span style="opacity:.6;font-size:8px">${k.key}</span>` : ''}`;

      const start = (e) => {
        e.preventDefault();
        btn.classList.add('active');
        this.onNoteOn?.(k.midi, hz);
      };
      const end = () => {
        if (!btn.classList.contains('active')) return;
        btn.classList.remove('active');
        this.onNoteOff?.(k.midi);
      };
      btn.addEventListener('pointerdown', start);
      btn.addEventListener('pointerup', end);
      btn.addEventListener('pointerleave', end);
      btn.addEventListener('pointercancel', end);

      this.el.appendChild(btn);
      this._keyEls.set(k.midi, btn);
    }
  }

  _bindKeyboard() {
    window.addEventListener('keydown', (e) => {
      if (e.repeat) return;
      const tag = e.target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      const midi = CODE_TO_MIDI[e.code];
      if (!midi) return;
      this._activeCodes.add(e.code);
      this._keyEls.get(midi)?.classList.add('active');
      this.onNoteOn?.(midi, midiToHz(midi));
    });
    window.addEventListener('keyup', (e) => {
      const midi = CODE_TO_MIDI[e.code];
      if (!midi || !this._activeCodes.has(e.code)) return;
      this._activeCodes.delete(e.code);
      this._keyEls.get(midi)?.classList.remove('active');
      this.onNoteOff?.(midi);
    });
  }
}
