# THE BOIL

3D LAN multiplayer sea-turtle hatchling survival game with proximity voice chat, mic-volume predator detection, a GPU-instanced swarm of up to 1,500 AI turtles, playable predators, and cross-device controls (laptop, trackpad-only, mobile touch/gyro, gamepad).

## Commands

Run from `the-boil/`:

```bash
npm install        # install dependencies (or npm ci)
npm run build      # bundle client/ into dist/ via Vite
npm test           # run shared simulation, balance, and Socket.IO tests
npm start          # start dual HTTP (:3000) + auto-HTTPS (:3443) LAN server
npm run dev        # Vite dev server with proxy to :3000
```

One-click launchers `START-WINDOWS.bat` and `START-MAC-LINUX.command` automatically install `node_modules` and build `dist/` on first run before starting the server.

## Architecture

- **`shared/`**: Deterministic simulation core using **20× internal world scale** (5 cm hatchling = `1.0` unit, `GRAVITY = 196.2` u/s²).
  - `constants.js`: roles, 3 coastal biomes (*Florida Moonlight*, *Costa Rica Dawn*, *Galápagos Cove*), 4-Chirp wheel, acts, and balance constants.
  - `terrain.js`: SplitMix32 seeded layout (4 nest boils, beveled footprints, driftwood, seaweed cover, crab burrows, sea oats, beachfront lanterns), synchronized wave/swash clock, and post-physics floor clamps.
  - `swarmMath.js`: flat typed-array `SwarmEngine` (up to 1,500 turtles) with 2D spatial hash grid, lantern phototaxis pull, burst-and-pause crawl rhythm, and panic scatter impulses.
- **`server/`**: Authoritative 30 Hz LAN host (`index.js` uses Express 5 safe catch-all + Socket.IO attached to both HTTP `:3000` and auto-generated HTTPS `:3443` via `certGen.js`).
  - `GameSim.js`: shuffled anti-ESP turtle IDs, 150 ms clamped lag-comp swept-capsule grabs, 3-pip Belly Satiation lockout, Live Carry + Turncoat mode, AI predators, snoozing Sea Lion neutral giant, 4-Act AI Director, and Nature Documentary Awards.
  - `RoomManager.js`: 4-letter room codes, Predator Karma rotation, and 20 s disconnect grace.
  - `VoiceSignaling.js`: WebRTC signaling, Physical Room Clusters, cross-mic correlated bleed suppression, and flatline detection.
  - `test-sim.js`: automated tests for terrain determinism, 1,500-turtle benchmark, anti-ESP, Belly Satiation, mid-carry disconnect safety, awards, and 2-client Socket.IO lobby/match flow.
- **`client/`**: Three.js (`0.188.0`) WebGL2 frontend bundled with Vite 8.
  - `src/render/`: `SceneManager`, `BeachWorld` (wet/dry sand PBR shader, live swash wetness, flipper tracks, moon-road breaking surf), `EggHatchSequence`, `TurtleSwarmRenderer` (1-draw-call GPU-instanced swarm + dune-seated lobby eggs), `PredatorModels` (incl. Soft Crab Mode), `VisualEffects`.
  - `src/audio/`: procedural 6-zone `SoundscapeEngine` locked to the wave clock with `1–4 kHz` dynamic voice ducking; `VoiceManager` (WebRTC proximity voice, `autoGainControl: false`, Chrome silent-stream fix, Headphones 3D / Couch / No-Mic Chirp modes).
  - `src/input/InputManager.js`: KB + Mouse, 100% Trackpad-Only Mode, mobile dynamic touch joystick + relative gyro, and Xbox/PS/Switch Gamepad API.
  - `src/main.js`, `index.html`, `styles/main.css`: Start Menu, Nest Lobby (QR code via Socket.IO `get_lan_info` + REST fallback, 3-color mic calibration), diegetic HUD, Visual Sound Radar, mobile landscape layout, Spectator / Documentary Awards, Field Guide, and Settings.

## Conventions & Notes

- Never commit `node_modules/`, `dist/`, `certs/`, or `*.zip` (excluded by `the-boil/.gitignore`).
- Express 5 catch-all route must stay as `app.use((req, res, next) => ...)` (do not use `app.get('*')`).
- Do not split `players[]` and `aiTurtles[]` in packets sent to predator clients (breaks anti-ESP).
