import { hzToMidi, midiToNoteName } from '../audio/PitchDetector.js';

/**
 * Renders the live PWM (0–100%) -> Frequency (Hz) calibration curve with
 * musical note gridlines, raw sweep dots, and live microphone pitch marker!
 */
export class CalibrationGraph {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.livePoints = [];
    this.liveMotor = 'weak';
    this.livePwm = 0;
    this.liveHz = 0;
  }

  render(calibration) {
    const ctx = this.ctx;
    const w = this.canvas.width;
    const h = this.canvas.height;
    const padL = 44;
    const padR = 14;
    const padT = 14;
    const padB = 26;
    const pw = w - padL - padR;
    const ph = h - padT - padB;

    ctx.fillStyle = '#090c12';
    ctx.fillRect(0, 0, w, h);

    const minHz = 25;
    const maxHz = 210;
    const xForPwm = (pwm) => padL + pwm * pw;
    const yForHz = (hz) => padT + (1 - Math.max(0, Math.min(1, (hz - minHz) / (maxHz - minHz)))) * ph;

    // Musical reference note gridlines
    const refNotes = [
      { label: 'E1', hz: 41.2 },
      { label: 'A1', hz: 55.0 },
      { label: 'C2', hz: 65.4 },
      { label: 'E2', hz: 82.4 },
      { label: 'A2', hz: 110.0 },
      { label: 'C3', hz: 130.8 },
      { label: 'E3', hz: 164.8 },
      { label: 'G3', hz: 196.0 },
    ];
    ctx.font = '10px ui-monospace, monospace';
    ctx.lineWidth = 1;
    for (const rn of refNotes) {
      const y = yForHz(rn.hz);
      ctx.strokeStyle = 'rgba(148,163,184,0.12)';
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(w - padR, y);
      ctx.stroke();
      ctx.fillStyle = '#64748b';
      ctx.fillText(rn.label, 8, y + 3);
    }

    // X-axis PWM ticks
    for (let pct = 0; pct <= 100; pct += 25) {
      const x = xForPwm(pct / 100);
      ctx.strokeStyle = 'rgba(148,163,184,0.08)';
      ctx.beginPath();
      ctx.moveTo(x, padT);
      ctx.lineTo(x, h - padB);
      ctx.stroke();
      ctx.fillStyle = '#64748b';
      ctx.fillText(`${pct}%`, x - 10, h - 8);
    }

    const drawCurve = (pts, stroke, fill) => {
      if (!pts || pts.length === 0) return;
      ctx.strokeStyle = stroke;
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      pts.forEach((p, idx) => {
        const x = xForPwm(p.pwm);
        const y = yForHz(p.hz);
        if (idx === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();

      for (const p of pts) {
        const x = xForPwm(p.pwm);
        const y = yForHz(p.hz);
        ctx.fillStyle = fill;
        ctx.beginPath();
        ctx.arc(x, y, 3.6, 0, Math.PI * 2);
        ctx.fill();
      }
    };

    drawCurve(calibration.data.strong, '#38bdf8', '#7dd3fc');
    drawCurve(calibration.data.weak, '#f59e0b', '#fde68a');

    // Live sweep points during auto-tune
    if (this.livePoints.length > 0) {
      drawCurve(this.livePoints, this.liveMotor === 'strong' ? '#38bdf8' : '#34d399', '#a7f3d0');
    }

    // Live mic crosshair dot
    if (this.liveHz >= minHz && this.liveHz <= maxHz && this.livePwm > 0) {
      const x = xForPwm(this.livePwm);
      const y = yForHz(this.liveHz);
      ctx.fillStyle = '#34d399';
      ctx.beginPath();
      ctx.arc(x, y, 6, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#ecfdf5';
      ctx.fillText(`${midiToNoteName(hzToMidi(this.liveHz))} ${this.liveHz.toFixed(0)}Hz`, Math.min(w - 86, x + 9), Math.max(24, y - 6));
    }

    // Legend
    ctx.fillStyle = '#f59e0b';
    ctx.fillRect(padL + 8, padT + 4, 12, 3);
    ctx.fillStyle = '#cbd5e1';
    ctx.fillText('Right (Melody)', padL + 24, padT + 9);
    ctx.fillStyle = '#38bdf8';
    ctx.fillRect(padL + 118, padT + 4, 12, 3);
    ctx.fillStyle = '#cbd5e1';
    ctx.fillText('Left (Bass)', padL + 134, padT + 9);
  }
}
