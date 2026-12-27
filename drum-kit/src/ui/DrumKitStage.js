import { getKitPreset } from '../audio/KitPresets.js';
import { formatControlLabel } from '../input/GamepadDrums.js';

const STAGE_LAYOUT = [
  // Cymbals
  { id: 'crash', cx: 196, cy: 108, r: 70, kind: 'cymbal' },
  { id: 'ride', cx: 616, cy: 122, r: 74, kind: 'cymbal' },
  // Hi-Hats cluster (left)
  { id: 'hihat_open', cx: 112, cy: 204, r: 46, kind: 'hat' },
  { id: 'hihat_closed', cx: 150, cy: 294, r: 48, kind: 'hat' },
  { id: 'hihat_pedal', cx: 104, cy: 374, r: 34, kind: 'aux' },
  // Toms arc
  { id: 'tom_high', cx: 318, cy: 152, r: 52, kind: 'drum' },
  { id: 'tom_mid', cx: 454, cy: 146, r: 58, kind: 'drum' },
  { id: 'tom_floor', cx: 586, cy: 274, r: 68, kind: 'drum' },
  // Core pocket
  { id: 'kick', cx: 400, cy: 316, r: 76, kind: 'kick' },
  { id: 'snare', cx: 266, cy: 302, r: 62, kind: 'drum' },
  // Aux / Accents
  { id: 'rimshot', cx: 274, cy: 396, r: 34, kind: 'aux' },
  { id: 'clap', cx: 530, cy: 386, r: 36, kind: 'aux' },
];

/**
 * Interactive overhead SVG studio drum kit stage + live controller cheat-sheet bar.
 * Supports click/touch play, velocity shockwaves, drag-and-drop sample loading,
 * and live controller button highlighting.
 */
export class DrumKitStage {
  constructor(stageEl, mapEl, callbacks = {}) {
    this.stageEl = stageEl;
    this.mapEl = mapEl;
    this.callbacks = callbacks;
    this._nodeEls = new Map();
    this._hitTimers = new Map();
    this._chipEls = new Map();
    this._buildSvg();
  }

  _buildSvg() {
    const svgNS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(svgNS, 'svg');
    svg.setAttribute('viewBox', '0 0 740 446');
    svg.setAttribute('class', 'kit-svg');
    svg.innerHTML = `
      <defs>
        <radialGradient id="cymbalGrad" cx="42%" cy="35%" r="65%">
          <stop offset="0%" stop-color="#f5e39e" stop-opacity="0.34" />
          <stop offset="55%" stop-color="#a17a26" stop-opacity="0.28" />
          <stop offset="100%" stop-color="#2c220a" stop-opacity="0.72" />
        </radialGradient>
        <radialGradient id="headGrad" cx="44%" cy="38%" r="68%">
          <stop offset="0%" stop-color="#2c3547" />
          <stop offset="72%" stop-color="#151b26" />
          <stop offset="100%" stop-color="#0d1118" />
        </radialGradient>
        <radialGradient id="kickGrad" cx="50%" cy="46%" r="62%">
          <stop offset="0%" stop-color="#3b260b" />
          <stop offset="70%" stop-color="#171419" />
          <stop offset="100%" stop-color="#0b0d12" />
        </radialGradient>
      </defs>
      <g opacity="0.16" stroke="#94a3b8" stroke-width="2" fill="none">
        <line x1="196" y1="108" x2="266" y2="302" />
        <line x1="616" y1="122" x2="586" y2="274" />
        <line x1="150" y1="294" x2="112" y2="204" />
        <line x1="318" y1="152" x2="400" y2="316" />
        <line x1="454" y1="146" x2="400" y2="316" />
      </g>
    `;

    for (const item of STAGE_LAYOUT) {
      const g = document.createElementNS(svgNS, 'g');
      g.setAttribute('class', 'drum-node');
      g.dataset.padId = item.id;

      const fill = item.kind === 'cymbal' || item.kind === 'hat'
        ? 'url(#cymbalGrad)'
        : item.kind === 'kick'
          ? 'url(#kickGrad)'
          : 'url(#headGrad)';

      const pillW = Math.max(46, Math.min(84, item.r * 1.15));
      g.innerHTML = `
        <circle class="drum-select-ring" cx="${item.cx}" cy="${item.cy}" r="${item.r + 9}" fill="none" stroke="#38bdf8" stroke-width="2" stroke-dasharray="6 4" opacity="0" />
        <circle class="hit-wave" cx="${item.cx}" cy="${item.cy}" r="${item.r + 3}" />
        <circle class="drum-rim" cx="${item.cx}" cy="${item.cy}" r="${item.r + 3}" fill="none" stroke-width="3.5" />
        <circle class="drum-head" cx="${item.cx}" cy="${item.cy}" r="${item.r}" fill="${fill}" stroke="rgba(255,255,255,0.14)" stroke-width="1.5" />
        ${item.kind === 'cymbal' || item.kind === 'hat' ? `<circle cx="${item.cx}" cy="${item.cy}" r="${Math.max(10, item.r * 0.22)}" fill="rgba(254,240,138,0.22)" stroke="rgba(254,240,138,0.45)" stroke-width="1.2" pointer-events="none" />` : ''}
        <text class="drum-label-main" x="${item.cx}" y="${item.cy - 4}"></text>
        <text class="drum-label-sub" x="${item.cx}" y="${item.cy + 12}"></text>
        <rect class="drum-glyph-pill" x="${item.cx - pillW / 2}" y="${item.cy + (item.r > 46 ? 20 : 14)}" width="${pillW}" height="17" rx="8.5" />
        <text class="drum-glyph-txt" x="${item.cx}" y="${item.cy + (item.r > 46 ? 32 : 26)}"></text>
      `;

      g.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        this.callbacks.onSelectPad?.(item.id);
        this.callbacks.onHitPad?.(item.id, 0.92);
      });
      g.addEventListener('dragover', (e) => {
        e.preventDefault();
        g.classList.add('drag-over');
      });
      g.addEventListener('dragleave', () => g.classList.remove('drag-over'));
      g.addEventListener('drop', (e) => {
        e.preventDefault();
        g.classList.remove('drag-over');
        const file = e.dataTransfer?.files?.[0];
        if (file) this.callbacks.onDropFile?.(item.id, file);
      });

      svg.appendChild(g);
      this._nodeEls.set(item.id, g);
    }

    this.stageEl.innerHTML = '';
    this.stageEl.appendChild(svg);
  }

  render(pads, gamepadDrums, selectedPadId, glyphStyle) {
    for (const pad of pads) {
      const g = this._nodeEls.get(pad.id);
      if (!g) continue;
      g.classList.toggle('selected', pad.id === selectedPadId);
      const rim = g.querySelector('.drum-rim');
      const wave = g.querySelector('.hit-wave');
      const mainTxt = g.querySelector('.drum-label-main');
      const subTxt = g.querySelector('.drum-label-sub');
      const glyphTxt = g.querySelector('.drum-glyph-txt');

      rim.setAttribute('stroke', pad.color || '#f59e0b');
      wave.setAttribute('stroke', pad.color || '#f59e0b');
      mainTxt.textContent = pad.label;

      const srcLabel = pad.customSampleName
        ? `★ ${pad.customSampleName.replace(/\.[^.]+$/, '').slice(0, 11)}`
        : `${getKitPreset(pad.kitId).short}`;
      subTxt.textContent = srcLabel;

      const ctrls = gamepadDrums.getBindingsForPad(pad.id);
      const glyphStr = ctrls.length > 0
        ? ctrls.slice(0, 2).map((c) => formatControlLabel(c, glyphStyle)).join(' · ')
        : '—';
      glyphTxt.textContent = glyphStr;
    }

    // Rebuild live controller cheat-sheet bar
    this.mapEl.innerHTML = '';
    this._chipEls.clear();
    for (const pad of pads) {
      const ctrls = gamepadDrums.getBindingsForPad(pad.id);
      if (ctrls.length === 0) continue;
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = `cmap-chip${pad.id === selectedPadId ? ' selected' : ''}`;
      chip.dataset.padId = pad.id;
      const labels = ctrls.map((c) => formatControlLabel(c, glyphStyle)).join('/');
      chip.innerHTML = `<span class="cmap-key">${labels}</span><span class="cmap-name">${pad.label}</span>`;
      chip.addEventListener('click', () => {
        this.callbacks.onSelectPad?.(pad.id);
        this.callbacks.onHitPad?.(pad.id, 0.88);
      });
      this.mapEl.appendChild(chip);
      this._chipEls.set(pad.id, { el: chip, ctrls });
    }
  }

  pulsePad(padId) {
    const g = this._nodeEls.get(padId);
    if (!g) return;
    g.classList.remove('hit');
    void g.getBoundingClientRect();
    g.classList.add('hit');
    clearTimeout(this._hitTimers.get(padId));
    this._hitTimers.set(
      padId,
      setTimeout(() => g.classList.remove('hit'), 150)
    );
  }

  updateLivePressed(pressedSet) {
    for (const { el, ctrls } of this._chipEls.values()) {
      const live = ctrls.some((c) => pressedSet.has(c));
      el.classList.toggle('live', live);
    }
  }
}
