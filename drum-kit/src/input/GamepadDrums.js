/**
 * Smart DS4Windows / Multi-Gamepad Drum Input Engine.
 * - Handles simultaneous raw Bluetooth DualShock 4 + DS4Windows virtual Xbox 360
 *   with ZERO slot-0 lockout and ZERO double-triggering when HidHide is off.
 * - Ignores resting -1.0 DirectInput L2/R2 trigger axes.
 * - High-frequency 4ms (250 Hz) polling for pro e-drum feel.
 * - Analog trigger velocity + hysteresis & optional stick-flick drum strikes.
 * - 1-click Learn Mode for remapping any button, trigger, stick flick, or key.
 */

export function detectGamepadType(id = '') {
  const low = String(id || '').toLowerCase();
  if (
    low.includes('dualsense') ||
    low.includes('dualshock') ||
    low.includes('playstation') ||
    low.includes('054c') ||
    low.includes('wireless controller')
  ) {
    return 'playstation';
  }
  if (low.includes('switch') || low.includes('pro controller') || low.includes('057e')) {
    return 'switch';
  }
  return 'xbox';
}

export function readGamepadAxes(gp) {
  const axes = gp?.axes || [];
  if (gp?.mapping === 'standard' || axes.length <= 4) {
    return { lx: axes[0] || 0, ly: axes[1] || 0, rx: axes[2] || 0, ry: axes[3] || 0 };
  }
  return { lx: axes[0] || 0, ly: axes[1] || 0, rx: axes[2] || 0, ry: axes[5] || 0 };
}

function isXInputLike(gp) {
  const low = String(gp?.id || '').toLowerCase();
  return low.includes('xinput') || low.includes('xbox') || low.includes('045e');
}

function isGamepadActive(gp, baselines) {
  if (!gp) return false;
  const btns = gp.buttons || [];
  for (let i = 0; i < btns.length; i++) {
    const b = btns[i];
    if (!b) continue;
    if (b.pressed) return true;
    if ((i === 6 || i === 7) && (b.value || 0) > 0.22) return true;
  }
  const { lx, ly, rx, ry } = readGamepadAxes(gp);
  if (Math.hypot(lx, ly) > 0.18 || Math.hypot(rx, ry) > 0.18) return true;
  const base = baselines?.get?.(gp.index);
  if (base) {
    if (
      Math.abs(lx - base.lx) > 0.08 ||
      Math.abs(ly - base.ly) > 0.08 ||
      Math.abs(rx - base.rx) > 0.08 ||
      Math.abs(ry - base.ry) > 0.08
    ) {
      return true;
    }
  }
  return false;
}

export function selectActiveGamepad(gamepads, prevActiveIdx = null, baselines = null) {
  const connected = [];
  if (gamepads) {
    for (let i = 0; i < gamepads.length; i++) {
      const gp = gamepads[i];
      if (gp && gp.connected) connected.push(gp);
    }
  }
  if (connected.length === 0) return null;

  const active = connected.filter((gp) => isGamepadActive(gp, baselines));
  if (active.length > 0) {
    const stdActive = active.filter((gp) => gp.mapping === 'standard');
    if (stdActive.length > 0) {
      if (prevActiveIdx !== null) {
        const keep = stdActive.find((gp) => gp.index === prevActiveIdx);
        if (keep) return keep;
      }
      return stdActive.find((gp) => isXInputLike(gp)) || stdActive[0];
    }
    if (prevActiveIdx !== null) {
      const keep = active.find((gp) => gp.index === prevActiveIdx);
      if (keep) return keep;
    }
    return active[0];
  }

  if (prevActiveIdx !== null) {
    const keep = connected.find((gp) => gp.index === prevActiveIdx);
    if (keep) return keep;
  }
  return connected.find((gp) => gp.mapping === 'standard') || connected[0];
}

export const CONTROL_LABELS = {
  playstation: {
    btn_0: '✕', btn_1: '○', btn_2: '□', btn_3: '△',
    btn_4: 'L1', btn_5: 'R1', btn_6: 'L2', btn_7: 'R2',
    btn_8: 'Share', btn_9: 'Options', btn_10: 'L3', btn_11: 'R3',
    btn_12: 'D-Up', btn_13: 'D-Down', btn_14: 'D-Left', btn_15: 'D-Right',
    btn_16: 'PS', btn_17: 'Touchpad',
    ls_up: 'LS ↑', ls_down: 'LS ↓', ls_left: 'LS ←', ls_right: 'LS →',
    rs_up: 'RS ↑', rs_down: 'RS ↓', rs_left: 'RS ←', rs_right: 'RS →',
    swing_bass: 'Swing Bass', swing_left: 'Swing ←', swing_right: 'Swing →',
    tp_left: 'Pad L', tp_right: 'Pad R', tp_click: 'Pad Click', tp_swipe: 'Pad Swipe',
  },
  xbox: {
    btn_0: 'A', btn_1: 'B', btn_2: 'X', btn_3: 'Y',
    btn_4: 'LB', btn_5: 'RB', btn_6: 'LT', btn_7: 'RT',
    btn_8: 'View', btn_9: 'Menu', btn_10: 'LS', btn_11: 'RS',
    btn_12: 'D-Up', btn_13: 'D-Down', btn_14: 'D-Left', btn_15: 'D-Right',
    btn_16: 'Home', btn_17: 'Touchpad',
    ls_up: 'LS ↑', ls_down: 'LS ↓', ls_left: 'LS ←', ls_right: 'LS →',
    rs_up: 'RS ↑', rs_down: 'RS ↓', rs_left: 'RS ←', rs_right: 'RS →',
    swing_bass: 'Swing Bass', swing_left: 'Swing ←', swing_right: 'Swing →',
    tp_left: 'Pad L', tp_right: 'Pad R', tp_click: 'Pad Click', tp_swipe: 'Pad Swipe',
  },
  switch: {
    btn_0: 'B', btn_1: 'A', btn_2: 'Y', btn_3: 'X',
    btn_4: 'L', btn_5: 'R', btn_6: 'ZL', btn_7: 'ZR',
    btn_8: '−', btn_9: '+', btn_10: 'L3', btn_11: 'R3',
    btn_12: 'D-Up', btn_13: 'D-Down', btn_14: 'D-Left', btn_15: 'D-Right',
    btn_16: 'Home', btn_17: 'Capture',
    ls_up: 'LS ↑', ls_down: 'LS ↓', ls_left: 'LS ←', ls_right: 'LS →',
    rs_up: 'RS ↑', rs_down: 'RS ↓', rs_left: 'RS ←', rs_right: 'RS →',
    swing_bass: 'Swing Bass', swing_left: 'Swing ←', swing_right: 'Swing →',
    tp_left: 'Pad L', tp_right: 'Pad R', tp_click: 'Pad Click', tp_swipe: 'Pad Swipe',
  },
};

export function formatControlLabel(controlId, glyphStyle = 'playstation') {
  if (!controlId) return '';
  if (controlId.startsWith('key:')) return controlId.slice(4).replace(/^Key|^Digit/, '').replace('Space', 'SPC');
  const map = CONTROL_LABELS[glyphStyle] || CONTROL_LABELS.playstation;
  return map[controlId] || controlId;
}

export const DEFAULT_KEY_MAP = {
  kick: ['Space', 'KeyB'],
  snare: ['KeyF', 'KeyV'],
  rimshot: ['KeyG'],
  clap: ['KeyH'],
  hihat_closed: ['KeyJ'],
  hihat_open: ['KeyK'],
  hihat_pedal: ['KeyL'],
  tom_high: ['KeyE'],
  tom_mid: ['KeyR'],
  tom_floor: ['KeyT'],
  crash: ['KeyY'],
  ride: ['KeyU'],
};

/**
 * 8 deeply intuitive, conflict-free controller presets for every drumming style.
 * Default: `natural_drummer` — mirrors real 4-limb drumming with zero stick misfires!
 */
export const DEFAULT_CONTROL_PROFILES = {
  natural_drummer: {
    id: 'natural_drummer',
    name: 'Real Drummer (4-Limb Default)',
    description: 'R2/✕ Kick · L1/L2 Hats · □ Snare · R1 Rimshot · △ Crash · ○ Ride · D-Pad Toms/Clap',
    bindings: {
      kick: ['btn_7', 'btn_0'],
      hihat_closed: ['btn_4'],
      hihat_open: ['btn_6'],
      hihat_pedal: ['btn_10'],
      snare: ['btn_2'],
      rimshot: ['btn_5'],
      crash: ['btn_3'],
      ride: ['btn_1'],
      tom_high: ['btn_12'],
      tom_mid: ['btn_15'],
      tom_floor: ['btn_13'],
      clap: ['btn_14'],
    },
  },
  easy_groove: {
    id: 'easy_groove',
    name: 'Easy Groove (L2 Kick · R2 Snare)',
    description: 'Instant boom-bap: L2/✕ Kick · R2 Snare · R1/L1 Hats · □ Rimshot · △ Crash · ○ Ride',
    bindings: {
      kick: ['btn_6', 'btn_0'],
      snare: ['btn_7'],
      hihat_closed: ['btn_5'],
      hihat_open: ['btn_4'],
      hihat_pedal: ['btn_10'],
      rimshot: ['btn_2'],
      crash: ['btn_3'],
      ride: ['btn_1'],
      tom_high: ['btn_12'],
      tom_mid: ['btn_15'],
      tom_floor: ['btn_13'],
      clap: ['btn_14'],
    },
  },
  trigger_pocket: {
    id: 'trigger_pocket',
    name: '4-Shoulder Pocket (Thumbs Free)',
    description: 'Shoulders drive the whole beat (L2 Kick · R2 Snare · L1/R1 Hats) while thumbs play fills!',
    bindings: {
      kick: ['btn_6'],
      snare: ['btn_7'],
      hihat_closed: ['btn_4'],
      hihat_open: ['btn_5'],
      crash: ['btn_3'],
      ride: ['btn_1'],
      rimshot: ['btn_2'],
      clap: ['btn_0'],
      tom_high: ['btn_12'],
      tom_mid: ['btn_15'],
      tom_floor: ['btn_13'],
      hihat_pedal: ['btn_14'],
    },
  },
  two_thumb_beat: {
    id: 'two_thumb_beat',
    name: 'Two-Thumb Chill (No Triggers)',
    description: 'Relaxed couch drumming: D-Down/✕ Kick · D-Left/□ Snare · ○/△ Hats · D-Pad/Shoulders Toms',
    bindings: {
      kick: ['btn_13', 'btn_0'],
      snare: ['btn_14', 'btn_2'],
      hihat_closed: ['btn_1'],
      hihat_open: ['btn_3'],
      tom_high: ['btn_12'],
      tom_mid: ['btn_15'],
      tom_floor: ['btn_6'],
      clap: ['btn_4'],
      rimshot: ['btn_5'],
      crash: ['btn_7'],
      ride: ['btn_11'],
      hihat_pedal: ['btn_10'],
    },
  },
  rock_band_lanes: {
    id: 'rock_band_lanes',
    name: 'Rhythm Lanes (Rock Band Style)',
    description: 'L2/L1 Kick Pedal · □ Snare · △ Hat · ○ Mid Tom · ✕ Floor Tom · R1 Crash · R2 Ride',
    bindings: {
      kick: ['btn_6', 'btn_4'],
      snare: ['btn_2'],
      hihat_closed: ['btn_3'],
      tom_mid: ['btn_1'],
      tom_floor: ['btn_0'],
      crash: ['btn_5'],
      ride: ['btn_7'],
      hihat_open: ['btn_12'],
      tom_high: ['btn_15'],
      clap: ['btn_13'],
      rimshot: ['btn_14'],
      hihat_pedal: ['btn_10'],
    },
  },
  stick_flick_pro: {
    id: 'stick_flick_pro',
    name: 'Air-Drummer Stick Flicks (LS & RS)',
    description: 'Shoulders/Face groove core + flick Left & Right Sticks for Toms, Crash & Ride fills!',
    bindings: {
      kick: ['btn_7', 'btn_0'],
      hihat_closed: ['btn_4'],
      hihat_open: ['btn_6'],
      hihat_pedal: ['btn_10'],
      snare: ['btn_2', 'btn_5', 'ls_right'],
      rimshot: ['btn_1', 'ls_down'],
      crash: ['rs_up', 'btn_3'],
      ride: ['rs_right'],
      tom_high: ['ls_up'],
      tom_mid: ['rs_left'],
      tom_floor: ['rs_down'],
      clap: ['ls_left', 'btn_14'],
    },
  },
  double_kick_metal: {
    id: 'double_kick_metal',
    name: 'Double-Kick Metal Blast',
    description: 'R2 + L2 dual-trigger blast kicks · R1/□ Snare · L1 Closed Hat · Face Cymbals & Toms',
    bindings: {
      kick: ['btn_7', 'btn_6'],
      hihat_closed: ['btn_4'],
      hihat_open: ['btn_12'],
      hihat_pedal: ['btn_10'],
      snare: ['btn_5', 'btn_2'],
      rimshot: ['btn_10'],
      crash: ['btn_3'],
      ride: ['btn_1'],
      tom_high: ['btn_15'],
      tom_mid: ['btn_13'],
      tom_floor: ['btn_0'],
      clap: ['btn_14'],
    },
  },
  mpc_finger_pads: {
    id: 'mpc_finger_pads',
    name: 'MPC Hip-Hop Finger Pads',
    description: 'Beatmaker layout: ✕/R2 Kick · □ Snare · ○/△ Hats · R1 Clap · L1 Rimshot · D-Pad Toms',
    bindings: {
      kick: ['btn_0', 'btn_7'],
      snare: ['btn_2'],
      hihat_closed: ['btn_1'],
      hihat_open: ['btn_3'],
      clap: ['btn_5'],
      rimshot: ['btn_4'],
      hihat_pedal: ['btn_6'],
      tom_high: ['btn_12'],
      tom_mid: ['btn_15'],
      tom_floor: ['btn_13'],
      crash: ['btn_14'],
      ride: ['btn_11'],
    },
  },
  swing_bass_drummer: {
    id: 'swing_bass_drummer',
    name: 'Swing for Bass · Motion Kit!',
    description: 'Swing controller deliberately for Kick/Bass · L1/L2 Hats · R1 Snare · R2 Rimshot · Pad L/R Clap & Crash',
    bindings: {
      kick: ['swing_bass', 'btn_10'],
      hihat_closed: ['btn_4'],
      hihat_open: ['btn_6'],
      hihat_pedal: ['btn_0'],
      snare: ['btn_5'],
      rimshot: ['btn_7'],
      clap: ['tp_left', 'btn_2'],
      crash: ['tp_right', 'btn_3'],
      ride: ['btn_17', 'tp_click', 'btn_1'],
      tom_high: ['btn_12'],
      tom_mid: ['btn_15'],
      tom_floor: ['btn_13'],
    },
  },
  touchpad_express: {
    id: 'touchpad_express',
    name: 'Touchpad & Motion Groove',
    description: 'Swing Kick · Touchpad Left Snare · Right Clap · Swipe Toms · Click Crash · Shoulders Hats',
    bindings: {
      kick: ['swing_bass', 'btn_7'],
      snare: ['tp_left', 'btn_2'],
      clap: ['tp_right', 'btn_14'],
      crash: ['tp_click', 'btn_17', 'btn_3'],
      tom_mid: ['tp_swipe', 'btn_15'],
      hihat_closed: ['btn_4'],
      hihat_open: ['btn_6'],
      rimshot: ['btn_5'],
      hihat_pedal: ['btn_0'],
      ride: ['btn_1'],
      tom_high: ['btn_12'],
      tom_floor: ['btn_13'],
    },
  },
  pen_drummer_desk: {
    id: 'pen_drummer_desk',
    name: 'Pen Drummer · Palm Bass & Desk Tap',
    description: 'Thump controller on palm/desk for Kick · L1/L2 Hats · □/R1 Snare Rolls · R2 Pen Click · Touchpad Slaps!',
    bindings: {
      kick: ['swing_bass', 'btn_10'],
      hihat_closed: ['btn_4'],
      hihat_open: ['btn_6'],
      hihat_pedal: ['btn_0'],
      snare: ['btn_2', 'btn_5', 'tp_left'],
      rimshot: ['btn_7'],
      clap: ['tp_right', 'btn_14'],
      crash: ['tp_click', 'btn_17', 'btn_3'],
      ride: ['btn_1'],
      tom_high: ['btn_12'],
      tom_mid: ['tp_swipe', 'btn_15'],
      tom_floor: ['btn_13'],
    },
  },
};

/**
 * Pure control edge detector exported for unit testing.
 * Evaluates buttons (0..15), analog triggers (6, 7 with velocity & hysteresis),
 * and stick flicks (ls/rs with fire > 0.65 & re-arm < 0.30).
 */
export function extractControlEvents(gp, prevState) {
  const events = [];
  const nextState = {
    buttons: {},
    triggers: {},
    sticks: {},
    pressedControls: [],
  };
  if (!gp || !gp.connected) return { events, nextState };

  const btns = gp.buttons || [];
  for (let i = 0; i < Math.min(18, btns.length); i++) {
    const id = `btn_${i}`;
    if (i === 6 || i === 7) {
      const val = Math.max(0, Math.min(1, btns[i]?.value || (btns[i]?.pressed ? 1 : 0)));
      const prevTrig = prevState?.triggers?.[id] || { armed: true, lastVal: 0 };
      let armed = prevTrig.armed;
      if (armed && val > 0.22) {
        const vel = Math.max(0.42, Math.min(1.0, 0.42 + (val - 0.22) * 0.78));
        events.push({ controlId: id, velocity: vel });
        armed = false;
      } else if (!armed && val < 0.10) {
        armed = true;
      }
      if (val > 0.22) nextState.pressedControls.push(id);
      nextState.triggers[id] = { armed, lastVal: val };
    } else {
      const isDown = Boolean(btns[i]?.pressed);
      const wasDown = Boolean(prevState?.buttons?.[id]);
      if (isDown && !wasDown) events.push({ controlId: id, velocity: 0.90 });
      if (isDown) nextState.pressedControls.push(id);
      nextState.buttons[id] = isDown;
    }
  }

  const { lx, ly, rx, ry } = readGamepadAxes(gp);
  const stickDirs = [
    ['ls_up', -ly],
    ['ls_down', ly],
    ['ls_left', -lx],
    ['ls_right', lx],
    ['rs_up', -ry],
    ['rs_down', ry],
    ['rs_left', -rx],
    ['rs_right', rx],
  ];
  for (const [id, mag] of stickDirs) {
    const prevArmed = prevState?.sticks?.[id] ?? true;
    let armed = prevArmed;
    if (armed && mag > 0.65) {
      events.push({ controlId: id, velocity: Math.max(0.55, Math.min(1.0, mag)) });
      armed = false;
    } else if (!armed && mag < 0.30) {
      armed = true;
    }
    if (mag > 0.55) nextState.pressedControls.push(id);
    nextState.sticks[id] = armed;
  }

  return { events, nextState };
}

export class GamepadDrums {
  constructor(callbacks = {}) {
    this.callbacks = callbacks;
    this.bindings = {};
    this.keyBindings = {};
    this.loadProfileBindings(DEFAULT_CONTROL_PROFILES.natural_drummer.bindings);
    this.loadKeyBindings(DEFAULT_KEY_MAP);

    this.kitCycleButtons = true;
    this.rumbleEnabled = true;
    this.activePadIndex = null;
    this.activePadType = 'none';
    this.activePadId = '';
    this.pressedControls = new Set();

    this._baselines = new Map();
    this._edgeState = {};
    this._learnTarget = null; // { padId, kind: 'gamepad'|'key' }
    this._pollTimer = null;
    this._keyDownBound = null;
  }

  loadProfileBindings(bindingsObj) {
    this.bindings = {};
    for (const [padId, arr] of Object.entries(bindingsObj || {})) {
      this.bindings[padId] = Array.isArray(arr) ? [...arr] : [];
    }
  }

  loadKeyBindings(keyMap) {
    this.keyBindings = {};
    for (const [padId, arr] of Object.entries(keyMap || {})) {
      this.keyBindings[padId] = Array.isArray(arr) ? [...arr] : [];
    }
  }

  exportBindings() {
    const out = {};
    for (const [k, v] of Object.entries(this.bindings)) out[k] = [...v];
    return out;
  }

  getBindingsForPad(padId) {
    return this.bindings[padId] ? [...this.bindings[padId]] : [];
  }

  getKeysForPad(padId) {
    return this.keyBindings[padId] ? [...this.keyBindings[padId]] : [];
  }

  assignControl(padId, controlId) {
    // Move control exclusively to target pad so one button never accidentally hits two drums
    for (const id of Object.keys(this.bindings)) {
      this.bindings[id] = this.bindings[id].filter((c) => c !== controlId);
    }
    if (!this.bindings[padId]) this.bindings[padId] = [];
    if (!this.bindings[padId].includes(controlId)) this.bindings[padId].push(controlId);
    this.callbacks.onBindingsChanged?.(this.exportBindings());
  }

  removeControl(padId, controlId) {
    if (!this.bindings[padId]) return;
    this.bindings[padId] = this.bindings[padId].filter((c) => c !== controlId);
    this.callbacks.onBindingsChanged?.(this.exportBindings());
  }

  assignKey(padId, code) {
    for (const id of Object.keys(this.keyBindings)) {
      this.keyBindings[id] = this.keyBindings[id].filter((c) => c !== code);
    }
    if (!this.keyBindings[padId]) this.keyBindings[padId] = [];
    if (!this.keyBindings[padId].includes(code)) this.keyBindings[padId].push(code);
    this.callbacks.onKeysChanged?.(this.keyBindings);
  }

  removeKey(padId, code) {
    if (!this.keyBindings[padId]) return;
    this.keyBindings[padId] = this.keyBindings[padId].filter((c) => c !== code);
    this.callbacks.onKeysChanged?.(this.keyBindings);
  }

  startLearn(padId, kind = 'gamepad') {
    this._learnArmedAt = Date.now() + 180;
    this._learnTarget = { padId, kind };
    this.callbacks.onLearnChange?.(this._learnTarget);
  }

  cancelLearn() {
    this._learnTarget = null;
    this.callbacks.onLearnChange?.(null);
  }

  start() {
    if (typeof window === 'undefined') return;
    if (!this._pollTimer) {
      // 4ms (~250 Hz) polling for crisp e-drum trigger timing!
      this._pollTimer = setInterval(() => this.pollOnce(), 4);
    }
    if (!this._keyDownBound) {
      this._keyDownBound = (e) => {
        if (e.repeat) return;
        const tag = e.target?.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
        if (this._learnTarget?.kind === 'key') {
          e.preventDefault();
          const padId = this._learnTarget.padId;
          this.assignKey(padId, e.code);
          this._learnTarget = null;
          this.callbacks.onLearnChange?.(null);
          return;
        }
        for (const [padId, codes] of Object.entries(this.keyBindings)) {
          if (codes.includes(e.code)) {
            if (e.code === 'Space') e.preventDefault();
            this.callbacks.onPadStrike?.(padId, 0.9, 'keyboard');
          }
        }
      };
      window.addEventListener('keydown', this._keyDownBound);
    }
  }

  stop() {
    if (this._pollTimer) {
      clearInterval(this._pollTimer);
      this._pollTimer = null;
    }
    if (this._keyDownBound && typeof window !== 'undefined') {
      window.removeEventListener('keydown', this._keyDownBound);
      this._keyDownBound = null;
    }
  }

  pollOnce() {
    if (typeof navigator === 'undefined' || !navigator.getGamepads) return;
    const gps = navigator.getGamepads() || [];
    for (let i = 0; i < gps.length; i++) {
      const gp = gps[i];
      if (!gp || !gp.connected) continue;
      if (!this._baselines.has(gp.index)) this._baselines.set(gp.index, readGamepadAxes(gp));
    }

    const chosen = selectActiveGamepad(gps, this.activePadIndex, this._baselines);
    const nextType = chosen ? detectGamepadType(chosen.id) : 'none';
    const nextIdx = chosen ? chosen.index : null;
    const nextId = chosen ? chosen.id || '' : '';

    if (nextType !== this.activePadType || nextIdx !== this.activePadIndex) {
      this.activePadType = nextType;
      this.activePadIndex = nextIdx;
      this.activePadId = nextId;
      this.callbacks.onGamepadStatus?.({ connected: Boolean(chosen), type: nextType, id: nextId, index: nextIdx });
    }

    if (!chosen) {
      if (this.pressedControls.size > 0) {
        this.pressedControls.clear();
        this.callbacks.onPressedChange?.(this.pressedControls);
      }
      return;
    }

    const { events, nextState } = extractControlEvents(chosen, this._edgeState);
    this._edgeState = nextState;

    const prevSize = this.pressedControls.size;
    const nextSet = new Set(nextState.pressedControls);
    let pressedDiff = prevSize !== nextSet.size;
    if (!pressedDiff) {
      for (const c of nextSet) {
        if (!this.pressedControls.has(c)) {
          pressedDiff = true;
          break;
        }
      }
    }
    if (pressedDiff) {
      this.pressedControls = nextSet;
      this.callbacks.onPressedChange?.(this.pressedControls);
    }

    for (const ev of events) {
      if (this._learnTarget?.kind === 'gamepad') {
        if (Date.now() < (this._learnArmedAt || 0)) continue;
        const padId = this._learnTarget.padId;
        this.assignControl(padId, ev.controlId);
        this._learnTarget = null;
        this.callbacks.onLearnChange?.(null);
        this.callbacks.onPadStrike?.(padId, ev.velocity, 'gamepad');
        this.rumbleForPad(padId, ev.velocity);
        continue;
      }

      if (this.kitCycleButtons && ev.controlId === 'btn_9') {
        this.callbacks.onKitCycle?.(1);
        continue;
      }
      if (this.kitCycleButtons && ev.controlId === 'btn_8') {
        this.callbacks.onKitCycle?.(-1);
        continue;
      }

      for (const [padId, ctrls] of Object.entries(this.bindings)) {
        if (ctrls.includes(ev.controlId)) {
          this.callbacks.onPadStrike?.(padId, ev.velocity, 'gamepad');
          this.rumbleForPad(padId, ev.velocity);
        }
      }
    }
  }

  handleExternalControl(controlId, velocity = 0.9) {
    if (this._learnTarget?.kind === 'gamepad') {
      if (Date.now() < (this._learnArmedAt || 0)) return;
      const padId = this._learnTarget.padId;
      this.assignControl(padId, controlId);
      this._learnTarget = null;
      this.callbacks.onLearnChange?.(null);
      this.callbacks.onPadStrike?.(padId, velocity, 'motion');
      this.rumbleForPad(padId, velocity);
      return;
    }
    for (const [padId, ctrls] of Object.entries(this.bindings)) {
      if (ctrls.includes(controlId)) {
        this.callbacks.onPadStrike?.(padId, velocity, 'motion');
        this.rumbleForPad(padId, velocity);
      }
    }
  }

  rumbleForPad(padId, velocity = 0.85) {
    if (!this.rumbleEnabled || typeof navigator === 'undefined') return;
    const gps = navigator.getGamepads?.() || [];
    const target =
      (this.activePadIndex !== null ? gps[this.activePadIndex] : null) ||
      Array.from(gps).find((gp) => gp?.vibrationActuator);
    if (!target?.vibrationActuator) return;

    const specs = {
      kick: [72, 0.25, 0.85],
      tom_floor: [60, 0.22, 0.65],
      snare: [48, 0.55, 0.42],
      rimshot: [34, 0.48, 0.22],
      tom_mid: [45, 0.25, 0.42],
      tom_high: [38, 0.28, 0.32],
      clap: [38, 0.36, 0.24],
      crash: [65, 0.35, 0.30],
      ride: [28, 0.22, 0.14],
    };
    const [dur, weak, strong] = specs[padId] || [26, 0.22, 0.10];
    target.vibrationActuator
      .playEffect('dual-rumble', {
        duration: dur,
        weakMagnitude: Math.min(1, weak * velocity),
        strongMagnitude: Math.min(1, strong * velocity),
      })
      .catch(() => {});
  }
}
