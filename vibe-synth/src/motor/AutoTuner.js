import { hzToMidi, midiToNoteName } from '../audio/PitchDetector.js';

function median(values) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

/**
 * Closed-loop automated microphone calibration sweep.
 * Measures room noise floor, sweeps Right (Melody) and optionally Left (Bass)
 * rumble motors, extracts median stable pitch Hz per PWM step, and fits a
 * monotonic PWM -> Hz curve saved directly to MotorCalibration.
 */
export class AutoTuner {
  constructor(motor, mic) {
    this.motor = motor;
    this.mic = mic;
    this.running = false;
    this._cancelFlag = false;
  }

  cancel() {
    this._cancelFlag = true;
    this.motor.silence();
  }

  async run({ bothMotors = false, onProgress } = {}) {
    if (this.running) return { ok: false, error: 'Calibration already running.' };
    this.running = true;
    this._cancelFlag = false;
    this.motor.bypassVolume = true;

    const micRes = await this.mic.start();
    if (!micRes.ok) {
      this.running = false;
      return { ok: false, error: micRes.error };
    }

    try {
      // 1) Noise floor calibration (400 ms silence)
      this.motor.silence();
      onProgress?.({ phase: 'floor', message: 'Measuring room silence...' });
      const floorRms = [];
      for (let k = 0; k < 8; k++) {
        if (this._cancelFlag) return { ok: false, cancelled: true };
        floorRms.push(this.mic.samplePitch({ rmsMin: 0.0001 }).rms);
        await sleep(50);
      }
      const rmsThresh = Math.max(0.006, median(floorRms) * 2.1);

      const weakSteps = [0.16, 0.21, 0.26, 0.32, 0.38, 0.44, 0.50, 0.56, 0.62, 0.69, 0.76, 0.84, 0.92, 1.0];
      const strongSteps = bothMotors
        ? [0.22, 0.29, 0.36, 0.44, 0.52, 0.60, 0.68, 0.77, 0.86, 0.94, 1.0]
        : [];
      const totalSteps = weakSteps.length + strongSteps.length;
      let stepIdx = 0;

      const sweepMotor = async (motorName, steps) => {
        const collected = [];
        for (const pwm of steps) {
          if (this._cancelFlag) return null;
          stepIdx++;
          if (motorName === 'weak') this.motor.setTarget(pwm, 0);
          else this.motor.setTarget(0, pwm);

          // Spin-up settle window
          await sleep(320);
          if (this._cancelFlag) return null;

          // Collect stable pitch readings over ~260ms
          const hzSamples = [];
          const confSamples = [];
          for (let j = 0; j < 7; j++) {
            const p = this.mic.samplePitch({ rmsMin: rmsThresh });
            if (p.hz > 0 && p.confidence >= 0.64) {
              hzSamples.push(p.hz);
              confSamples.push(p.confidence);
            }
            await sleep(38);
          }

          const medHz = hzSamples.length >= 2 ? median(hzSamples) : 0;
          const medConf = confSamples.length ? median(confSamples) : 0;
          if (medHz > 0) collected.push({ pwm, hz: Math.round(medHz * 10) / 10 });

          onProgress?.({
            phase: 'sweep',
            motor: motorName,
            stepIndex: stepIdx,
            totalSteps,
            pwm,
            measuredHz: medHz,
            noteName: medHz > 0 ? midiToNoteName(hzToMidi(medHz)) : '—',
            confidence: medConf,
            points: [...collected],
            message: `${motorName === 'weak' ? 'Right Melody' : 'Left Bass'} · ${Math.round(pwm * 100)}% PWM → ${medHz > 0 ? `${medHz.toFixed(1)} Hz (${midiToNoteName(hzToMidi(medHz))})` : 'listening...'}`,
          });
        }
        return collected;
      };

      const weakRaw = await sweepMotor('weak', weakSteps);
      if (weakRaw === null) return { ok: false, cancelled: true };

      let strongRaw = null;
      if (bothMotors) {
        this.motor.silence();
        await sleep(260);
        strongRaw = await sweepMotor('strong', strongSteps);
        if (strongRaw === null) return { ok: false, cancelled: true };
      }

      this.motor.silence();
      const weakOk = this.motor.calibration.setCurve('weak', weakRaw);
      const strongOk = strongRaw ? this.motor.calibration.setCurve('strong', strongRaw) : false;

      if (!weakOk) {
        return {
          ok: false,
          error: 'Could not hear clear pitch steps. Place controller flat on a wooden desk right beside your mic and try again!',
        };
      }
      return {
        ok: true,
        weakCount: weakRaw.length,
        strongCount: strongOk ? strongRaw.length : 0,
      };
    } finally {
      this.motor.bypassVolume = false;
      this.motor.silence();
      this.running = false;
    }
  }
}
