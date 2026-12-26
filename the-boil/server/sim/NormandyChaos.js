import { ROLES, TURTLE_STATE } from '../../shared/constants.js';
import { clamp, getBeachHeight } from '../../shared/terrain.js';

/**
 * Collects active predator & armed-mine threat volumes for AI swarm survival instincts.
 */
export function collectSwarmThreats(sim) {
  const threats = [];
  for (const p of sim.players.values()) {
    if (p.role === ROLES.TURTLE || p.dead || p.burrowed) continue;
    if (p.role === ROLES.SEAGULL && p.diving) {
      threats.push({ x: p.x, z: p.z, radius: 55, r2: 55 * 55, kind: 'gull' });
    } else if (p.role === ROLES.SHARK) {
      threats.push({ x: p.x, z: p.z, radius: 75, r2: 75 * 75, kind: 'shark' });
    } else if (p.role === ROLES.CRAB || p.role === ROLES.RACCOON) {
      threats.push({ x: p.x, z: p.z, radius: 46, r2: 46 * 46, kind: 'ground' });
    }
  }
  for (const ai of sim.aiPredators) {
    if (ai.role === ROLES.SEAGULL && (ai.state === 'dive' || ai.state === 'telegraph')) {
      threats.push({ x: ai.targetX || ai.x, z: ai.targetZ || ai.z, radius: 52, r2: 52 * 52, kind: 'gull' });
    } else if (ai.role === ROLES.SHARK) {
      threats.push({ x: ai.x, z: ai.z, radius: 68, r2: 68 * 68, kind: 'shark' });
    } else if ((ai.role === ROLES.CRAB || ai.role === ROLES.RACCOON) && ai.state !== 'burrowed') {
      threats.push({ x: ai.x, z: ai.z, radius: 40, r2: 40 * 40, kind: 'ground' });
    }
  }
  if (sim.chaosMode && sim.layout.mines) {
    for (const m of sim.layout.mines) {
      if (m.state === 'armed') threats.push({ x: m.x, z: m.z, radius: 48, r2: 48 * 48, kind: 'mine' });
    }
  }
  return threats;
}

/**
 * Detonates a coastal beach mine or offshore artillery shell:
 * scatters/flips/eliminates nearby hatchlings, stuns ground predators,
 * chain-reacts adjacent mines, wakes the Sea Lion, and broadcasts blast VFX/SFX.
 */
export function detonateBlast(sim, bx, bz, radius, kind = 'mine', mineId = -1) {
  const by = getBeachHeight(bx, bz, sim.layout) + 0.5;
  sim.swarm.applyScatterImpulse(bx, bz, radius * 2.2, 105);

  const casualties = [];
  const lethalR = radius * 0.52;
  const flipR = radius * 1.45;
  const lethalR2 = lethalR * lethalR;
  const flipR2 = flipR * flipR;

  for (let i = 0; i < sim.swarm.count; i++) {
    if (!sim.swarm.isAlive(i)) continue;
    const st = sim.swarm.state[i];
    if (st === TURTLE_STATE.EGG || st === TURTLE_STATE.CARRIED) continue;
    const dx = sim.swarm.x[i] - bx;
    const dz = sim.swarm.z[i] - bz;
    const d2 = dx * dx + dz * dz;
    if (d2 > flipR2) continue;

    const hid = sim.humanTurtleMap.get(i);
    if (hid) {
      const v = sim.players.get(hid);
      if (v && !v.dead && !v.survived && v.grabImmunity <= 0) {
        const d = Math.sqrt(d2) || 1;
        const nx = dx / d;
        const nz = dz / d;
        const tucked = v.state === TURTLE_STATE.TUCK;
        if (d2 < (tucked ? lethalR2 * 0.42 : lethalR2 * 0.65)) {
          v.dead = true;
          v.state = TURTLE_STATE.DEAD;
          v.isSpectating = true;
          v.stats.caughtAtSec = Math.round(sim.matchTime);
          sim.swarm.markDead(i);
          sim.io.to(sim.room.code).emit('game_event', {
            type: 'human_eliminated', x: v.x, y: v.y, z: v.z,
            predatorId: kind,
            predatorName: kind === 'mine' ? 'Coastal Beach Mine' : 'Offshore Artillery',
            victimId: v.id,
            victimName: v.name,
            turtleId: i,
            turncoat: false,
          });
        } else {
          v.vx += nx * 58;
          v.vz += nz * 58;
          v.state = TURTLE_STATE.FLIPPED;
          v.selfRightProg = 0.25;
          v.grabImmunity = 1.6;
          sim.swarm.state[i] = TURTLE_STATE.FLIPPED;
        }
      }
    } else if (d2 < lethalR2) {
      sim.swarm.markDead(i);
      sim.aiDead++;
      if (casualties.length < 6) casualties.push({ x: sim.swarm.x[i], z: sim.swarm.z[i] });
    } else if (i % 2 === 0) {
      sim.swarm.state[i] = TURTLE_STATE.FLIPPED;
      sim.swarm.timer[i] = 2.0 + (i % 4) * 0.4;
    }
  }

  for (const p of sim.players.values()) {
    if (p.role === ROLES.TURTLE || p.role === ROLES.SEAGULL || p.dead) continue;
    const d = Math.hypot(p.x - bx, p.z - bz);
    if (d < flipR) {
      p.burrowed = false;
      p.eatLockTimer = Math.max(p.eatLockTimer, 1.5);
      const nx = (p.x - bx) / (d || 1);
      const nz = (p.z - bz) / (d || 1);
      p.vx += nx * 62;
      p.vz += nz * 62;
    }
  }
  for (const ai of sim.aiPredators) {
    if (ai.role === ROLES.SEAGULL) continue;
    if (Math.hypot(ai.x - bx, ai.z - bz) < flipR) {
      ai.eatLock = Math.max(ai.eatLock, 2.2);
    }
  }

  // Chain-reaction trigger adjacent mines within 42u
  if (sim.layout.mines) {
    for (const m of sim.layout.mines) {
      if (m.state === 'intact' && Math.hypot(m.x - bx, m.z - bz) < 42) {
        m.state = 'armed';
        m.fuse = 0.24;
        sim.io.to(sim.room.code).emit('game_event', { type: 'mine_armed', id: m.id, x: m.x, z: m.z });
      }
    }
  }

  sim.noiseRipples.push({ x: bx, z: bz, radius: 340, life: 1.8, loud: true, kind: 'blast' });
  sim._checkWakeSeaLion(bx, bz, 280);
  sim.io.to(sim.room.code).emit('game_event', {
    type: kind === 'mine' ? 'mine_exploded' : 'artillery_exploded',
    id: mineId,
    casualties,
    x: bx,
    y: by,
    z: bz,
    radius,
  });
}

/**
 * Steps Normandy Chaos events: half-buried beach mines, golden parachute flares,
 * and whistling offshore artillery shells.
 */
export function stepNormandyChaos(sim, dt) {
  if (!sim.chaosMode) return;

  if (sim.layout.mines && sim.matchTime > 5.0) {
    for (const m of sim.layout.mines) {
      if (m.state === 'exploded') {
        m.respawnTimer -= dt;
        continue;
      }
      if (m.state === 'armed') {
        m.fuse -= dt;
        if (m.fuse <= 0) {
          m.state = 'exploded';
          m.respawnTimer = 999;
          detonateBlast(sim, m.x, m.z, 26, 'mine', m.id);
        }
        continue;
      }

      let triggered = false;
      for (const p of sim.players.values()) {
        if (p.dead || p.survived || p.role === ROLES.SEAGULL || p.role === ROLES.SHARK) continue;
        if (p.state === TURTLE_STATE.EGG || p.state === TURTLE_STATE.CARRIED) continue;
        if (Math.hypot(p.x - m.x, p.z - m.z) < 7.8) {
          triggered = true;
          break;
        }
      }
      if (!triggered && (sim.tick & 1) === 0) {
        const rTrig2 = 6.2 * 6.2;
        for (let i = 0; i < sim.swarm.count; i += 3) {
          if (!sim.swarm.isAlive(i)) continue;
          const st = sim.swarm.state[i];
          if (st === TURTLE_STATE.EGG || st === TURTLE_STATE.CARRIED) continue;
          const dx = sim.swarm.x[i] - m.x;
          const dz = sim.swarm.z[i] - m.z;
          if (dx * dx + dz * dz < rTrig2) {
            triggered = true;
            break;
          }
        }
      }
      if (triggered) {
        m.state = 'armed';
        m.fuse = 0.36;
        sim.io.to(sim.room.code).emit('game_event', { type: 'mine_armed', id: m.id, x: m.x, z: m.z });
      }
    }
  }

  if (sim.matchTime >= sim.nextFlareSec && sim.matchTime < 140) {
    sim.nextFlareSec = sim.matchTime + 18 + sim.rng() * 10;
    const fx = -340 + sim.rng() * 680;
    const fz = -240 + sim.rng() * 340;
    sim.io.to(sim.room.code).emit('game_event', { type: 'flare_launched', x: fx, y: 155, z: fz });
  }

  if (sim.matchTime >= sim.nextArtillerySec && sim.matchTime < 145) {
    sim.nextArtillerySec = sim.matchTime + 11 + sim.rng() * 7;
    let sumZ = 0;
    let cnt = 0;
    for (let i = 0; i < sim.swarm.count; i += 19) {
      if (sim.swarm.isAlive(i) && sim.swarm.z[i] > -300 && sim.swarm.z[i] < 170) {
        sumZ += sim.swarm.z[i];
        cnt++;
      }
    }
    const centerZ = cnt > 4 ? sumZ / cnt : -80;
    const tx = -380 + sim.rng() * 760;
    const tz = clamp(centerZ + (sim.rng() - 0.5) * 140, -255, 165);
    sim.artilleryQueue.push({ x: tx, z: tz, timer: 1.85 });
    sim.io.to(sim.room.code).emit('game_event', { type: 'artillery_incoming', x: tx, z: tz, dur: 1.85 });
  }

  for (let i = sim.artilleryQueue.length - 1; i >= 0; i--) {
    const sh = sim.artilleryQueue[i];
    sh.timer -= dt;
    if (sh.timer <= 0) {
      sim.artilleryQueue.splice(i, 1);
      detonateBlast(sim, sh.x, sh.z, 32, 'artillery', -1);
    }
  }
}
