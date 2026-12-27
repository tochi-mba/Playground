import { BUILT_IN_KITS, DRUM_VOICES } from '../audio/KitPresets.js';
import { formatControlLabel } from '../input/GamepadDrums.js';

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Right-hand Studio Inspector Drawer:
 * - Selected pad Controller & Keyboard bindings with 1-click Learn Mode
 * - Per-pad Hybrid Kit + Voice picker (mix any sound from any kit!)
 * - Custom .WAV/.MP3/.OGG sample upload & clear
 * - Volume, Pan, Tune/Pitch, Decay, Reverb Send & Choke Group shaping
 * - Saved Custom Kit manager (Update, Delete, Export JSON, Import JSON)
 */
export class InspectorPanel {
  constructor(el, callbacks = {}) {
    this.el = el;
    this.callbacks = callbacks;
  }

  render({
    pad,
    gamepadDrums,
    glyphStyle,
    learnTarget,
    customKits,
    activeCustomKit,
    kitCycleButtons,
    humanize,
    hasRealSample,
  }) {
    if (!pad) return;
    const ctrls = gamepadDrums.getBindingsForPad(pad.id);
    const keys = gamepadDrums.getKeysForPad(pad.id);
    const isLearningPad = learnTarget?.padId === pad.id;

    const kitOptions = BUILT_IN_KITS.map(
      (k) => `<option value="${k.id}" ${k.id === pad.kitId ? 'selected' : ''}>${esc(k.name)}</option>`
    ).join('');
    const voiceOptions = DRUM_VOICES.map(
      (v) => `<option value="${v.id}" ${v.id === pad.voiceId ? 'selected' : ''}>${esc(v.label)}</option>`
    ).join('');

    const ctrlChips = ctrls.length
      ? ctrls
          .map(
            (c) =>
              `<span class="bind-chip">${esc(formatControlLabel(c, glyphStyle))}<button data-rm-ctrl="${esc(c)}" title="Remove">×</button></span>`
          )
          .join('')
      : '<span class="muted">No controller button bound</span>';

    const keyChips = keys.length
      ? keys
          .map(
            (k) =>
              `<span class="bind-chip key">${esc(formatControlLabel(`key:${k}`, glyphStyle))}<button data-rm-key="${esc(k)}" title="Remove">×</button></span>`
          )
          .join('')
      : '<span class="muted">No key bound</span>';

    this.el.innerHTML = `
      <div class="insp-card">
        <div class="insp-head">
          <h2 class="insp-title"><span class="color-dot" style="background:${pad.color}"></span>${esc(pad.label)}</h2>
          <button id="insp-audition" class="btn btn-amber btn-sm">Hit</button>
        </div>

        <div class="field-section">
          <div class="insp-head" style="margin-bottom:4px">
            <span class="muted" style="font-weight:700">CONTROLLER INPUTS</span>
          </div>
          <div class="binding-list">${ctrlChips}</div>
        </div>

        <div class="field-section">
          <div class="insp-head" style="margin-bottom:4px">
            <span class="muted" style="font-weight:700">KEYBOARD KEYS</span>
          </div>
          <div class="binding-list">${keyChips}</div>
        </div>

        ${
          isLearningPad
            ? `<div class="learn-banner">
                 <span>Press any <strong>${learnTarget.kind === 'key' ? 'keyboard key' : 'controller button, trigger or stick'}</strong>...</span>
                 <button id="insp-cancel-learn" class="btn btn-ghost btn-sm">Cancel</button>
               </div>`
            : `<div class="btn-row">
                 <button id="insp-learn-pad" class="btn btn-cyan btn-sm">+ Bind Controller</button>
                 <button id="insp-learn-key" class="btn btn-ghost btn-sm">+ Bind Key</button>
               </div>`
        }
      </div>

      <div class="insp-card">
        <div class="insp-head">
          <h3 class="insp-title">Sound Source</h3>
          <div class="btn-row">
            ${
              !pad.customSampleName
                ? `<button id="insp-toggle-synth" class="mode-chip${pad.useSynth ? ' synth' : ''}" title="Switch between real studio sample and real-time synth">${pad.useSynth ? 'SYNTH' : hasRealSample ? 'REAL AUDIO' : 'SYNTH'}</button>`
                : ''
            }
            <button id="insp-upload-btn" class="btn btn-ghost btn-sm">Upload</button>
          </div>
          <input id="insp-file-input" type="file" accept="audio/*" class="hidden" />
        </div>

        ${
          pad.customSampleName
            ? `<div class="insp-head">
                 <span class="sample-badge" title="${esc(pad.customSampleName)}">★ ${esc(pad.customSampleName)}</span>
                 <button id="insp-clear-sample" class="btn btn-danger btn-sm">Use Synth</button>
               </div>`
            : `<div class="insp-row">
                 <span>Source Kit</span>
                 <select id="insp-kit-select">${kitOptions}</select>
               </div>
               <div class="insp-row">
                 <span>Voice</span>
                 <select id="insp-voice-select">${voiceOptions}</select>
               </div>`
        }
      </div>

      <div class="insp-card">
        <h3 class="insp-title">Tone Shaper</h3>
        <div class="insp-slider-row">
          <span>Volume</span>
          <input id="insp-vol" type="range" min="0" max="1.3" step="0.01" value="${pad.volume}" />
          <span class="insp-val" id="val-vol">${Math.round(pad.volume * 100)}%</span>
        </div>
        <div class="insp-slider-row">
          <span>Pan</span>
          <input id="insp-pan" type="range" min="-1" max="1" step="0.02" value="${pad.pan}" />
          <span class="insp-val" id="val-pan">${pad.pan === 0 ? 'C' : pad.pan < 0 ? `L${Math.round(-pad.pan * 100)}` : `R${Math.round(pad.pan * 100)}`}</span>
        </div>
        <div class="insp-slider-row">
          <span>Tune</span>
          <input id="insp-pitch" type="range" min="-12" max="12" step="0.5" value="${pad.pitchSemi}" />
          <span class="insp-val" id="val-pitch">${pad.pitchSemi > 0 ? '+' : ''}${pad.pitchSemi}st</span>
        </div>
        <div class="insp-slider-row">
          <span>Decay</span>
          <input id="insp-decay" type="range" min="0.25" max="2.2" step="0.05" value="${pad.decayMult}" />
          <span class="insp-val" id="val-decay">${pad.decayMult.toFixed(2)}×</span>
        </div>
        <div class="insp-slider-row">
          <span>Reverb</span>
          <input id="insp-rev" type="range" min="0" max="1" step="0.02" value="${pad.reverbSend}" />
          <span class="insp-val" id="val-rev">${Math.round(pad.reverbSend * 100)}%</span>
        </div>
        <div class="insp-row">
          <span>Choke</span>
          <select id="insp-choke">
            <option value="none" ${pad.chokeGroup === 'none' ? 'selected' : ''}>None</option>
            <option value="hihat" ${pad.chokeGroup === 'hihat' ? 'selected' : ''}>Hi-Hat Group</option>
            <option value="cymbal" ${pad.chokeGroup === 'cymbal' ? 'selected' : ''}>Cymbal Group</option>
          </select>
        </div>
      </div>

      <div class="insp-card">
        <div class="insp-head">
          <h3 class="insp-title">Custom Kits (${customKits.length})</h3>
          <button id="insp-reset-profile" class="btn btn-ghost btn-sm" title="Reset controller bindings for active preset">Reset Keys</button>
        </div>
        <div class="btn-row">
          <button id="insp-kit-save" class="btn btn-amber btn-sm">+ Save New</button>
          ${activeCustomKit ? `<button id="insp-kit-update" class="btn btn-cyan btn-sm">Update</button>` : ''}
          ${activeCustomKit ? `<button id="insp-kit-del" class="btn btn-danger btn-sm">Delete</button>` : ''}
        </div>
        <div class="btn-row">
          <button id="insp-export-json" class="btn btn-ghost btn-sm">Export JSON</button>
          <button id="insp-import-json" class="btn btn-ghost btn-sm">Import JSON</button>
          <input id="insp-json-input" type="file" accept="application/json" class="hidden" />
        </div>
        <label class="inline-check">
          <input id="insp-kit-cycle" type="checkbox" ${kitCycleButtons ? 'checked' : ''} />
          <span>Share/Options buttons cycle kits</span>
        </label>
        <label class="inline-check">
          <input id="insp-humanize" type="checkbox" ${humanize ? 'checked' : ''} />
          <span>Natural roll humanization (±1.5%)</span>
        </label>
      </div>
    `;

    const bind = (id, ev, fn) => this.el.querySelector(`#${id}`)?.addEventListener(ev, fn);
    bind('insp-audition', 'click', () => this.callbacks.onAudition?.(pad.id));
    bind('insp-learn-pad', 'click', () => this.callbacks.onStartLearn?.(pad.id, 'gamepad'));
    bind('insp-learn-key', 'click', () => this.callbacks.onStartLearn?.(pad.id, 'key'));
    bind('insp-cancel-learn', 'click', () => this.callbacks.onCancelLearn?.());

    this.el.querySelectorAll('[data-rm-ctrl]').forEach((btn) =>
      btn.addEventListener('click', () => this.callbacks.onRemoveControl?.(pad.id, btn.dataset.rmCtrl))
    );
    this.el.querySelectorAll('[data-rm-key]').forEach((btn) =>
      btn.addEventListener('click', () => this.callbacks.onRemoveKey?.(pad.id, btn.dataset.rmKey))
    );

    bind('insp-upload-btn', 'click', () => this.el.querySelector('#insp-file-input')?.click());
    bind('insp-file-input', 'change', (e) => {
      const f = e.target.files?.[0];
      if (f) this.callbacks.onUploadSample?.(pad.id, f);
    });
    bind('insp-clear-sample', 'click', () => this.callbacks.onClearSample?.(pad.id));
    bind('insp-toggle-synth', 'click', () => this.callbacks.onPadPatch?.(pad.id, { useSynth: !pad.useSynth }));
    bind('insp-reset-profile', 'click', () => this.callbacks.onResetProfile?.());
    bind('insp-kit-select', 'change', (e) => this.callbacks.onPadPatch?.(pad.id, { kitId: e.target.value }));
    bind('insp-voice-select', 'change', (e) => this.callbacks.onPadPatch?.(pad.id, { voiceId: e.target.value }));
    bind('insp-choke', 'change', (e) => this.callbacks.onPadPatch?.(pad.id, { chokeGroup: e.target.value }));

    const wireSlider = (id, key, valId, fmt) => {
      bind(id, 'input', (e) => {
        const val = Number(e.target.value);
        const valEl = this.el.querySelector(`#${valId}`);
        if (valEl) valEl.textContent = fmt(val);
        this.callbacks.onPadPatch?.(pad.id, { [key]: val }, true);
      });
    };
    wireSlider('insp-vol', 'volume', 'val-vol', (v) => `${Math.round(v * 100)}%`);
    wireSlider('insp-pan', 'pan', 'val-pan', (v) => (Math.abs(v) < 0.03 ? 'C' : v < 0 ? `L${Math.round(-v * 100)}` : `R${Math.round(v * 100)}`));
    wireSlider('insp-pitch', 'pitchSemi', 'val-pitch', (v) => `${v > 0 ? '+' : ''}${v}st`);
    wireSlider('insp-decay', 'decayMult', 'val-decay', (v) => `${v.toFixed(2)}×`);
    wireSlider('insp-rev', 'reverbSend', 'val-rev', (v) => `${Math.round(v * 100)}%`);

    bind('insp-kit-save', 'click', () => this.callbacks.onOpenSaveKit?.());
    bind('insp-kit-update', 'click', () => this.callbacks.onUpdateCustomKit?.());
    bind('insp-kit-del', 'click', () => this.callbacks.onDeleteCustomKit?.());
    bind('insp-export-json', 'click', () => this.callbacks.onExportJson?.());
    bind('insp-import-json', 'click', () => this.el.querySelector('#insp-json-input')?.click());
    bind('insp-json-input', 'change', (e) => {
      const f = e.target.files?.[0];
      if (f) this.callbacks.onImportJson?.(f);
    });
    bind('insp-kit-cycle', 'change', (e) => this.callbacks.onToggleKitCycle?.(e.target.checked));
    bind('insp-humanize', 'change', (e) => this.callbacks.onToggleHumanize?.(e.target.checked));
  }
}
