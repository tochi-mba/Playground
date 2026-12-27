import { MicListener, hzToMidi, midiToNoteName } from './audio/PitchDetector.js';
import { BUILT_IN_SONGS, SongPlayer } from './audio/SongLibrary.js';
import { Mp3VibePlayer } from './audio/Mp3ToVibe.js';
import { RumbleMotor } from './motor/RumbleMotor.js';
import { AutoTuner } from './motor/AutoTuner.js';
import { CalibrationGraph } from './ui/CalibrationGraph.js';
import { PianoBench } from './ui/PianoBench.js';

const $ = (id) => document.getElementById(id);

function fmtSec(sec) {
  const s = Math.max(0, Math.floor(sec || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

class VibeSynthApp {
  constructor() {
    this.mic = new MicListener();
    this.motor = new RumbleMotor((st) => this._renderPadStatus(st));
    this.tuner = new AutoTuner(this.motor, this.mic);
    this.graph = new CalibrationGraph($('cal-canvas'));

    this.songPlayer = new SongPlayer(this.motor, (st) => this._renderSongState(st));
    this.mp3Player = new Mp3VibePlayer(this.motor, (st) => this._renderMp3State(st));
    this.piano = new PianoBench($('piano-bench'), {
      onNoteOn: (midi, hz) => this._pianoNoteOn(midi, hz),
      onNoteOff: () => this._pianoNoteOff(),
    });

    this._toastTimer = null;
    this._renderSongsList();
    this._renderRanges();
    this.piano.render(this.motor.calibration);
    this.graph.render(this.motor.calibration);
    this._bindEvents();

    this.motor.start();
    this._startUiLoop();
  }

  toast(msg) {
    const el = $('toast');
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(this._toastTimer);
    this._toastTimer = setTimeout(() => el.classList.add('hidden'), 2600);
  }

  _renderPadStatus({ connected, padName }) {
    $('pad-pill').classList.toggle('on', connected);
    $('pad-pill-text').textContent = connected
      ? `Rumble Ready (${padName.slice(0, 18)})`
      : 'Press any controller button';
  }

  _renderRanges() {
    const w = this.motor.calibration.getRange('weak');
    const s = this.motor.calibration.getRange('strong');
    $('range-weak').textContent = `Melody Range: ${w.minNote}–${w.maxNote} (${w.minHz.toFixed(0)}–${w.maxHz.toFixed(0)} Hz)`;
    $('range-strong').textContent = `Bass Range: ${s.minNote}–${s.maxNote} (${s.minHz.toFixed(0)}–${s.maxHz.toFixed(0)} Hz)`;
  }

  _pianoNoteOn(midi, hz) {
    this.songPlayer.pause();
    this.mp3Player.pause();
    const melCap = this.motor.getMelodyMaxPwm();
    const mapped = this.motor.calibration.hzToPwm('weak', hz, melCap);
    this.motor.playHz(hz, 0);
    const foldTxt = mapped.octavesShifted !== 0 ? ` (folded ${mapped.octavesShifted > 0 ? '+' : ''}${mapped.octavesShifted} oct)` : '';
    $('piano-readout').textContent = `${midiToNoteName(midi)} · ${hz.toFixed(1)} Hz → ${Math.round(mapped.pwm * 100)}% PWM${foldTxt}`;
    $('now-playing-note').textContent = `Note: ${midiToNoteName(midi)}`;
  }

  _pianoNoteOff() {
    this.motor.setTarget(0, 0);
    $('piano-readout').textContent = 'Hold a note to sing';
  }

  _renderSongsList() {
    const grid = $('song-grid');
    grid.innerHTML = BUILT_IN_SONGS.map(
      (s) => `
      <button type="button" class="song-card${s.id === this.songPlayer.song.id ? ' active' : ''}" data-song="${s.id}">
        <strong>${s.title}</strong>
        <span>${s.artist} · ${s.bpm} BPM</span>
      </button>`
    ).join('');
    grid.querySelectorAll('[data-song]').forEach((btn) =>
      btn.addEventListener('click', () => {
        this.mp3Player.pause();
        this.songPlayer.setSong(btn.dataset.song);
        this._renderSongsList();
        this.songPlayer.play();
      })
    );
  }

  _renderSongState(st) {
    $('btn-song-play').textContent = st.playing ? '❚❚ Pause' : '▶ Play Song';
    $('song-progress-fill').style.width = `${(st.progress * 100).toFixed(1)}%`;
    if (st.activeNote) $('now-playing-note').textContent = `Note: ${st.activeNote}`;
  }

  _renderMp3State(st) {
    $('btn-mp3-play').disabled = !st.loaded;
    $('btn-mp3-stop').disabled = !st.loaded;
    $('btn-mp3-play').textContent = st.playing ? '❚❚ Pause' : '▶ Play Vibe';
    $('mp3-progress-fill').style.width = `${(st.progress * 100).toFixed(1)}%`;
    $('mp3-time').textContent = `${fmtSec(st.currentSec)} / ${fmtSec(st.durationSec)}`;
    if (st.activeHz > 0) $('now-playing-note').textContent = `Note: ${midiToNoteName(hzToMidi(st.activeHz))}`;
    this._drawMp3Trace(st.progress || 0);
  }

  _drawMp3Trace(progress01) {
    const c = $('mp3-canvas');
    const ctx = c.getContext('2d');
    const w = c.width;
    const h = c.height;
    ctx.fillStyle = '#090c12';
    ctx.fillRect(0, 0, w, h);
    const frames = this.mp3Player.analysis?.frames;
    if (!frames || frames.length === 0) {
      ctx.fillStyle = '#475569';
      ctx.font = '11px ui-monospace, monospace';
      ctx.fillText('Upload an MP3/WAV/OGG to visualize its melody pitch & bass curve', 16, h / 2 + 4);
      return;
    }

    const step = w / frames.length;
    ctx.fillStyle = 'rgba(56, 189, 248, 0.35)';
    for (let i = 0; i < frames.length; i++) {
      const bh = frames[i].bassAmp * (h - 10);
      ctx.fillRect(i * step, h - bh, Math.max(1, step), bh);
    }

    ctx.strokeStyle = '#f59e0b';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    let penDown = false;
    for (let i = 0; i < frames.length; i++) {
      const hz = frames[i].melodyHz;
      if (hz > 0 && frames[i].melodyAmp > 0.14) {
        const y = h - Math.min(1, Math.max(0, (hz - 45) / 480)) * (h - 12) - 6;
        if (!penDown) {
          ctx.moveTo(i * step, y);
          penDown = true;
        } else ctx.lineTo(i * step, y);
      } else penDown = false;
    }
    ctx.stroke();

    const px = progress01 * w;
    ctx.strokeStyle = '#34d399';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(px, 0);
    ctx.lineTo(px, h);
    ctx.stroke();
  }

  async _handleMp3File(file) {
    if (!file) return;
    $('mp3-label').textContent = `Analyzing "${file.name}"...`;
    try {
      const info = await this.mp3Player.loadFile(file);
      $('mp3-label').textContent = `Loaded: ${file.name} (${fmtSec(info.durationSec)})`;
      this.toast(`Extracted ${info.frameCount} vibration frames — ready to play!`);
      this._drawMp3Trace(0);
    } catch {
      $('mp3-label').textContent = 'Could not decode file — try MP3, WAV, or OGG';
      this.toast('Audio decode failed');
    }
  }

  _bindEvents() {
    $('opt-vibe-vol').addEventListener('input', (e) => {
      const v = Number(e.target.value);
      $('opt-vibe-vol-val').textContent = `${Math.round(v * 100)}%`;
      this.motor.setVolume(v);
    });
    $('opt-bass-motor').addEventListener('change', (e) => {
      this.motor.setBassEnabled(e.target.checked);
    });
    $('opt-kickstart').addEventListener('change', (e) => {
      this.motor.kickstart = e.target.checked;
    });
    $('opt-speaker').addEventListener('input', (e) => {
      const v = Number(e.target.value);
      $('opt-speaker-val').textContent = `${Math.round(v * 100)}%`;
      this.songPlayer.setMonitorVolume(v);
      this.mp3Player.setSpeakerMix(v);
    });

    $('btn-autotune').addEventListener('click', async () => {
      if (this.tuner.running) {
        this.tuner.cancel();
        $('btn-autotune').textContent = 'Auto-Tune with Mic';
        $('tune-status').textContent = 'Calibration cancelled';
        return;
      }
      this.songPlayer.pause();
      this.mp3Player.pause();
      const both = $('tune-scope').value === 'both';
      $('btn-autotune').textContent = 'Cancel Sweep';
      const res = await this.tuner.run({
        bothMotors: both,
        onProgress: (p) => {
          $('tune-status').textContent = p.message || '';
          if (p.points) {
            this.graph.livePoints = p.points;
            this.graph.liveMotor = p.motor;
          }
          this.graph.render(this.motor.calibration);
        },
      });
      this.graph.livePoints = [];
      $('btn-autotune').textContent = 'Auto-Tune with Mic';
      if (res.ok) {
        $('tune-status').textContent = `Tuned! ${res.weakCount} melody pts${res.strongCount ? `, ${res.strongCount} bass pts` : ''}`;
        this._renderRanges();
        this.piano.render(this.motor.calibration);
        this.graph.render(this.motor.calibration);
        this.toast('Controller tuned with your mic! Play a song or drop an MP3!');
      } else if (!res.cancelled) {
        $('tune-status').textContent = res.error || 'Calibration failed';
        this.toast(res.error || 'Could not calibrate');
      }
    });

    $('btn-reset-cal').addEventListener('click', () => {
      this.motor.calibration.reset();
      this._renderRanges();
      this.piano.render(this.motor.calibration);
      this.graph.render(this.motor.calibration);
      $('tune-status').textContent = 'Reset to default DualShock 4 curve';
      this.toast('Reset to default curve');
    });

    const mw = $('manual-weak');
    const ms = $('manual-strong');
    const pushManual = () => {
      this.songPlayer.pause();
      this.mp3Player.pause();
      this.motor.setTarget(Number(mw.value), Number(ms.value));
    };
    mw.addEventListener('input', pushManual);
    ms.addEventListener('input', pushManual);
    $('btn-stop-motors').addEventListener('click', () => {
      mw.value = '0';
      ms.value = '0';
      this.songPlayer.pause();
      this.mp3Player.pause();
      this.motor.silence();
    });

    // Tabs
    $('tab-songs').addEventListener('click', () => {
      $('tab-songs').classList.add('active');
      $('tab-mp3').classList.remove('active');
      $('panel-songs').classList.remove('hidden');
      $('panel-mp3').classList.add('hidden');
    });
    $('tab-mp3').addEventListener('click', () => {
      $('tab-mp3').classList.add('active');
      $('tab-songs').classList.remove('active');
      $('panel-mp3').classList.remove('hidden');
      $('panel-songs').classList.add('hidden');
      this._drawMp3Trace(this.mp3Player.snapshot().progress);
    });

    // Song transport
    $('btn-song-play').addEventListener('click', () => {
      this.mp3Player.pause();
      if (this.songPlayer.playing) this.songPlayer.pause();
      else this.songPlayer.play();
    });
    $('btn-song-stop').addEventListener('click', () => this.songPlayer.stop());
    $('song-tempo').addEventListener('input', (e) => {
      this.songPlayer.tempoScale = Number(e.target.value);
      $('song-tempo-val').textContent = `${this.songPlayer.tempoScale.toFixed(2)}×`;
    });
    $('song-transpose').addEventListener('input', (e) => {
      this.songPlayer.transpose = Number(e.target.value);
      $('song-transpose-val').textContent = `${this.songPlayer.transpose > 0 ? '+' : ''}${this.songPlayer.transpose}st`;
    });

    // MP3 dropzone & transport
    const dz = $('mp3-dropzone');
    const fi = $('mp3-file-input');
    dz.addEventListener('click', () => fi.click());
    fi.addEventListener('change', (e) => this._handleMp3File(e.target.files?.[0]));
    dz.addEventListener('dragover', (e) => {
      e.preventDefault();
      dz.classList.add('drag-over');
    });
    dz.addEventListener('dragleave', () => dz.classList.remove('drag-over'));
    dz.addEventListener('drop', (e) => {
      e.preventDefault();
      dz.classList.remove('drag-over');
      this._handleMp3File(e.dataTransfer?.files?.[0]);
    });
    $('btn-mp3-play').addEventListener('click', () => {
      this.songPlayer.pause();
      if (this.mp3Player.playing) this.mp3Player.pause();
      else this.mp3Player.play();
    });
    $('btn-mp3-stop').addEventListener('click', () => this.mp3Player.stop());
    $('mp3-mode').addEventListener('change', (e) => {
      this.mp3Player.mode = e.target.value;
    });
    $('mp3-seek-track').addEventListener('click', (e) => {
      const rect = e.currentTarget.getBoundingClientRect();
      this.mp3Player.seek((e.clientX - rect.left) / Math.max(1, rect.width));
    });
  }

  _startUiLoop() {
    const step = () => {
      const wPct = Math.round(this.motor.currentWeak * 100);
      const sPct = Math.round(this.motor.currentStrong * 100);
      $('pwm-weak-bar').style.width = `${wPct}%`;
      $('pwm-weak-txt').textContent = `${wPct}%`;
      $('pwm-strong-bar').style.width = `${sPct}%`;
      $('pwm-strong-txt').textContent = `${sPct}%`;

      $('mic-pill').classList.toggle('on', this.mic.active);
      $('mic-pill-text').textContent = this.mic.active ? 'Mic listening' : 'Mic idle';
      if (this.mic.active) {
        const p = this.mic.samplePitch();
        $('mic-note').textContent = p.hz > 0 ? midiToNoteName(hzToMidi(p.hz)) : '—';
        $('mic-hz').textContent = `${p.hz.toFixed(1)} Hz`;
        $('mic-conf-fill').style.width = `${Math.round(p.confidence * 100)}%`;
        this.graph.liveHz = p.hz;
        this.graph.livePwm = this.motor.currentWeak || this.motor.currentStrong;
        this.graph.render(this.motor.calibration);
      }
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }
}

window.addEventListener('DOMContentLoaded', () => {
  window.__VIBE_SYNTH__ = new VibeSynthApp();
});
