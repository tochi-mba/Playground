/**
 * Unified cross-platform input manager:
 * - Desktop KB + Mouse (Pointer Lock w/ clean Esc unlock)
 * - 100% Trackpad-Only Mode (A/D steering + Q/E or Arrow orbit, zero RMB needed!)
 * - Mobile Dynamic Touch Joystick (pointerId tracked, auto-sprint past 85%) + Right-drag look
 * - Optional Relative Gyroscope Steering (never absolute Euler; 1-tap Recenter!)
 * - Gamepad API (Xbox / PlayStation / Switch glyphs, 0.13 radial deadzone, disconnect zeroing, rumble!)
 */
export class InputManager {
  constructor(canvas, callbacks = {}) {
    this.canvas = canvas;
    this.callbacks = callbacks;

    this.keys = new Set();
    this.yaw = 0; // facing +Z seaward!
    this.pitch = 0.08;
    this.trackpadMode = false;
    this.rumbleScale = 0.7;
    this.gyroEnabled = false;
    this.gyroBaseGamma = null;
    this.gyroSteer = 0;
    this.gamepadType = 'none'; // none | xbox | playstation | switch
    this.isTouchDevice = 'ontouchstart' in window || navigator.maxTouchPoints > 0;

    // Touch state tracked strictly by pointerId (prevents multi-touch array index bugs!)
    this.touchMove = { x: 0, y: 0, active: false, pointerId: null, originX: 0, originY: 0, sprint: false };
    this.touchLook = { active: false, pointerId: null, lastX: 0, lastY: 0 };
    this.touchButtons = { sprint: false, blend: false, tuck: false, dive: false, attack: false };

    // Chirp tap vs hold detection
    this.chirpDownAt = {};
    this.lastRockSide = 0;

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
    };

    this._bindEvents();
  }

  _bindEvents() {
    window.addEventListener('keydown', (e) => {
      if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.tagName === 'SELECT') return;
      const code = e.code;
      this.keys.add(code);

      if (code === 'Space' && !e.repeat) {
        this.state.hatchTap = true;
        this.callbacks.onHatchTap?.();
      }
      if (code === 'KeyE' && !e.repeat) {
        this.callbacks.onInteract?.();
      }
      if (code === 'KeyQ' && !e.repeat && !this.trackpadMode) {
        this.callbacks.onAbility?.();
      }
      if (code === 'KeyR' && !e.repeat) {
        this.callbacks.onAbility?.();
      }
      if (code === 'KeyV') {
        this.callbacks.onPtt?.(true);
      }
      if (['Digit1', 'Digit2', 'Digit3', 'Digit4'].includes(code) && !e.repeat) {
        this.chirpDownAt[code] = Date.now();
      }
      if (code === 'KeyA' || code === 'ArrowLeft') this.lastRockSide = -1;
      if (code === 'KeyD' || code === 'ArrowRight') this.lastRockSide = 1;
      if (code === 'F3') {
        e.preventDefault();
        this.callbacks.onToggleDebug?.();
      }
      if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(code)) {
        e.preventDefault();
      }
    });

    window.addEventListener('keyup', (e) => {
      const code = e.code;
      this.keys.delete(code);
      if (code === 'KeyV') this.callbacks.onPtt?.(false);
      if (['Digit1', 'Digit2', 'Digit3', 'Digit4'].includes(code) && this.chirpDownAt[code]) {
        const heldMs = Date.now() - this.chirpDownAt[code];
        delete this.chirpDownAt[code];
        const chirpId = Number(code.replace('Digit', ''));
        this.callbacks.onChirp?.(chirpId, heldMs >= 260);
      }
    });

    window.addEventListener('blur', () => {
      this.keys.clear();
      this.touchButtons.attack = false;
      this.touchButtons.sprint = false;
    });

    // Mouse look via Pointer Lock (optional — Trackpad Mode works with zero lock!)
    this.canvas.addEventListener('mousedown', (e) => {
      if (this.isTouchDevice) return;
      if (e.button === 0 && this.callbacks.shouldLockPointer?.()) {
        if (document.pointerLockElement !== this.canvas && this.canvas.requestPointerLock) {
          this.canvas.requestPointerLock();
        }
        this.callbacks.onAttack?.();
      }
    });

    window.addEventListener('mousemove', (e) => {
      if (document.pointerLockElement === this.canvas) {
        this.yaw -= e.movementX * 0.0028;
        this.pitch = Math.max(-0.85, Math.min(0.85, this.pitch + e.movementY * 0.0024));
      }
    });

    // Touch look on right half of canvas
    this.canvas.addEventListener('pointerdown', (e) => {
      if (e.pointerType !== 'touch') return;
      if (e.clientX > window.innerWidth * 0.42 && !this.touchLook.active) {
        this.touchLook.active = true;
        this.touchLook.pointerId = e.pointerId;
        this.touchLook.lastX = e.clientX;
        this.touchLook.lastY = e.clientY;
      }
    });
    window.addEventListener('pointermove', (e) => {
      if (this.touchLook.active && e.pointerId === this.touchLook.pointerId) {
        const dx = e.clientX - this.touchLook.lastX;
        const dy = e.clientY - this.touchLook.lastY;
        this.touchLook.lastX = e.clientX;
        this.touchLook.lastY = e.clientY;
        this.yaw -= dx * 0.0052;
        this.pitch = Math.max(-0.85, Math.min(0.85, this.pitch + dy * 0.0042));
      }
    });
    window.addEventListener('pointerup', (e) => {
      if (this.touchLook.active && e.pointerId === this.touchLook.pointerId) {
        this.touchLook.active = false;
        this.touchLook.pointerId = null;
      }
    });

    // Gamepad connect / disconnect (zero axes immediately on disconnect!)
    window.addEventListener('gamepadconnected', (e) => {
      const id = (e.gamepad.id || '').toLowerCase();
      if (id.includes('dualsense') || id.includes('dualshock') || id.includes('playstation') || id.includes('054c')) {
        this.gamepadType = 'playstation';
      } else if (id.includes('switch') || id.includes('pro controller') || id.includes('057e')) {
        this.gamepadType = 'switch';
      } else {
        this.gamepadType = 'xbox';
      }
      this.callbacks.onGamepadChange?.(this.gamepadType);
    });
    window.addEventListener('gamepaddisconnected', () => {
      this.gamepadType = 'none';
      this.state.moveX = 0;
      this.state.moveZ = 0;
      this.callbacks.onGamepadChange?.('none');
    });

    // Relative gyroscope listener
    window.addEventListener('deviceorientation', (ev) => {
      if (!this.gyroEnabled || ev.gamma === null) return;
      if (this.gyroBaseGamma === null) this.gyroBaseGamma = ev.gamma;
      const rel = ev.gamma - this.gyroBaseGamma;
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
    this.gyroBaseGamma = null;
    return true;
  }

  recenterGyro() {
    this.gyroBaseGamma = null;
    this.gyroSteer = 0;
  }

  attachJoystickElement(baseEl, knobEl) {
    if (!baseEl) return;
    baseEl.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      baseEl.setPointerCapture(e.pointerId);
      const rect = baseEl.getBoundingClientRect();
      this.touchMove.active = true;
      this.touchMove.pointerId = e.pointerId;
      this.touchMove.originX = rect.left + rect.width / 2;
      this.touchMove.originY = rect.top + rect.height / 2;
    });
    baseEl.addEventListener('pointermove', (e) => {
      if (!this.touchMove.active || e.pointerId !== this.touchMove.pointerId) return;
      const dx = e.clientX - this.touchMove.originX;
      const dy = e.clientY - this.touchMove.originY;
      const maxR = 44;
      const dist = Math.hypot(dx, dy);
      const clamped = Math.min(maxR, dist);
      const nx = dist > 0 ? (dx / dist) * (clamped / maxR) : 0;
      const ny = dist > 0 ? (dy / dist) * (clamped / maxR) : 0;
      this.touchMove.x = nx;
      this.touchMove.y = ny;
      this.touchMove.sprint = dist > maxR * 0.85; // Auto-sprint past 85% rim!
      if (knobEl) {
        knobEl.style.transform = `translate(${nx * maxR * 0.65}px, ${ny * maxR * 0.65}px)`;
      }
    });
    const endStick = (e) => {
      if (e.pointerId !== this.touchMove.pointerId) return;
      this.touchMove.active = false;
      this.touchMove.pointerId = null;
      this.touchMove.x = 0;
      this.touchMove.y = 0;
      this.touchMove.sprint = false;
      if (knobEl) knobEl.style.transform = 'translate(0px, 0px)';
    };
    baseEl.addEventListener('pointerup', endStick);
    baseEl.addEventListener('pointercancel', endStick);
  }

  rumble(durationMs = 80, weak = 0.25, strong = 0.4) {
    if (this.rumbleScale <= 0.01) return;
    const gps = navigator.getGamepads?.() || [];
    for (const gp of gps) {
      if (gp?.vibrationActuator) {
        gp.vibrationActuator.playEffect('dual-rumble', {
          duration: durationMs,
          weakMagnitude: weak * this.rumbleScale,
          strongMagnitude: strong * this.rumbleScale,
        }).catch(() => {});
        break;
      }
    }
  }

  sample(dt) {
    let mx = 0;
    let mz = 0;
    let sprint = this.keys.has('ShiftLeft') || this.keys.has('ShiftRight') || this.touchButtons.sprint || this.touchMove.sprint;
    let blend = this.keys.has('KeyF') || this.touchButtons.blend;
    let tuck = this.keys.has('KeyC') || this.keys.has('ControlLeft') || this.touchButtons.tuck;
    let dive = this.keys.has('Space') || this.touchButtons.dive;
    let attack = this.touchButtons.attack;

    if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) mz += 1;
    if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) mz -= 1;

    if (this.trackpadMode) {
      // 100% Keyboard/Trackpad-only: A/D smoothly turns & steers; Q/E or Left/Right orbit camera!
      if (this.keys.has('KeyA')) mx -= 1;
      if (this.keys.has('KeyD')) mx += 1;
      if (this.keys.has('ArrowLeft') || this.keys.has('KeyQ')) this.yaw += dt * 2.1;
      if (this.keys.has('ArrowRight')) this.yaw -= dt * 2.1;
      if (Math.abs(mx) > 0.1 && mz >= 0) this.yaw -= mx * dt * 1.4;
    } else {
      if (this.keys.has('KeyA')) mx -= 1;
      if (this.keys.has('KeyD')) mx += 1;
      if (this.keys.has('ArrowLeft')) this.yaw += dt * 2.2;
      if (this.keys.has('ArrowRight')) this.yaw -= dt * 2.2;
    }

    // Touch joystick
    if (this.touchMove.active) {
      mx += this.touchMove.x;
      mz -= this.touchMove.y;
    }

    // Relative gyro steering
    if (this.gyroEnabled && Math.abs(this.gyroSteer) > 0.01) {
      this.yaw -= this.gyroSteer * dt * 2.2;
    }

    // Gamepad polling with scaled radial deadzone (0.13 inner)
    const gps = navigator.getGamepads?.() || [];
    for (const gp of gps) {
      if (!gp) continue;
      const dead = (x, y) => {
        const mag = Math.hypot(x, y);
        if (mag < 0.13) return [0, 0];
        const s = Math.min(1, (mag - 0.13) / 0.82) / mag;
        return [x * s, y * s];
      };
      const [lx, ly] = dead(gp.axes[0] || 0, gp.axes[1] || 0);
      const [rx, ry] = dead(gp.axes[2] || 0, gp.axes[3] || 0);
      mx += lx;
      mz -= ly;
      this.yaw -= rx * dt * 2.6;
      this.pitch = Math.max(-0.85, Math.min(0.85, this.pitch + ry * dt * 1.8));
      if (gp.buttons[7]?.value > 0.3) sprint = true;
      if (gp.buttons[4]?.pressed) blend = true;
      if (gp.buttons[1]?.pressed) tuck = true;
      if (gp.buttons[0]?.pressed) dive = true;
      if (gp.buttons[2]?.pressed) this.callbacks.onInteract?.();
      if (gp.buttons[3]?.pressed) this.callbacks.onAbility?.();
      if (gp.buttons[5]?.pressed) attack = true;
      break;
    }

    this.state.moveX = Math.max(-1, Math.min(1, mx));
    this.state.moveZ = Math.max(-1, Math.min(1, mz));
    this.state.yaw = this.yaw;
    this.state.pitch = this.pitch;
    this.state.sprint = sprint;
    this.state.blend = blend;
    this.state.tuck = tuck;
    this.state.dive = dive;
    this.state.attack = attack;
    this.state.rockSide = this.lastRockSide;

    const out = { ...this.state };
    this.state.hatchTap = false;
    return out;
  }
}
