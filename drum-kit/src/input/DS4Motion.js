/**
 * DualShock 4 / DualSense WebHID Motion & Touchpad Driver for DRUM DECK.
 * - Supports USB (0x01) and Bluetooth (0x11) DualShock 4 reports + DualSense (0x31).
 * - DeliberateSwingDetector: gravity-compensated linear + gyro energy detector
 *   with sustained-motion filtering, tunable threshold (1..10), 190ms cooldown,
 *   and 45% rebound hysteresis so casual shaking NEVER triggers false bass hits!
 * - TouchpadZoneDetector: maps left/right touchpad taps, physical click, and
 *   horizontal swipe strokes directly to remappable drum controls.
 */

export function parseDS4Report(reportId, dataView) {
  if (!dataView || typeof dataView.getInt16 !== 'function') return null;

  // DualShock 4 USB report 0x01 (offset 0) vs Bluetooth report 0x11 (offset +2)
  const isBtDs4 = reportId === 0x11;
  const isUsbDs4 = reportId === 0x01 && dataView.byteLength >= 42;
  const isBtDs5 = reportId === 0x31 && dataView.byteLength >= 56;

  if (!isBtDs4 && !isUsbDs4 && !isBtDs5) return null;

  if (isBtDs5) {
    // DualSense Bluetooth report 0x31
    const gx = dataView.getInt16(16, true) / 16.4;
    const gy = dataView.getInt16(18, true) / 16.4;
    const gz = dataView.getInt16(20, true) / 16.4;
    const ax = dataView.getInt16(22, true) / 8192;
    const ay = dataView.getInt16(24, true) / 8192;
    const az = dataView.getInt16(26, true) / 8192;
    const tpClick = (dataView.getUint8(10) & 0x02) !== 0;
    const t0 = dataView.getUint8(33);
    const touchActive = (t0 & 0x80) === 0;
    const rawX = dataView.getUint8(34) | ((dataView.getUint8(35) & 0x0f) << 8);
    const rawY = ((dataView.getUint8(35) & 0xf0) >> 4) | (dataView.getUint8(36) << 4);
    return {
      gx, gy, gz, ax, ay, az,
      tpClick,
      touchActive,
      touchX: Math.max(0, Math.min(1, rawX / 1920)),
      touchY: Math.max(0, Math.min(1, rawY / 1080)),
    };
  }

  const off = isBtDs4 ? 2 : 0;
  if (dataView.byteLength < off + 39) return null;

  const tpClick = (dataView.getUint8(off + 6) & 0x02) !== 0;
  const gx = dataView.getInt16(off + 12, true) / 16.4;
  const gy = dataView.getInt16(off + 14, true) / 16.4;
  const gz = dataView.getInt16(off + 16, true) / 16.4;
  const ax = dataView.getInt16(off + 18, true) / 8192;
  const ay = dataView.getInt16(off + 20, true) / 8192;
  const az = dataView.getInt16(off + 22, true) / 8192;

  const t0 = dataView.getUint8(off + 34);
  const touchActive = (t0 & 0x80) === 0;
  const rawX = dataView.getUint8(off + 35) | ((dataView.getUint8(off + 36) & 0x0f) << 8);
  const rawY = ((dataView.getUint8(off + 36) & 0xf0) >> 4) | (dataView.getUint8(off + 37) << 4);

  return {
    gx, gy, gz, ax, ay, az,
    tpClick,
    touchActive,
    touchX: Math.max(0, Math.min(1, rawX / 1920)),
    touchY: Math.max(0, Math.min(1, rawY / 942)),
  };
}

const METER_MAX = 4.6;

export class DeliberateSwingDetector {
  constructor({ threshold = 45 } = {}) {
    this.setThreshold(threshold);
    this._gravX = 0;
    this._gravY = -1;
    this._gravZ = 0;
    this._gravInit = false;
    this._armed = true;
    this._consecAbove = 0;
    this._lastFireAt = -Infinity;
    this._peakAxes = { gx: 0, gz: 0, linMag: 0 };
  }

  setThreshold(level = 45) {
    this.threshold = Math.max(1, Math.min(100, Math.round(Number(level) || 45)));
    // Perceptual 1–100 curve: 1 = hair-trigger flick (0.22), 45 = deliberate swing (1.68), 100 = hard slam (4.60)
    const t = (this.threshold - 1) / 99;
    this.threshScore = 0.22 + Math.pow(t, 1.35) * 4.38;
    this.minFrames = this.threshold <= 15 ? 1 : 2;
    this.cooldownMs =
      this.threshold <= 20
        ? 115
        : Math.round(115 + Math.min(1, (this.threshold - 20) / 35) * 75);
  }

  get threshold01() {
    return Math.max(0.04, Math.min(1, this.threshScore / METER_MAX));
  }

  update(sample, nowMs = Date.now()) {
    const { gx = 0, gy = 0, gz = 0, ax = 0, ay = -1, az = 0 } = sample || {};
    if (!this._gravInit) {
      this._gravX = ax;
      this._gravY = ay;
      this._gravZ = az;
      this._gravInit = true;
    } else {
      // Slow gravity EMA so holding controller tilted in your lap stays zero-centered
      const alpha = 0.06;
      this._gravX += (ax - this._gravX) * alpha;
      this._gravY += (ay - this._gravY) * alpha;
      this._gravZ += (az - this._gravZ) * alpha;
    }

    const linX = ax - this._gravX;
    const linY = ay - this._gravY;
    const linZ = az - this._gravZ;
    const linMag = Math.hypot(linX, linY, linZ);
    const gyroMag = Math.hypot(gx, gy, gz) / 220; // ~220 deg/s = 1.0 score unit

    const score = linMag * 0.72 + gyroMag * 0.58;
    const energy01 = Math.max(0, Math.min(1, score / METER_MAX));
    const threshold01 = this.threshold01;
    const fired = [];

    const cooldownOk = nowMs - this._lastFireAt >= this.cooldownMs;
    if (!this._armed) {
      // Require energy to drop cleanly below 45% of threshold so follow-through rebound never double-hits
      if (score < this.threshScore * 0.45 && cooldownOk) {
        this._armed = true;
        this._consecAbove = 0;
      }
      return { energy01, threshold01, fired };
    }

    if (score >= this.threshScore && cooldownOk) {
      this._consecAbove++;
      this._peakAxes.gx = gx;
      this._peakAxes.gz = gz;
      this._peakAxes.linMag = Math.max(this._peakAxes.linMag, linMag);

      // Require sustained motion (>=2 frames above 15, or 1 frame when set ultra-sensitive 1..15!)
      if (this._consecAbove >= this.minFrames) {
        const excess = (score - this.threshScore) / Math.max(0.8, this.threshScore * 0.85);
        const velocity = Math.max(0.55, Math.min(1.0, 0.58 + excess * 0.42));

        // Lateral hard whip -> swing_left / swing_right; forward/back or vertical arc -> swing_bass
        const latRatio = Math.abs(gz) / (Math.abs(gx) + Math.abs(gy) + Math.abs(gz) + 1);
        let controlId = 'swing_bass';
        if (latRatio > 0.68 && Math.abs(gz) > 260) {
          controlId = gz > 0 ? 'swing_left' : 'swing_right';
        }
        fired.push({ controlId, velocity });
        this._armed = false;
        this._consecAbove = 0;
        this._lastFireAt = nowMs;
        this._peakAxes.linMag = 0;
      }
    } else {
      this._consecAbove = 0;
      this._peakAxes.linMag = 0;
    }

    return { energy01, threshold01, fired };
  }
}

export class TouchpadZoneDetector {
  constructor() {
    this._wasActive = false;
    this._wasClick = false;
    this._lastZone = -1;
    this._startX = 0;
    this._swipeCooldownAt = -Infinity;
  }

  update(sample, nowMs = Date.now()) {
    const fired = [];
    const active = Boolean(sample?.touchActive);
    const click = Boolean(sample?.tpClick);
    const x = sample?.touchX ?? 0.5;

    if (click && !this._wasClick) {
      fired.push({ controlId: 'tp_click', velocity: 0.95 });
    }
    this._wasClick = click;

    if (active && !this._wasActive) {
      this._startX = x;
      this._lastZone = Math.min(3, Math.floor(x * 4));
      fired.push({ controlId: x < 0.5 ? 'tp_left' : 'tp_right', velocity: 0.88 });
    } else if (active && this._wasActive) {
      const zone = Math.min(3, Math.floor(x * 4));
      const travel = Math.abs(x - this._startX);
      if (zone !== this._lastZone && travel > 0.24 && nowMs - this._swipeCooldownAt >= 120) {
        this._lastZone = zone;
        this._swipeCooldownAt = nowMs;
        fired.push({ controlId: 'tp_swipe', velocity: 0.78 });
      }
    }
    this._wasActive = active;
    return fired;
  }
}

export class DS4MotionController {
  constructor({ threshold = 45, onControl, onStatus } = {}) {
    this.onControl = onControl;
    this.onStatus = onStatus;
    this.device = null;
    this.connected = false;
    this.deviceName = '';
    this.swing = new DeliberateSwingDetector({ threshold });
    this.touchpad = new TouchpadZoneDetector();
    this._lastStatusAt = 0;
    this._onReport = (ev) => this._handleReport(ev);
  }

  get supported() {
    return typeof navigator !== 'undefined' && Boolean(navigator.hid);
  }

  setThreshold(level) {
    this.swing.setThreshold(level);
    this._emitStatus(0, this.swing.threshold01);
  }

  async tryAutoReconnect() {
    if (!this.supported) return false;
    try {
      const devices = await navigator.hid.getDevices();
      const sony = devices.find((d) => d.vendorId === 0x054c);
      if (!sony) return false;
      await this._attachDevice(sony);
      return true;
    } catch {
      return false;
    }
  }

  async connect() {
    if (!this.supported) return { ok: false, error: 'WebHID not supported (use Chrome or Edge on desktop).' };
    try {
      const list = await navigator.hid.requestDevice({ filters: [{ vendorId: 0x054c }] });
      const dev = list?.[0];
      if (!dev) return { ok: false, error: 'No PlayStation controller selected.' };
      await this._attachDevice(dev);
      return { ok: true, name: this.deviceName };
    } catch (err) {
      return { ok: false, error: err?.message || 'Cancelled' };
    }
  }

  async _attachDevice(dev) {
    if (this.device) await this.disconnect();
    this.device = dev;
    if (!dev.opened) await dev.open();
    // Feature report 0x02 switches Bluetooth DualShock 4 into full 77-byte gyro + touchpad report 0x11!
    try {
      await dev.receiveFeatureReport(0x02);
    } catch {}
    dev.addEventListener('inputreport', this._onReport);
    this.connected = true;
    this.deviceName = dev.productName || 'DualShock / DualSense';
    this._emitStatus(0, this.swing.threshold01);
  }

  async disconnect() {
    if (this.device) {
      try {
        this.device.removeEventListener('inputreport', this._onReport);
      } catch {}
      this.device = null;
    }
    this.connected = false;
    this.deviceName = '';
    this._emitStatus(0, this.swing.threshold01);
  }

  _handleReport(ev) {
    const parsed = parseDS4Report(ev.reportId, ev.data);
    if (!parsed) return;
    const now = Date.now();

    const { energy01, threshold01, fired: swingHits } = this.swing.update(parsed, now);
    const tpHits = this.touchpad.update(parsed, now);

    for (const h of [...swingHits, ...tpHits]) {
      this.onControl?.(h.controlId, h.velocity);
    }

    if (now - this._lastStatusAt >= 33) {
      this._lastStatusAt = now;
      this._emitStatus(energy01, threshold01, parsed.touchActive, parsed.touchX);
    }
  }

  _emitStatus(energy01 = 0, threshold01 = 0.55, touchActive = false, touchX = 0.5) {
    this.onStatus?.({
      connected: this.connected,
      deviceName: this.deviceName,
      energy01,
      threshold01,
      touchActive,
      touchX,
    });
  }
}
