# THE BOIL

A 3D LAN multiplayer sea-turtle hatchling survival game with proximity voice chat, mic-volume predator detection, a GPU-instanced swarm of up to 1,500 AI turtles, playable predators, and cross-device support for laptops, controllers, and phones.

---

## Quick Start

```bash
cd /home/antigravity/the-boil
npm install
npm run build
npm start
```

When the server starts, it prints two URLs on your local Wi-Fi:
- **HTTP (`:3000`)** — instant play on PCs, laptops, and fallback HTTP phone Couch Mode.
- **HTTPS (`:3443`)** — automatically generated self-signed local certificate (`certs/`) covering `localhost` and your LAN IPv4 so **iPhones and Android phones unlock Microphone & Gyroscope access**.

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
- **Dorm / Hotel / Guest Wi-Fi ("AP Isolation"):** If phones scan the QR and fail to load, the router blocks device-to-device traffic. Turn on a **Windows Laptop Mobile Hotspot** or **Android Hotspot** (iOS Personal Hotspot caps at ~5 Wi-Fi clients and needs cell service).
- **Windows Firewall:** If Windows treats your Wi-Fi as a *Public* network, allow Node.js on both Private and Public networks when prompted.
- **VPNs / Docker / WSL2:** Use the network interface dropdown right under the QR code in The Nest Lobby to pick your real Wi-Fi/Ethernet IP.

---

## Controls

| Action | Laptop (KB + Mouse) | Trackpad-Only Mode | Controller (Xbox / PS / Switch) | Phone |
| :--- | :--- | :--- | :--- | :--- |
| **Hatch Egg** | Mash `Space` / Wiggle | Mash `Space` | `A` / `Cross` | Tap Screen |
| **Move / Steer** | `WASD` + Mouse Look | `W/S` Move, `A/D` Steer, `Q/E` Orbit | Left Stick / Right Stick | Left Joystick / Right-side Drag / Gyro |
| **Sprint / Lunge** | Hold `Shift` | Hold `Shift` | `R2` / `RT` | Push stick past 85% / Sprint btn |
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

## Automated Tests

```bash
npm test
```

Runs `server/test-sim.js` checking terrain determinism, wave clock sync, 1,500-turtle swarm performance (`< 15 ms/tick`), phototaxis lantern pull, anti-ESP snapshot integrity, Belly Satiation lockout, mid-carry disconnect safety, awards computation, and an end-to-end 2-client Socket.IO lobby & match flow.
