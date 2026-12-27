# THE BOIL

A 3D LAN multiplayer sea-turtle hatchling survival game with proximity voice chat, mic-volume predator detection, a GPU-instanced swarm of up to 1,500 AI turtles, playable predators, and cross-device support for laptops, controllers, and phones.

---

## Quick Start

```bash
cd the-boil
npm install
npm run build
npm start
```

When the server starts, it prints two URLs on your local Wi-Fi:
- **HTTP (`:3000`)** — instant play on PCs, laptops, and fallback HTTP phone Couch Mode.
- **HTTPS (`:3443`)** — automatically generated pure-Node self-signed local certificate (`certs/`, zero external `openssl` install needed) covering `localhost` and your LAN IPv4 so **iPhones and Android phones unlock Microphone & Gyroscope access**.

---

## Playing With Friends on the Same Wi-Fi

1. Host opens `http://localhost:3000` (or the LAN HTTP URL) and clicks **Host LAN Beach**.
2. **The Nest Lobby** displays a **4-letter Beach Code** and a scannable **QR Code**.
3. Friends on phones scan the **HTTPS (Mic)** QR code:
   - First time on a phone, tap **Advanced → Proceed** once to accept your local LAN certificate.
   - Phones automatically open the join screen pre-filled with your Beach Code.
4. Everyone picks a **Voice & Room Audio** mode:
   - **Headphones (3D Proximity)** — full spatial HRTF proximity voice chat with underwater/airborne filtering & wave ducking.
   - **Living Room / Couch Mode** — mutes remote voice playback so friends sitting on the same couch don't get echo/feedback, while keeping mics active for predator detection!
   - **No-Mic (Chirps Only)** — full parity using keys `1–4` / touch Chirp buttons (Tap = Whisper, Hold = Loud Shout/Bait).
5. Click **Calibrate 3s** in the lobby to sample your room's ambient noise floor (laptop fans, AC, TV).
6. Hit **Ready Up**, then Host clicks **Hatch!**

### Wi-Fi Troubleshooting
- **Hotel Wi-Fi** — Host from `http://localhost:3000`, then tap **Hotel Wi-Fi** in the lobby. Share the updated QR or use **Copy link**. The public tunnel closes when the host leaves or disconnects. For a terminal-managed tunnel, run `npm run start:hotel` from `the-boil` after building the game. It reuses a running game on port 3000 or starts one, then prints a temporary public HTTPS link. Share the link and the Beach Code with your party. Keep the terminal open while you play and press Ctrl+C to close the tunnel. This requires `cloudflared` (on Windows, install it with `winget install --id Cloudflare.cloudflared --exact`).
- **Dorm / Hotel / Guest Wi-Fi ("AP Isolation"):** If phones scan the QR and fail to load, the router blocks device-to-device traffic. Turn on a **Windows Laptop Mobile Hotspot** or **Android Hotspot** (iOS Personal Hotspot caps at ~5 Wi-Fi clients and needs cell service).
- **Windows Firewall:** If Windows treats your Wi-Fi as a *Public* network, allow Node.js on both Private and Public networks when prompted.
- **VPNs / Docker / WSL2:** Use the network interface dropdown right under the QR code in The Nest Lobby to pick your real Wi-Fi/Ethernet IP.

---

## Controls

| Action | Laptop (KB + Mouse) | Trackpad-Only Mode | Controller (Xbox / PS / Switch) | Phone |
| :--- | :--- | :--- | :--- | :--- |
| **Hatch Egg** | Mash `Space` / Wiggle | Mash `Space` | `A` / `Cross` | Tap Screen |
| **Move / Steer** | `WASD` + Mouse Look | `W/S` Move, `A/D` Steer, `Q/E` Orbit | Left Stick / Right Stick | Drag anywhere on the left / drag right to look / gyro |
| **Sprint / Lunge** | Hold `Shift` | Hold `Shift` | `R2` / `RT` | Push stick past 92% / Sprint btn |
| **Act Like AI (Blend)** | Hold `F` | Hold `F` | `L1` / `LB` | `AI CAMO` btn |
| **Tuck / Play Dead** | Hold `C` / `Ctrl` | Hold `C` | `B` / `Circle` | `TUCK` btn |
| **Flip Friend / Surf Swap / Flush Cover** | `E` | `E` | `X` / `Square` | `FLIP / USE` btn |
| **Underwater Dive / Gull Climb** | Hold `Space` | Hold `Space` | `A` / `Cross` | `DIVE / FLY` btn |
| **Grab / Dive-Bomb (Predators)** | Left Click | `Space` / Click | `R1` / `RB` | `SPRINT / GRAB` btn |
| **Ability (Screech / Burrow / Sense)** | `Q` / `R` | `R` | `Y` / `Triangle` | `FLIP / USE` |
| **4-Chirp Wheel (Whisper / Shout)** | Tap / Hold `1–4` | Tap / Hold `1–4` | HUD buttons | HUD buttons |
| **Push-to-Talk (if enabled)** | Hold `V` | Hold `V` | — | — |
| **Debug Telemetry** | `F3` | `F3` | — | — |

---

## Built-In Game Systems & Edge-Case Protections
- **20× Internal World Scale** (`5 cm` turtle = `1.0` unit, gravity `196.2 u/s²`) with deterministic post-physics heightfield clamping — zero floor tunneling or micro-scale camera clipping.
- **Anti-ESP Unified Swarm Pool:** Player hatchlings and up to 1,500 AI turtles share one shuffled ID space and identical GPU-instanced kinematics. Predator snapshots never leak which turtles are real humans.
- **Anti-Spam Belly Satiation:** Eating 3 AI decoy turtles triggers a **Stuffed / Digestive Stall** lockout plus chew animations and localized panic scatter puffs.
- **Cross-Mic Correlated Bleed Suppression:** Players sharing a physical Room Cluster won't trigger false stealth alerts when a neighbor laughs on the couch.
- **4-Act AI Director:** Dynamic dawn Scorch Sunline, Beachfront Lantern phototaxis traps (AI veer inland toward warm lights!), Surf-Swap-to-Reef-Shark unlock, sea-fog rubber-banding, and Nature Documentary Awards!
- **Accessibility & Comfort:** Horizon-locked camera (`Z-roll = 0°`), **Soft Crab Mode**, **100% Trackpad-Only Mode**, **Visual Sound Radar & Closed Captions**, and non-cheesable moonlit fog visibility.

---

## Automated Tests & Asset Pipeline

THE BOIL uses a **3-layer game testing pyramid** (also run automatically on PRs via GitHub Actions):

```bash
npm test              # Layer 1 (Unit) + Layer 2 (Multiplayer Socket.IO Integration)
npm run test:sim      # Legacy simulation sanity benchmark
npm run test:e2e      # Layer 3 (Real-browser Playwright WebGL2, Biomechanics & Mobile HUD E2E)
```

1. **Layer 1 — Deterministic Physics, AI & Asset Integrity (`tests/unit/`):** Verifies heightfield slope/determinism, wave physics, 1,500-turtle swarm performance (`< 15 ms/tick`), phototaxis, biomechanics, carry struggle, Tuck deflection, Belly Satiation, Anti-ESP, pure-Node X.509 cert generation, input deadzones, voice falloff, and every sculpted Blender `.glb` + PBR `.png` header.
2. **Layer 2 — Authoritative Multiplayer Integration (`tests/integration/`):** Spins up an ephemeral HTTP + Socket.IO server and tests real multi-client rooms, reconnect grace, Anti-ESP snapshot/event redaction, and cross-mic bleed suppression.
3. **Layer 3 — Real Browser WebGL2 E2E (`tests/e2e/`):** Boots Chrome with WebGL2, validates zero shader/network/runtime errors across all 3 biomes, cracks the egg, crawls forward, checks HUD non-overlap across desktop & mobile viewports, plays Laughing Gull predator, and executes a 2-client Desktop Host + Mobile QR join flow.

### Regenerating 3D Models & PBR Textures (Optional)
All 13 sculpted `.glb` models (`client/public/models/`) and 18 seamless PBR textures (`client/public/textures/`) are pre-exported and ready to play. To regenerate them locally with Blender 5.3+:

```bash
npm run assets:textures
npm run assets:models
```
