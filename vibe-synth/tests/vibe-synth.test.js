import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { detectPitchHz, foldHzIntoRange, hzToMidi, midiToNoteName } from '../src/audio/PitchDetector.js';
import { MotorCalibration, RumbleMotor, fitMonotonicCurve, selectVibrationGamepad } from '../src/motor/RumbleMotor.js';
import { BUILT_IN_SONGS } from '../src/audio/SongLibrary.js';
import { analyzeAudioToVibeFrames } from '../src/audio/Mp3ToVibe.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

function makeSine(hz, sampleRate = 48000, len = 4096, harmonics = false) {
  const out = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    const t = i / sampleRate;
    out[i] = 0.6 * Math.sin(2 * Math.PI * hz * t);
    if (harmonics) {
      out[i] += 0.25 * Math.sin(4 * Math.PI * hz * t);
      out[i] += 0.12 * Math.sin(6 * Math.PI * hz * t);
    }
  }
  return out;
}

describe('VIBE SYNTH — YIN pitch detection, motor calibration, songs & MP3 analysis', () => {
  it('detects pure and harmonic motor buzz frequencies within ±1.5 Hz', () => {
    for (const target of [82.4, 110.0, 146.8, 220.0]) {
      const pure = detectPitchHz(makeSine(target), 48000);
      assert.ok(Math.abs(pure.hz - target) < 1.5, `Expected ~${target} Hz, got ${pure.hz}`);
      assert.ok(pure.confidence > 0.85);

      const buzz = detectPitchHz(makeSine(target, 48000, 4096, true), 48000);
      assert.ok(Math.abs(buzz.hz - target) < 1.5, `Harmonic buzz expected ~${target} Hz, got ${buzz.hz}`);
    }
    assert.equal(midiToNoteName(hzToMidi(110)), 'A2');
    assert.equal(midiToNoteName(hzToMidi(82.41)), 'E2');
  });

  it('octave-folds out-of-range notes cleanly into calibrated motor bounds', () => {
    const high = foldHzIntoRange(440, 55, 180);
    assert.equal(high.foldedHz, 110);
    assert.equal(high.octavesShifted, -2);

    const low = foldHzIntoRange(32, 55, 180);
    assert.equal(low.foldedHz, 64);
    assert.equal(low.octavesShifted, 1);
  });

  it('fits monotonic calibration curves rejecting noisy dips and interpolates hzToPwm accurately', () => {
    const noisy = [
      { pwm: 0.2, hz: 60 },
      { pwm: 0.4, hz: 98 },
      { pwm: 0.5, hz: 88 }, // noisy dip
      { pwm: 0.8, hz: 150 },
      { pwm: 1.0, hz: 175 },
    ];
    const fitted = fitMonotonicCurve(noisy);
    for (let i = 0; i < fitted.length - 1; i++) {
      assert.ok(fitted[i].hz <= fitted[i + 1].hz, 'Curve must be monotonically non-decreasing');
    }

    const cal = new MotorCalibration();
    assert.ok(cal.setCurve('weak', noisy));
    const mid = cal.hzToPwm('weak', 120);
    assert.ok(mid.pwm > 0.4 && mid.pwm < 0.8);

    // Pitch-preserving quiet cap: 170 Hz folds down an octave to 85 Hz and stays <= 50% PWM!
    const quiet = cal.hzToPwm('weak', 170, 0.50);
    assert.ok(quiet.pwm <= 0.50, `Quiet PWM cap violated: ${quiet.pwm}`);
    assert.equal(quiet.octavesShifted, -1);

    const motor = new RumbleMotor();
    motor.calibration.setCurve('weak', noisy);
    motor.setBassEnabled(false);
    const noBass = motor.playHz(110, 60);
    assert.equal(noBass.strong, 0);
    motor.setVolume(0);
    const muted = motor.playHz(110, 60);
    assert.equal(muted.weak, 0);
    assert.equal(muted.strong, 0);
  });

  it('prefers vibration-capable XInput gamepad slot (DS4Windows safe)', () => {
    const raw = { index: 0, id: 'Wireless Controller', mapping: '', connected: true, vibrationActuator: null };
    const virt = { index: 1, id: 'Xbox 360 Controller (XInput)', mapping: 'standard', connected: true, vibrationActuator: {} };
    assert.equal(selectVibrationGamepad([raw, virt])?.index, 1);
  });

  it('ships 6 iconic dual-voice songs with valid note sequences', () => {
    assert.equal(BUILT_IN_SONGS.length, 6);
    for (const s of BUILT_IN_SONGS) {
      assert.ok(s.melody.length >= 10, `${s.id} melody too short`);
      assert.ok(s.bass.length >= 5, `${s.id} bass too short`);
    }
  });

  it('extracts melody pitch and bass energy from a synthetic audio buffer', () => {
    const sr = 24000;
    const len = sr * 1; // 1 second
    const data = new Float32Array(len);
    for (let i = 0; i < len; i++) {
      const t = i / sr;
      data[i] = 0.55 * Math.sin(2 * Math.PI * 110 * t) + 0.35 * Math.sin(2 * Math.PI * 60 * t);
    }
    const fakeBuf = {
      sampleRate: sr,
      length: len,
      numberOfChannels: 1,
      getChannelData: () => data,
    };
    const res = analyzeAudioToVibeFrames(fakeBuf, { frameMs: 40 });
    assert.ok(res.frames.length >= 20);
    const voiced = res.frames.filter((f) => f.melodyHz > 0);
    assert.ok(voiced.length >= 10, 'Expected voiced melody frames extracted');
    assert.ok(res.frames.some((f) => f.bassAmp > 0.5), 'Expected strong bass energy');
  });

  it('enforces strict <= 1,000 LoC cap across every source file in vibe-synth/', () => {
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
