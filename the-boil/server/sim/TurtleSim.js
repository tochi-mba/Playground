import { BALANCE, CARRY_PROFILES, ROLES, TURTLE_STATE, WORLD } from '../../shared/constants.js';
import {
  clamp,
  getBeachHeight,
  getBeachNormal,
  getSurfaceType,
  getWaterHeight,
  getWaveState,
  isInsideFootprint,
  isInsideSeaweed,
  resolveObstacleCollision,
} from '../../shared/terrain.js';

export function completeHatch(sim, a) {
  a.eggProgress = 1;
  a.state = TURTLE_STATE.CRAWL;
  a.grabImmunity = 3.0;
  if (a.turtleId >= 0) sim.swarm.state[a.turtleId] = TURTLE_STATE.CRAWL;
  sim._emitSafeGameEvent(
    { type: 'hatched', actorId: a.id, x: a.x, z: a.z },
    { type: 'hatched', x: a.x, z: a.z }
  );
}

export function tryEscapeCarry(sim, victim, bonusAmount = 0) {
  // Find active carrier (human predator or AI predator) to apply per-species escape difficulty & lockdown modifiers!
  let carrier = null;
  let aiCarrier = null;
  for (const pred of sim.players.values()) {
    if (pred.carryingId === victim.turtleId) {
      carrier = pred;
      break;
    }
  }
  if (!carrier) {
    for (const ai of sim.aiPredators) {
      if (ai.carryingId === victim.turtleId) {
        aiCarrier = ai;
        break;
      }
    }
  }

  const role = carrier?.role || aiCarrier?.role || ROLES.SEAGULL;
  const profile = CARRY_PROFILES[role] || CARRY_PROFILES.seagull;
  let tapGain = bonusAmount > 0 ? bonusAmount : 1 / profile.tapsToEscape;

  // Predator counterplay modifiers: Gull climbing high or Shark dragging deep underwater makes escape harder!
  if (carrier) {
    if (carrier.role === ROLES.SEAGULL) {
      const surfY = Math.max(
        getBeachHeight(carrier.x, carrier.z, sim.layout),
        getWaterHeight(carrier.x, carrier.z, sim.matchTime, sim.layout)
      );
      const agl = carrier.y - surfY;
      if (agl > 65) tapGain *= 0.68;
      else if (agl < 32) tapGain *= 1.18;
    } else if (carrier.role === ROLES.SHARK && carrier.submerged) {
      tapGain *= 0.65;
    }
  }

  victim.carryStruggle = Math.min(1, victim.carryStruggle + tapGain);
  if (carrier) carrier.preyStruggle = victim.carryStruggle;

  if (victim.carryStruggle >= 1) {
    if (carrier) {
      carrier.carryingId = -1;
      carrier.carryingIsHuman = false;
      carrier.carryTimer = 0;
      carrier.preyStruggle = 0;
      carrier.eatLockTimer = 1.8;
    }
    if (aiCarrier) {
      aiCarrier.carryingId = -1;
      aiCarrier.carryTimer = 0;
      aiCarrier.aiCarryStruggle = 0;
      aiCarrier.state = 'retreat';
      aiCarrier.timer = 3.0;
      aiCarrier.eatLock = 2.4;
    }
    const waveEsc = getWaveState(sim.matchTime, victim.x);
    const inWater = victim.z >= waveEsc.swashZ + 20;
    victim.state = inWater ? TURTLE_STATE.SWIM : TURTLE_STATE.CRAWL;
    victim.carryStruggle = 0;
    victim.carryByRole = null;
    victim.grabImmunity = 2.2;
    victim.stamina = Math.min(100, victim.stamina + 28);
    victim.y = inWater
      ? Math.max(
          getBeachHeight(victim.x, victim.z, sim.layout) + 0.5,
          getWaterHeight(victim.x, victim.z, sim.matchTime, sim.layout) - 0.55
        )
      : getBeachHeight(victim.x, victim.z, sim.layout) + 0.4;
    if (victim.turtleId >= 0) sim.swarm.state[victim.turtleId] = victim.state;
    sim._emitSafeGameEvent(
      { type: 'carry_escaped', victimId: victim.id, role, x: victim.x, z: victim.z },
      { type: 'carry_escaped', role, x: victim.x, z: victim.z }
    );
  }
}

export function stepTurtlePlayer(sim, a, dt) {
  a.drafting = false;
  if (a.state === TURTLE_STATE.CARRIED) {
    if (Math.abs(a.input.rockSide) > 0.25) {
      a.carryStruggle = Math.min(0.95, a.carryStruggle + dt * 0.12);
    }
    return;
  }

  if (a.state === TURTLE_STATE.EGG) {
    if (sim.matchTime >= BALANCE.NEST_COLLAPSE_SEC || a.afkTimer >= BALANCE.AFK_AUTOPILOT_SEC) {
      completeHatch(sim, a);
    } else {
      a.eggProgress = Math.min(1, a.eggProgress + dt * 0.045);
      return;
    }
  }

  // Close-call proximity tracking & adrenaline stamina refill
  let nearThreat = false;
  for (const p of sim.players.values()) {
    if (p.role === ROLES.TURTLE || p.dead) continue;
    const d = Math.hypot(p.x - a.x, p.z - a.z);
    if (d < 75) a.stats.closeCalls += dt;
    if (d < 36 && (p.diving || p.role !== ROLES.SEAGULL)) nearThreat = true;
  }
  for (const ai of sim.aiPredators) {
    const d = Math.hypot(ai.x - a.x, ai.z - a.z);
    if (d < 68) a.stats.closeCalls += dt;
    if (d < 34 && (ai.state === 'dive' || ai.state === 'lunge') && !(ai.role === ROLES.SHARK && a.state === TURTLE_STATE.DIVE)) {
      nearThreat = true;
    }
  }
  if (nearThreat && sim.matchTime - a.lastCloseCallSec > 5.0) {
    a.lastCloseCallSec = sim.matchTime;
    a.stamina = Math.min(100, a.stamina + 16);
    sim.io.to(a.id).emit('game_event', { type: 'close_call', kind: 'predator', x: a.x, z: a.z });
  }

  if (Math.hypot(a.x - sim.seaLion.x, a.z - sim.seaLion.z) < 30) {
    sim._checkWakeSeaLion(a.x, a.z, 35);
  }
  if (isInsideFootprint(a.x, a.z, sim.layout)) {
    a.stats.timeInFootprints += dt;
  }

  // Upside-down flipped recovery
  if (a.state === TURTLE_STATE.FLIPPED) {
    a.vx *= Math.max(0, 1 - dt * 8);
    a.vz *= Math.max(0, 1 - dt * 8);
    let predatorNear = false;
    for (const p of sim.players.values()) {
      if (p.role !== ROLES.TURTLE && !p.dead && Math.hypot(p.x - a.x, p.z - a.z) < BALANCE.FACECAMP_RANGE) {
        predatorNear = true;
      }
    }
    a.facecampTimer = predatorNear ? a.facecampTimer + dt : 0;
    const rocking = Math.abs(a.input.rockSide) > 0.2 || Math.abs(a.input.moveX) > 0.2;
    const rate = (rocking ? 1.45 : 0.85) * (a.facecampTimer > BALANCE.FACECAMP_TIME_SEC ? 2.0 : 1.0);
    a.selfRightProg += dt * rate;
    a.gaitPhase += dt * (rocking ? 14 : 9);
    if (a.selfRightProg >= BALANCE.SELF_RIGHT_SOLO_SEC) {
      a.state = TURTLE_STATE.CRAWL;
      a.selfRightProg = 0;
      a.facecampTimer = 0;
      a.grabImmunity = 1.8;
    }
    if (a.turtleId >= 0) sim.swarm.state[a.turtleId] = a.state;
    return;
  }

  const wave = getWaveState(sim.matchTime, a.x);
  const inSwash = a.z >= wave.swashZ - 8;
  const inSurf = a.z >= wave.swashZ + 30;
  const inSeaweed = isInsideSeaweed(a.x, a.z, sim.layout);
  a.surface = getSurfaceType(a.x, a.z, sim.matchTime, sim.layout);

  let mx = a.input.moveX;
  let mz = a.input.moveZ;
  const isAutopilot = a.disconnected || a.afkTimer >= BALANCE.AFK_AUTOPILOT_SEC;
  if (isAutopilot) {
    mx = 0;
    mz = a.z < 115 ? 0.72 : 0;
  }

  if (a.z < sim.sunlineZ && !inSwash && !inSeaweed) {
    a.hydration = Math.max(0, a.hydration - dt * 7.5);
  } else if (inSwash) {
    a.hydration = Math.min(100, a.hydration + dt * 30);
  }

  const speedMag = Math.hypot(mx, mz);
  if (speedMag < 0.08 && !isAutopilot) {
    a.campTimer += dt;
    if (a.campTimer > BALANCE.KELP_CAMP_FLUSH_SEC) {
      a.campTimer = 6;
      sim.noiseRipples.push({ x: a.x, z: a.z, radius: 180, life: 1.2, loud: false, kind: 'sneeze' });
      sim._emitSafeGameEvent(
        { type: 'kelp_sneeze', actorId: a.id, x: a.x, z: a.z },
        { type: 'noise_ripple', x: a.x, z: a.z, radius: 180, loud: false }
      );
    }
  } else {
    a.campTimer = 0;
  }

  if (a.stamina <= 3) a.sprintExhausted = true;
  else if (a.stamina >= BALANCE.TURTLE_STAMINA_EXHAUST_THRESH) a.sprintExhausted = false;

  const canSprint = a.input.sprint && !a.sprintExhausted && !a.input.tuck && !a.input.blend;
  const wantDive = inSurf && a.input.dive && a.diveOxygen > 0.12 && !a.input.tuck;

  a.drafting = canSprint && !wantDive && speedMag > 0.05 && a.turtleId >= 0 &&
    sim.swarm.countNearbyPeers(a.turtleId, 20, 2) >= 2;
  const sprintCost = a.drafting ? 0.7 : 1;
  let baseSpeed = BALANCE.TURTLE_CRAWL_SPEED;
  if (a.input.tuck) {
    baseSpeed = 0;
    a.state = TURTLE_STATE.TUCK;
    a.stamina = Math.min(100, a.stamina + dt * 19);
    a.diveOxygen = Math.min(BALANCE.MAX_DIVE_SEC, a.diveOxygen + dt * 1.2);
  } else if (wantDive) {
    a.diveOxygen = Math.max(0, a.diveOxygen - dt);
    baseSpeed *= BALANCE.TURTLE_SURF_MULT * BALANCE.TURTLE_DIVE_MULT;
    a.state = TURTLE_STATE.DIVE;
  } else if (inSurf) {
    a.diveOxygen = Math.min(BALANCE.MAX_DIVE_SEC, a.diveOxygen + dt * 1.15);
    baseSpeed *= BALANCE.TURTLE_SURF_MULT;
    if (canSprint && speedMag > 0.05) {
      baseSpeed *= 1.18;
      a.stamina = Math.max(0, a.stamina - dt * 24 * sprintCost);
    } else {
      a.stamina = Math.min(100, a.stamina + dt * 11);
    }
    a.state = TURTLE_STATE.SWIM;
  } else if (canSprint && speedMag > 0.05) {
    baseSpeed *= BALANCE.TURTLE_SPRINT_MULT;
    a.stamina = Math.max(0, a.stamina - dt * 30 * sprintCost);
    a.diveOxygen = Math.min(BALANCE.MAX_DIVE_SEC, a.diveOxygen + dt * 1.2);
    a.state = TURTLE_STATE.SPRINT;
  } else {
    a.stamina = Math.min(100, a.stamina + dt * 14);
    a.diveOxygen = Math.min(BALANCE.MAX_DIVE_SEC, a.diveOxygen + dt * 1.2);
    a.state = speedMag > 0.05 ? TURTLE_STATE.CRAWL : TURTLE_STATE.PAUSE;
  }

  if (!inSurf && inSwash) baseSpeed *= BALANCE.TURTLE_WET_MULT;
  if (!inSurf && inSeaweed) baseSpeed *= BALANCE.TURTLE_SEAWEED_MULT;
  if (a.hydration < 25) baseSpeed *= 0.74;

  if (a.input.blend && !inSurf && !a.input.tuck) {
    baseSpeed = Math.min(baseSpeed, BALANCE.TURTLE_CRAWL_SPEED * 0.96);
    const blendCycle = (sim.matchTime * 0.65 + (a.turtleId % 7)) % 4.0;
    if (blendCycle > 3.45 && speedMag > 0.05) {
      baseSpeed *= 0.15;
      a.state = TURTLE_STATE.PAUSE;
    }
  }

  const camYaw = a.input.yaw || 0;
  const fx = Math.sin(camYaw);
  const fz = Math.cos(camYaw);
  // Camera forward is +Z at yaw zero. Screen right is forward cross world up.
  const rx = -Math.cos(camYaw);
  const rz = Math.sin(camYaw);
  const wx = isAutopilot ? 0 : fx * mz + rx * mx;
  const wz = isAutopilot ? 1 : fz * mz + rz * mx;
  const wLen = Math.hypot(wx, wz);

  const norm = getBeachNormal(a.x, a.z, sim.layout, sim._tmpNorm);
  const headX = Math.sin(a.yaw);
  const headZ = Math.cos(a.yaw);
  const slopeGrade = -(headX * norm.x + headZ * norm.z);
  const slopeSpeedMod = inSurf ? 1.0 : clamp(1.0 - slopeGrade * 0.65, 0.56, 1.24);
  if (!inSurf && slopeGrade > 0.28 && wLen > 0.05 && a.state === TURTLE_STATE.CRAWL) {
    a.state = TURTLE_STATE.CLIMB;
  }

  let thrustX = 0;
  let thrustZ = 0;
  if (wLen > 0.02 && baseSpeed > 0.05) {
    const targetYaw = Math.atan2(wx, wz);
    let dy = targetYaw - a.yaw;
    while (dy > Math.PI) dy -= Math.PI * 2;
    while (dy < -Math.PI) dy += Math.PI * 2;
    const turnRate = inSurf ? BALANCE.TURTLE_TURN_RATE * 1.45 : BALANCE.TURTLE_TURN_RATE * 1.75;
    a.yaw += clamp(dy, -turnRate * dt, turnRate * dt);

    const align = Math.max(0.28, Math.cos(dy * 0.85));
    const strokePulse = inSurf
      ? 0.84 + 0.28 * Math.max(0, Math.sin(a.gaitPhase))
      : 0.78 + 0.38 * Math.abs(Math.sin(a.gaitPhase));
    const mag = Math.min(1, wLen) * baseSpeed * slopeSpeedMod * align * strokePulse;
    thrustX = Math.sin(a.yaw) * mag;
    thrustZ = Math.cos(a.yaw) * mag;
  }

  const accel = inSurf ? BALANCE.TURTLE_ACCEL_SURF : inSwash ? BALANCE.TURTLE_ACCEL_WET : BALANCE.TURTLE_ACCEL_DRY;
  const drag = inSurf ? BALANCE.TURTLE_DRAG_SURF : inSwash ? BALANCE.TURTLE_DRAG_WET : BALANCE.TURTLE_DRAG_DRY;
  if (wLen > 0.02 && baseSpeed > 0.05) {
    const blend = Math.min(1, (accel / Math.max(10, baseSpeed)) * dt * 2.2);
    a.vx += (thrustX - a.vx) * blend;
    a.vz += (thrustZ - a.vz) * blend;
  } else {
    const damp = Math.max(0, 1 - drag * dt);
    a.vx *= damp;
    a.vz *= damp;
  }

  if (inSwash) {
    const pull = a.state === TURTLE_STATE.DIVE ? 0.10 : a.state === TURTLE_STATE.TUCK ? 0.14 : inSurf ? 0.36 : 0.52;
    a.vz += (wave.flowVelZ * pull - a.vz * 0.15) * Math.min(1, dt * 3.2);

    const nearBreaker = wave.breakerHeight > 5.0 && Math.abs(a.z - wave.breakCrestZ) < 20;
    if (nearBreaker && sim.matchTime - a.lastWaveTumbleSec > 3.6) {
      if (a.state === TURTLE_STATE.DIVE) {
        a.lastWaveTumbleSec = sim.matchTime;
        a.stamina = Math.min(100, a.stamina + 22);
        a.vz += 14;
        a.stats.wavesDucked++;
        sim.io.to(a.id).emit('game_event', { type: 'close_call', kind: 'wave_duck', x: a.x, z: a.z });
      } else if (a.state !== TURTLE_STATE.TUCK && a.grabImmunity <= 0 && !isAutopilot) {
        a.lastWaveTumbleSec = sim.matchTime;
        a.vz -= 34;
        if (!inSurf || a.z < wave.swashZ + 75) {
          a.state = TURTLE_STATE.FLIPPED;
          a.selfRightProg = 0.25;
          a.grabImmunity = 1.2;
          sim.io.to(a.id).emit('game_event', { type: 'wave_tumble', x: a.x, z: a.z });
        }
      }
    }
  }

  // Reward clutch dive-dodges beneath lunging/telegraphing Sharks!
  if (inSurf && a.state === TURTLE_STATE.DIVE && !isAutopilot && sim.matchTime - a.lastCloseCallSec > 4.0) {
    let dodgedShark = false;
    for (const ai of sim.aiPredators) {
      if (ai.role === ROLES.SHARK && (ai.state === 'lunge' || ai.state === 'telegraph') && Math.hypot(ai.x - a.x, ai.z - a.z) < 56) {
        dodgedShark = true;
        break;
      }
    }
    if (!dodgedShark) {
      for (const p of sim.players.values()) {
        if (p.role === ROLES.SHARK && !p.dead && p.lungeTimer > 0 && Math.hypot(p.x - a.x, p.z - a.z) < 56) {
          dodgedShark = true;
          break;
        }
      }
    }
    if (dodgedShark) {
      a.lastCloseCallSec = sim.matchTime;
      a.stamina = Math.min(100, a.stamina + 24);
      a.stats.closeCalls++;
      sim.io.to(a.id).emit('game_event', { type: 'close_call', kind: 'shark_dodge', x: a.x, z: a.z });
    }
  }

  a.x += a.vx * dt;
  a.z += a.vz * dt;

  // Solid physical turtle-to-turtle shell push-out!
  if (a.turtleId >= 0) {
    sim.swarm.resolveHumanTurtleCollision(a, a.turtleId);
  }
  resolveObstacleCollision(a, 1.8, sim.layout);
  a.x = clamp(a.x, WORLD.MIN_X + 20, WORLD.MAX_X - 20);
  a.z = clamp(a.z, WORLD.MIN_Z + 18, WORLD.MAX_Z);

  const curSpeed = Math.hypot(a.vx, a.vz);
  a.gaitPhase += dt * (curSpeed > 0.8 ? 0.54 * curSpeed : 1.0);

  const prevY = a.y;
  const groundY = getBeachHeight(a.x, a.z, sim.layout);
  const floorY = groundY + 0.38;
  if (inSurf) {
    const waterY = getWaterHeight(a.x, a.z, sim.matchTime, sim.layout);
    const diveDepth = Math.min(14.5, Math.max(8.5, (waterY - floorY) * 0.68));
    const targetY =
      a.state === TURTLE_STATE.DIVE
        ? Math.max(floorY + 2.0, waterY - diveDepth)
        : Math.max(floorY, waterY - 0.55);
    const yRate = a.state === TURTLE_STATE.DIVE ? 5.6 : 6.8;
    a.y += (targetY - a.y) * Math.min(1, dt * yRate);
    a.vy = (a.y - prevY) / Math.max(0.008, dt);
  } else {
    a.y = floorY;
    a.vy = 0;
  }

  if (a.turtleId >= 0) {
    sim.swarm.x[a.turtleId] = a.x;
    sim.swarm.y[a.turtleId] = a.y;
    sim.swarm.z[a.turtleId] = a.z;
    sim.swarm.vx[a.turtleId] = a.vx;
    sim.swarm.vz[a.turtleId] = a.vz;
    sim.swarm.yaw[a.turtleId] = a.yaw;
    sim.swarm.phase[a.turtleId] = a.gaitPhase;
    sim.swarm.state[a.turtleId] = a.state;
    sim.swarm.wetness[a.turtleId] = inSwash ? 1.0 : Math.max(0.1, sim.swarm.wetness[a.turtleId] - dt * 0.04);
  }

  if (a.z >= WORLD.EXTRACTION_Z && !isAutopilot) {
    a.survived = true;
    a.stats.survived = true;
    a.state = TURTLE_STATE.ESCAPED;
    a.isSpectating = true;
    if (a.turtleId >= 0) sim.swarm.markEscaped(a.turtleId);
    sim.io.to(sim.room.code).emit('game_event', {
      type: 'human_escaped',
      actorId: a.id,
      name: a.name,
      x: a.x,
      z: a.z,
    });
  }
}
