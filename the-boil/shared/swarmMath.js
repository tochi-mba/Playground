import { WORLD, TURTLE_STATE, BALANCE } from './constants.js';
import { createRng, clamp, getBeachHeight, getWaveState, resolveObstacleCollision } from './terrain.js';

const GRID_CELL = 10.0; // spatial hash cell size (~5–10 turtle widths for sparse crowd queries)
const GRID_W = Math.ceil((WORLD.MAX_X - WORLD.MIN_X) / GRID_CELL) + 2;
const GRID_H = Math.ceil((WORLD.MAX_Z - WORLD.MIN_Z) / GRID_CELL) + 2;

/**
 * Flat typed-array swarm engine for up to 1,500+ animated sea turtles.
 * Zero per-tick object allocation — runs smoothly on Node host & mobile/laptop clients.
 */
export class SwarmEngine {
  constructor(maxCount = 1500) {
    this.maxCount = maxCount;
    this.count = 0;

    // Flat state buffers
    this.x = new Float32Array(maxCount);
    this.y = new Float32Array(maxCount);
    this.z = new Float32Array(maxCount);
    this.yaw = new Float32Array(maxCount);
    this.speed = new Float32Array(maxCount);
    this.phase = new Float32Array(maxCount);
    this.timer = new Float32Array(maxCount);     // burst/pause or flip/panic timer
    this.stackY = new Float32Array(maxCount);    // vertical climb-on-backs offset inside nest boil
    this.panicVx = new Float32Array(maxCount);
    this.panicVz = new Float32Array(maxCount);
    this.wetness = new Float32Array(maxCount);

    this.state = new Uint8Array(maxCount);
    this.tint = new Uint8Array(maxCount);        // 0..255 melanin variation (shared with humans!)
    this.isHuman = new Uint8Array(maxCount);     // SERVER-ONLY flag! Never serialized in swarm packets
    this.quirk = new Uint8Array(maxCount);       // 8–10% decoy imperfect AI turtles
    this.nestIdx = new Uint8Array(maxCount);
    this.aliveMask = new Uint8Array(Math.ceil(maxCount / 8));

    // Uniform 2D spatial hash grid (intrusive linked lists, zero GC)
    this.gridHead = new Int32Array(GRID_W * GRID_H);
    this.gridNext = new Int32Array(maxCount);

    this._tmpPos = { x: 0, z: 0 };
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
      const dist = Math.sqrt(rng()) * (nest.radius * 0.92);
      const px = nest.x + Math.cos(angle) * dist;
      const pz = nest.z + Math.sin(angle) * dist;

      this.x[i] = px;
      this.z[i] = pz;
      this.y[i] = getBeachHeight(px, pz, layout) + 0.5;
      this.yaw[i] = (rng() - 0.5) * 0.55; // mostly facing +Z seaward
      this.speed[i] = BALANCE.TURTLE_CRAWL_SPEED * (0.86 + rng() * 0.28);
      this.phase[i] = rng() * Math.PI * 2;
      this.timer[i] = 1.5 + rng() * 4.5;
      this.stackY[i] = 0;
      this.panicVx[i] = 0;
      this.panicVz[i] = 0;
      this.wetness[i] = 0.85 + rng() * 0.15;

      this.state[i] = i % 5 === 0 ? TURTLE_STATE.PAUSE : TURTLE_STATE.CRAWL;
      this.tint[i] = Math.floor(rng() * 255);
      this.isHuman[i] = humanSet.has(i) ? 1 : 0;
      // 10% decoy imperfect AI (brief micro-sprints, pauses, erratic zigzags)
      this.quirk[i] = rng() < 0.10 ? 1 + Math.floor(rng() * 3) : 0;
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
    this.aliveMask[i >> 3] &= ~(1 << (i & 7));
  }

  markEscaped(i) {
    if (i < 0 || i >= this.count) return;
    this.state[i] = TURTLE_STATE.ESCAPED;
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
        this.y[i] = getBeachHeight(this.x[i], this.z[i], layout) + 0.5;
        this.yaw[i] = (rng() - 0.5) * 0.4;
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
   * Build 2D spatial hash grid for O(N) separation + scatter queries.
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
   * Human-owned slots are skipped (server/client drives them via Player input) while still
   * populating the spatial hash grid so AI turtles seamlessly brush around humans!
   */
  step(dt, matchTime, layout, options = {}) {
    this._tickCount++;
    const resolveObstacles = options.resolveObstacles !== false;
    const activeLanterns = layout.lanterns ? layout.lanterns.filter((l) => l.active) : [];
    const invCell = 1 / GRID_CELL;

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

      // Wave state along shoreline
      const wave = getWaveState(matchTime, px);
      const inSwash = pz >= wave.swashZ - 8;
      const inSurf = pz >= wave.swashZ + 32;

      // Wetness drains over 18s on dry sand, snaps to 1.0 in swash
      if (inSwash) {
        this.wetness[i] = Math.min(1, this.wetness[i] + dt * 3.5);
      } else {
        this.wetness[i] = Math.max(0.08, this.wetness[i] - dt * 0.045);
      }

      // Flipped recovery for AI
      if (curState === TURTLE_STATE.FLIPPED) {
        this.phase[i] += dt * 9.0;
        if (timer <= 0) {
          curState = TURTLE_STATE.CRAWL;
          timer = 2.0 + ((i * 37) % 10) * 0.3;
        }
        this.timer[i] = timer;
        this.state[i] = curState;
        this.y[i] = getBeachHeight(px, pz, layout) + 0.5;
        continue;
      }

      // Phototaxis steering vector: default seaward (+Z) moonlight horizon!
      let goalX = Math.sin(i * 1.17 + matchTime * 0.15) * 0.18;
      let goalZ = 1.0;

      // Artificial beach-light disorientation (real hatchling biology!)
      if (!inSurf && activeLanterns.length > 0) {
        for (let k = 0; k < activeLanterns.length; k++) {
          const L = activeLanterns[k];
          const lx = L.x - px;
          const lz = L.z - pz;
          const ld2 = lx * lx + lz * lz;
          if (ld2 < L.radius * L.radius && ld2 > 16) {
            const ld = Math.sqrt(ld2);
            const pull = (1 - ld / L.radius) * 2.15;
            // Only ~75% of AI get fooled (deterministic per turtle ID) so it looks organic
            if (i % 4 !== 0) {
              goalX += (lx / ld) * pull;
              goalZ += (lz / ld) * pull;
            }
          }
        }
      }

      // Soft sibling separation + climb-on-backs stacking inside nest boils
      let sepX = 0;
      let sepZ = 0;
      let neighborCount = 0;
      const gx = clamp(((px - WORLD.MIN_X) * invCell) | 0, 1, GRID_W - 2);
      const gz = clamp(((pz - WORLD.MIN_Z) * invCell) | 0, 1, GRID_H - 2);
      // Sample only 3 cells / cap 6 neighbors for blazing O(N) performance
      let checked = 0;
      for (let dzCell = -1; dzCell <= 1 && checked < 6; dzCell++) {
        const row = (gz + dzCell) * GRID_W;
        for (let dxCell = -1; dxCell <= 1 && checked < 6; dxCell++) {
          let other = this.gridHead[row + gx + dxCell];
          while (other !== -1 && checked < 6) {
            if (other !== i) {
              const ox = px - this.x[other];
              const oz = pz - this.z[other];
              const d2 = ox * ox + oz * oz;
              if (d2 < 20 && d2 > 0.01) {
                const d = Math.sqrt(d2);
                const push = (4.47 - d) * 0.28;
                sepX += (ox / d) * push;
                sepZ += (oz / d) * push;
                neighborCount++;
              }
              checked++;
            }
            other = this.gridNext[other];
          }
        }
      }

      // Subtle biological climb-over stacking near crowded nest mouths
      const targetStack = pz < -290 ? Math.min(2.2, neighborCount * 0.38) : Math.min(0.6, neighborCount * 0.14);
      this.stackY[i] += (targetStack - this.stackY[i]) * Math.min(1, dt * 4);

      // Burst-and-pause biological rhythm (makes swarm look genuinely alive!)
      if (curState === TURTLE_STATE.PANIC) {
        if (timer <= 0) {
          curState = TURTLE_STATE.CRAWL;
          timer = 2.0 + ((i * 19) % 10) * 0.3;
        }
      } else if (inSurf) {
        curState = TURTLE_STATE.SWIM;
      } else if (timer <= 0) {
        if (curState === TURTLE_STATE.PAUSE) {
          curState = this.quirk[i] === 1 ? TURTLE_STATE.SPRINT : TURTLE_STATE.CRAWL;
          timer = 3.0 + ((i * 29 + this._tickCount) % 10) * 0.35;
        } else {
          curState = TURTLE_STATE.PAUSE;
          timer = 0.8 + ((i * 13) % 10) * 0.16;
        }
      }

      // Compute desired direction & speed
      const dirLen = Math.hypot(goalX + sepX, goalZ + sepZ) || 1;
      let tx = (goalX + sepX) / dirLen;
      let tz = (goalZ + sepZ) / dirLen;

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

      let moveSpeed = 0;
      if (curState === TURTLE_STATE.CRAWL) moveSpeed = this.speed[i];
      else if (curState === TURTLE_STATE.SPRINT) moveSpeed = this.speed[i] * 1.48;
      else if (curState === TURTLE_STATE.PANIC) moveSpeed = this.speed[i] * 1.65;
      else if (curState === TURTLE_STATE.SWIM) moveSpeed = this.speed[i] * BALANCE.TURTLE_SURF_MULT;

      if (inSwash && !inSurf && curState !== TURTLE_STATE.PAUSE) {
        moveSpeed *= BALANCE.TURTLE_WET_MULT;
      }

      px += Math.sin(yaw) * moveSpeed * dt + this.panicVx[i] * dt * 0.5;
      pz += Math.cos(yaw) * moveSpeed * dt + this.panicVz[i] * dt * 0.5;

      // Apply ocean wave surge/backwash impulse (analytical, zero floor tunneling!)
      if (inSwash) {
        const wavePull = inSurf ? wave.flowVelZ * 0.35 : wave.flowVelZ * 0.52;
        pz += wavePull * dt;
        // Occasional wave tumble flip in surf edge
        if (wave.isSurging && Math.abs(pz - wave.swashZ) < 16 && ((i + this._tickCount) % 520 === 0)) {
          curState = TURTLE_STATE.FLIPPED;
          timer = 2.6 + (i % 4) * 0.5;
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
        continue;
      }

      this.x[i] = px;
      this.z[i] = pz;
      this.yaw[i] = yaw;
      this.timer[i] = timer;
      this.state[i] = curState;
      this.phase[i] += dt * (moveSpeed > 1 ? 0.34 * moveSpeed : 1.1);
      // Post-physics deterministic floor clamp — guaranteed zero tunneling!
      this.y[i] = getBeachHeight(px, pz, layout) + 0.5 + this.stackY[i];
    }
  }

  /**
   * Pack one turtle into quantized integers (compact network slice, anti-ESP uniform stream).
   */
  packEntry(i, outArray, offset) {
    outArray[offset] = i;
    outArray[offset + 1] = Math.round(this.x[i] * 10);
    outArray[offset + 2] = Math.round(this.z[i] * 10);
    outArray[offset + 3] = Math.round((((this.yaw[i] % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2)) * 10);
    outArray[offset + 4] = this.state[i];
    outArray[offset + 5] = Math.round(this.wetness[i] * 100);
  }
}
