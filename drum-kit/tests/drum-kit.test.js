import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BUILT_IN_KITS, DRUM_VOICES, createDefaultPads } from '../src/audio/KitPresets.js';
import { DrumEngine } from '../src/audio/DrumEngine.js';
import { quantizeBeatOffset } from '../src/audio/LoopRecorder.js';
import {
  DEFAULT_CONTROL_PROFILES,
  GamepadDrums,
  detectGamepadType,
  extractControlEvents,
  readGamepadAxes,
  selectActiveGamepad,
} from '../src/input/GamepadDrums.js';
import {
  DeliberateSwingDetector,
  TouchpadZoneDetector,
  parseDS4Report,
} from '../src/input/DS4Motion.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

function mkButtons(pressedIdx = [], triggers = {}) {
  return Array.from({ length: 16 }, (_, i) => ({
    pressed: pressedIdx.includes(i),
    value: triggers[i] ?? (pressedIdx.includes(i) ? 1 : 0),
  }));
}

describe('DRUM DECK — DS4Windows input, kits, hybrid mixing & loop math', () => {
  it('selects DS4Windows virtual Xbox 360 over idle raw Bluetooth DS4 and ignores resting -1 triggers', () => {
    const rawDs4 = {
      index: 0,
      id: 'Wireless Controller (VID 054C PID 09CC)',
      mapping: '',
      connected: true,
      axes: [0, 0, 0, -1, -1, 0],
      buttons: mkButtons(),
    };
    const virtXbox = {
      index: 1,
      id: 'Xbox 360 Controller (XInput STANDARD GAMEPAD)',
      mapping: 'standard',
      connected: true,
      axes: [0, 0, 0, 0],
      buttons: mkButtons([], { 7: 0.85 }),
    };

    assert.equal(detectGamepadType(rawDs4.id), 'playstation');
    assert.deepEqual(readGamepadAxes(rawDs4), { lx: 0, ly: 0, rx: 0, ry: 0 });
    assert.equal(selectActiveGamepad([rawDs4, virtXbox])?.index, 1);

    // Dual-input when HidHide is off: both active -> selects single XInput slot (zero double hits)
    const dualDs4 = { ...rawDs4, buttons: mkButtons([2]) };
    const dualXbox = { ...virtXbox, buttons: mkButtons([2]) };
    assert.equal(selectActiveGamepad([dualDs4, dualXbox])?.index, 1);
  });

  it('applies analog trigger velocity, hysteresis, and stick-flick re-arming cleanly', () => {
    const gpPressed = {
      index: 0,
      connected: true,
      mapping: 'standard',
      axes: [0, 0, 0, -0.9],
      buttons: mkButtons([], { 7: 0.9 }),
    };
    const r1 = extractControlEvents(gpPressed, {});
    assert.ok(r1.events.some((e) => e.controlId === 'btn_7' && e.velocity > 0.8));
    assert.ok(r1.events.some((e) => e.controlId === 'rs_up'));

    // Held trigger & stick MUST NOT re-fire
    const r2 = extractControlEvents(gpPressed, r1.nextState);
    assert.equal(r2.events.length, 0);

    // Partial release inside hysteresis band (0.15 > 0.10) stays disarmed
    const gpMid = { ...gpPressed, axes: [0, 0, 0, -0.4], buttons: mkButtons([], { 7: 0.15 }) };
    const r3 = extractControlEvents(gpMid, r2.nextState);
    assert.equal(r3.events.length, 0);

    // Full release re-arms both trigger & stick
    const gpRest = { ...gpPressed, axes: [0, 0, 0, 0], buttons: mkButtons([], { 7: 0.02 }) };
    const r4 = extractControlEvents(gpRest, r3.nextState);
    const r5 = extractControlEvents(gpPressed, r4.nextState);
    assert.equal(r5.events.length, 2);
  });

  it('provides ergonomic Natural Drummer defaults and supports exclusive Learn Mode rebinding', () => {
    const def = DEFAULT_CONTROL_PROFILES.natural_drummer.bindings;
    assert.deepEqual(def.kick, ['btn_7', 'btn_0']);
    assert.deepEqual(def.hihat_closed, ['btn_4']);
    assert.deepEqual(def.hihat_open, ['btn_6']);
    assert.deepEqual(def.snare, ['btn_2']);
    assert.deepEqual(def.rimshot, ['btn_5']);
    assert.deepEqual(def.crash, ['btn_3']);
    assert.deepEqual(def.ride, ['btn_1']);

    const gd = new GamepadDrums();
    gd.assignControl('clap', 'btn_2'); // move Square/X from snare -> clap
    assert.ok(gd.getBindingsForPad('clap').includes('btn_2'));
    assert.ok(!gd.getBindingsForPad('snare').includes('btn_2'), 'Rebinding must prevent dual-pad collisions');
  });

  it('supports 6 distinct kits, hybrid per-pad kit mixing, and custom kit serialization', () => {
    assert.equal(BUILT_IN_KITS.length, 6);
    assert.equal(DRUM_VOICES.length, 12);

    const eng = new DrumEngine();
    eng.loadBuiltInKit('tr808_hiphop');
    assert.equal(eng.getPad('kick').kitId, 'tr808_hiphop');

    // Mix Acoustic Maple snare into TR-808 kit
    eng.updatePad('snare', { kitId: 'acoustic_maple', pitchSemi: 2 });
    const snap = eng.exportKitSnapshot('Hybrid 808+Maple');
    assert.equal(snap.pads.find((p) => p.id === 'kick').kitId, 'tr808_hiphop');
    assert.equal(snap.pads.find((p) => p.id === 'snare').kitId, 'acoustic_maple');

    const eng2 = new DrumEngine();
    eng2.applyCustomKit({ id: 'custom_test', ...snap });
    assert.equal(eng2.getPad('kick').kitId, 'tr808_hiphop');
    assert.equal(eng2.getPad('snare').pitchSemi, 2);
    assert.equal(createDefaultPads('afrobeats_perc').filter((p) => p.chokeGroup === 'hihat').length, 3);
  });

  it('quantizes loop hits to nearest 1/16th beat cleanly', () => {
    assert.equal(quantizeBeatOffset(0.24, 8, 4), 0.25);
    assert.equal(quantizeBeatOffset(7.98, 8, 4), 0);
    assert.equal(quantizeBeatOffset(1.13, 8, 4), 1.25);
  });

  it('ships 11 complete intuitive control presets including Swing-for-Bass, Touchpad & Pen Drummer', () => {
    const profiles = Object.values(DEFAULT_CONTROL_PROFILES);
    assert.equal(profiles.length, 11);
    assert.ok(DEFAULT_CONTROL_PROFILES.swing_bass_drummer.bindings.kick.includes('swing_bass'));
    assert.ok(DEFAULT_CONTROL_PROFILES.touchpad_express.bindings.snare.includes('tp_left'));
    assert.ok(DEFAULT_CONTROL_PROFILES.touchpad_express.bindings.clap.includes('tp_right'));
    assert.ok(DEFAULT_CONTROL_PROFILES.pen_drummer_desk.bindings.kick.includes('swing_bass'));
    assert.ok(DEFAULT_CONTROL_PROFILES.pen_drummer_desk.bindings.snare.includes('tp_left'));
    for (const p of profiles) {
      for (const v of DRUM_VOICES) {
        assert.ok(
          Array.isArray(p.bindings[v.id]) && p.bindings[v.id].length > 0,
          `Preset ${p.id} missing binding for ${v.id}`
        );
      }
    }
  });

  it('parses DualShock 4 USB/BT reports, enforces deliberate swing threshold, and detects touchpad zones', () => {
    // Synthetic DualShock 4 USB 0x01 report (48 bytes)
    const buf = new ArrayBuffer(48);
    const dv = new DataView(buf);
    dv.setUint8(6, 0x02); // touchpad click down
    dv.setInt16(12, Math.round(180 * 16.4), true); // gx = 180 deg/s
    dv.setInt16(20, Math.round(-1.0 * 8192), true); // ay = -1G gravity
    dv.setUint8(34, 0x01); // finger 0 active (bit 7 = 0)
    dv.setUint8(35, 0x80); // rawX = 128 (~0.067 left side)
    dv.setUint8(36, 0x00);

    const parsed = parseDS4Report(0x01, dv);
    assert.ok(parsed);
    assert.equal(parsed.tpClick, true);
    assert.equal(parsed.touchActive, true);
    assert.ok(parsed.touchX < 0.2);
    assert.ok(Math.abs(parsed.gx - 180) < 0.2);

    // Casual light shake MUST NOT fire bass hit at default threshold 45
    const det = new DeliberateSwingDetector({ threshold: 45, mode: 'swing' });
    const rest = { gx: 0, gy: 0, gz: 0, ax: 0, ay: -1, az: 0 };
    det.update(rest, 0);
    const shake = { gx: 65, gy: 40, gz: 25, ax: 0.28, ay: -0.92, az: 0.22 };
    assert.equal(det.update(shake, 20).fired.length, 0);
    assert.equal(det.update(shake, 40).fired.length, 0);

    // 1-frame spike MUST be filtered in swing mode
    const hardSwing = { gx: 380, gy: 120, gz: 40, ax: 0.3, ay: -2.4, az: 1.5 };
    assert.equal(det.update(hardSwing, 60).fired.length, 0, 'Single spike frame must be filtered in swing mode');
    // Sustained 2nd frame FIRES deliberate swing_bass!
    const s2 = det.update(hardSwing, 76);
    assert.equal(s2.fired.length, 1);
    assert.equal(s2.fired[0].controlId, 'swing_bass');
    assert.ok(s2.fired[0].velocity >= 0.55);

    // Hybrid (Swing+Thump) mode fires in 1 frame on a sharp palm/desk thump!
    const hyb = new DeliberateSwingDetector({ threshold: 45, mode: 'hybrid' });
    hyb.update(rest, 0);
    assert.equal(hyb.update(hardSwing, 20).fired[0]?.controlId, 'swing_bass');

    // Follow-through rebound stays suppressed during cooldown
    assert.equal(det.update(hardSwing, 120).fired.length, 0);

    // Ultra-sensitive setting (5) DOES trigger on light wrist flick!
    const hair = new DeliberateSwingDetector({ threshold: 5 });
    hair.update(rest, 0);
    assert.equal(hair.update(shake, 20).fired.length, 1, 'Threshold 5 should trigger on light flick');

    // Higher threshold (90) rejects medium swings
    const strict = new DeliberateSwingDetector({ threshold: 90 });
    strict.update(rest, 0);
    const medium = { gx: 220, gy: 80, gz: 20, ax: 0.2, ay: -1.9, az: 0.8 };
    strict.update(medium, 20);
    assert.equal(strict.update(medium, 40).fired.length, 0);

    // Threshold marker scales monotonically across 1 -> 45 -> 100
    assert.ok(hair.threshold01 < det.threshold01 && det.threshold01 < strict.threshold01);

    // Fast back-and-forth shake (reversal every 60ms) tracks hand speed 1:1!
    const fast = new DeliberateSwingDetector({ threshold: 40, mode: 'swing' });
    fast.update(rest, 0);
    let fastHits = 0;
    for (let k = 0; k < 6; k++) {
      const sign = k % 2 === 0 ? 1 : -1;
      const sample = { gx: 340 * sign, gy: 0, gz: 0, ax: 0, ay: -1 + 1.8 * sign, az: 0.9 * sign };
      fastHits += fast.update(sample, 100 + k * 60).fired.length;
      fastHits += fast.update(sample, 112 + k * 60).fired.length;
    }
    assert.ok(fastHits >= 4, `Fast back-and-forth shake should track rapidly (got ${fastHits} hits)`);

    // Palm Thump mode: rapid double-kick thumps (65ms apart) fire cleanly, pure tilt/rotation stays silent!
    const palm = new DeliberateSwingDetector({ threshold: 35, mode: 'thump' });
    palm.update(rest, 0);
    // Pure smooth gyro tilt with zero accel spike -> 0 hits
    assert.equal(palm.update({ gx: 400, gy: 300, gz: 200, ax: 0, ay: -1, az: 0 }, 20).fired.length, 0);
    // Sharp thump 1
    assert.equal(palm.update({ gx: 20, gy: 0, gz: 0, ax: 0, ay: -2.4, az: 0 }, 50).fired[0]?.controlId, 'swing_bass');
    // Return-to-rest springback (inside 42ms mask) + true zero-jerk valley
    palm.update(rest, 75);
    palm.update(rest, 95);
    // Sharp thump 2 only 65ms later!
    assert.equal(palm.update({ gx: 15, gy: 0, gz: 0, ax: 0, ay: -2.3, az: 0 }, 115).fired[0]?.controlId, 'swing_bass');

    // Touchpad zones: left tap, right tap, horizontal sweep
    const tp = new TouchpadZoneDetector();
    assert.deepEqual(
      tp.update({ touchActive: true, touchX: 0.15, tpClick: false }, 0).map((e) => e.controlId),
      ['tp_left']
    );
    assert.deepEqual(
      tp.update({ touchActive: true, touchX: 0.82, tpClick: false }, 200).map((e) => e.controlId),
      ['tp_swipe']
    );
    tp.update({ touchActive: false, touchX: 0.82, tpClick: false }, 240);
    assert.deepEqual(
      tp.update({ touchActive: true, touchX: 0.8, tpClick: true }, 280).map((e) => e.controlId),
      ['tp_click', 'tp_right']
    );
  });

  it('bundles real studio audio samples for all 6 kits x 12 voices in public/samples/', () => {
    const manifestPath = path.join(ROOT_DIR, 'public/samples/manifest.json');
    assert.ok(fs.existsSync(manifestPath), 'Missing public/samples/manifest.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    for (const kit of BUILT_IN_KITS) {
      for (const v of DRUM_VOICES) {
        const rel = manifest.kits?.[kit.id]?.[v.id];
        assert.ok(rel, `Missing real sample entry for ${kit.id}/${v.id}`);
        const abs = path.join(ROOT_DIR, 'public', rel.replace(/^\.\//, ''));
        assert.ok(fs.existsSync(abs), `Missing audio file ${abs}`);
        assert.ok(fs.statSync(abs).size >= 400, `Audio file too small: ${abs}`);
      }
    }
  });

  it('enforces strict <= 1,000 LoC cap across every source file in drum-kit/', () => {
    const exts = new Set(['.js', '.css', '.html', '.mjs']);
    const skip = new Set(['node_modules', 'dist']);
    const violations = [];
    function walk(dir) {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (skip.has(entry.name)) continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (exts.has(path.extname(entry.name))) {
          const lines = fs.readFileSync(full, 'utf8').split(/\r?\n/).length;
          if (lines > 1000) violations.push(`${path.relative(ROOT_DIR, full)} (${lines} lines)`);
        }
      }
    }
    walk(ROOT_DIR);
    assert.deepEqual(violations, [], `Files exceeding 1,000 LoC: ${violations.join(', ')}`);
  });
});
