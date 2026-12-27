import {
  BALANCE,
  CARRY_PROFILES,
  HISTORY_TICKS,
  MAX_REWIND_MS,
  MODES,
  ROLES,
  TICK_RATE,
  TURTLE_STATE,
  WORLD,
} from '../../shared/constants.js';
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

function distPointToSegment2D(px, pz, ax, az, bx, bz) {
  const abx = bx - ax;
  const abz = bz - az;
  const denom = abx * abx + abz * abz;
  const t = denom > 0.0001 ? clamp(((px - ax) * abx + (pz - az) * abz) / denom, 0, 1) : 0;
  return Math.hypot(px - (ax + abx * t), pz - (az + abz * t));
}

export function spawnPredatorActor(sim, actor, role) {
  actor.role = role;
  actor.vx = 0;
  actor.vy = 0;
  actor.vz = 0;
  actor.diving = false;
  actor.diveTimer = 0;
  actor.ambushTime = actor.chaseTimer = actor.breachTimer = 0;
  actor.burrowed = false;
  actor.carryingId = -1;
  actor.carryingIsHuman = false;
  actor.carryTimer = 0;
  actor.eatLockTimer = 0;
  actor.stuffedTimer = 0;
  actor.bellyPips = 0;
  actor.bellyDecayTimer = 0;
  actor.lungeTimer = 0;
  actor.diveEnergy = 0;
  actor.submerged = false;
  actor.scaredTimer = 0;

  if (role === ROLES.SEAGULL) {
    actor.x = -220 + sim.rng() * 440;
    actor.z = -170 + sim.rng() * 190;
    actor.y = getBeachHeight(actor.x, actor.z, sim.layout) + 92;
    actor.yaw = Math.PI * 0.85;
  } else if (role === ROLES.CRAB) {
    const available = sim.layout.burrows.filter(burrow =>
      !Array.from(sim.players.values()).some(other => other.role === ROLES.CRAB &&
        Math.hypot(other.x - burrow.x, other.z - burrow.z) < 45));
    const burrows = available.length ? available : sim.layout.burrows;
    const burrow = burrows[Math.floor(sim.rng() * burrows.length)];
    actor.x = burrow.x;
    // Start on the dry approach, clear of the steep crater and facing the nests.
    actor.z = burrow.z - burrow.radius * 2.4;
    resolveObstacleCollision(actor, 5.5, sim.layout);
    actor.y = getBeachHeight(actor.x, actor.z, sim.layout) + 0.05;
    actor.yaw = Math.PI;
  } else if (role === ROLES.RACCOON) {
    actor.x = -240 + sim.rng() * 480;
    actor.z = -245;
    actor.y = getBeachHeight(actor.x, actor.z, sim.layout) + 0.05;
    actor.yaw = Math.PI;
  } else if (role === ROLES.SHARK) {
    actor.x = -240 + sim.rng() * 480;
    actor.z = 365;
    actor.y = Math.max(
      getBeachHeight(actor.x, actor.z, sim.layout) + 4.8,
      getWaterHeight(actor.x, actor.z, sim.matchTime, sim.layout) - 5.0
    );
    actor.yaw = Math.PI;
  }
  actor.input.yaw = actor.yaw;
}

export function emitCrabSeismicSense(sim, a) {
  const inHomeBurrow = sim.layout.burrows.some((b) => Math.hypot(b.x - a.x, b.z - a.z) < b.radius + 14);
  const senseRange = inHomeBurrow ? 290 : 200;
  const pings = [];
  for (const nr of sim.noiseRipples) {
    if (Math.hypot(nr.x - a.x, nr.z - a.z) < senseRange + 60) {
      pings.push({ x: nr.x, z: nr.z, strength: nr.loud ? 1.0 : 0.78 });
    }
  }
  for (const other of sim.players.values()) {
    if (other.role !== ROLES.TURTLE || other.dead || other.survived) continue;
    if (other.state === TURTLE_STATE.TUCK || other.state === TURTLE_STATE.PAUSE || other.state === TURTLE_STATE.EGG) continue;
    const d = Math.hypot(other.x - a.x, other.z - a.z);
    if (d < senseRange) {
      pings.push({ x: other.x, z: other.z, strength: other.state === TURTLE_STATE.SPRINT ? 1.0 : 0.65 });
    }
  }
  const stride = 7;
  const off = sim.tick % stride;
  let decoys = 0;
  for (let i = off; i < sim.swarm.count && decoys < 4; i += stride) {
    if (sim.swarm.isHuman[i] || !sim.swarm.isAlive(i)) continue;
    const st = sim.swarm.state[i];
    if (st === TURTLE_STATE.TUCK || st === TURTLE_STATE.PAUSE || st === TURTLE_STATE.EGG) continue;
    if (Math.hypot(sim.swarm.x[i] - a.x, sim.swarm.z[i] - a.z) < senseRange) {
      pings.push({ x: sim.swarm.x[i], z: sim.swarm.z[i], strength: st === TURTLE_STATE.SPRINT ? 0.9 : 0.55 });
      decoys++;
    }
  }
  if (pings.length > 0) {
    sim.io.to(a.id).emit('sense_pings', { role: ROLES.CRAB, pings, silent: true });
  }
}

export function handlePredatorAbility(sim, a) {
  if (a.abilityCooldown > 0 || a.stuffedTimer > 0) return;

  if (a.role === ROLES.SEAGULL) {
    a.abilityCooldown = 8.5;
    const sx = clamp(a.x + Math.sin(a.yaw) * 75, WORLD.MIN_X + 20, WORLD.MAX_X - 20);
    const sz = clamp(a.z + Math.cos(a.yaw) * 75, WORLD.MIN_Z + 20, WORLD.MAX_Z - 20);
    sim.swarm.applyScatterImpulse(sx, sz, 210, 62);
    sim.io.to(sim.room.code).emit('game_event', {
      type: 'gull_screech',
      actorId: a.id,
      x: sx,
      y: a.y,
      z: sz,
    });
  } else if (a.role === ROLES.CRAB) {
    const wave = getWaveState(sim.matchTime, a.x);
    if (!a.burrowed && (a.carryingId >= 0 || a.z > wave.swashZ + 8)) return;
    a.ambushTime = 0;
    a.burrowed = !a.burrowed;
    a.abilityCooldown = 0.7;
    a.burrowSenseTimer = a.burrowed ? 0.25 : 0;
    sim.io.to(sim.room.code).emit('game_event', {
      type: 'crab_burrow',
      actorId: a.id,
      burrowed: a.burrowed,
      x: a.x,
      z: a.z,
    });
  } else if (a.role === ROLES.RACCOON) {
    a.abilityCooldown = 6.5;
    a.senseTimer = 0.45;
    const pings = [];
    for (const nr of sim.noiseRipples) {
      if (Math.hypot(nr.x - a.x, nr.z - a.z) < 420) {
        pings.push({ x: nr.x, z: nr.z, strength: nr.loud ? 1.0 : 0.8 });
      }
    }
    for (const other of sim.players.values()) {
      if (other.role !== ROLES.TURTLE || other.dead || other.survived) continue;
      if (other.state === TURTLE_STATE.TUCK || other.state === TURTLE_STATE.EGG || other.state === TURTLE_STATE.PAUSE) continue;
      if (other.z > 210) continue;
      const d = Math.hypot(other.x - a.x, other.z - a.z);
      const rustlingCover = isInsideSeaweed(other.x, other.z, sim.layout) && Math.hypot(other.vx, other.vz) > 1.5;
      if (d < 360 && (other.state === TURTLE_STATE.SPRINT || other.state === TURTLE_STATE.CRAWL || rustlingCover || other.voiceSnr > 10)) {
        pings.push({ x: other.x, z: other.z, strength: other.state === TURTLE_STATE.SPRINT || rustlingCover ? 1.0 : 0.75 });
      }
    }
    let decoys = 0;
    const start = (sim.tick * 13) % Math.max(1, sim.swarm.count);
    for (let k = 0; k < sim.swarm.count && decoys < 4; k += 11) {
      const i = (start + k) % sim.swarm.count;
      if (sim.swarm.isHuman[i] || !sim.swarm.isAlive(i)) continue;
      const st = sim.swarm.state[i];
      if (st === TURTLE_STATE.EGG || st === TURTLE_STATE.TUCK || st === TURTLE_STATE.PAUSE || sim.swarm.z[i] > 210) continue;
      if (Math.hypot(sim.swarm.x[i] - a.x, sim.swarm.z[i] - a.z) < 320) {
        pings.push({ x: sim.swarm.x[i], z: sim.swarm.z[i], strength: 0.7 });
        decoys++;
      }
    }
    sim.io.to(a.id).emit('sense_pings', { role: ROLES.RACCOON, pings, originX: a.x, originZ: a.z });
  } else if (a.role === ROLES.SHARK) {
    a.abilityCooldown = 6.0;
    a.senseTimer = 0.55;
    a.chaseTimer = 3.5; // Blood-in-the-water hunting speed surge!
    const wave = getWaveState(sim.matchTime, a.x);
    const minWaterZ = wave.swashZ - 12;
    const pings = [];
    for (const other of sim.players.values()) {
      if (other.role !== ROLES.TURTLE || other.dead || other.survived) continue;
      if (other.z < minWaterZ) continue;
      if (Math.hypot(other.x - a.x, other.z - a.z) < 560) {
        pings.push({
          x: other.x,
          z: other.z,
          strength: other.state === TURTLE_STATE.DIVE ? 0.65 : 1.0,
          diving: other.state === TURTLE_STATE.DIVE,
        });
      }
    }
    let decoys = 0;
    const start = (sim.tick * 17) % Math.max(1, sim.swarm.count);
    for (let k = 0; k < sim.swarm.count && decoys < 6; k += 7) {
      const i = (start + k) % sim.swarm.count;
      if (sim.swarm.isHuman[i] || !sim.swarm.isAlive(i)) continue;
      if (sim.swarm.z[i] < minWaterZ) continue;
      const st = sim.swarm.state[i];
      if (st === TURTLE_STATE.EGG) continue;
      if (Math.hypot(sim.swarm.x[i] - a.x, sim.swarm.z[i] - a.z) < 520) {
        pings.push({
          x: sim.swarm.x[i],
          z: sim.swarm.z[i],
          strength: st === TURTLE_STATE.DIVE ? 0.5 : 0.85,
          diving: st === TURTLE_STATE.DIVE,
        });
        decoys++;
      }
    }
    sim.io.to(a.id).emit('sense_pings', { role: ROLES.SHARK, pings, originX: a.x, originZ: a.z });
  }
}

export function handlePredatorClamp(sim, a) {
  if (a.carryingId < 0 || a.clampCooldown > 0) return;
  const profile = CARRY_PROFILES[a.role] || CARRY_PROFILES.seagull;
  a.clampCooldown = BALANCE.CARRY_CLAMP_CD_SEC;
  a.snapTimer = 0.28;
  a.carryTimer = Math.max(0.15, a.carryTimer - profile.clampTimeCut);

  const victimId = a.carryingIsHuman ? sim.humanTurtleMap.get(a.carryingId) : null;
  const victim = victimId ? sim.players.get(victimId) : null;
  if (victim) {
    victim.carryStruggle = Math.max(0, victim.carryStruggle - profile.clampKnockback);
    a.preyStruggle = victim.carryStruggle;
  } else {
    a.preyStruggle = Math.max(0, (a.preyStruggle || 0) - profile.clampKnockback * 1.15);
  }

  sim.io.to(sim.room.code).emit('game_event', {
    type: 'carry_clamp',
    actorId: a.id,
    predatorId: a.id,
    victimId: victim?.id || null,
    role: a.role,
    predatorRole: a.role,
    x: a.x,
    z: a.z,
  });
}

export function stepPredatorCarry(sim, a, dt) {
  if (a.carryingId < 0) return;
  const profile = CARRY_PROFILES[a.role] || CARRY_PROFILES.seagull;

  // Shark Deep Drag drains kill timer 1.35x faster!
  const drainMult = a.role === ROLES.SHARK && a.submerged ? 1.35 : 1.0;
  a.carryTimer -= dt * drainMult;

  // Position carried hatchling visibly in jaws/claws/talons
  let cx = a.x;
  let cy = a.y;
  let cz = a.z;
  if (a.role === ROLES.SEAGULL) {
    cx = a.x + Math.sin(a.yaw) * 2.0;
    cy = a.y - 4.8;
    cz = a.z + Math.cos(a.yaw) * 2.0;
  } else if (a.role === ROLES.CRAB) {
    cx = a.x + Math.sin(a.yaw) * 7.4;
    cy = a.y + 3.6;
    cz = a.z + Math.cos(a.yaw) * 7.4;
  } else if (a.role === ROLES.RACCOON) {
    cx = a.x + Math.sin(a.yaw) * 14.0;
    cy = a.y + 6.0;
    cz = a.z + Math.cos(a.yaw) * 14.0;
  } else {
    cx = a.x + Math.sin(a.yaw) * 16.5;
    cy = a.y - 1.0;
    cz = a.z + Math.cos(a.yaw) * 16.5;
  }

  const victimId = a.carryingIsHuman ? sim.humanTurtleMap.get(a.carryingId) : null;
  const victim = victimId ? sim.players.get(victimId) : null;
  if (victim) {
    victim.x = cx;
    victim.y = cy;
    victim.z = cz;
    a.preyStruggle = victim.carryStruggle;
  } else {
    // Feisty AI turtle actively wriggles free unless predator clamps / climbs high / drags deep!
    let mod = 1.0;
    if (a.role === ROLES.SEAGULL) {
      const surfY = Math.max(getBeachHeight(a.x, a.z, sim.layout), getWaterHeight(a.x, a.z, sim.matchTime, sim.layout));
      if (a.y - surfY > 65) mod = 0.62;
    } else if (a.role === ROLES.SHARK && a.submerged) {
      mod = 0.58;
    }
    a.preyStruggle = Math.min(1, (a.preyStruggle || 0) + dt * profile.aiEscapeRate * mod);
    if (a.preyStruggle >= 1) {
      const tid = a.carryingId;
      a.carryingId = -1;
      a.carryingIsHuman = false;
      a.carryTimer = 0;
      a.preyStruggle = 0;
      a.eatLockTimer = 1.4;
      const wv = getWaveState(sim.matchTime, cx);
      const inW = cz >= wv.swashZ + 20;
      sim.swarm.x[tid] = cx;
      sim.swarm.z[tid] = cz;
      sim.swarm.y[tid] = inW ? getWaterHeight(cx, cz, sim.matchTime, sim.layout) - 0.55 : getBeachHeight(cx, cz, sim.layout) + 0.4;
      sim.swarm.state[tid] = inW ? TURTLE_STATE.SWIM : TURTLE_STATE.PANIC;
      sim.swarm.timer[tid] = 1.6;
      sim.io.to(sim.room.code).emit('game_event', { type: 'carry_escaped', role: a.role, x: cx, z: cz });
      return;
    }
  }

  sim.swarm.x[a.carryingId] = cx;
  sim.swarm.y[a.carryingId] = cy;
  sim.swarm.z[a.carryingId] = cz;

  // Ghost Crab signature lockdown: dragging prey into ANY sand burrow finishes the kill instantly!
  if (a.role === ROLES.CRAB) {
    const inBurrow = sim.layout.burrows.some((b) => Math.hypot(b.x - a.x, b.z - a.z) < b.radius + 18);
    if (inBurrow) {
      a.carryTimer = 0;
    }
  }

  if (a.carryTimer <= 0) finishCarryKill(sim, a);
}

export function handlePredatorGrabAttempt(sim, a, payload = {}) {
  if (sim.matchTime < BALANCE.PREDATOR_ENTRY_DELAY_SEC && sim.players.size > 1) return;
  if (a.carryingId >= 0) {
    handlePredatorClamp(sim, a);
    return;
  }
  if (a.eatLockTimer > 0 || a.stuffedTimer > 0 || a.grabCooldown > 0) return;

  if (a.role === ROLES.SEAGULL) {
    const surfaceAtGull = Math.max(
      getBeachHeight(a.x, a.z, sim.layout),
      getWaterHeight(a.x, a.z, sim.matchTime, sim.layout)
    );
    if (a.y > surfaceAtGull + 54) {
      if (!payload.autoSkim) {
        sim.io.to(a.id).emit('game_event', {
          type: 'grab_miss',
          actorId: a.id,
          role: a.role,
          x: a.x,
          z: a.z,
          reason: 'too_high',
        });
      }
      return;
    }
  }

  const underwaterStrike = a.role === ROLES.SHARK && a.submerged;
  const wasBurrowed = a.role === ROLES.CRAB && a.burrowed;
  const charged = wasBurrowed && a.ambushTime >= 1.25;
  const isAutoSkim = Boolean(payload.autoSkim);
  if (!isAutoSkim) {
    a.ambushTime = 0;
    a.grabCooldown = a.role === ROLES.CRAB ? 1.1 : a.role === ROLES.SHARK ? 0.95 : 0.85;
    a.burrowed = false;
    a.snapTimer = 0.35;
  }

  if (a.role === ROLES.CRAB) {
    a.lungeTimer = wasBurrowed ? 0.30 : 0.22;
    a.lungeSpeed = charged ? 190 : wasBurrowed ? 158 : 122;
    a.vx = Math.sin(a.yaw) * a.lungeSpeed;
    a.vz = Math.cos(a.yaw) * a.lungeSpeed;
    if (wasBurrowed) {
      sim.io.to(sim.room.code).emit('game_event', { type: 'crab_ambush', actorId: a.id, x: a.x, z: a.z });
    }
  } else if (a.role === ROLES.RACCOON) {
    a.lungeTimer = 0.24;
    a.lungeSpeed = 94;
    a.vx = Math.sin(a.yaw) * a.lungeSpeed;
    a.vz = Math.cos(a.yaw) * a.lungeSpeed;
  } else if (a.role === ROLES.SHARK) {
    a.lungeTimer = 0.42;
    a.lungeSpeed = 148;
    a.vx = Math.sin(a.yaw) * a.lungeSpeed;
    a.vz = Math.cos(a.yaw) * a.lungeSpeed;
    if (a.submerged) {
      a.breachTimer = 0.65;
      a.breachDepth = a.y - getWaterHeight(a.x, a.z, sim.matchTime, sim.layout);
      a.submerged = false;
      a.vy = 28;
    }
  }

  const reqMs = clamp(Number(payload.rewindMs) || 0, 0, MAX_REWIND_MS);
  const ticksBack = Math.min(HISTORY_TICKS - 1, Math.round((reqMs / 1000) * TICK_RATE));
  const slot = (sim.historyHead - ticksBack + HISTORY_TICKS) % HISTORY_TICKS;
  const hX = sim.histX[slot];
  const hZ = sim.histZ[slot];

  const maxOffset = a.role === ROLES.SHARK ? 30 : 22;
  const maxLunge = a.role === ROLES.SHARK ? 52 : wasBurrowed ? 48 : 40;
  let sx = Number.isFinite(payload.startX) ? payload.startX : a.x + (a.role === ROLES.SHARK ? Math.sin(a.yaw) * 10 : 0);
  let sz = Number.isFinite(payload.startZ) ? payload.startZ : a.z + (a.role === ROLES.SHARK ? Math.cos(a.yaw) * 10 : 0);
  const ds = Math.hypot(sx - a.x, sz - a.z);
  if (ds > maxOffset) {
    sx = a.x + ((sx - a.x) / ds) * maxOffset;
    sz = a.z + ((sz - a.z) / ds) * maxOffset;
  }
  let ex = Number.isFinite(payload.endX) ? payload.endX : sx + Math.sin(a.yaw) * (a.role === ROLES.SHARK ? 34 : 28);
  let ez = Number.isFinite(payload.endZ) ? payload.endZ : sz + Math.cos(a.yaw) * (a.role === ROLES.SHARK ? 34 : 28);
  if (charged) {
    ex = sx + Math.sin(a.yaw) * maxLunge;
    ez = sz + Math.cos(a.yaw) * maxLunge;
  }
  const de = Math.hypot(ex - sx, ez - sz);
  if (de > maxLunge) {
    ex = sx + ((ex - sx) / de) * maxLunge;
    ez = sz + ((ez - sz) / de) * maxLunge;
  }

  const baseRadius =
    a.role === ROLES.SEAGULL ? 30 : a.role === ROLES.SHARK ? 34 : a.role === ROLES.CRAB ? (wasBurrowed ? 30 : 24) : 26;
  const waveAtPred = a.role === ROLES.SHARK ? getWaveState(sim.matchTime, a.x) : null;

  let bestId = -1;
  let bestDist = baseRadius;
  for (let i = 0; i < sim.swarm.count; i++) {
    if (!sim.swarm.isAlive(i)) continue;
    const st = sim.swarm.state[i];
    if (st === TURTLE_STATE.EGG || st === TURTLE_STATE.CARRIED) continue;
    if (st === TURTLE_STATE.DIVE && !underwaterStrike) continue;
    const playerId = sim.humanTurtleMap.get(i);
    if (playerId) {
      const victim = sim.players.get(playerId);
      if (!victim || victim.dead || victim.survived || victim.grabImmunity > 0) continue;
    }

    const tx = hX[i];
    const tz = hZ[i];
    if (a.role === ROLES.SHARK && tz < waveAtPred.swashZ - 6) continue;
    if (a.role === ROLES.SEAGULL && (isInsideSeaweed(tx, tz, sim.layout) || isInsideSeaOats(tx, tz, sim.layout))) continue;

    let effRadius = st === TURTLE_STATE.TUCK ? (a.role === ROLES.SEAGULL ? baseRadius * 0.42 : baseRadius * 0.65) : baseRadius;
    if (a.role === ROLES.SHARK && isInsideKelpBed(tx, tz, sim.layout)) effRadius *= 0.58;
    const d = distPointToSegment2D(tx, tz, sx, sz, ex, ez);
    if (d < Math.min(bestDist, effRadius)) {
      bestDist = d;
      bestId = i;
    }
  }

  if (bestId === -1) {
    if (isAutoSkim) return;
    a.eatLockTimer = 0.40;
    sim.io.to(sim.room.code).emit('game_event', {
      type: 'grab_miss',
      actorId: a.id,
      role: a.role,
      x: ex,
      z: ez,
    });
    return;
  }

  if (isAutoSkim) {
    a.grabCooldown = 0.85;
    a.snapTimer = 0.35;
  }

  const profile = CARRY_PROFILES[a.role] || CARRY_PROFILES.seagull;
  const humanSocketId = sim.humanTurtleMap.get(bestId);
  if (humanSocketId) {
    const victim = sim.players.get(humanSocketId);
    if (victim && !victim.dead && !victim.survived && victim.grabImmunity <= 0) {
      victim.state = TURTLE_STATE.CARRIED;
      victim.carryStruggle = 0;
      victim.carryByRole = a.role;
      sim.swarm.state[bestId] = TURTLE_STATE.CARRIED;
      a.carryingId = bestId;
      a.carryingIsHuman = true;
      a.carryTimer = profile.durSec;
      a.preyStruggle = 0;
      if (a.role === ROLES.SEAGULL) {
        a.diving = false;
        a.diveEnergy = Math.max(a.diveEnergy, 55);
      }
      sim.io.to(sim.room.code).emit('game_event', {
        type: 'human_grabbed',
        predatorId: a.id,
        predatorRole: a.role,
        victimId: victim.id,
        victimName: victim.name,
        turtleId: bestId,
        x: victim.x,
        z: victim.z,
      });
      return;
    }
  }

  // In Solo Predator mode, ~33% of AI hatchlings are feisty & trigger a live Tug-of-War carry!
  const isSoloPred = sim.players.size === 1;
  if (isSoloPred && bestId % 3 === 2) {
    sim.swarm.state[bestId] = TURTLE_STATE.CARRIED;
    a.carryingId = bestId;
    a.carryingIsHuman = false;
    a.carryTimer = Math.max(1.8, profile.durSec * 0.72);
    a.preyStruggle = 0;
    if (a.role === ROLES.SEAGULL) {
      a.diving = false;
      a.diveEnergy = Math.max(a.diveEnergy, 55);
    }
    sim.io.to(sim.room.code).emit('game_event', {
      type: 'human_grabbed',
      predatorId: a.id,
      predatorRole: a.role,
      victimId: null,
      victimName: 'Feisty Hatchling',
      turtleId: bestId,
      x: hX[bestId],
      z: hZ[bestId],
    });
    return;
  }

  sim.swarm.markDead(bestId);
  sim.aiDead++;
  a.stats.aiEaten++;
  let penaltyType = 'chew';
  if (isSoloPred) {
    a.eatLockTimer = 0.75;
  } else {
    a.bellyPips++;
    a.bellyDecayTimer = BALANCE.CHOKE_WINDOW_SEC;
    a.eatLockTimer = BALANCE.AI_EAT_LOCK_SEC;
    if (a.bellyPips >= BALANCE.BELLY_MAX_PIPS) {
      a.stuffedTimer = BALANCE.STUFFED_STALL_SEC;
      a.bellyPips = 0;
      a.bellyDecayTimer = 0;
      penaltyType = 'stuffed';
    } else if (a.bellyPips === 2) {
      a.eatLockTimer = BALANCE.AI_EAT_LOCK_SEC + BALANCE.CHOKE_STALL_SEC * 0.6;
      penaltyType = 'choke';
    }
  }

  sim.swarm.applyScatterImpulse(hX[bestId], hZ[bestId], 78, 52);
  sim.io.to(sim.room.code).emit('game_event', {
    type: 'ai_eaten',
    actorId: a.id,
    role: a.role,
    turtleId: bestId,
    bellyPips: a.bellyPips,
    penaltyType,
    x: hX[bestId],
    z: hZ[bestId],
  });
}

export function finishCarryKill(sim, predator) {
  const tid = predator.carryingId;
  const wasHuman = predator.carryingIsHuman;
  const victimId = wasHuman ? sim.humanTurtleMap.get(tid) : null;
  const victim = victimId ? sim.players.get(victimId) : null;
  predator.carryingId = -1;
  predator.carryingIsHuman = false;
  predator.carryTimer = 0;
  predator.preyStruggle = 0;
  predator.eatLockTimer = wasHuman ? 1.6 : 0.75;
  sim.swarm.markDead(tid);

  if (!wasHuman) {
    sim.aiDead++;
    predator.stats.aiEaten++;
    sim.io.to(sim.room.code).emit('game_event', {
      type: 'ai_eaten',
      actorId: predator.id,
      role: predator.role,
      turtleId: tid,
      bellyPips: predator.bellyPips,
      penaltyType: 'chew',
      x: predator.x,
      z: predator.z,
    });
    return;
  }

  predator.stats.humanCatches++;

  if (victim && !victim.dead) {
    victim.dead = true;
    victim.state = TURTLE_STATE.DEAD;
    victim.stats.caughtAtSec = Math.round(sim.matchTime);
    if (sim.settings.mode === MODES.TURNCOAT) {
      victim.isSpectating = true;
      setTimeout(() => {
        if (!sim.running || sim.ended) return;
        victim.dead = false;
        victim.isSpectating = false;
        spawnPredatorActor(sim, victim, ROLES.CRAB);
        sim._setBanner(`${victim.name} hatched back as a Ghost Crab!`, 3.5);
        sim.io.to(victim.id).emit('role_changed', {
          role: ROLES.CRAB,
          spawn: { x: victim.x, y: victim.y, z: victim.z, yaw: victim.yaw },
        });
      }, 4000);
    } else {
      victim.isSpectating = true;
    }

    sim.io.to(sim.room.code).emit('game_event', {
      type: 'human_eliminated', x: victim.x, y: victim.y, z: victim.z,
      predatorId: predator.id,
      predatorName: predator.name,
      victimId: victim.id,
      victimName: victim.name,
      turtleId: tid,
      turncoat: sim.settings.mode === MODES.TURNCOAT,
    });
  }
}

export function stepPredatorPlayer(sim, a, dt) {
  a.chaseTimer = Math.max(0, a.chaseTimer - dt);
  const stallMult = a.stuffedTimer > 0 ? 0.45 : a.eatLockTimer > 0 ? 0.62 : 1.0;
  const camYaw = a.input.yaw ?? a.yaw;
  a.pitch = a.input.pitch || 0;
  const prevY = a.y;

  const fx = Math.sin(camYaw);
  const fz = Math.cos(camYaw);
  // Camera forward is +Z at yaw zero. Screen right is forward cross world up.
  const rx = -Math.cos(camYaw);
  const rz = Math.sin(camYaw);
  const wx = fx * a.input.moveZ + rx * a.input.moveX;
  const wz = fz * a.input.moveZ + rz * a.input.moveX;
  const wLen = Math.hypot(wx, wz);

  if (a.role === ROLES.SEAGULL) {
    const braking = a.input.moveZ < -0.2;
    const steerYaw = camYaw - a.input.moveX * 0.72;
    let dy = steerYaw - a.yaw;
    while (dy > Math.PI) dy -= Math.PI * 2;
    while (dy < -Math.PI) dy += Math.PI * 2;
    const turnRate = braking ? 6.8 : 5.8;
    a.yaw += clamp(dy, -turnRate * dt, turnRate * dt);

    const scared = a.scaredTimer > 0;
    a.diving = Boolean(a.input.attack && a.stuffedTimer <= 0 && !scared && a.carryingId < 0);

    const groundY = getBeachHeight(a.x, a.z, sim.layout);
    const waterY = getWaterHeight(a.x, a.z, sim.matchTime, sim.layout);
    const surfaceY = Math.max(groundY, waterY);

    if (a.diving) a.diveEnergy = Math.min(72, a.diveEnergy + dt * 62);
    else a.diveEnergy = Math.max(0, a.diveEnergy - dt * 44);

    // Nimble, readable flight envelope: flare-brake to 38 u/s with S, cruise at 78, stoop up to ~136!
    const throttle = braking ? 0.45 : a.input.moveZ > 0.2 ? 1.12 : 0.88;
    const wetPen = a.wetFeathersTimer > 0 ? 0.75 : 1.0;
    const airSpeed = ((a.input.sprint ? 108 : 78) * throttle + a.diveEnergy * 0.55) * stallMult * wetPen;

    a.vx += (Math.sin(a.yaw) * airSpeed - a.vx) * Math.min(1, dt * 5.2);
    a.vz += (Math.cos(a.yaw) * airSpeed - a.vz) * Math.min(1, dt * 5.2);
    a.x += a.vx * dt;
    a.z += a.vz * dt;

    if (scared) {
      a.y += (surfaceY + 138 - a.y) * Math.min(1, dt * 3.5);
    } else if (a.diving) {
      const steep = clamp(0.75 + Math.max(0, a.pitch) * 0.55, 0.65, 1.35);
      a.y += (surfaceY + 11.5 - a.y) * Math.min(1, dt * 5.2 * steep);
    } else {
      const zoomClimb = a.diveEnergy * 0.55;
      const desiredAgl = a.input.dive ? 136 : a.carryingId >= 0 ? 102 : a.stuffedTimer > 0 ? 38 : 82;
      a.y += (surfaceY + desiredAgl + zoomClimb - a.y) * Math.min(1, dt * (a.input.dive ? 4.0 : 3.0));
    }

    const overWater = waterY > groundY + 0.5;
    const minFlyY = surfaceY + (overWater ? 10.2 : 6.0);
    if (a.y < minFlyY) a.y = minFlyY;
    a.vy = (a.y - prevY) / Math.max(0.008, dt);

    // Seamless Hold-LMB Auto-Snatch while skimming low over sand or surf!
    if (a.diving && a.carryingId < 0 && a.grabCooldown <= 0 && a.eatLockTimer <= 0 && a.y <= surfaceY + 28) {
      handlePredatorGrabAttempt(sim, a, {
        autoSkim: true,
        startX: a.x,
        startZ: a.z,
        endX: a.x + Math.sin(a.yaw) * 28,
        endZ: a.z + Math.cos(a.yaw) * 28,
      });
    }

    const wave = getWaveState(sim.matchTime, a.x);
    if (
      overWater &&
      wave.breakerHeight > 6.5 &&
      Math.abs(a.z - wave.breakCrestZ) < 22 &&
      a.y < waterY + 12.0
    ) {
      if (a.wetFeathersTimer <= 0.1) {
        sim.io.to(a.id).emit('game_event', { type: 'wave_tumble', x: a.x, z: a.z });
      }
      a.wetFeathersTimer = 2.0;
    }
  } else if (a.role === ROLES.CRAB) {
    let dy = camYaw - a.yaw;
    while (dy > Math.PI) dy -= Math.PI * 2;
    while (dy < -Math.PI) dy += Math.PI * 2;
    a.yaw += clamp(dy, -10.5 * dt, 10.5 * dt);

    const wave = getWaveState(sim.matchTime, a.x);
    if (a.burrowed && a.z > wave.swashZ + 12) {
      a.burrowed = false;
      sim.io.to(sim.room.code).emit('game_event', { type: 'crab_burrow', actorId: a.id, burrowed: false, x: a.x, z: a.z });
    }

    a.ambushTime = a.burrowed ? a.ambushTime + dt : 0;
    if (a.burrowed) {
      a.burrowSenseTimer -= dt;
      if (a.burrowSenseTimer <= 0) {
        a.burrowSenseTimer = 1.15;
        emitCrabSeismicSense(sim, a);
      }
      a.stamina = Math.min(100, a.stamina + dt * 28);
    } else if (a.input.sprint && wLen > 0.05) {
      a.stamina = Math.max(0, a.stamina - dt * 20);
    } else {
      a.stamina = Math.min(100, a.stamina + dt * 24);
    }

    if (a.lungeTimer > 0) {
      a.x += a.vx * dt;
      a.z += a.vz * dt;
      a.vx *= Math.max(0, 1 - dt * 3.5);
      a.vz *= Math.max(0, 1 - dt * 3.5);
    } else {
      const lateralBoost = Math.abs(a.input.moveX) > Math.abs(a.input.moveZ) ? 1.18 : 1.0;
      const canSprint = a.input.sprint && a.stamina > 4;
      const speed = (a.burrowed ? 10 : canSprint ? 94 : 66) * lateralBoost * stallMult * Math.min(1, wLen);
      const tvx = wLen > 0.02 ? (wx / wLen) * speed : 0;
      const tvz = wLen > 0.02 ? (wz / wLen) * speed : 0;
      a.vx += (tvx - a.vx) * Math.min(1, dt * 14.0);
      a.vz += (tvz - a.vz) * Math.min(1, dt * 14.0);
      a.x += a.vx * dt;
      a.z += a.vz * dt;
    }

    resolveObstacleCollision(a, 5.5, sim.layout);
    if (a.z > wave.swashZ + 48) a.z = wave.swashZ + 48;
    const targetY = getBeachHeight(a.x, a.z, sim.layout) + (a.burrowed ? -5.6 : 0.05);
    a.y += (targetY - a.y) * Math.min(1, dt * 10.0);
    a.vy = (a.y - prevY) / Math.max(0.008, dt);
  } else if (a.role === ROLES.RACCOON) {
    let dy = camYaw - a.yaw;
    while (dy > Math.PI) dy -= Math.PI * 2;
    while (dy < -Math.PI) dy += Math.PI * 2;
    a.yaw += clamp(dy, -9.5 * dt, 9.5 * dt);

    const wave = getWaveState(sim.matchTime, a.x);
    const inWet = a.z > wave.swashZ - 12;

    if (a.lungeTimer > 0) {
      a.x += a.vx * dt;
      a.z += a.vz * dt;
      a.vx *= Math.max(0, 1 - dt * 3.8);
      a.vz *= Math.max(0, 1 - dt * 3.8);
    } else {
      const speed = (a.input.sprint ? 88 : 56) * (a.chaseTimer > 0 ? 1.3 : 1) * (inWet ? 0.72 : 1.0) * stallMult * Math.min(1, wLen);
      const tvx = wLen > 0.02 ? (wx / wLen) * speed : 0;
      const tvz = wLen > 0.02 ? (wz / wLen) * speed : 0;
      a.vx += (tvx - a.vx) * Math.min(1, dt * 8.5);
      a.vz += (tvz - a.vz) * Math.min(1, dt * 8.5);
      a.x += a.vx * dt;
      a.z += a.vz * dt;
    }

    resolveObstacleCollision(a, 7.0, sim.layout);
    const maxRaccoonZ = wave.swashZ + 34;
    if (wave.isSurging && a.z > wave.swashZ + 10) {
      a.vz -= 72 * dt;
      a.z -= 32 * dt;
    }
    if (a.z > maxRaccoonZ) {
      a.z = maxRaccoonZ;
      a.vz = Math.min(0, a.vz);
    }
    if (Math.hypot(a.x - sim.seaLion.x, a.z - sim.seaLion.z) < 32) {
      sim._checkWakeSeaLion(a.x, a.z, 40);
    }
    a.y = getBeachHeight(a.x, a.z, sim.layout) + 0.05;
    a.vy = (a.y - prevY) / Math.max(0.008, dt);
  } else if (a.role === ROLES.SHARK) {
    const steerYaw = camYaw - a.input.moveX * 0.78;
    let dy = steerYaw - a.yaw;
    while (dy > Math.PI) dy -= Math.PI * 2;
    while (dy < -Math.PI) dy += Math.PI * 2;
    const pivotBoost = a.input.moveZ < -0.2 ? 1.65 : a.chaseTimer > 0 ? 1.25 : 1.0;
    a.yaw += clamp(dy, -6.2 * pivotBoost * dt, 6.2 * pivotBoost * dt);

    const wave = getWaveState(sim.matchTime, a.x);
    a.submerged = Boolean(a.input.dive && a.lungeTimer <= 0 && a.breachTimer <= 0);
    const crestBonus = Math.abs(a.z - wave.breakCrestZ) < 34 ? 1.26 : 1.0;
    const senseBoost = a.chaseTimer > 0 ? 1.22 : 1.0;

    if (a.lungeTimer > 0) {
      a.x += a.vx * dt;
      a.z += a.vz * dt;
      a.vx *= Math.max(0, 1 - dt * 2.1);
      a.vz *= Math.max(0, 1 - dt * 2.1);
    } else {
      const throttle = a.input.moveZ < -0.2 ? 0.25 : a.input.moveZ > 0.2 ? 1.08 : 0.55;
      const speed = (a.input.sprint ? 124 : 84) * throttle * crestBonus * senseBoost * stallMult;
      // Snappy pelagic carving: combine forward swim thrust with crisp lateral rudder authority!
      const tvx = Math.sin(a.yaw) * speed + rx * a.input.moveX * speed * 0.28;
      const tvz = Math.cos(a.yaw) * speed + rz * a.input.moveX * speed * 0.28;
      a.vx += (tvx - a.vx) * Math.min(1, dt * 6.2);
      a.vz += (tvz - a.vz) * Math.min(1, dt * 6.2);
      a.x += a.vx * dt;
      a.z += a.vz * dt;
    }

    resolveObstacleCollision(a, 7.5, sim.layout);
    const minZ = Math.max(155, wave.swashZ + 10);
    if (a.z < minZ) {
      a.z += (minZ - a.z) * Math.min(1, dt * 10);
      a.vz = Math.max(a.vz, 12);
    }
    const waterY = getWaterHeight(a.x, a.z, sim.matchTime, sim.layout);
    const floorY = getBeachHeight(a.x, a.z, sim.layout) + 4.4;
    // Deep pelagic diving in the expanded ocean (down to 22u under the surface!)
    const diveDepth = a.z > 420 ? 22.0 : 14.0;
    const targetY = a.submerged
      ? Math.max(floorY, waterY - diveDepth)
      : Math.max(floorY, waterY - (a.lungeTimer > 0 ? 3.2 : 5.0));
    if (a.breachTimer > 0) {
      a.breachTimer = Math.max(0, a.breachTimer - dt);
      const t = 1 - a.breachTimer / 0.65;
      a.y = Math.max(floorY, waterY + a.breachDepth * (1 - t) - 5 * t + 64 * t * (1 - t));
    } else {
      a.y += (targetY - a.y) * Math.min(1, dt * 6.5);
    }
    a.vy = (a.y - prevY) / Math.max(0.008, dt);
  }

  a.x = clamp(a.x, WORLD.MIN_X + 25, WORLD.MAX_X - 25);
  a.z = clamp(a.z, WORLD.MIN_Z + 20, WORLD.MAX_Z - 15);
}
