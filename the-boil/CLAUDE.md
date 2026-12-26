# THE BOIL

3D LAN multiplayer sea-turtle hatchling survival game with proximity voice chat, mic-volume predator detection, a GPU-instanced swarm of up to 1,500 AI turtles, playable predators, and cross-device controls (laptop, trackpad-only, mobile touch/gyro, gamepad).

## Commands

Run from `the-boil/`:

```bash
npm install          # install dependencies (or npm ci)
npm run build        # bundle client/ into dist/ via Vite
npm test             # run unit + Socket.IO integration tests (node:test)
npm run test:sim     # run legacy 4-part simulation sanity test
npm run test:e2e     # run real-browser Playwright WebGL2 & multiplayer E2E tests
npm run assets:models    # regenerate sculpted Blender PBR .glb models (requires Blender)
npm run assets:textures  # regenerate seamless PBR sand/wood/rock/foam PNG maps
npm start            # start dual HTTP (:3000) + auto-HTTPS (:3443) LAN server
npm run dev          # Vite dev server with proxy to :3000
```

One-click launchers `START-WINDOWS.bat` and `START-MAC-LINUX.command` automatically install `node_modules` and build `dist/` on first run before starting the server.

## Architecture

- **`assets/blender/`**: Headless Blender 5.3+ PBR asset & texture generation pipeline (`build_assets.py`, `build_textures.py`) exporting 13 sculpted `.glb` models into `client/public/models/` and 18 seamless PBR `.png` maps into `client/public/textures/`.
- **`shared/`**: Deterministic simulation core using **20× internal world scale** (5 cm hatchling = `1.0` unit, `GRAVITY = 196.2` u/s²).
  - `constants.js`: roles, 3 coastal biomes (*Florida Moonlight*, *Costa Rica Dawn*, *Galápagos Cove*), 4-Chirp wheel, acts, and balance constants.
  - `terrain.js`: SplitMix32 seeded layout (4 nest boils, C¹ smooth footprints, driftwood, seaweed cover, crab burrows, sea oats, beachfront lanterns), synchronized wave/swash clock with analytical flow derivatives, and post-physics floor clamps.
  - `swarmMath.js`: flat typed-array `SwarmEngine` (up to 1,500 turtles) with 2D spatial hash grid, velocity-integrated flipper stroke cadence, unbiased flock alignment, lantern phototaxis pull, buoyant surf swimming, and panic scatter impulses.
- **`server/`**: Authoritative 30 Hz LAN host (`index.js` exports `createBoilServer` with Express 5 safe catch-all + Socket.IO attached to both HTTP `:3000` and zero-dependency pure-Node auto-HTTPS `:3443` via `certGen.js`).
  - `GameSim.js`: shuffled anti-ESP turtle IDs, heading-coupled velocity locomotion, breaking-wave ducking, live-carry escape struggle, Shell Tuck deflection, 150 ms clamped lag-comp swept-capsule grabs, 3-pip Belly Satiation lockout, Turncoat mode, AI predators with telegraphs, snoozing Sea Lion neutral giant, 4-Act AI Director, and Nature Documentary Awards.
  - `RoomManager.js`: 4-letter room codes, Predator Karma rotation, and 20 s disconnect grace.
  - `VoiceSignaling.js`: WebRTC signaling, Physical Room Clusters, cross-mic correlated bleed suppression, and flatline detection.
- **`client/`**: Three.js (`0.188.0`) WebGL2 frontend bundled with Vite 8 (100% offline LAN-capable, zero external CDN dependencies).
  - `src/render/`: `AssetLoader` (GLB/PBR texture preloader), `SceneManager` (procedural HDR PMREM IBL, texel-snapped PCF shadows, selective bloom + cinematic grade post-processing, critically damped follow camera), `BeachWorld` (shadow-receiving PBR sand shader with live wet-sand clearcoat, 1024² flipper tracks, 4-component Gerstner surf, GPU-wind instanced sea oats, Blender props), `EggHatchSequence` (subsurface backlit torn parchment membrane), `TurtleSwarmRenderer` (sculpted Hero + 1-draw-call GPU-instanced swarm with matching shadow-depth shader), `PredatorModels` (sculpted gull/crab/raccoon/shark/sea-lion + Soft Crab Mode), `VisualEffects` (pooled sand-kick & spray particles).
  - `src/audio/`: seamless loop-crossfaded 6-zone `SoundscapeEngine` routed through `envFilter` with 3D panning and `1–4 kHz` voice ducking; `VoiceManager` (WebRTC proximity voice with strict range silence, RMS ducking, Headphones 3D / Couch / No-Mic Chirp modes).
  - `src/input/InputManager.js`: KB + Mouse (safe Pointer Lock + drag fallback), 100% Trackpad-Only Mode, mobile dynamic touch joystick + relative gyro, and Xbox/PS/Switch Gamepad API.
- **`tests/`**: 3-layer automated game test suite (`tests/unit/`, `tests/integration/`, `tests/e2e/` + `.github/workflows/the-boil.yml`).

## Conventions & Notes

- Never commit `node_modules/`, `dist/`, `certs/`, `playwright-report/`, `test-results/`, or `*.zip` (excluded by `the-boil/.gitignore`).
- Express 5 catch-all route must stay as `app.use((req, res, next) => ...)` (do not use `app.get('*')`).
- Do not split `players[]` and `aiTurtles[]` or leak `isHuman`/`friends` in any packet (`join`, `tick_state`, or `game_event`) sent to predator clients (breaks anti-ESP).
