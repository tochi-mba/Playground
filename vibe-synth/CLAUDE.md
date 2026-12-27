# VIBE SYNTH (`vibe-synth/`)

Mic-calibrated singing controller studio that turns DualShock 4 / PlayStation / Xbox rumble motors into a tuned vibration instrument playing live piano notes, 6 built-in songs, and any uploaded `.mp3`/`.wav`/`.ogg` file.

## Commands
- `npm run dev` — Vite dev server on `http://localhost:3002`
- `npm run build` — Production bundle into `dist/`
- `npm start` — Zero-dependency Node HTTP static server on `http://localhost:3002` (LAN accessible)
- `npm test` — `node --test tests/*.test.js`

## Architecture
- `src/audio/PitchDetector.js` — YIN normalized autocorrelation pitch detector (`detectPitchHz`), note math, octave folding, and raw `MicListener` (disables browser AGC/NS/echo cancellation so steady controller buzz is preserved).
- `src/motor/RumbleMotor.js` — Smart DS4Windows/multi-gamepad selection, 60 Hz continuous PWM driver, ERM kickstart boost + active coast-brake envelope, and `MotorCalibration` with isotonic monotonic curve fitting.
- `src/motor/AutoTuner.js` — Closed-loop mic sweep across Right (Melody) and optional Left (Bass) motors plotting PWM → Hz live.
- `src/audio/SongLibrary.js` — 6 dual-voice iconic controller songs + `SongPlayer` with tempo, transpose, articulation gaps, and optional speaker monitor blend.
- `src/audio/Mp3ToVibe.js` — Analyzes any decoded `AudioBuffer` into 35 ms melody pitch + bass energy frames and plays it synced through your calibrated controller curve (`Melody + Bass` or `Haptic Subwoofer` mode).
- `src/ui/CalibrationGraph.js` — Live PWM → Hz calibration curve canvas with musical note gridlines and live mic needle.
- `src/ui/PianoBench.js` — 2-octave clickable + keyboard-playable piano showing in-range vs octave-folded keys and exact Hz / PWM %.

## Constraints
- Every source file in `vibe-synth/` MUST remain strictly `<= 1,000` lines (enforced by `tests/vibe-synth.test.js`).
- Keep `server.js` zero-dependency using built-in Node modules.
