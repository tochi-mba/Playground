import { foldHzIntoRange, hzToMidi, midiToNoteName } from '../audio/PitchDetector.js';

const STORAGE_KEY = 'vibe-synth:calibration:v1';

export const DEFAULT_CALIBRATION = {
  // Realistic DualShock 4 ERM defaults so playing works immediately even before mic sweep!
  weak: [
    { pwm: 0.16, hz: 52 },
    { pwm: 0.25, hz: 68 },
    { pwm: 0.36, hz: 88 },
    { pwm: 0.48, hz: 108 },
    { pwm: 0.62, hz: 128 },
    { pwm: 0.78, hz: 152 },
    { pwm: 0.90, hz: 166 },
    { pwm: 1.00, hz: 180 },
  ],
  strong: [
    { pwm: 0.20, hz: 32 },
    { pwm: 0.34, hz: 48 },
    { pwm: 0.50, hz: 64 },
    { pwm: 0.66, hz: 78 },
    { pwm: 0.82, hz: 92 },
    { pwm: 1.00, hz: 106 },
  ],
};

/**
 * Pool-Adjacent-Violators (Isotonic Regression) cleaner:
 * rejects noisy/low-confidence readings and guarantees a strictly non-decreasing
 * physically valid PWM -> Hz curve for accurate note tuning!
 */
export function fitMonotonicCurve(rawPoints = []) {
  const clean = rawPoints
    .filter((p) => p && Number.isFinite(p.pwm) && Number.isFinite(p.hz) && p.hz >= 22 && p.hz <= 420 && p.pwm >= 0.05 && p.pwm <= 1.0)
    .sort((a, b) => a.pwm - b.pwm);

  if (clean.length < 2) return clean;

  // PAV isotonic blocks
  const blocks = clean.map((p) => ({ sumHz: p.hz, count: 1, pwms: [p.pwm] }));
  let i = 0;
  while (i < blocks.length - 1) {
    const curAvg = blocks[i].sumHz / blocks[i].count;
    const nxtAvg = blocks[i + 1].sumHz / blocks[i + 1].count;
    if (curAvg > nxtAvg) {
      blocks[i].sumHz += blocks[i + 1].sumHz;
      blocks[i].count += blocks[i + 1].count;
      blocks[i].pwms.push(...blocks[i + 1].pwms);
      blocks.splice(i + 1, 1);
      if (i > 0) i--;
    } else {
      i++;
    }
  }

  const out = [];
  for (const b of blocks) {
    const avgHz = b.sumHz / b.count;
    const avgPwm = b.pwms.reduce((a, c) => a + c, 0) / b.pwms.length;
    out.push({ pwm: Math.round(avgPwm * 1000) / 1000, hz: Math.round(avgHz * 10) / 10 });
  }
  return out;
}

export class MotorCalibration {
  constructor() {
    this.data = this._load();
  }

  _load() {
    try {
      if (typeof localStorage !== 'undefined') {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed?.weak) && parsed.weak.length >= 2) {
            return {
              weak: fitMonotonicCurve(parsed.weak),
              strong: Array.isArray(parsed.strong) && parsed.strong.length >= 2
                ? fitMonotonicCurve(parsed.strong)
                : DEFAULT_CALIBRATION.strong.map((p) => ({ ...p })),
              calibratedAt: parsed.calibratedAt || null,
            };
          }
        }
      }
    } catch {}
    return {
      weak: DEFAULT_CALIBRATION.weak.map((p) => ({ ...p })),
      strong: DEFAULT_CALIBRATION.strong.map((p) => ({ ...p })),
      calibratedAt: null,
    };
  }

  save() {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(this.data));
      }
    } catch {}
  }

  reset() {
    this.data = {
      weak: DEFAULT_CALIBRATION.weak.map((p) => ({ ...p })),
      strong: DEFAULT_CALIBRATION.strong.map((p) => ({ ...p })),
      calibratedAt: null,
    };
    this.save();
  }

  setCurve(motor, rawPoints) {
    const fitted = fitMonotonicCurve(rawPoints);
    if (fitted.length >= 2) {
      this.data[motor] = fitted;
      this.data.calibratedAt = new Date().toISOString();
      this.save();
      return true;
    }
    return false;
  }

  getRange(motor = 'weak') {
    const curve = this.data[motor] || DEFAULT_CALIBRATION.weak;
    const minHz = curve[0]?.hz || 50;
    const maxHz = curve[curve.length - 1]?.hz || 180;
    const semitones = Math.max(0, Math.round(hzToMidi(maxHz) - hzToMidi(minHz)));
    return {
      minHz,
      maxHz,
      minNote: midiToNoteName(hzToMidi(minHz)),
      maxNote: midiToNoteName(hzToMidi(maxHz)),
      semitones,
    };
  }

  hzToPwm(motor = 'weak', targetHz = 110) {
    if (!targetHz || targetHz <= 0) return { pwm: 0, foldedHz: 0, octavesShifted: 0 };
    const curve = this.data[motor] || DEFAULT_CALIBRATION.weak;
    const minHz = curve[0].hz;
    const maxHz = curve[curve.length - 1].hz;
    const { foldedHz, octavesShifted } = foldHzIntoRange(targetHz, minHz, maxHz);

    if (foldedHz <= minHz) return { pwm: curve[0].pwm, foldedHz, octavesShifted };
    if (foldedHz >= maxHz) return { pwm: curve[curve.length - 1].pwm, foldedHz, octavesShifted };

    for (let i = 0; i < curve.length - 1; i++) {
      const a = curve[i];
      const b = curve[i + 1];
      if (foldedHz >= a.hz && foldedHz <= b.hz) {
        const span = Math.max(0.01, b.hz - a.hz);
        const t = (foldedHz - a.hz) / span;
        return {
          pwm: Math.max(0, Math.min(1, a.pwm + t * (b.pwm - a.pwm))),
          foldedHz,
          octavesShifted,
        };
      }
    }
    return { pwm: 0.5, foldedHz, octavesShifted };
  }
}

export function selectVibrationGamepad(gamepads) {
  const connected = [];
  if (gamepads) {
    for (let i = 0; i < gamepads.length; i++) {
      const gp = gamepads[i];
      if (gp && gp.connected) connected.push(gp);
    }
  }
  if (connected.length === 0) return null;
  const withRumble = connected.filter((gp) => Boolean(gp.vibrationActuator));
  const pool = withRumble.length > 0 ? withRumble : connected;
  const xinput = pool.find((gp) => /xinput|xbox|045e/i.test(gp.id || ''));
  return xinput || pool.find((gp) => gp.mapping === 'standard') || pool[0];
}

/**
 * Continuous 60 Hz motor PWM driver with ERM Kickstart Boost & Active Coast-Brake
 * so note transitions feel crisp and musical instead of sluggish!
 */
export class RumbleMotor {
  constructor(onStatus) {
    this.onStatus = onStatus;
    this.calibration = new MotorCalibration();
    this.kickstart = true;
    this.targetWeak = 0;
    this.targetStrong = 0;
    this.currentWeak = 0;
    this.currentStrong = 0;
    this._boostWeakUntil = 0;
    this._boostStrongUntil = 0;
    this._brakeWeakUntil = 0;
    this._brakeStrongUntil = 0;
    this._loopTimer = null;
    this._padName = '';
    this._connected = false;
  }

  start() {
    if (this._loopTimer || typeof navigator === 'undefined') return;
    this._loopTimer = setInterval(() => this._tick(), 16);
  }

  stop() {
    if (this._loopTimer) {
      clearInterval(this._loopTimer);
      this._loopTimer = null;
    }
    this.silence();
  }

  setTarget(weak, strong = 0) {
    const now = performance.now();
    const w = Math.max(0, Math.min(1, weak || 0));
    const s = Math.max(0, Math.min(1, strong || 0));

    if (this.kickstart) {
      if (w - this.targetWeak > 0.14) this._boostWeakUntil = now + 24;
      else if (this.targetWeak - w > 0.16 && w > 0.05) this._brakeWeakUntil = now + 18;

      if (s - this.targetStrong > 0.14) this._boostStrongUntil = now + 28;
      else if (this.targetStrong - s > 0.16 && s > 0.05) this._brakeStrongUntil = now + 20;
    }

    this.targetWeak = w;
    this.targetStrong = s;
  }

  playHz(melodyHz, bassHz = 0, melodyAmp = 1.0, bassAmp = 1.0) {
    const wPwm = melodyHz > 0 ? this.calibration.hzToPwm('weak', melodyHz).pwm * Math.max(0.25, Math.min(1, melodyAmp)) : 0;
    const sPwm = bassHz > 0 ? this.calibration.hzToPwm('strong', bassHz).pwm * Math.max(0.25, Math.min(1, bassAmp)) : 0;
    this.setTarget(wPwm, sPwm);
    return { weak: wPwm, strong: sPwm };
  }

  silence() {
    this.targetWeak = 0;
    this.targetStrong = 0;
    this.currentWeak = 0;
    this.currentStrong = 0;
    this._boostWeakUntil = 0;
    this._boostStrongUntil = 0;
    const gp = selectVibrationGamepad(navigator?.getGamepads?.());
    if (gp?.vibrationActuator) {
      gp.vibrationActuator.reset?.().catch?.(() => {});
      gp.vibrationActuator
        .playEffect('dual-rumble', { duration: 10, weakMagnitude: 0, strongMagnitude: 0 })
        .catch(() => {});
    }
  }

  _tick() {
    const gp = selectVibrationGamepad(navigator?.getGamepads?.());
    const connected = Boolean(gp && gp.vibrationActuator);
    const padName = gp?.id ? gp.id.slice(0, 36) : '';
    if (connected !== this._connected || padName !== this._padName) {
      this._connected = connected;
      this._padName = padName;
      this.onStatus?.({ connected, padName, weak: this.currentWeak, strong: this.currentStrong });
    }

    const now = performance.now();
    let w = this.targetWeak;
    let s = this.targetStrong;

    if (w > 0 && now < this._brakeWeakUntil) w = 0;
    else if (w > 0 && now < this._boostWeakUntil) w = Math.min(1, w + 0.42);

    if (s > 0 && now < this._brakeStrongUntil) s = 0;
    else if (s > 0 && now < this._boostStrongUntil) s = Math.min(1, s + 0.45);

    this.currentWeak = w;
    this.currentStrong = s;

    if (connected && (w > 0.01 || s > 0.01)) {
      gp.vibrationActuator
        .playEffect('dual-rumble', {
          duration: 60,
          weakMagnitude: w,
          strongMagnitude: s,
        })
        .catch(() => {});
    }
  }
}
