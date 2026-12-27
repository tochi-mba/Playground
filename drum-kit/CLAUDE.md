# DRUM DECK (`drum-kit/`)

Controller-playable low-latency studio drum kit web app supporting DS4Windows / PlayStation / Xbox / Switch gamepads and keyboard play, 6 radically distinct synthesized drum kits, per-pad hybrid kit mixing, custom uploaded `.wav`/`.mp3`/`.ogg`/`.flac` samples (persisted in IndexedDB), custom kit save/export/import, 1-click controller Learn Mode, and a metronome + loop recorder.

## Commands
- `npm run dev` — Vite dev server on `http://localhost:3001`
- `npm run build` — Production bundle into `dist/`
- `npm start` — Zero-dependency Node HTTP static server on `http://localhost:3001` (LAN accessible)
- `npm test` — `node --test tests/*.test.js`

## Architecture
- `src/audio/KitPresets.js` — 12 drum voices × 6 built-in studio kits with real-time Web Audio synthesis and stereo room impulse responses (`booth | studio | room | arena`).
- `src/audio/DrumEngine.js` — Low-latency `AudioContext` mixer, per-pad hybrid kit/voice/sample routing, tune/decay/pan/reverb send, choke groups (`hihat`, `cymbal`), bus compressor + soft limiter, oscilloscope analyser.
- `src/audio/SampleStore.js` — IndexedDB custom sample persistence + `localStorage` persistence for active pads, saved custom kits, and remappable control profiles.
- `src/audio/LoopRecorder.js` — Precision lookahead metronome (`40–220 BPM`, Tap Tempo) + live loop recorder (`Rec`, `Overdub`, `Play/Stop`, `2/4/8 Bars`, `1/16` quantization).
- `src/input/GamepadDrums.js` — Smart DS4Windows multi-gamepad selector (prevents slot-0 raw Bluetooth DS4 lockout and HidHide-off double-hits; ignores DirectInput resting `-1.0` triggers), 4ms (`250 Hz`) polling, analog trigger velocity/hysteresis, stick-flick strikes, 4 built-in control profiles (`natural_drummer` default), Learn Mode, PS/Xbox/Switch glyph labels, and tuned dual-rumble.
- `src/ui/DrumKitStage.js` — Interactive overhead SVG drum kit with velocity shockwaves, bound glyph badges, drag-and-drop audio upload onto any pad, and live glowing controller cheat-sheet diagram.
- `src/ui/InspectorPanel.js` — Per-pad sound source / hybrid kit picker, custom sample upload, tone shaper sliders, Learn Mode binder, and Custom Kit save/update/delete/JSON export & import.

## Constraints
- Every source file in `drum-kit/` MUST remain strictly `<= 1,000` lines (enforced by `tests/drum-kit.test.js`).
- Keep `server.js` zero-dependency using built-in Node modules.
