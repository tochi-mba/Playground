import { BUILT_IN_KITS } from './audio/KitPresets.js';
import { DrumEngine } from './audio/DrumEngine.js';
import { LoopRecorder } from './audio/LoopRecorder.js';
import {
  getAllSamples,
  loadCustomKits,
  loadCustomProfiles,
  loadPrefs,
  makeCustomKitId,
  saveCustomKits,
  saveCustomProfiles,
  savePrefs,
  saveSampleBytes,
} from './audio/SampleStore.js';
import {
  DEFAULT_CONTROL_PROFILES,
  GamepadDrums,
  formatControlLabel,
} from './input/GamepadDrums.js';
import { DS4MotionController } from './input/DS4Motion.js';
import { DrumKitStage } from './ui/DrumKitStage.js';
import { InspectorPanel } from './ui/InspectorPanel.js';

const $ = (id) => document.getElementById(id);

class DrumDeckApp {
  constructor() {
    this.engine = new DrumEngine();
    this.prefs = loadPrefs();
    this.customKits = loadCustomKits();
    this.customProfiles = loadCustomProfiles();
    this.selectedPadId = 'snare';
    this.learnTarget = null;
    this._toastTimer = null;

    this.engine.humanize = this.prefs.humanize !== false;

    this.recorder = new LoopRecorder(this.engine, {
      onBeat: (beat) => this._flashBeatLed(beat),
      onProgress: (p) => {
        const fill = $('loop-progress-fill');
        if (fill) fill.style.width = `${(p * 100).toFixed(1)}%`;
      },
      onStateChange: (snap) => this._renderLoopControls(snap),
    });

    this.gamepad = new GamepadDrums({
      onPadStrike: (padId, vel, src) => this.strikePad(padId, vel, src),
      onGamepadStatus: (st) => this._renderGamepadStatus(st),
      onPressedChange: (set) => this.stage.updateLivePressed(set),
      onBindingsChanged: () => {
        this._persistActiveProfileBindings();
        this.renderAll();
      },
      onKeysChanged: () => this.renderAll(),
      onLearnChange: (target) => {
        this.learnTarget = target;
        this.renderInspector();
      },
      onKitCycle: (dir) => this.cycleKit(dir),
    });
    this.gamepad.kitCycleButtons = this.prefs.kitCycleButtons !== false;
    this.gamepad.rumbleEnabled = this.prefs.rumbleEnabled !== false;

    this.motion = new DS4MotionController({
      threshold: this.prefs.swingThreshold100 ?? 45,
      mode: this.prefs.motionMode || 'hybrid',
      onControl: (controlId, vel) => this.gamepad.handleExternalControl(controlId, vel),
      onStatus: (st) => this._renderMotionStatus(st),
    });

    this.stage = new DrumKitStage($('kit-stage'), $('controller-map'), {
      onSelectPad: (id) => {
        this.selectedPadId = id;
        this.renderAll();
      },
      onHitPad: (id, vel) => this.strikePad(id, vel, 'pointer'),
      onDropFile: (id, file) => this.attachSampleFile(id, file),
    });

    this.inspector = new InspectorPanel($('inspector-panel'), {
      onAudition: (id) => this.strikePad(id, 0.9, 'ui'),
      onStartLearn: (id, kind) => this.gamepad.startLearn(id, kind),
      onCancelLearn: () => this.gamepad.cancelLearn(),
      onRemoveControl: (id, c) => this.gamepad.removeControl(id, c),
      onRemoveKey: (id, k) => this.gamepad.removeKey(id, k),
      onUploadSample: (id, file) => this.attachSampleFile(id, file),
      onClearSample: (id) => {
        this.engine.updatePad(id, { customSampleId: null, customSampleName: null });
        this.renderAll();
        this.toast('Switched pad back to synth');
      },
      onPadPatch: (id, patch, silent) => {
        this.engine.updatePad(id, patch);
        if (!silent) {
          this.renderAll();
          this.strikePad(id, 0.85, 'ui');
        }
      },
      onOpenSaveKit: () => this.openSaveKitModal(),
      onUpdateCustomKit: () => this.updateCurrentCustomKit(),
      onDeleteCustomKit: () => this.deleteCurrentCustomKit(),
      onExportJson: () => this.exportCurrentKitJson(),
      onImportJson: (file) => this.importKitJson(file),
      onToggleKitCycle: (on) => {
        this.gamepad.kitCycleButtons = on;
        this.prefs.kitCycleButtons = on;
        savePrefs(this.prefs);
      },
      onToggleHumanize: (on) => {
        this.engine.humanize = on;
        this.prefs.humanize = on;
        savePrefs(this.prefs);
      },
      onResetProfile: () => {
        const pid = this.prefs.activeProfileId || 'natural_drummer';
        delete this.customProfiles[pid];
        saveCustomProfiles(this.customProfiles);
        this.selectProfileById(pid);
        this.toast('Reset controller layout to preset defaults');
      },
    });

    this.engine.onSamplesReady(() => this.renderAll());

    this.engine.onHit(({ padId, velocity, label }) => {
      this.stage.pulsePad(padId);
      const badge = $('last-hit-badge');
      if (badge) badge.textContent = `${label} · ${Math.round(velocity * 100)}%`;
    });

    this._initSelections();
    this._bindHeaderAndGroove();
    this._hydrateStoredSamples();
    this.engine.loadSampleManifest('./samples/manifest.json').then((ok) => {
      if (ok) this.toast('Real studio drum samples loaded!');
    });
    this.renderAll();
    this.gamepad.start();
    this.motion.tryAutoReconnect();
    this._startScopeLoop();
  }

  _initSelections() {
    this.selectKitById(this.prefs.activeKitId || 'acoustic_maple', true);
    this.selectProfileById(this.prefs.activeProfileId || 'natural_drummer', true);
    this._setGlyphStyle(this.prefs.glyphStyle || 'playstation');
    $('btn-rumble')?.classList.toggle('active', this.gamepad.rumbleEnabled);
  }

  _hydrateStoredSamples() {
    getAllSamples().then(async (records) => {
      for (const rec of records) {
        try {
          if (rec?.id && rec?.bytes) {
            await this.engine.loadCustomSample(rec.id, rec.bytes);
          }
        } catch {}
      }
    });
  }

  _allKits() {
    return [
      ...BUILT_IN_KITS.map((k) => ({ id: k.id, name: k.name, custom: false })),
      ...this.customKits.map((k) => ({ id: k.id, name: `★ ${k.name}`, custom: true })),
    ];
  }

  _activeCustomKit() {
    return this.customKits.find((k) => k.id === this.engine.activeKitId) || null;
  }

  selectKitById(kitId, silent = false) {
    const custom = this.customKits.find((k) => k.id === kitId);
    if (custom) {
      this.engine.applyCustomKit(custom);
      if (!silent) this.toast(`Loaded Custom Kit: ${custom.name}`);
    } else {
      const kit = this.engine.loadBuiltInKit(kitId);
      if (!silent) this.toast(`Kit: ${kit.name}`);
    }
    this.prefs.activeKitId = this.engine.activeKitId;
    savePrefs(this.prefs);
    $('reverb-size').value = this.engine.reverbSize;
    $('reverb-wet').value = String(this.engine.reverbWet);
    this.renderAll();
  }

  cycleKit(dir = 1) {
    const list = this._allKits();
    const cur = Math.max(0, list.findIndex((k) => k.id === this.engine.activeKitId));
    const next = list[(cur + dir + list.length) % list.length];
    if (next) this.selectKitById(next.id);
  }

  selectProfileById(profileId, silent = false) {
    const builtIn = DEFAULT_CONTROL_PROFILES[profileId];
    const customOv = this.customProfiles[profileId];
    if (customOv) {
      this.gamepad.loadProfileBindings(customOv);
      this.prefs.activeProfileId = profileId;
    } else if (builtIn) {
      this.gamepad.loadProfileBindings(builtIn.bindings);
      this.prefs.activeProfileId = builtIn.id;
      if (profileId === 'pen_drummer_desk') {
        this.prefs.motionMode = 'thump';
        this.motion.setMode('thump');
        const modeEl = $('motion-mode');
        if (modeEl) modeEl.value = 'thump';
      }
      if (!silent) {
        if (
          (profileId === 'swing_bass_drummer' ||
            profileId === 'touchpad_express' ||
            profileId === 'pen_drummer_desk') &&
          !this.motion.connected
        ) {
          this.toast('Click "Motion / Pad" to enable controller swing & touchpad zones!');
        } else if (profileId === 'pen_drummer_desk') {
          this.toast('Palm Thump mode ON — thump controller on your palm or desk for Kick!');
        } else {
          this.toast(`Controls: ${builtIn.name}`);
        }
      }
    }
    savePrefs(this.prefs);
    this.renderAll();
  }

  _persistActiveProfileBindings() {
    this.customProfiles[this.prefs.activeProfileId || 'natural_drummer'] = this.gamepad.exportBindings();
    saveCustomProfiles(this.customProfiles);
  }

  _setGlyphStyle(style) {
    this.prefs.glyphStyle = style;
    savePrefs(this.prefs);
    document.querySelectorAll('.glyph-btn').forEach((b) =>
      b.classList.toggle('active', b.dataset.glyph === style)
    );
    this.renderAll();
  }

  strikePad(padId, velocity = 0.88, source = 'ui') {
    this.engine.trigger(padId, velocity, null, { source });
    if (source !== 'loop') this.recorder.recordHit(padId, velocity);
  }

  async attachSampleFile(padId, file) {
    try {
      const bytes = await file.arrayBuffer();
      const sampleId = `smp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
      await this.engine.loadCustomSample(sampleId, bytes);
      await saveSampleBytes(sampleId, file.name, file.type || 'audio/wav', bytes);
      this.engine.updatePad(padId, { customSampleId: sampleId, customSampleName: file.name });
      this.renderAll();
      this.strikePad(padId, 0.92, 'ui');
      this.toast(`Loaded "${file.name}" onto ${this.engine.getPad(padId)?.label}`);
    } catch {
      this.toast('Could not decode audio file (try WAV, MP3, or OGG)');
    }
  }

  openSaveKitModal() {
    const input = $('custom-kit-name');
    input.value = this._activeCustomKit()?.name || 'My Hybrid Kit';
    $('modal-save-kit').classList.remove('hidden');
    setTimeout(() => input.focus(), 20);
  }

  saveNewCustomKit(name) {
    const clean = String(name || '').trim() || 'My Custom Kit';
    const snap = this.engine.exportKitSnapshot(clean);
    const id = makeCustomKitId(clean);
    const entry = { id, ...snap };
    this.customKits.push(entry);
    saveCustomKits(this.customKits);
    this.engine.activeKitId = id;
    this.prefs.activeKitId = id;
    savePrefs(this.prefs);
    this.renderAll();
    this.toast(`Saved "${clean}"!`);
  }

  updateCurrentCustomKit() {
    const cur = this._activeCustomKit();
    if (!cur) return;
    Object.assign(cur, this.engine.exportKitSnapshot(cur.name));
    saveCustomKits(this.customKits);
    this.toast(`Updated "${cur.name}"`);
  }

  deleteCurrentCustomKit() {
    const cur = this._activeCustomKit();
    if (!cur) return;
    this.customKits = this.customKits.filter((k) => k.id !== cur.id);
    saveCustomKits(this.customKits);
    this.selectKitById('acoustic_maple', true);
    this.toast(`Deleted "${cur.name}"`);
  }

  exportCurrentKitJson() {
    const name = this._activeCustomKit()?.name || this.engine.activeKitId;
    const payload = JSON.stringify(this.engine.exportKitSnapshot(name), null, 2);
    const blob = new Blob([payload], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.drumkit.json`;
    a.click();
    URL.revokeObjectURL(a.href);
    this.toast('Exported kit JSON');
  }

  async importKitJson(file) {
    try {
      const parsed = JSON.parse(await file.text());
      if (!Array.isArray(parsed?.pads)) throw new Error('Invalid kit');
      const id = makeCustomKitId(parsed.name || file.name);
      const entry = { id, name: parsed.name || 'Imported Kit', reverbSize: parsed.reverbSize || 'studio', reverbWet: parsed.reverbWet ?? 0.24, pads: parsed.pads };
      this.customKits.push(entry);
      saveCustomKits(this.customKits);
      this.selectKitById(id);
    } catch {
      this.toast('Invalid .drumkit.json file');
    }
  }

  _bindHeaderAndGroove() {
    $('kit-select').addEventListener('change', (e) => this.selectKitById(e.target.value));
    $('btn-save-kit').addEventListener('click', () => this.openSaveKitModal());
    $('btn-cancel-save-kit').addEventListener('click', () => $('modal-save-kit').classList.add('hidden'));
    $('btn-confirm-save-kit').addEventListener('click', () => {
      this.saveNewCustomKit($('custom-kit-name').value);
      $('modal-save-kit').classList.add('hidden');
    });
    $('custom-kit-name').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        this.saveNewCustomKit($('custom-kit-name').value);
        $('modal-save-kit').classList.add('hidden');
      }
    });

    $('profile-select').addEventListener('change', (e) => this.selectProfileById(e.target.value));
    document.querySelectorAll('.glyph-btn').forEach((btn) =>
      btn.addEventListener('click', () => this._setGlyphStyle(btn.dataset.glyph))
    );

    $('reverb-size').addEventListener('change', (e) => this.engine.setReverb(e.target.value, undefined));
    $('reverb-wet').addEventListener('input', (e) => this.engine.setReverb(undefined, Number(e.target.value)));
    $('master-vol').addEventListener('input', (e) => this.engine.setMasterVolume(Number(e.target.value)));

    $('btn-rumble').addEventListener('click', () => {
      this.gamepad.rumbleEnabled = !this.gamepad.rumbleEnabled;
      this.prefs.rumbleEnabled = this.gamepad.rumbleEnabled;
      savePrefs(this.prefs);
      $('btn-rumble').classList.toggle('active', this.gamepad.rumbleEnabled);
    });

    const modeEl = $('motion-mode');
    if (modeEl) {
      modeEl.value = this.prefs.motionMode || 'hybrid';
      modeEl.addEventListener('change', (e) => {
        this.prefs.motionMode = e.target.value;
        savePrefs(this.prefs);
        this.motion.setMode(e.target.value);
      });
    }
    const threshEl = $('swing-thresh');
    const threshValEl = $('swing-val');
    if (threshEl) {
      const initThresh = this.prefs.swingThreshold100 ?? 45;
      threshEl.value = String(initThresh);
      if (threshValEl) threshValEl.textContent = String(initThresh);
      const line = $('swing-line');
      if (line) line.style.left = `${Math.round(this.motion.swing.threshold01 * 100)}%`;
      threshEl.addEventListener('input', (e) => {
        const val = Number(e.target.value);
        this.prefs.swingThreshold100 = val;
        if (threshValEl) threshValEl.textContent = String(val);
        savePrefs(this.prefs);
        this.motion.setThreshold(val);
      });
    }
    $('btn-motion')?.addEventListener('click', async () => {
      if (this.motion.connected) {
        await this.motion.disconnect();
        this.toast('Motion & Touchpad disconnected');
        return;
      }
      const res = await this.motion.connect();
      if (res.ok) this.toast(`Motion & Touchpad connected (${res.name})!`);
      else this.toast(res.error || 'Could not connect WebHID motion');
    });

    // Metronome & Loop Recorder
    $('btn-metro').addEventListener('click', () => this.recorder.toggleMetronome());
    $('bpm-input').addEventListener('change', (e) => {
      this.recorder.setBpm(e.target.value);
      $('bpm-input').value = String(this.recorder.bpm);
    });
    $('btn-bpm-down').addEventListener('click', () => {
      this.recorder.setBpm(this.recorder.bpm - 2);
      $('bpm-input').value = String(this.recorder.bpm);
    });
    $('btn-bpm-up').addEventListener('click', () => {
      this.recorder.setBpm(this.recorder.bpm + 2);
      $('bpm-input').value = String(this.recorder.bpm);
    });
    $('btn-tap-tempo').addEventListener('click', () => {
      const bpm = this.recorder.tapTempo();
      $('bpm-input').value = String(bpm);
    });
    $('btn-loop-rec').addEventListener('click', () => {
      if (this.recorder.mode === 'recording') this.recorder.stop();
      else this.recorder.startRecord(false);
    });
    $('btn-loop-overdub').addEventListener('click', () => this.recorder.startRecord(true));
    $('btn-loop-play').addEventListener('click', () => this.recorder.togglePlay());
    $('btn-loop-clear').addEventListener('click', () => this.recorder.clear());
    $('loop-bars').addEventListener('change', (e) => {
      this.recorder.bars = Number(e.target.value);
    });
    $('loop-quantize').addEventListener('change', (e) => {
      this.recorder.quantize = e.target.checked;
    });
  }

  _renderMotionStatus({ connected, energy01 = 0, threshold01 = 0.55 }) {
    const btn = $('btn-motion');
    if (btn) {
      btn.classList.toggle('active', connected);
      btn.textContent = connected ? 'Motion ON' : 'Motion / Pad';
    }
    const bar = $('swing-bar');
    const line = $('swing-line');
    if (bar) bar.style.width = `${Math.round(energy01 * 100)}%`;
    if (line) line.style.left = `${Math.round(threshold01 * 100)}%`;
  }

  _renderGamepadStatus({ connected, type, index }) {
    const pill = $('pad-status');
    const txt = $('pad-status-text');
    pill.classList.toggle('connected', connected);
    if (!connected) {
      txt.textContent = 'Press any controller button';
      return;
    }
    const label = type === 'playstation' ? 'PlayStation' : type === 'switch' ? 'Switch Pro' : 'Xbox / DS4W';
    txt.textContent = `${label} Ready (#${index})`;
    this.toast(`Controller connected: ${label} — ready to drum!`);
  }

  _flashBeatLed(beatIdx) {
    const leds = document.querySelectorAll('#beat-leds span');
    leds.forEach((el, i) => {
      el.classList.toggle('accent', i === 0);
      el.classList.toggle('on', i === beatIdx);
    });
  }

  _renderLoopControls(snap) {
    $('btn-metro').classList.toggle('active', snap.metronomeOn);
    $('btn-loop-rec').classList.toggle('recording', snap.mode === 'recording');
    $('btn-loop-overdub').classList.toggle('active', snap.mode === 'overdubbing');
    $('btn-loop-play').classList.toggle('playing', snap.mode === 'playing');
    $('btn-loop-play').textContent = snap.mode === 'stopped' ? '▶ Play' : '■ Stop';
    $('loop-status').textContent = `${snap.eventCount} hits`;
  }

  renderAll() {
    const kitSel = $('kit-select');
    const builtOpts = BUILT_IN_KITS.map((k) => `<option value="${k.id}">${k.name}</option>`).join('');
    const custOpts = this.customKits.length
      ? `<optgroup label="Your Custom Kits">${this.customKits
          .map((k) => `<option value="${k.id}">★ ${k.name}</option>`)
          .join('')}</optgroup>`
      : '';
    kitSel.innerHTML = `<optgroup label="Studio Kits">${builtOpts}</optgroup>${custOpts}`;
    kitSel.value = this.engine.activeKitId;

    const profSel = $('profile-select');
    profSel.innerHTML = Object.values(DEFAULT_CONTROL_PROFILES)
      .map((p) => `<option value="${p.id}">${p.name}</option>`)
      .join('');
    profSel.value = this.prefs.activeProfileId || 'natural_drummer';
    const activeProf = DEFAULT_CONTROL_PROFILES[profSel.value];
    const hintEl = document.querySelector('.stage-hint');
    if (hintEl && activeProf) {
      hintEl.innerHTML = `<strong>${activeProf.name}:</strong> ${activeProf.description} · <em>Drop .WAV/.MP3 on any drum!</em>`;
    }

    const banks = $('quick-kit-banks');
    banks.innerHTML = BUILT_IN_KITS.map(
      (k, idx) =>
        `<button class="kit-bank-btn${k.id === this.engine.activeKitId ? ' active' : ''}" data-bank="${k.id}" title="${k.name}">${idx + 1} · ${k.short}</button>`
    ).join('');
    banks.querySelectorAll('[data-bank]').forEach((b) =>
      b.addEventListener('click', () => this.selectKitById(b.dataset.bank))
    );

    this.stage.render(this.engine.pads, this.gamepad, this.selectedPadId, this.prefs.glyphStyle || 'playstation');
    this.renderInspector();
  }

  renderInspector() {
    this.inspector.render({
      pad: this.engine.getPad(this.selectedPadId),
      gamepadDrums: this.gamepad,
      glyphStyle: this.prefs.glyphStyle || 'playstation',
      learnTarget: this.learnTarget,
      customKits: this.customKits,
      activeCustomKit: this._activeCustomKit(),
      kitCycleButtons: this.gamepad.kitCycleButtons,
      humanize: this.engine.humanize,
      hasRealSample: this.engine.hasRealSample(
        this.engine.getPad(this.selectedPadId)?.kitId,
        this.engine.getPad(this.selectedPadId)?.voiceId
      ),
    });
  }

  toast(msg) {
    const el = $('toast');
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(this._toastTimer);
    this._toastTimer = setTimeout(() => el.classList.add('hidden'), 2200);
  }

  _startScopeLoop() {
    const canvas = $('scope-canvas');
    const ctx = canvas.getContext('2d');
    const draw = () => {
      const w = canvas.width;
      const h = canvas.height;
      ctx.fillStyle = '#080b10';
      ctx.fillRect(0, 0, w, h);
      const data = this.engine.getWaveformSamples();
      ctx.strokeStyle = '#f59e0b';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      if (!data) {
        ctx.moveTo(0, h / 2);
        ctx.lineTo(w, h / 2);
      } else {
        const slice = w / data.length;
        for (let i = 0; i < data.length; i += 2) {
          const y = (data[i] / 255) * h;
          const x = i * slice;
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
      }
      ctx.stroke();
      requestAnimationFrame(draw);
    };
    requestAnimationFrame(draw);
  }
}

window.addEventListener('DOMContentLoaded', () => {
  window.__DRUM_DECK__ = new DrumDeckApp();
});
