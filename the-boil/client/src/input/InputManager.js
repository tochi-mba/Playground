/**
 * Pure scaled radial deadzone helper (exported for unit tests).
 */
export function applyRadialDeadzone(x, y, deadzone = 0.13) {
  const mag = Math.hypot(x || 0, y || 0);
  if (mag < deadzone) return [0, 0];
  const s = Math.min(1, (mag - deadzone) / (1 - deadzone)) / mag;
  return [x * s, y * s];
}

/**
 * Classifies a Web Gamepad API id string into playstation | switch | xbox.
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

/**
 * Reads left/right stick axes safely for both XInput/standard gamepads
 * and raw Windows DirectInput DualShock 4 / DualSense controllers (where L2/R2
 * rest at -1.0 on axes[3..4] and right stick Y lives on axes[5]).
 */
export function readGamepadAxes(gp) {
  const axes = gp?.axes || [];
  if (gp?.mapping === 'standard' || axes.length <= 4) {
    return {
      lx: axes[0] || 0,
      ly: axes[1] || 0,
      rx: axes[2] || 0,
      ry: axes[3] || 0,
    };
  }
  return {
    lx: axes[0] || 0,
    ly: axes[1] || 0,
    rx: axes[2] || 0,
    ry: axes[5] || 0,
  };
}

function isXInputLike(gp) {
  const low = String(gp?.id || '').toLowerCase();
  return low.includes('xinput') || low.includes('xbox') || low.includes('045e');
}

function isGamepadActive(gp, baselines) {
  if (!gp) return false;
  const buttons = gp.buttons || [];
  for (let i = 0; i < buttons.length; i++) {
    const b = buttons[i];
    if (!b) continue;
    if (b.pressed) return true;
    if ((i === 6 || i === 7) && (b.value || 0) > 0.25) return true;
  }
  const { lx, ly, rx, ry } = readGamepadAxes(gp);
  if (Math.hypot(lx, ly) > 0.16 || Math.hypot(rx, ry) > 0.16) return true;
  const base = baselines?.get?.(gp.index);
  if (base) {
    if (
      Math.abs(lx - base.lx) > 0.06 ||
      Math.abs(ly - base.ly) > 0.06 ||
      Math.abs(rx - base.rx) > 0.06 ||
      Math.abs(ry - base.ry) > 0.06
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Selects the single active controller from navigator.getGamepads() so DS4Windows
 * dual-device setups (raw Bluetooth DualShock 4 + virtual Xbox 360) never lock
 * onto an idle slot 0 or double-fire movement/actions when HidHide is off.
 */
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
      const xinput = stdActive.find((gp) => isXInputLike(gp));
      return xinput || stdActive[0];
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

/**
 * Unified cross-platform input manager:
 * - Desktop KB + Mouse (safe Pointer Lock + automatic click-drag orbit fallback)
 * - 100% Trackpad-Only Mode (W/S move, A/D steer, Q/E or Arrows orbit)
 * - Mobile Dynamic Touch Joystick (0.12 deadzone, pointerId tracked) + Right-drag look + Tap-to-Hatch
 * - Orientation-aware Relative Gyroscope Steering with toggle & 1-tap Recenter
 * - Gamepad API with per-button edge detection, 0.13 radial deadzone, disconnect zeroing & rumble
 */
export class InputManager {
  constructor(canvas, callbacks = {}) {
    this.canvas = canvas;
    this.callbacks = callbacks;

    this.keys = new Set();
    this.yaw = 0; // facing +Z seaward!
    this.pitch = 0.08;
    this.mouseSens = 0.0026;
    this.invertY = false;
    this.trackpadMode = false;
    this.rumbleScale = 0.7;
    this.gyroEnabled = false;
    this.gyroBaseAngle = null;
    this.gyroSteer = 0;
    this.gamepadType = 'none';
    this._activeGamepadIndex = null;
    this._activeGamepadId = '';
    this._gpBaselines = new Map();
    this._stickWiggleDir = 0;
    this._lastWiggleTapAt = 0;
    this.isTouchDevice =
      typeof window !== 'undefined' &&
      (Boolean(window.matchMedia?.('(pointer: coarse)')?.matches) ||
        ('ontouchstart' in window && window.innerWidth <= 1024));

    this.mouseDown = false;
    this._dragLook = { active: false, lastX: 0, lastY: 0, moved: false };
    this._prevGpButtons = new Map();

    // Touch state tracked strictly by pointerId
    this.touchMove = { x: 0, y: 0, active: false, pointerId: null, originX: 0, originY: 0, sprint: false };
    this.touchLook = { active: false, pointerId: null, lastX: 0, lastY: 0, startTime: 0, moved: false };
    this.touchButtons = { sprint: false, blend: false, tuck: false, dive: false, attack: false };

    this.chirpDownAt = {};
    this.lastRockSide = 0;
    this._inputSeq = 0;

    this.state = {
      moveX: 0,
      moveZ: 0,
      yaw: 0,
      pitch: 0,
      sprint: false,
      blend: false,
      tuck: false,
      dive: false,
      interact: false,
      attack: false,
      ability: false,
      hatchTap: false,
      rockSide: 0,
      seq: 0,
    };

    if (typeof window !== 'undefined' && canvas) {
      this._bindEvents();
    }
  }

  _bindEvents() {
    window.addEventListener('keydown', (e) => {
      if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.tagName === 'SELECT') return;
      const code = e.code;
      this.keys.add(code);

      const isPlaying = this.callbacks.isPlaying ? this.callbacks.isPlaying() : true;

      if (code === 'Space' && !e.repeat && isPlaying) {
        this.state.hatchTap = true;
        this.callbacks.onHatchTap?.();
      }
      if (code === 'KeyE' && !e.repeat && isPlaying && !this.trackpadMode) {
        this.callbacks.onInteract?.();
      }
      if (code === 'KeyR' && !e.repeat && isPlaying && this.trackpadMode) {
        this.callbacks.onInteract?.();
      }
      if (code === 'KeyQ' && !e.repeat && isPlaying && !this.trackpadMode) {
        this.callbacks.onAbility?.();
      }
      if (code === 'KeyR' && !e.repeat && isPlaying && !this.trackpadMode) {
        this.callbacks.onAbility?.();
      }
      if (code === 'KeyF' && !e.repeat && isPlaying && this.trackpadMode) {
        this.callbacks.onAbility?.();
      }
      if (code === 'KeyV' && isPlaying) {
        this.callbacks.onPtt?.(true);
      }
      if (code === 'KeyH' && !e.repeat && isPlaying) {
        this.callbacks.onToggleLegend?.();
      }
      if (['Digit1', 'Digit2', 'Digit3', 'Digit4'].includes(code) && !e.repeat && isPlaying) {
        this.chirpDownAt[code] = Date.now();
      }
      if (code === 'KeyA' || code === 'ArrowLeft') this.lastRockSide = -1;
      if (code === 'KeyD' || code === 'ArrowRight') this.lastRockSide = 1;
      if (code === 'F3') {
        e.preventDefault();
        this.callbacks.onToggleDebug?.();
      }
      if (isPlaying && ['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(code)) {
        e.preventDefault();
      }
    });

    window.addEventListener('keyup', (e) => {
      const code = e.code;
      this.keys.delete(code);
      if (code === 'KeyV') this.callbacks.onPtt?.(false);
      if (code === 'KeyA' || code === 'ArrowLeft' || code === 'KeyD' || code === 'ArrowRight') {
        if (!this.keys.has('KeyA') && !this.keys.has('ArrowLeft') && !this.keys.has('KeyD') && !this.keys.has('ArrowRight')) {
          this.lastRockSide = 0;
        }
      }
      if (['Digit1', 'Digit2', 'Digit3', 'Digit4'].includes(code) && this.chirpDownAt[code]) {
        const heldMs = Date.now() - this.chirpDownAt[code];
        delete this.chirpDownAt[code];
        const chirpId = Number(code.replace('Digit', ''));
        this.callbacks.onChirp?.(chirpId, heldMs >= 260);
      }
    });

    window.addEventListener('blur', () => {
      this.keys.clear();
      this.mouseDown = false;
      this._dragLook.active = false;
      this.lastRockSide = 0;
      this.resetTouch?.();
    });

    // Prevent browser context menu on canvas so RMB triggers predator ability cleanly!
    this.canvas.addEventListener('contextmenu', (e) => {
      if (this.callbacks.isPlaying?.()) e.preventDefault();
    });

    // Safe Pointer Lock + click-drag fallback + desktop Seagull hold-LMB dive!
    this.canvas.addEventListener('mousedown', (e) => {
      if (this.isTouchDevice) return;
      if (!this.callbacks.shouldLockPointer?.()) return;

      if (e.button === 2) {
        this.callbacks.onAbility?.();
        return;
      }
      if (e.button !== 0) return;

      const alreadyLocked = document.pointerLockElement === this.canvas;
      this.mouseDown = true;

      if (!alreadyLocked) {
        // Attempt pointer lock safely (catches WrongDocumentError in embedded/iframe browsers!)
        if (this.canvas.requestPointerLock) {
          try {
            const p = this.canvas.requestPointerLock();
            if (p && typeof p.catch === 'function') p.catch(() => {});
          } catch {
            // Fallback to drag-look seamlessly
          }
        }
        // Always arm drag-look fallback so camera orbit works even if pointer lock is blocked!
        this._dragLook.active = true;
        this._dragLook.lastX = e.clientX;
        this._dragLook.lastY = e.clientY;
        this._dragLook.moved = false;

        // Only fire hatch tap on initial click (do NOT burn predator grab cooldown just clicking into canvas!)
        if (this.callbacks.isEggMode?.()) {
          this.callbacks.onHatchTap?.();
        }
        return;
      }

      // Already pointer-locked: fire predator grab or egg hatch tap!
      this.callbacks.onAttack?.();
    });

    window.addEventListener('mouseup', (e) => {
      if (e.button === 0) {
        const wasLocked = document.pointerLockElement === this.canvas;
        if (wasLocked) {
          this.callbacks.onAttackRelease?.();
        } else if (this._dragLook.active && !this._dragLook.moved) {
          // Short unlocked click without drag fires attack in fallback mode
          if (this.callbacks.shouldLockPointer?.() && !this.callbacks.isEggMode?.()) {
            this.callbacks.onAttack?.();
            this.callbacks.onAttackRelease?.();
          }
        }
        this.mouseDown = false;
        this._dragLook.active = false;
      }
    });

    window.addEventListener('mousemove', (e) => {
      const ySign = this.invertY ? -1 : 1;
      const [minP, maxP] = this.callbacks.getPitchLimits ? this.callbacks.getPitchLimits() : [-0.85, 0.85];
      if (document.pointerLockElement === this.canvas) {
        // Clamp Pointer Lock spikes (Chrome ±800px glitch protection)
        const mx = Math.max(-120, Math.min(120, e.movementX || 0));
        const my = Math.max(-120, Math.min(120, e.movementY || 0));
        this.yaw -= mx * this.mouseSens;
        this.pitch = Math.max(minP, Math.min(maxP, this.pitch + my * this.mouseSens * 0.85 * ySign));
      } else if (this._dragLook.active && this.callbacks.shouldLockPointer?.()) {
        const dx = e.clientX - this._dragLook.lastX;
        const dy = e.clientY - this._dragLook.lastY;
        if (Math.hypot(dx, dy) > 3) this._dragLook.moved = true;
        this._dragLook.lastX = e.clientX;
        this._dragLook.lastY = e.clientY;
        this.yaw -= dx * 0.0046;
        this.pitch = Math.max(minP, Math.min(maxP, this.pitch + dy * 0.0038 * ySign));
      }
    });

    // Touch look on right half of canvas + screen-wide tap-to-hatch during Egg phase!
    window.addEventListener('pointerdown', (e) => {
      if (e.pointerType !== 'touch' && !this.isTouchDevice) return;
      if (!this.callbacks.isPlaying?.() || !this.callbacks.isEggMode?.()) return;
      if (e.target.closest?.('button, input, select, .modal, .hud-top-right')) return;
      if (e.pointerType === 'touch') e.preventDefault();
      this.callbacks.onHatchTap?.();
    }, { passive: false });

    this.canvas.addEventListener('pointerdown', (e) => {
      if (e.pointerType !== 'touch' || !this.callbacks.isPlaying?.()) return;
      e.preventDefault();
      if (this.callbacks.isEggMode?.()) return;
      this.callbacks.onHatchTap?.();
      if (e.clientX >= window.innerWidth / 2 && !this.touchLook.active) {
        this.touchLook.active = true;
        this.touchLook.pointerId = e.pointerId;
        this.touchLook.lastX = e.clientX;
        this.touchLook.lastY = e.clientY;
        this.touchLook.startTime = Date.now();
        this.touchLook.moved = false;
      }
    });
    window.addEventListener('pointermove', (e) => {
      if (this.touchLook.active && e.pointerId === this.touchLook.pointerId) {
        const dx = e.clientX - this.touchLook.lastX;
        const dy = e.clientY - this.touchLook.lastY;
        if (Math.hypot(dx, dy) > 4) this.touchLook.moved = true;
        this.touchLook.lastX = e.clientX;
        this.touchLook.lastY = e.clientY;
        const [minP, maxP] = this.callbacks.getPitchLimits ? this.callbacks.getPitchLimits() : [-0.85, 0.85];
        this.yaw -= dx * 0.0052;
        this.pitch = Math.max(minP, Math.min(maxP, this.pitch + dy * 0.0042));
      }
    });
    const endTouchLook = (e) => {
      if (this.touchLook.active && e.pointerId === this.touchLook.pointerId) {
        this.touchLook.active = false;
        this.touchLook.pointerId = null;
      }
    };
    window.addEventListener('pointerup', endTouchLook);
    window.addEventListener('pointercancel', endTouchLook);

    // Gamepad connect / disconnect
    window.addEventListener('gamepadconnected', () => {
      this.pollGamepadPresence();
    });
    window.addEventListener('gamepaddisconnected', (e) => {
      const idx = e?.gamepad?.index;
      if (idx !== undefined) {
        this._gpBaselines.delete(idx);
        this._prevGpButtons.delete(idx);
        if (this._activeGamepadIndex === idx) {
          this._activeGamepadIndex = null;
          this._activeGamepadId = '';
        }
      }
      this.state.moveX = 0;
      this.state.moveZ = 0;
      this.pollGamepadPresence();
    });

    // Orientation-aware relative gyroscope listener (works in both Portrait & Landscape!)
    window.addEventListener('deviceorientation', (ev) => {
      if (!this.gyroEnabled) return;
      const orient = window.screen?.orientation?.angle ?? window.orientation ?? 0;
      let raw = null;
      if (orient === 90) raw = ev.beta;
      else if (orient === -90 || orient === 270) raw = ev.beta != null ? -ev.beta : null;
      else raw = ev.gamma;
      if (raw === null || raw === undefined) return;
      if (this.gyroBaseAngle === null) this.gyroBaseAngle = raw;
      let rel = raw - this.gyroBaseAngle;
      if (rel > 180) rel -= 360;
      if (rel < -180) rel += 360;
      this.gyroSteer = Math.abs(rel) < 3 ? 0 : Math.max(-1, Math.min(1, rel / 28));
    });
  }

  async enableGyro() {
    if (typeof DeviceOrientationEvent !== 'undefined' && typeof DeviceOrientationEvent.requestPermission === 'function') {
      try {
        const res = await DeviceOrientationEvent.requestPermission();
        if (res !== 'granted') return false;
      } catch {
        return false;
      }
    }
    this.gyroEnabled = true;
    this.gyroBaseAngle = null;
    return true;
  }

  disableGyro() {
    this.gyroEnabled = false;
    this.gyroBaseAngle = null;
    this.gyroSteer = 0;
  }

  recenterGyro() {
    this.gyroBaseAngle = null;
    this.gyroSteer = 0;
  }

  attachJoystickElement(baseEl, knobEl) {
    if (!baseEl) return;
    this.canvas.addEventListener('pointerdown', (e) => {
      if (e.pointerType !== 'touch' || e.clientX >= window.innerWidth / 2 ||
          this.touchMove.active || !this.callbacks.shouldLockPointer?.() || this.callbacks.isEggMode?.()) return;
      this.canvas.setPointerCapture(e.pointerId);
      Object.assign(this.touchMove, {
        active: true, pointerId: e.pointerId, originX: e.clientX, originY: e.clientY,
      });
      baseEl.classList.add('engaged');
      baseEl.style.left = e.clientX + 'px';
      baseEl.style.top = e.clientY + 'px';
    });
    this.canvas.addEventListener('pointermove', (e) => {
      if (!this.touchMove.active || e.pointerId !== this.touchMove.pointerId) return;
      const dx = e.clientX - this.touchMove.originX;
      const dy = e.clientY - this.touchMove.originY;
      const maxR = 46;
      const dist = Math.hypot(dx, dy);
      // Follow long drags so changing direction takes at most one radius.
      if (dist > maxR) {
        this.touchMove.originX = e.clientX - dx * maxR / dist;
        this.touchMove.originY = e.clientY - dy * maxR / dist;
        baseEl.style.left = this.touchMove.originX + 'px';
        baseEl.style.top = this.touchMove.originY + 'px';
      }
      const rawX = dist > 0 ? (dx / dist) * Math.min(1, dist / maxR) : 0;
      const rawY = dist > 0 ? (dy / dist) * Math.min(1, dist / maxR) : 0;
      const [nx, ny] = applyRadialDeadzone(rawX, rawY, 0.12);
      this.touchMove.x = nx;
      this.touchMove.y = ny;
      // Only auto-sprint at the very outer rim (>92%) so stealth isn't accidentally broken
      this.touchMove.sprint = dist > maxR * 0.92;
      baseEl.classList.toggle('sprinting', this.touchMove.sprint);
      if (knobEl) {
        knobEl.style.transform = `translate(${nx * maxR * 0.65}px, ${ny * maxR * 0.65}px)`;
      }
    });
    const endStick = (e) => {
      if (e?.pointerId != null && e.pointerId !== this.touchMove.pointerId) return;
      baseEl.classList.remove('engaged', 'sprinting');
      baseEl.style.left = '';
      baseEl.style.top = '';
      this.touchMove.active = false;
      this.touchMove.pointerId = null;
      this.touchMove.x = 0;
      this.touchMove.y = 0;
      this.touchMove.sprint = false;
      if (knobEl) knobEl.style.transform = 'translate(0px, 0px)';
    };
    for (const event of ['pointerup', 'pointercancel', 'lostpointercapture']) {
      this.canvas.addEventListener(event, endStick);
    }
    this.resetTouch = () => {
      endStick();
      this.touchLook.active = false;
      this.touchLook.pointerId = null;
      for (const key of Object.keys(this.touchButtons)) this.touchButtons[key] = false;
      document.querySelectorAll('.tbtn.active:not(#tbtn-gyro)').forEach(btn => btn.classList.remove('active'));
    };
    window.addEventListener('orientationchange', this.resetTouch);
  }

  pollGamepadPresence() {
    if (typeof navigator === 'undefined' || !navigator.getGamepads) return null;
    const gps = navigator.getGamepads() || [];
    for (let i = 0; i < gps.length; i++) {
      const gp = gps[i];
      if (!gp || !gp.connected) continue;
      if (!this._gpBaselines.has(gp.index)) {
        this._gpBaselines.set(gp.index, readGamepadAxes(gp));
      }
    }
    const chosen = selectActiveGamepad(gps, this._activeGamepadIndex, this._gpBaselines);
    const nextType = chosen ? detectGamepadType(chosen.id) : 'none';
    const nextIdx = chosen ? chosen.index : null;
    const nextId = chosen ? chosen.id || '' : '';
    const changed = nextType !== this.gamepadType || nextIdx !== this._activeGamepadIndex;
    this._activeGamepadIndex = nextIdx;
    this._activeGamepadId = nextId;
    if (nextType !== this.gamepadType) {
      this.gamepadType = nextType;
      this.callbacks.onGamepadChange?.(nextType, nextId);
    } else if (changed && chosen) {
      this.callbacks.onGamepadChange?.(nextType, nextId);
    }
    return chosen;
  }

  rumble(durationMs = 80, weak = 0.25, strong = 0.4) {
    if (this.rumbleScale <= 0.01 || typeof navigator === 'undefined') return;
    const gps = navigator.getGamepads?.() || [];
    const target =
      (this._activeGamepadIndex !== null ? gps[this._activeGamepadIndex] : null) ||
      Array.from(gps).find((gp) => gp?.vibrationActuator);
    if (target?.vibrationActuator) {
      target.vibrationActuator
        .playEffect('dual-rumble', {
          duration: durationMs,
          weakMagnitude: weak * this.rumbleScale,
          strongMagnitude: strong * this.rumbleScale,
        })
        .catch(() => {});
    }
  }

  sample(dt) {
    let mx = 0;
    let mz = 0;
    let sprint =
      this.keys.has('ShiftLeft') ||
      this.keys.has('ShiftRight') ||
      this.touchButtons.sprint ||
      this.touchMove.sprint;
    let blend = this.keys.has('KeyF') || this.touchButtons.blend;
    let tuck = this.keys.has('KeyC') || this.keys.has('ControlLeft') || this.touchButtons.tuck;
    let dive = this.keys.has('Space') || this.touchButtons.dive;
    let attack = this.mouseDown || this.touchButtons.attack;

    if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) mz += 1;
    if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) mz -= 1;

    if (this.trackpadMode) {
      // 100% Keyboard/Trackpad-only: A/D smoothly turns while moving, Q/E or Arrows orbit camera!
      const steer = (this.keys.has('KeyD') ? 1 : 0) - (this.keys.has('KeyA') ? 1 : 0);
      if (this.keys.has('ArrowLeft') || this.keys.has('KeyQ')) this.yaw += dt * 2.2;
      if (this.keys.has('ArrowRight') || this.keys.has('KeyE')) this.yaw -= dt * 2.2;
      if (Math.abs(steer) > 0.1) {
        if (Math.abs(mz) > 0.1) this.yaw -= steer * dt * 2.0;
        else mx += steer;
      }
    } else {
      if (this.keys.has('KeyA')) mx -= 1;
      if (this.keys.has('KeyD')) mx += 1;
      if (this.keys.has('ArrowLeft')) this.yaw += dt * 2.2;
      if (this.keys.has('ArrowRight')) this.yaw -= dt * 2.2;
    }

    if (this.touchMove.active) {
      mx += this.touchMove.x;
      mz -= this.touchMove.y;
    }

    if (this.gyroEnabled && Math.abs(this.gyroSteer) > 0.01) {
      this.yaw -= this.gyroSteer * dt * 2.2;
    }

    // Smart multi-gamepad selection (DS4Windows / PlayStation / Xbox / Switch safe!)
    let gpRockSide = 0;
    const gp = this.pollGamepadPresence();
    if (gp && gp.connected) {
      const rawAxes = readGamepadAxes(gp);
      const [lx, ly] = applyRadialDeadzone(rawAxes.lx, rawAxes.ly, 0.13);
      const [rx, ry] = applyRadialDeadzone(rawAxes.rx, rawAxes.ry, 0.13);
      mx += lx;
      mz -= ly;

      // Responsive smooth aim curve (1.45 power feels crisp near center & snappy at full tilt)
      const rxCurve = Math.sign(rx) * Math.pow(Math.abs(rx), 1.45);
      const ryCurve = Math.sign(ry) * Math.pow(Math.abs(ry), 1.45);
      const [minP, maxP] = this.callbacks.getPitchLimits ? this.callbacks.getPitchLimits() : [-0.85, 0.85];
      this.yaw -= rxCurve * dt * 3.4;
      this.pitch = Math.max(minP, Math.min(maxP, this.pitch + ryCurve * dt * 2.2));

      if (Math.abs(lx) > 0.35) gpRockSide = lx < 0 ? -1 : 1;

      const isEgg = Boolean(this.callbacks.isEggMode?.());
      const isPred = Boolean(this.callbacks.isPredator?.());
      if (isEgg) {
        const dominant = Math.abs(lx) >= Math.abs(ly) ? lx : ly;
        const dir = dominant > 0.55 ? 1 : dominant < -0.55 ? -1 : 0;
        const nowMs = Date.now();
        if (dir !== 0 && dir !== this._stickWiggleDir && nowMs - this._lastWiggleTapAt >= 180) {
          this._stickWiggleDir = dir;
          this._lastWiggleTapAt = nowMs;
          this.state.hatchTap = true;
          this.callbacks.onHatchTap?.();
        } else if (dir === 0 && Math.abs(dominant) < 0.25) {
          this._stickWiggleDir = 0;
        }
      }

      const btns = gp.buttons || [];
      const b0 = Boolean(btns[0]?.pressed); // Cross / A
      const b1 = Boolean(btns[1]?.pressed); // Circle / B
      const b2 = Boolean(btns[2]?.pressed); // Square / X
      const b3 = Boolean(btns[3]?.pressed); // Triangle / Y
      const l1 = Boolean(btns[4]?.pressed); // L1 / LB
      const r1 = Boolean(btns[5]?.pressed); // R1 / RB
      const l2 = (btns[6]?.value || 0) > 0.25 || Boolean(btns[6]?.pressed); // L2 / LT
      const r2 = (btns[7]?.value || 0) > 0.25 || Boolean(btns[7]?.pressed); // R2 / RT
      const l3 = Boolean(btns[10]?.pressed);
      const dUp = Boolean(btns[12]?.pressed);
      const dDown = Boolean(btns[13]?.pressed);
      const dLeft = Boolean(btns[14]?.pressed);
      const dRight = Boolean(btns[15]?.pressed);

      const prev = this._prevGpButtons.get(gp.index) || {};

      if (isPred) {
        if (r1 || r2) attack = true;
        if (l2 || l3) sprint = true;
        if (b0) dive = true;

        const atkNow = r1 || r2;
        const atkPrev = Boolean(prev.r1 || prev.r2);
        if (atkNow && !atkPrev) this.callbacks.onAttack?.();
        if (!atkNow && atkPrev) this.callbacks.onAttackRelease?.();
        if ((b3 && !prev.b3) || (l1 && !prev.l1)) this.callbacks.onAbility?.();
        if (b2 && !prev.b2) this.callbacks.onInteract?.();
      } else {
        if (r2 || l3) sprint = true;
        if (l1 || b3) blend = true;
        if (b1 || l2) tuck = true;
        if (b0) dive = true;

        const tapNow = b0 || r1 || (isEgg && r2);
        const tapPrev = Boolean(prev.b0 || prev.r1 || (isEgg && prev.r2));
        if (tapNow && !tapPrev) {
          this.state.hatchTap = true;
          this.callbacks.onHatchTap?.();
        }
        if (b2 && !prev.b2) this.callbacks.onInteract?.();
        if (dUp && !prev.dUp) this.callbacks.onChirp?.(1, false);
        if (dRight && !prev.dRight) this.callbacks.onChirp?.(2, false);
        if (dDown && !prev.dDown) this.callbacks.onChirp?.(3, false);
        if (dLeft && !prev.dLeft) this.callbacks.onChirp?.(4, false);
      }

      this._prevGpButtons.set(gp.index, { b0, b1, b2, b3, l1, r1, l2, r2, dUp, dDown, dLeft, dRight });
    }

    this._inputSeq++;
    this.state.moveX = Math.max(-1, Math.min(1, mx));
    this.state.moveZ = Math.max(-1, Math.min(1, mz));
    this.state.yaw = this.yaw;
    this.state.pitch = this.pitch;
    this.state.sprint = sprint;
    this.state.blend = blend;
    this.state.tuck = tuck;
    this.state.dive = dive;
    this.state.attack = attack;
    this.state.rockSide = gpRockSide || this.lastRockSide;
    this.state.seq = this._inputSeq;

    const out = { ...this.state };
    this.state.hatchTap = false;
    return out;
  }
}
