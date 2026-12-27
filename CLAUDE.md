# Playground

Scratch repository for experiments. Each experiment lives in its own top-level folder with its
own CLAUDE.md; read that file before working inside it.

- `mobile-harness/`: Android sample app plus the phone-as-CI-runner harness. Gradle root is that
  folder. Its workflows are in `.github/workflows/` (android.yml, device-test.yml, release.yml)
  and its Claude skill in `.claude/skills/device-test/`, because GitHub and Claude Code only read
  those from the repo root.
- `the-boil/`: 3D LAN multiplayer sea-turtle hatchling survival game (Three.js, Socket.IO, WebRTC proximity voice, Node.js auto-HTTPS server). Read `the-boil/CLAUDE.md` before working inside it.
- `drum-kit/`: Controller-playable studio drum kit web app (Web Audio synthesis, 6 built-in kits, hybrid per-pad mixing, IndexedDB custom samples, DS4Windows multi-gamepad support, remappable Learn Mode, metronome & loop recorder). Read `drum-kit/CLAUDE.md` before working inside it.
- `vibe-synth/`: Mic-calibrated singing controller vibration synthesizer (YIN pitch auto-tuning, dual-motor PWM + kickstart envelope, playable piano, 6 built-in songs, and MP3/WAV-to-vibration converter). Read `vibe-synth/CLAUDE.md` before working inside it.

Workflows are path-filtered to their folder, so changes elsewhere do not trigger Android builds.
Release tags and APK names are prefixed with the project slug (`mobile-harness-v0.1.4`) so each
experiment can publish its own releases independently.
