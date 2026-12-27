import { WORLD, TURTLE_STATE, BALANCE } from './constants.js';
import {
  createRng,
  clamp,
  getBeachHeight,
  getBeachNormal,
  getWaterHeight,
  getWaveState,
  resolveObstacleCollision,
} from './terrain.js';

const GRID_CELL = 10.0; // spatial hash cell size (~5–10 turtle widths for sparse crowd queries)
const GRID_W = Math.ceil((WORLD.MAX_X - WORLD.MIN_X) / GRID_CELL) + 2;
const GRID_H = Math.ceil((WORLD.MAX_Z - WORLD.MIN_Z) / GRID_CELL) + 2;

const CELL_DX = new Int8Array([-1, 0, 1, -1, 0, 1, -1, 0, 1]);
const CELL_DZ = new Int8Array([-1, -1, -1, 0, 0, 0, 1, 1, 1]);

/**
 * Flat typed-array swarm engine for up to 1,500+ animated sea turtles.
 * Includes velocity-integrated flipper-stroke crawl cadence, unbiased flock alignment/separation,
 * beach-slope modulation, and surface-buoyant ocean swimming — zero per-tick allocations.
 */
export class SwarmEngine {
  constructor(maxCount = 1500) {
    this.maxCount = maxCount;
    this.count = 0;

    // Flat state buffers
    this.x = new Float32Array(maxCount);
    this.y = new Float32Array(maxCount);
    this.z = new Float32Array(maxCount);
    this.vx = new Float32Array(maxCount);
    this.vz = new Float32Array(maxCount);
    this.yaw = new Float32Array(maxCount);
    this.speed = new Float32Array(maxCount);
    this.phase = new Float32Array(maxCount);
    this.timer = new Float32Array(maxCount);     // burst/pause or flip/panic timer
    this.stackY = new Float32Array(maxCount);    // vertical climb-on-backs offset inside nest boil
    this.panicVx = new Float32Array(maxCount);
    this.panicVz = new Float32Array(maxCount);
    this.wetness = new Float32Array(maxCount);
    this.slopeMod = new Float32Array(maxCount);

    this.state = new Uint8Array(maxCount);
    this.tint = new Uint8Array(maxCount);        // 0..255 melanin variation (shared with humans!)
    this.isHuman = new Uint8Array(maxCount);     // SERVER-ONLY flag! Never serialized in swarm packets
    this.quirk = new Uint8Array(maxCount);       // 12% decoy imperfect AI turtles (1=sprint, 2=zigzag, 3=veer)
    this.nestIdx = new Uint8Array(maxCount);
    this.aliveMask = new Uint8Array(Math.ceil(maxCount / 8));

    // Uniform 2D spatial hash grid (intrusive linked lists, zero GC)
    this.gridHead = new Int32Array(GRID_W * GRID_H);
    this.gridHead.fill(-1);
    this.gridNext = new Int32Array(maxCount);
    this.gridNext.fill(-1);

    this._tmpPos = { x: 0, z: 0 };
    this._tmpNorm = { x: 0, y: 1, z: 0 };
    this._tmpWave = { phase: 0, cycle01: 0, swashZ: 210, flowVelZ: 0, breakCrestZ: 300, breakerHeight: 0, intensity: 0, isSurging: false, isBackwash: false };
    this._activeLanterns = [];
    this._tickCount = 0;
  }

  /**
   * Populate turtles across the 4 simultaneous Nest Boils in a deterministic seeded order.
   */
  init(count, seed, layout, humanSlotIndices = []) {
    this.count = Math.min(count, this.maxCount);
    const rng = createRng(seed ^ 0x51f15e);
    const humanSet = new Set(humanSlotIndices);
    this.aliveMask.fill(0);

    for (let i = 0; i < this.count; i++) {
      const nIdx = i % layout.nests.length;
      const nest = layout.nests[nIdx];
      const angle = rng() * Math.PI * 2;
      const dist = Math.sqrt(rng()) * (nest.radius * 0.62);
      const px = nest.x + Math.cos(angle) * dist;
      const pz = nest.z + Math.sin(angle) * dist;

      this.x[i] = px;
      this.z[i] = pz;
      this.y[i] = getBeachHeight(px, pz, layout) + 0.35;
      this.vx[i] = 0;
      this.vz[i] = 0;
      this.yaw[i] = (rng() - 0.5) * 0.65; // mostly facing +Z seaward
      this.speed[i] = BALANCE.TURTLE_CRAWL_SPEED * (0.84 + rng() * 0.30);
      this.phase[i] = rng() * Math.PI * 2;
      this.timer[i] = 1.2 + rng() * 4.2;
      this.stackY[i] = 0;
      this.panicVx[i] = 0;
      this.panicVz[i] = 0;
      this.wetness[i] = 0.85 + rng() * 0.15;
      this.slopeMod[i] = 1.0;

      this.state[i] = i % 5 === 0 ? TURTLE_STATE.PAUSE : TURTLE_STATE.CRAWL;
      this.tint[i] = Math.floor(rng() * 255);
      this.isHuman[i] = humanSet.has(i) ? 1 : 0;
      // 12% decoy imperfect AI (1=micro-sprint, 2=cautious zigzag, 3=stumble veer)
      this.quirk[i] = rng() < 0.12 ? 1 + Math.floor(rng() * 3) : 0;
      this.nestIdx[i] = nIdx;

      this.aliveMask[i >> 3] |= 1 << (i & 7);
    }
    this._tickCount = 0;
  }

  isAlive(i) {
    const s = this.state[i];
    return s !== TURTLE_STATE.DEAD && s !== TURTLE_STATE.ESCAPED;
  }

  markDead(i) {
    if (i < 0 || i >= this.count) return;
    this.state[i] = TURTLE_STATE.DEAD;
    this.vx[i] = 0;
    this.vz[i] = 0;
    this.aliveMask[i >> 3] &= ~(1 << (i & 7));
  }

  markEscaped(i) {
    if (i < 0 || i >= this.count) return;
    this.state[i] = TURTLE_STATE.ESCAPED;
    this.vx[i] = 0;
    this.vz[i] = 0;
    this.aliveMask[i >> 3] &= ~(1 << (i & 7));
  }

  /**
   * Revive a batch of rear AI hatchlings ("Late-Boil Surge" rubber-banding event from AI Director).
   */
  spawnLateBoil(amount, seed, layout) {
    const rng = createRng(seed);
    let spawned = 0;
    for (let i = 0; i < this.count && spawned < amount; i++) {
      if (this.isHuman[i]) continue;
      if (this.state[i] === TURTLE_STATE.DEAD || this.state[i] === TURTLE_STATE.ESCAPED) {
        const nest = layout.nests[Math.floor(rng() * layout.nests.length)];
        const a = rng() * Math.PI * 2;
        const r = Math.sqrt(rng()) * nest.radius * 0.7;
        this.x[i] = nest.x + Math.cos(a) * r;
        this.z[i] = nest.z + Math.sin(a) * r;
        this.y[i] = getBeachHeight(this.x[i], this.z[i], layout) + 0.35;
        this.vx[i] = 0;
        this.vz[i] = 0;
        this.yaw[i] = (rng() - 0.5) * 0.45;
        this.state[i] = TURTLE_STATE.CRAWL;
        this.timer[i] = 2 + rng() * 3;
        this.wetness[i] = 1.0;
        this.panicVx[i] = 0;
        this.panicVz[i] = 0;
        this.aliveMask[i >> 3] |= 1 << (i & 7);
        spawned++;
      }
    }
    return spawned;
  }

  /**
   * Build 2D spatial hash grid for O(N) separation + alignment queries.
   */
  _rebuildGrid() {
    this.gridHead.fill(-1);
    const invCell = 1 / GRID_CELL;
    for (let i = 0; i < this.count; i++) {
      const s = this.state[i];
      if (s === TURTLE_STATE.DEAD || s === TURTLE_STATE.ESCAPED || s === TURTLE_STATE.EGG) continue;
      const gx = clamp(((this.x[i] - WORLD.MIN_X) * invCell) | 0, 0, GRID_W - 1);
      const gz = clamp(((this.z[i] - WORLD.MIN_Z) * invCell) | 0, 0, GRID_H - 1);
      const cell = gz * GRID_W + gx;
      this.gridNext[i] = this.gridHead[cell];
      this.gridHead[cell] = i;
    }
  }

  /**
   * Count alive neighbor turtles within radius (O(1) using the 2D spatial hash grid).
   */
  countNearbyPeers(idx, radius = 26, cap = 3) {
    const tx = this.x[idx];
    const tz = this.z[idx];
    const invCell = 1 / GRID_CELL;
    const cellSpan = Math.ceil(radius * invCell);
    const gx0 = clamp(((tx - WORLD.MIN_X) * invCell) | 0, 0, GRID_W - 1);
    const gz0 = clamp(((tz - WORLD.MIN_Z) * invCell) | 0, 0, GRID_H - 1);
    const r2 = radius * radius;
    let peers = 0;

    for (let dz = -cellSpan; dz <= cellSpan && peers < cap; dz++) {
      const gz = gz0 + dz;
      if (gz < 0 || gz >= GRID_H) continue;
      const row = gz * GRID_W;
      for (let dx = -cellSpan; dx <= cellSpan && peers < cap; dx++) {
        const gx = gx0 + dx;
        if (gx < 0 || gx >= GRID_W) continue;
        let j = this.gridHead[row + gx];
        while (j !== -1 && peers < cap) {
          if (j !== idx) {
            const ox = this.x[j] - tx;
            const oz = this.z[j] - tz;
            if (ox * ox + oz * oz <= r2) peers++;
          }
          j = this.gridNext[j];
        }
      }
    }
    return peers;
  }

  /**
   * Solid shell-to-shell collision resolution for a human hatchling against nearby swarm turtles!
   * Prevents ghost-phasing through siblings and gives a tactile crowded "Boil" push feel.
   */
  resolveHumanTurtleCollision(actor, myTurtleId) {
    const tx = actor.x;
    const tz = actor.z;
    const invCell = 1 / GRID_CELL;
    const gx0 = clamp(((tx - WORLD.MIN_X) * invCell) | 0, 0, GRID_W - 1);
    const gz0 = clamp(((tz - WORLD.MIN_Z) * invCell) | 0, 0, GRID_H - 1);
    const minSep = 3.15;
    const minSep2 = minSep * minSep;
    let pushX = 0;
    let pushZ = 0;
    let contacts = 0;

    for (let dz = -1; dz <= 1; dz++) {
      const gz = gz0 + dz;
      if (gz < 0 || gz >= GRID_H) continue;
      const row = gz * GRID_W;
      for (let dx = -1; dx <= 1; dx++) {
        const gx = gx0 + dx;
        if (gx < 0 || gx >= GRID_W) continue;
        let j = this.gridHead[row + gx];
        while (j !== -1) {
          if (j !== myTurtleId && this.isAlive(j)) {
            const st = this.state[j];
            if (st !== TURTLE_STATE.EGG && st !== TURTLE_STATE.CARRIED) {
              const ox = tx - this.x[j];
              const oz = tz - this.z[j];
              const d2 = ox * ox + oz * oz;
              if (d2 < minSep2 && d2 > 0.0004) {
                const d = Math.sqrt(d2);
                const overlap = (minSep - d) * 0.45;
                const nx = ox / d;
                const nz = oz / d;
                pushX += nx * overlap;
                pushZ += nz * overlap;
                // Push AI sibling back slightly too so you physically shoulder through the crowd!
                if (!this.isHuman[j]) {
                  this.x[j] -= nx * overlap * 0.85;
                  this.z[j] -= nz * overlap * 0.85;
                }
                contacts++;
              }
            }
          }
          j = this.gridNext[j];
        }
      }
    }

    if (contacts > 0) {
      actor.x += clamp(pushX, -1.8, 1.8);
      actor.z += clamp(pushZ, -1.8, 1.8);
    }
    return contacts;
  }

  /**
   * Apply a localized panic scatter ripple (from Gull Screech, wrong AI grab, or Sea Lion bark).
   */
  applyScatterImpulse(ox, oz, radius = 85, strength = 48) {
    const r2 = radius * radius;
    for (let i = 0; i < this.count; i++) {
      if (this.isHuman[i]) continue;
      const s = this.state[i];
      if (s === TURTLE_STATE.DEAD || s === TURTLE_STATE.ESCAPED || s === TURTLE_STATE.CARRIED) continue;
      const dx = this.x[i] - ox;
      const dz = this.z[i] - oz;
      const d2 = dx * dx + dz * dz;
      if (d2 < r2 && d2 > 0.01) {
        const d = Math.sqrt(d2);
        const f = (1 - d / radius) * strength;
        this.panicVx[i] += (dx / d) * f;
        this.panicVz[i] += (dz / d) * f;
        this.state[i] = TURTLE_STATE.PANIC;
        this.timer[i] = 1.1 + (i % 7) * 0.14;
      }
    }
  }

  /**
   * Advance all AI turtles one fixed simulation step.
   * Returns count of AI turtles that newly reached extraction on this tick.
   */
  step(dt, matchTime, layout, options = {}) {
    this._tickCount++;
    const resolveObstacles = options.resolveObstacles !== false;
    const activeLanterns = this._activeLanterns;
    activeLanterns.length = 0;
    if (layout.lanterns) {
      for (let l = 0; l < layout.lanterns.length; l++) {
        if (layout.lanterns[l].active) activeLanterns.push(layout.lanterns[l]);
      }
    }
    const threats = options.threats || null; // [{ x, z, radius, kind: 'gull'|'ground'|'shark'|'mine' }]
    const invCell = 1 / GRID_CELL;
    let newlyEscaped = 0;

    this._rebuildGrid();

    for (let i = 0; i < this.count; i++) {
      const s = this.state[i];
      if (s === TURTLE_STATE.DEAD || s === TURTLE_STATE.ESCAPED || s === TURTLE_STATE.CARRIED) continue;
      if (this.isHuman[i]) continue;

      let px = this.x[i];
      let pz = this.z[i];
      let yaw = this.yaw[i];
      let timer = this.timer[i] - dt;
      let curState = s;

      // Wave state along shoreline (fast skip on upper dry dunes z < 85 — zero allocations!)
      let inSwash = false;
      let inSurf = false;
      let wave = null;
      if (pz >= 85) {
        wave = getWaveState(matchTime, px, this._tmpWave);
        inSwash = pz >= wave.swashZ - 8;
        inSurf = pz >= wave.swashZ + 30;
      }

      // Wetness drains over ~22s on dry sand, snaps to 1.0 in swash
      if (inSwash) {
        this.wetness[i] = Math.min(1, this.wetness[i] + dt * 3.5);
      } else {
        this.wetness[i] = Math.max(0.08, this.wetness[i] - dt * 0.042);
      }

      // Flipped recovery for AI
      if (curState === TURTLE_STATE.FLIPPED) {
        this.phase[i] += dt * 10.5;
        this.vx[i] *= Math.max(0, 1 - dt * 7);
        this.vz[i] *= Math.max(0, 1 - dt * 7);
        if (timer <= 0) {
          curState = TURTLE_STATE.CRAWL;
          timer = 2.0 + ((i * 37) % 10) * 0.3;
        }
        this.timer[i] = timer;
        this.state[i] = curState;
        this.y[i] = getBeachHeight(px, pz, layout) + 0.35;
        continue;
      }

      // Phototaxis steering vector: default seaward (+Z) moonlight horizon + individual organic drift
      let goalX = Math.sin(i * 1.17 + matchTime * 0.16) * 0.22;
      let goalZ = 1.0;

      // Implement quirks 2 (zigzag) & 3 (occasional stumble veer)
      if (this.quirk[i] === 2) {
        goalX += Math.sin(matchTime * 1.7 + i) * 0.35;
      } else if (this.quirk[i] === 3 && ((i + (matchTime | 0)) % 11 === 0)) {
        goalX += ((i % 2 === 0) ? 0.45 : -0.45);
      }

      // Artificial beach-light disorientation (real hatchling biology!)
      if (!inSurf && activeLanterns.length > 0) {
        for (let k = 0; k < activeLanterns.length; k++) {
          const L = activeLanterns[k];
          const lx = L.x - px;
          const lz = L.z - pz;
          const ld2 = lx * lx + lz * lz;
          if (ld2 < L.radius * L.radius && ld2 > 16) {
            const ld = Math.sqrt(ld2);
            const pull = (1 - ld / L.radius) * 2.35;
            if (i % 4 !== 0) {
              goalX += (lx / ld) * pull;
              goalZ += (lz / ld) * pull;
            }
          }
        }
      }

      // Unbiased physical shell-to-shell separation + soft flock alignment + overlap clamber!
      let sepX = 0;
      let sepZ = 0;
      let hardPushX = 0;
      let hardPushZ = 0;
      let alignX = 0;
      let alignZ = 0;
      let overlapCount = 0;
      const gx = clamp(((px - WORLD.MIN_X) * invCell) | 0, 1, GRID_W - 2);
      const gz = clamp(((pz - WORLD.MIN_Z) * invCell) | 0, 1, GRID_H - 2);
      const startCell = (i + this._tickCount) % 9;
      let checked = 0;
      for (let c = 0; c < 9 && checked < 8; c++) {
        const ci = (startCell + c) % 9;
        let other = this.gridHead[(gz + CELL_DZ[ci]) * GRID_W + (gx + CELL_DX[ci])];
        while (other !== -1 && checked < 8) {
          if (other !== i) {
            const ox = px - this.x[other];
            const oz = pz - this.z[other];
            const d2 = ox * ox + oz * oz;
            if (d2 < 26 && d2 > 0.002) {
              const d = Math.sqrt(d2);
              const nx = ox / d;
              const nz = oz / d;
              const push = (5.1 - d) * 0.36;
              sepX += nx * push;
              sepZ += nz * push;
              alignX += this.vx[other] * 0.008;
              alignZ += this.vz[other] * 0.008;
              // Real solid shell-to-shell displacement so turtles NEVER walk straight through each other!
              if (d < 3.1) {
                const overlap = (3.1 - d) * 0.34;
                hardPushX += nx * overlap;
                hardPushZ += nz * overlap;
                overlapCount++;
              }
            }
            checked++;
          }
          other = this.gridNext[other];
        }
      }
      if (overlapCount > 0) {
        px += clamp(hardPushX, -1.2, 1.2);
        pz += clamp(hardPushZ, -1.2, 1.2);
      }

      // Smart survival instincts: evade diving gulls (Shell Tuck!), lunging crabs/sharks, and flashing mines!
      if (threats && threats.length > 0 && curState !== TURTLE_STATE.FLIPPED) {
        for (let k = 0; k < threats.length; k++) {
          const th = threats[k];
          const dx = px - th.x;
          const dz = pz - th.z;
          const d2 = dx * dx + dz * dz;
          if (d2 < th.r2 && d2 > 0.01) {
            const d = Math.sqrt(d2);
            const nx = dx / d;
            const nz = dz / d;
            if (th.kind === 'gull' && d < 32 && !inSurf && (i % 3 === 0)) {
              // Instinctive Shell Tuck under swooping gull shadow!
              curState = TURTLE_STATE.TUCK;
              timer = 0.85;
              break;
            } else if (th.kind === 'shark' && inSurf && d < 56) {
              // Instinctive underwater dive under prowling Blacktip Shark!
              curState = TURTLE_STATE.DIVE;
              timer = 1.6;
              goalX += nx * 1.4;
              goalZ += nz * 0.8;
              break;
            } else {
              // Frantic swerve & sprint away from crabs, raccoons, or armed flashing mines!
              const urgency = (1 - d / th.radius) * (th.kind === 'mine' ? 4.2 : 2.8);
              goalX += nx * urgency;
              goalZ += nz * urgency;
              if (curState === TURTLE_STATE.PAUSE || curState === TURTLE_STATE.CRAWL) {
                curState = TURTLE_STATE.SPRINT;
                timer = 1.1;
              }
            }
          }
        }
      }

      // Only stack vertically when shells genuinely overlap in dense boils!
      const targetStack = pz < -270 ? Math.min(1.6, overlapCount * 0.42) : Math.min(0.45, overlapCount * 0.22);
      this.stackY[i] += (targetStack - this.stackY[i]) * Math.min(1, dt * 4.5);

      // Burst-and-pause biological rhythm (plus diving under breaking crests & releasing Tuck!)
      if (curState === TURTLE_STATE.TUCK) {
        if (timer <= 0) {
          curState = TURTLE_STATE.CRAWL;
          timer = 2.0 + ((i * 19) % 10) * 0.3;
        }
      } else if (curState === TURTLE_STATE.DIVE) {
        if (!inSurf || timer <= 0) {
          curState = inSurf ? TURTLE_STATE.SWIM : TURTLE_STATE.CRAWL;
          timer = 2.2;
        }
      } else if (curState === TURTLE_STATE.PANIC) {
        if (timer <= 0) {
          curState = TURTLE_STATE.CRAWL;
          timer = 2.0 + ((i * 19) % 10) * 0.3;
        }
      } else if (inSurf) {
        // Instinctively duck under big breaking wave crests!
        if (wave && wave.breakerHeight > 6.0 && Math.abs(pz - wave.breakCrestZ) < 16 && (i % 2 === 0)) {
          curState = TURTLE_STATE.DIVE;
          timer = 1.3;
        } else {
          curState = TURTLE_STATE.SWIM;
        }
      } else if (timer <= 0) {
        if (curState === TURTLE_STATE.PAUSE) {
          curState = this.quirk[i] === 1 ? TURTLE_STATE.SPRINT : TURTLE_STATE.CRAWL;
          timer = 2.6 + ((i * 29 + this._tickCount) % 10) * 0.36;
        } else {
          curState = TURTLE_STATE.PAUSE;
          timer = 0.75 + ((i * 13) % 10) * 0.18;
        }
      }

      // Update steering ONLY when not paused or tucked
      if (curState !== TURTLE_STATE.PAUSE && curState !== TURTLE_STATE.TUCK) {
        const dirLen = Math.hypot(goalX + sepX + alignX, goalZ + sepZ + alignZ) || 1;
        let tx = (goalX + sepX + alignX) / dirLen;
        let tz = (goalZ + sepZ + alignZ) / dirLen;

        if (curState === TURTLE_STATE.PANIC) {
          tx = tx * 0.4 + this.panicVx[i] * 0.04;
          tz = tz * 0.4 + this.panicVz[i] * 0.04;
          this.panicVx[i] *= Math.pow(0.18, dt);
          this.panicVz[i] *= Math.pow(0.18, dt);
        }

        const desiredYaw = Math.atan2(tx, tz);
        let dy = desiredYaw - yaw;
        while (dy > Math.PI) dy -= Math.PI * 2;
        while (dy < -Math.PI) dy += Math.PI * 2;
        yaw += clamp(dy, -BALANCE.TURTLE_TURN_RATE * dt, BALANCE.TURTLE_TURN_RATE * dt);
      }

      let baseSpeed = 0;
      if (curState === TURTLE_STATE.CRAWL) baseSpeed = this.speed[i];
      else if (curState === TURTLE_STATE.SPRINT) baseSpeed = this.speed[i] * BALANCE.TURTLE_SPRINT_MULT;
      else if (curState === TURTLE_STATE.PANIC) baseSpeed = this.speed[i] * 1.62;
      else if (curState === TURTLE_STATE.SWIM) baseSpeed = this.speed[i] * BALANCE.TURTLE_SURF_MULT;
      else if (curState === TURTLE_STATE.DIVE) baseSpeed = this.speed[i] * BALANCE.TURTLE_SURF_MULT * BALANCE.TURTLE_DIVE_MULT;

      if (inSwash && !inSurf && curState !== TURTLE_STATE.PAUSE) {
        baseSpeed *= BALANCE.TURTLE_WET_MULT;
      }

      // Organic flipper power-stroke burst cadence (surge on push -> subtle plastron drag!)
      let strokeMod = 1.0;
      if (curState === TURTLE_STATE.SWIM) {
        strokeMod = 0.80 + 0.34 * Math.max(0, Math.sin(this.phase[i]));
      } else if (baseSpeed > 0.1) {
        // Alternating front-flipper strokes pulse twice per full 2π cycle
        strokeMod = 0.72 + 0.48 * Math.abs(Math.sin(this.phase[i]));
      }

      // Subtle downhill assist / uphill strain on steeper dunes & footprints (cached every 16 ticks)
      if (!inSurf && baseSpeed > 0.1 && ((i + this._tickCount) & 15) === 0) {
        const n = getBeachNormal(px, pz, layout, this._tmpNorm);
        const grade = -(Math.sin(yaw) * n.x + Math.cos(yaw) * n.z); // >0 = uphill, <0 = downhill
        this.slopeMod[i] = clamp(1.0 - grade * 0.55, 0.58, 1.25);
      }
      const slopeMod = inSurf ? 1.0 : this.slopeMod[i];

      const targetVx = Math.sin(yaw) * baseSpeed * strokeMod * slopeMod + this.panicVx[i] * 0.45;
      const targetVz = Math.cos(yaw) * baseSpeed * strokeMod * slopeMod + this.panicVz[i] * 0.45;
      const blendRate = inSurf ? 4.2 : curState === TURTLE_STATE.PAUSE ? 7.8 : 6.4;
      const alpha = Math.min(1, dt * blendRate);
      this.vx[i] += (targetVx - this.vx[i]) * alpha;
      this.vz[i] += (targetVz - this.vz[i]) * alpha;

      px += this.vx[i] * dt;
      pz += this.vz[i] * dt;

      // Ocean wave surge/backwash impulse & breaking-crest tumble!
      if (inSwash) {
        const wavePull = inSurf ? wave.flowVelZ * 0.36 : wave.flowVelZ * 0.50;
        pz += wavePull * dt;
        // Real breaking wave tumble right at the shorebreak crest!
        if (wave.breakerHeight > 6.5 && Math.abs(pz - wave.breakCrestZ) < 16 && ((i * 7 + this._tickCount) % 140 === 0)) {
          curState = TURTLE_STATE.FLIPPED;
          timer = 2.2 + (i % 4) * 0.4;
          pz -= 4.5;
        }
      }

      // Soft obstacle deflection around driftwood/rocks
      if (resolveObstacles && (curState !== TURTLE_STATE.PAUSE || inSwash)) {
        this._tmpPos.x = px;
        this._tmpPos.z = pz;
        resolveObstacleCollision(this._tmpPos, 1.4, layout);
        px = this._tmpPos.x;
        pz = this._tmpPos.z;
      }

      // Side-wall & dune containment
      px = clamp(px, WORLD.MIN_X + 20, WORLD.MAX_X - 20);
      pz = clamp(pz, WORLD.MIN_Z + 18, WORLD.MAX_Z);

      // Reached deep water / Sargassum raft!
      if (pz >= WORLD.EXTRACTION_Z) {
        this.x[i] = px;
        this.z[i] = pz;
        this.markEscaped(i);
        newlyEscaped++;
        continue;
      }

      this.x[i] = px;
      this.z[i] = pz;
      this.yaw[i] = yaw;
      this.timer[i] = timer;
      this.state[i] = curState;
      const curSpd = Math.hypot(this.vx[i], this.vz[i]);
      this.phase[i] += dt * (curSpd > 1.0 ? 0.56 * curSpd : 1.0);

      // Post-physics deterministic floor clamp + true ocean surface buoyancy & underwater diving!
      const floorY = getBeachHeight(px, pz, layout) + 0.32 + this.stackY[i];
      if (inSurf) {
        const waterY = getWaterHeight(px, pz, matchTime, layout);
        const targetY = curState === TURTLE_STATE.DIVE
          ? Math.max(floorY + 1.4, waterY - 8.5)
          : Math.max(floorY, waterY - 0.55);
        this.y[i] += (targetY - this.y[i]) * Math.min(1, dt * 8.0);
      } else {
        this.y[i] = floorY;
      }
    }

    return newlyEscaped;
  }

  /**
   * Pack one turtle into quantized integers (compact network slice, anti-ESP uniform stream).
   * Uses yaw * 100 (~0.57 deg resolution) and includes y * 10 for surface swimming & nest stacking.
   */
  packEntry(i, outArray, offset) {
    outArray[offset] = i;
    outArray[offset + 1] = Math.round(this.x[i] * 10);
    outArray[offset + 2] = Math.round(this.z[i] * 10);
    outArray[offset + 3] = Math.round((((this.yaw[i] % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2)) * 100);
    outArray[offset + 4] = this.state[i];
    outArray[offset + 5] = Math.round(this.wetness[i] * 100);
    outArray[offset + 6] = Math.round(this.y[i] * 10);
  }
}
