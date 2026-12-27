import { BALANCE, CARRY_PROFILES, MODES, ROLES, TURTLE_STATE } from '../../shared/constants.js';
import {
  clamp,
  getBeachHeight,
  getWaterHeight,
  getWaveState,
  isInsideKelpBed,
  isInsideSeaOats,
  isInsideSeaweed,
  resolveObstacleCollision,
} from '../../shared/terrain.js';

export function spawnAiPredators(sim, playerList) {
  const humanRoles = new Set(playerList.map((p) => p.assignedRole));
  const isCoop = sim.settings.mode === MODES.COOP;
  const isSolo = playerList.length === 1;

  const specs = [
    { role: ROLES.SEAGULL, count: isCoop || isSolo ? 5 : humanRoles.has(ROLES.SEAGULL) ? 2 : 3 },
    { role: ROLES.CRAB, count: isCoop || isSolo ? 6 : humanRoles.has(ROLES.CRAB) ? 3 : 4 },
    { role: ROLES.RACCOON, count: isCoop || isSolo ? 3 : humanRoles.has(ROLES.RACCOON) ? 1 : 2 },
    { role: ROLES.SHARK, count: isCoop || isSolo ? 4 : humanRoles.has(ROLES.SHARK) ? 2 : 3 },
  ];

  // Keep the player's opening view clear of AI claws at shared burrows.
  const freeBurrows = sim.layout.burrows.filter(burrow =>
    !Array.from(sim.players.values()).some(player => player.role === ROLES.CRAB &&
      Math.hypot(player.x - burrow.x, player.z - burrow.z) < 45));
  let idx = 0;
  for (const s of specs) {
    const count = s.role === ROLES.CRAB ? Math.min(s.count, freeBurrows.length) : s.count;
    for (let k = 0; k < count; k++) {
      const corridorX = k < 2 ? -240 + sim.rng() * 480 : -460 + sim.rng() * 920;
      const ai = {
        id: `ai_${s.role}_${idx++}`,
        role: s.role,
        x: corridorX,
        y: s.role === ROLES.SEAGULL ? 115 + sim.rng() * 35 : 0,
        z: s.role === ROLES.SHARK ? 225 + k * 68 + sim.rng() * 28 : -220 + sim.rng() * 360,
        vx: 0,
        vz: 0,
        yaw: sim.rng() * Math.PI * 2,
        pitch: 0,
        state: 'patrol',
        timer: 1.0 + sim.rng() * 2.2,
        targetX: 0,
        targetZ: 0,
        eatLock: 0,
        carryingId: -1,
        carryTimer: 0,
        carryStruggle: 0,
        orbitAngle: (k / Math.max(1, s.count)) * Math.PI * 2 + sim.rng() * 0.5,
        orbitDir: k % 2 === 0 ? 1 : -1,
        homeBurrow: s.role === ROLES.CRAB ? freeBurrows[k] : null,
        patrolDir: k % 2 === 0 ? 1 : -1,
      };
      if (s.role === ROLES.CRAB) {
        ai.x = ai.homeBurrow.x + (sim.rng() - 0.5) * 35;
        ai.z = ai.homeBurrow.z + (sim.rng() - 0.5) * 35;
        ai.y = getBeachHeight(ai.x, ai.z, sim.layout) + 0.05;
      } else if (s.role === ROLES.RACCOON) {
        ai.z = -245 + k * 75 + sim.rng() * 40;
        ai.y = getBeachHeight(ai.x, ai.z, sim.layout) + 0.05;
      } else if (s.role === ROLES.SHARK) {
        ai.y = getWaterHeight(ai.x, ai.z, 0, sim.layout) - 3.6;
      }
      sim.aiPredators.push(ai);
    }
  }
}

export function finishAiCarryKill(sim, ai) {
  const tid = ai.carryingId;
  ai.carryingId = -1;
  ai.carryTimer = 0;
  ai.state = 'patrol';
  ai.eatLock = 2.0;
  ai.timer = 2.5;
  if (tid < 0) return;

  const hid = sim.humanTurtleMap.get(tid);
  const v = hid ? sim.players.get(hid) : null;
  sim.swarm.markDead(tid);
  if (v && !v.dead) {
    v.dead = true;
    v.state = TURTLE_STATE.DEAD;
    v.carryByRole = null;
    v.isSpectating = true;
    v.stats.caughtAtSec = Math.round(sim.matchTime);
    sim.io.to(sim.room.code).emit('game_event', {
      type: 'human_eliminated', x: v.x, y: v.y, z: v.z,
      predatorId: ai.id,
      predatorName: `Wild ${ai.role}`,
      victimId: v.id,
      victimName: v.name,
      turtleId: tid,
      turncoat: false,
    });
  } else if (!hid) {
    sim.aiDead++;
    sim.io.to(sim.room.code).emit('game_event', {
      type: 'wild_kill', x: sim.swarm.x[tid], y: sim.swarm.y[tid], z: sim.swarm.z[tid],
    });
    sim.swarm.applyScatterImpulse(sim.swarm.x[tid], sim.swarm.z[tid], 65, 44);
  }
}

/**
 * 100% Anti-ESP observable behavior targeting:
 * Predators NEVER check `isHuman` — they spot sprinting, splashing, flipped, loud, or isolated loner turtles!
 */
export function pickAiTarget(sim, x, z, maxDist, waterOnly) {
  for (const nr of sim.noiseRipples) {
    if (Math.hypot(nr.x - x, nr.z - z) < nr.radius * 1.1 + maxDist * 0.35) {
      if (!waterOnly || nr.z > 180) return { x: nr.x, z: nr.z, id: -1 };
    }
  }
  let best = null;
  let bestScore = maxDist;
  const count = sim.swarm.count;
  for (let i = 0; i < count; i++) {
    if (!sim.swarm.isAlive(i)) continue;
    const tz = sim.swarm.z[i];
    if (waterOnly && tz < 190) continue;
    const st = sim.swarm.state[i];
    if (st === TURTLE_STATE.EGG || st === TURTLE_STATE.DIVE || st === TURTLE_STATE.TUCK || st === TURTLE_STATE.CARRIED) continue;
    const tx = sim.swarm.x[i];
    const d = Math.hypot(tx - x, tz - z);
    if (d > maxDist) continue;
    if (isInsideSeaweed(tx, tz, sim.layout) || isInsideSeaOats(tx, tz, sim.layout)) continue;
    if (waterOnly && isInsideKelpBed(tx, tz, sim.layout)) continue;
    if (tz < -320 && sim.layout.nests.some((n) => Math.hypot(tx - n.x, tz - n.z) < n.radius * 0.78)) continue;

    let mult = 1.0;
    if (st === TURTLE_STATE.FLIPPED) mult *= 0.34;
    else if (st === TURTLE_STATE.SPRINT) mult *= 0.48;
    else if (st === TURTLE_STATE.SWIM) mult *= 0.62;

    if (d < bestScore / Math.max(0.2, mult * 0.56)) {
      if (sim.swarm.countNearbyPeers(i, 28, 3) < 3) mult *= 0.56;
    }

    const score = d * mult;
    if (score < bestScore) {
      bestScore = score;
      best = { x: tx, z: tz, id: i };
    }
  }
  return best;
}

export function aiPredatorBite(sim, ai, radius) {
  let bestIdx = -1;
  let bestD = radius;
  for (let i = 0; i < sim.swarm.count; i++) {
    if (!sim.swarm.isAlive(i)) continue;
    const st = sim.swarm.state[i];
    if (st === TURTLE_STATE.EGG || st === TURTLE_STATE.DIVE || st === TURTLE_STATE.CARRIED) continue;
    const d = Math.hypot(sim.swarm.x[i] - ai.x, sim.swarm.z[i] - ai.z);
    if (d < bestD) {
      bestD = d;
      bestIdx = i;
    }
  }
  if (bestIdx === -1) return;

  const i = bestIdx;
  const hid = sim.humanTurtleMap.get(i);
  if (hid) {
    const v = sim.players.get(hid);
    if (v && !v.dead && !v.survived && v.grabImmunity <= 0) {
      if (v.state === TURTLE_STATE.TUCK && ai.role === ROLES.SEAGULL) {
        v.grabImmunity = 1.8;
        v.stamina = Math.min(100, v.stamina + 18);
        sim.io.to(v.id).emit('game_event', { type: 'close_call', kind: 'tuck_deflect', x: v.x, z: v.z });
        return;
      }

      if (v.state === TURTLE_STATE.FLIPPED) {
        v.dead = true;
        v.state = TURTLE_STATE.DEAD;
        v.isSpectating = true;
        v.stats.caughtAtSec = Math.round(sim.matchTime);
        sim.swarm.markDead(i);
        sim.io.to(sim.room.code).emit('game_event', {
          type: 'human_eliminated', x: v.x, y: v.y, z: v.z,
          predatorId: ai.id,
          predatorName: ai.role === ROLES.SHARK ? 'Wild Blacktip Shark' : `Wild ${ai.role}`,
          victimId: v.id,
          victimName: v.name,
          turtleId: i,
          turncoat: false,
        });
        return;
      }

      if (ai.role === ROLES.SEAGULL || ai.role === ROLES.SHARK) {
        const profile = CARRY_PROFILES[ai.role] || CARRY_PROFILES.seagull;
        v.state = TURTLE_STATE.CARRIED;
        v.carryStruggle = 0;
        v.carryByRole = ai.role;
        sim.swarm.state[i] = TURTLE_STATE.CARRIED;
        ai.carryingId = i;
        ai.carryTimer = profile.durSec;
        ai.carryStruggle = 0;
        ai.state = 'carry';
        sim.io.to(sim.room.code).emit('game_event', {
          type: 'human_grabbed',
          predatorId: ai.id,
          predatorRole: ai.role,
          victimId: v.id,
          victimName: v.name,
          turtleId: i,
          x: v.x,
          z: v.z,
        });
        return;
      }

      v.state = TURTLE_STATE.FLIPPED;
      v.selfRightProg = 0;
      v.grabImmunity = 1.25;
      sim.swarm.state[i] = TURTLE_STATE.FLIPPED;
      sim._emitSafeGameEvent(
        { type: 'ai_knocked_flip', victimId: v.id, role: ai.role, x: v.x, z: v.z },
        { type: 'sand_puff', x: v.x, z: v.z }
      );
      return;
    }
  } else {
    if ((ai.role === ROLES.SEAGULL || ai.role === ROLES.CRAB) && sim.rng() < 0.5) {
      const profile = CARRY_PROFILES[ai.role] || CARRY_PROFILES.seagull;
      sim.swarm.state[i] = TURTLE_STATE.CARRIED;
      ai.carryingId = i;
      ai.carryTimer = profile.durSec;
      ai.carryStruggle = 0;
      ai.state = 'carry';
      return;
    }
    sim.swarm.markDead(i);
    sim.aiDead++;
    sim.io.to(sim.room.code).emit('game_event', {
      type: 'wild_kill', x: sim.swarm.x[i], y: sim.swarm.y[i], z: sim.swarm.z[i],
    });
    sim.swarm.applyScatterImpulse(sim.swarm.x[i], sim.swarm.z[i], 65, 44);
  }
}

export function stepAiPredators(sim, dt) {
  if (sim.matchTime < BALANCE.PREDATOR_ENTRY_DELAY_SEC * 0.65) return;

  for (const ai of sim.aiPredators) {
    if (ai.carryingId >= 0) {
      ai.carryTimer -= dt;
      if (ai.role === ROLES.SEAGULL) {
        ai.vx = Math.sin(ai.yaw) * 48;
        ai.vz = Math.cos(ai.yaw) * 48;
        ai.x = clamp(ai.x + ai.vx * dt, -560, 560);
        ai.z = clamp(ai.z + ai.vz * dt, -360, 320);
        ai.y = Math.min(135, ai.y + 32 * dt);
      } else if (ai.role === ROLES.CRAB && ai.homeBurrow) {
        const dx = ai.homeBurrow.x - ai.x;
        const dz = ai.homeBurrow.z - ai.z;
        const d = Math.hypot(dx, dz) || 1;
        ai.vx = (dx / d) * 34;
        ai.vz = (dz / d) * 34;
        ai.x = clamp(ai.x + ai.vx * dt, -560, 560);
        ai.z = clamp(ai.z + ai.vz * dt, -340, 210);
        ai.y = getBeachHeight(ai.x, ai.z, sim.layout) + 0.05;
        ai.yaw = Math.atan2(ai.vx, ai.vz) + Math.PI / 2;
      } else if (ai.role === ROLES.SHARK) {
        // Thrashing pelagic shark carry circle beneath the waves!
        ai.yaw += dt * 1.45;
        ai.vx = Math.sin(ai.yaw) * 58;
        ai.vz = Math.cos(ai.yaw) * 58;
        ai.x = clamp(ai.x + ai.vx * dt, -560, 560);
        ai.z = clamp(ai.z + ai.vz * dt, 220, 675);
        const wy = getWaterHeight(ai.x, ai.z, sim.matchTime, sim.layout);
        ai.y = Math.max(getBeachHeight(ai.x, ai.z, sim.layout) + 3.0, wy - 4.2);
      }

      const tid = ai.carryingId;
      const hid = sim.humanTurtleMap.get(tid);
      if (hid) {
        const victim = sim.players.get(hid);
        if (!victim || victim.dead || victim.state !== TURTLE_STATE.CARRIED) {
          ai.carryingId = -1;
          ai.carryTimer = 0;
          ai.state = 'patrol';
        } else {
          victim.x = ai.role === ROLES.SHARK ? ai.x + Math.sin(ai.yaw) * 14 : ai.x;
          victim.y = ai.role === ROLES.SEAGULL ? ai.y - 4.5 : ai.role === ROLES.SHARK ? ai.y - 0.8 : ai.y + 1.2;
          victim.z = ai.role === ROLES.SHARK ? ai.z + Math.cos(ai.yaw) * 14 : ai.z;
          sim.swarm.x[tid] = victim.x;
          sim.swarm.y[tid] = victim.y;
          sim.swarm.z[tid] = victim.z;
          if (ai.carryTimer <= 0) finishAiCarryKill(sim, ai);
        }
      } else if (!sim.swarm.isAlive(tid) || sim.swarm.state[tid] !== TURTLE_STATE.CARRIED) {
        ai.carryingId = -1;
        ai.carryTimer = 0;
        ai.state = 'patrol';
      } else {
        sim.swarm.x[tid] = ai.x;
        sim.swarm.y[tid] = ai.role === ROLES.SEAGULL ? ai.y - 4.5 : ai.y + 1.2;
        sim.swarm.z[tid] = ai.z;
        const profile = CARRY_PROFILES[ai.role] || CARRY_PROFILES.seagull;
        ai.carryStruggle += profile.aiEscapeRate * (0.7 + sim.rng() * 0.6) * dt;
        if (ai.carryStruggle >= 1) {
          sim.swarm.state[tid] = TURTLE_STATE.CRAWL;
          sim.swarm.y[tid] = getBeachHeight(ai.x, ai.z, sim.layout) + 0.35;
          ai.carryingId = -1;
          ai.carryTimer = 0;
          ai.carryStruggle = 0;
          ai.state = 'patrol';
          ai.eatLock = 1.6;
          sim.io.to(sim.room.code).emit('game_event', {
            type: 'carry_escaped',
            predatorId: ai.id,
            turtleId: tid,
            x: ai.x,
            z: ai.z,
          });
        } else if (
          ai.carryTimer <= 0 ||
          (ai.role === ROLES.CRAB && ai.homeBurrow && Math.hypot(ai.x - ai.homeBurrow.x, ai.z - ai.homeBurrow.z) < ai.homeBurrow.radius + 14)
        ) {
          finishAiCarryKill(sim, ai);
        }
      }
      continue;
    }

    if (ai.eatLock > 0) {
      ai.eatLock -= dt;
      ai.vx *= Math.max(0, 1 - dt * 5);
      ai.vz *= Math.max(0, 1 - dt * 5);
      continue;
    }
    ai.timer -= dt;

    if (ai.role === ROLES.SEAGULL) {
      ai.orbitAngle += ai.orbitDir * dt * 0.62;
      if (ai.state === 'retreat') {
        ai.y += 48 * dt;
        ai.z += 32 * dt;
        if (ai.timer <= 0) ai.state = 'patrol';
        continue;
      }
      if (ai.state === 'patrol') {
        const vx = Math.cos(ai.orbitAngle) * 84;
        const vz = Math.sin(ai.orbitAngle) * 66;
        ai.vx = vx;
        ai.vz = vz;
        ai.x = clamp(ai.x + vx * dt, -560, 560);
        ai.z = clamp(ai.z + vz * dt, -360, 540);
        ai.y += (108 - ai.y) * Math.min(1, dt * 2.8);
        ai.yaw = Math.atan2(vx, vz);
        if (ai.timer <= 0) {
          const target = pickAiTarget(sim, ai.x, ai.z, 350, false);
          if (target) {
            ai.state = 'telegraph';
            ai.targetX = target.x;
            ai.targetZ = target.z;
            ai.targetId = target.id;
            ai.timer = 0.62;
            sim.io.to(sim.room.code).emit('game_event', {
              type: 'predator_telegraph',
              role: ROLES.SEAGULL,
              x: target.x,
              z: target.z,
            });
          } else {
            ai.timer = 1.6;
          }
        }
      } else if (ai.state === 'telegraph') {
        if (ai.targetId >= 0 && sim.swarm.isAlive(ai.targetId)) {
          ai.targetX += (sim.swarm.x[ai.targetId] - ai.targetX) * Math.min(1, dt * 3.5);
          ai.targetZ += (sim.swarm.z[ai.targetId] - ai.targetZ) * Math.min(1, dt * 3.5);
        }
        const dx = ai.targetX - ai.x;
        const dz = ai.targetZ - ai.z;
        const d = Math.hypot(dx, dz) || 1;
        ai.vx = (dx / d) * 76;
        ai.vz = (dz / d) * 76;
        ai.x += ai.vx * dt;
        ai.z += ai.vz * dt;
        ai.y -= 34 * dt;
        ai.yaw = Math.atan2(dx, dz);
        if (ai.timer <= 0) {
          ai.state = 'dive';
          ai.timer = 1.45;
        }
      } else if (ai.state === 'dive') {
        const dx = ai.targetX - ai.x;
        const dz = ai.targetZ - ai.z;
        const d = Math.hypot(dx, dz) || 1;
        ai.vx = (dx / d) * 158;
        ai.vz = (dz / d) * 158;
        ai.x += (dx / d) * Math.min(d, 158 * dt);
        ai.z += (dz / d) * Math.min(d, 158 * dt);
        const groundY = getBeachHeight(ai.x, ai.z, sim.layout) + 4;
        ai.y += (groundY - ai.y) * Math.min(1, dt * 5.8);
        ai.yaw = Math.atan2(dx, dz);
        if (d < 16 || ai.timer <= 0) {
          aiPredatorBite(sim, ai, 22);
          if (ai.carryingId < 0) {
            ai.state = 'patrol';
            ai.timer = 2.0 + sim.rng() * 1.8;
            ai.eatLock = 1.4;
          }
        }
      }
    } else if (ai.role === ROLES.CRAB) {
      const target = pickAiTarget(sim, ai.x, ai.z, 210, false);
      if (ai.state === 'telegraph') {
        ai.vx = 0;
        ai.vz = 0;
        if (ai.timer <= 0) {
          ai.state = 'lunge';
          ai.timer = 1.5;
        }
      } else if (ai.state === 'lunge') {
        // Commit lunge along locked target vector so players can genuinely juke it!
        const dx = ai.targetX - ai.x;
        const dz = ai.targetZ - ai.z;
        const d = Math.hypot(dx, dz) || 1;
        ai.vx = (dx / d) * 78;
        ai.vz = (dz / d) * 78;
        ai.x += (dx / d) * Math.min(d, 78 * dt);
        ai.z += (dz / d) * Math.min(d, 78 * dt);
        resolveObstacleCollision(ai, 5.5, sim.layout);
        ai.yaw = Math.atan2(dx, dz) + Math.PI / 2;
        if (d < 15 || ai.timer <= 0) {
          if (d < 18) aiPredatorBite(sim, ai, 18);
          ai.state = 'patrol';
          ai.eatLock = 1.6;
          ai.timer = 1.1;
        }
      } else if (target && ai.timer <= 0) {
        ai.state = 'telegraph';
        ai.targetX = target.x;
        ai.targetZ = target.z;
        ai.yaw = Math.atan2(target.x - ai.x, target.z - ai.z);
        ai.timer = 0.38;
        sim.io.to(sim.room.code).emit('game_event', {
          type: 'predator_telegraph',
          role: ROLES.CRAB,
          x: ai.x,
          z: ai.z,
        });
      } else {
        ai.state = 'patrol';
        const bx = ai.homeBurrow.x + Math.sin(sim.matchTime * 0.85 + ai.orbitAngle) * 78;
        const bz = ai.homeBurrow.z + Math.cos(sim.matchTime * 0.62 + ai.orbitAngle) * 52;
        const dx = bx - ai.x;
        const dz = bz - ai.z;
        const d = Math.hypot(dx, dz) || 1;
        ai.vx = (dx / d) * 40;
        ai.vz = (dz / d) * 40;
        ai.x += ai.vx * dt;
        ai.z += ai.vz * dt;
        resolveObstacleCollision(ai, 5.5, sim.layout);
        ai.yaw = Math.atan2(dx, dz) + Math.PI / 2;
      }
      ai.y = getBeachHeight(ai.x, ai.z, sim.layout) + 0.05;
    } else if (ai.role === ROLES.RACCOON) {
      const target = pickAiTarget(sim, ai.x, ai.z, 235, false);
      if (target) {
        const dx = target.x - ai.x;
        const dz = target.z - ai.z;
        const d = Math.hypot(dx, dz) || 1;
        ai.vx = (dx / d) * 56;
        ai.vz = (dz / d) * 56;
        ai.x += (dx / d) * Math.min(d, 56 * dt);
        ai.z += (dz / d) * Math.min(d, 56 * dt);
        resolveObstacleCollision(ai, 6.5, sim.layout);
        ai.yaw = Math.atan2(dx, dz);
        if (d < 16) {
          aiPredatorBite(sim, ai, 17);
          ai.eatLock = 1.9;
        }
      } else {
        const vx = ai.patrolDir * 36;
        const vz = Math.sin(sim.matchTime * 0.55 + ai.orbitAngle) * 18;
        ai.vx = vx;
        ai.vz = vz;
        ai.x += vx * dt;
        ai.z += vz * dt;
        if (ai.x < -480) ai.patrolDir = 1;
        else if (ai.x > 480) ai.patrolDir = -1;
        resolveObstacleCollision(ai, 6.5, sim.layout);
        ai.yaw = Math.atan2(vx, vz);
        for (const sw of sim.layout.seaweeds) {
          if (sw.scatteredTimer <= 0 && Math.hypot(sw.x - ai.x, sw.z - ai.z) < sw.radius + 14) {
            sw.scatteredTimer = 14;
            sim.swarm.applyScatterImpulse(sw.x, sw.z, 65, 42);
            sim.io.to(sim.room.code).emit('game_event', { type: 'seaweed_flushed', id: sw.id, x: sw.x, z: sw.z });
            break;
          }
        }
      }
      ai.z = clamp(ai.z, -350, 110);
      ai.y = getBeachHeight(ai.x, ai.z, sim.layout) + 0.05;
    } else if (ai.role === ROLES.SHARK) {
      const wave = getWaveState(sim.matchTime, ai.x);
      const target = pickAiTarget(sim, ai.x, ai.z, 420, true);
      if (ai.state === 'telegraph') {
        if (!target) {
          ai.state = 'patrol';
          ai.timer = 0.8;
        } else {
          ai.targetX = target.x;
          ai.targetZ = target.z;
          const dx = target.x - ai.x;
          const dz = target.z - ai.z;
          const d = Math.hypot(dx, dz) || 1;
          ai.vx = (dx / d) * 62;
          ai.vz = (dz / d) * 62;
          ai.x += ai.vx * dt;
          ai.z += ai.vz * dt;
          ai.yaw = Math.atan2(dx, dz);
          if (ai.timer <= 0) {
            ai.state = 'lunge';
            ai.timer = 2.0;
          }
        }
      } else if (ai.state === 'lunge') {
        // Commit Shark breach/lunge along locked telegraph vector so diving or sidestepping dodges cleanly!
        const dx = ai.targetX - ai.x;
        const dz = ai.targetZ - ai.z;
        const d = Math.hypot(dx, dz) || 1;
        ai.vx = (dx / d) * 108;
        ai.vz = (dz / d) * 108;
        ai.x += (dx / d) * Math.min(d, 108 * dt);
        ai.z += (dz / d) * Math.min(d, 108 * dt);
        ai.yaw = Math.atan2(dx, dz);
        if (d < 20 || ai.timer <= 0) {
          if (d < 22) aiPredatorBite(sim, ai, 22);
          ai.state = 'patrol';
          ai.eatLock = 2.2;
          ai.timer = 1.4;
        }
      } else if (target && ai.timer <= 0) {
        ai.state = 'telegraph';
        ai.targetX = target.x;
        ai.targetZ = target.z;
        ai.timer = 1.05; // Readable JAWS stalking telegraph so turtles can spot the fin & dive!
        sim.io.to(sim.room.code).emit('game_event', {
          type: 'predator_telegraph',
          role: ROLES.SHARK,
          x: ai.x,
          z: ai.z,
        });
      } else {
        ai.state = 'patrol';
        const vx = Math.sin(sim.matchTime * 0.48 + ai.orbitAngle) * 78;
        const vz = Math.cos(sim.matchTime * 0.32 + ai.orbitAngle) * 20;
        ai.vx = vx;
        ai.vz = vz;
        ai.x = clamp(ai.x + vx * dt, -560, 560);
        ai.z += vz * dt;
        ai.yaw = Math.atan2(vx, vz);
      }
      ai.z = clamp(ai.z, Math.max(195, wave.swashZ + 28), 675);
      const waterY = getWaterHeight(ai.x, ai.z, sim.matchTime, sim.layout);
      const floorY = getBeachHeight(ai.x, ai.z, sim.layout) + 2.4;
      // Keep surface-prowling shark dorsal fin prominently slicing the moonlight waves!
      ai.y = Math.max(floorY, waterY - 2.3);
    }
  }
}
