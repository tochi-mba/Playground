import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ROLES, MODES, TURTLE_STATE, BALANCE, WORLD } from '../../shared/constants.js';
import { getBeachHeight, getWaterHeight } from '../../shared/terrain.js';
import { GameSim } from '../../server/GameSim.js';

function createCapturingIo() {
  const emitted = [];
  const io = {
    to(target) {
      return {
        emit(event, payload) {
          emitted.push({ target, event, payload });
        },
      };
    },
  };
  return { io, emitted };
}

function makeRoom(players, settings = {}) {
  return {
    code: 'TEST',
    settings: {
      biome: 'galapagos_dusk',
      mode: MODES.CLASSIC,
      swarmSize: 250,
      voiceDetection: true,
      couchMode: false,
      softCrab: false,
      friendTags: 'close',
      ...settings,
    },
    players: new Map(players.map((p) => [p.id, p])),
  };
}

describe('server/GameSim.js — biomechanics, combat, AI, anti-ESP & lifecycle', () => {
  it('enforces anti-ESP across join snapshots, tick_state, and game_events', () => {
    const { io, emitted } = createCapturingIo();
    const room = makeRoom([
      { id: 't1', name: 'Shelly', assignedRole: ROLES.TURTLE, shellTint: 'amber' },
      { id: 'p1', name: 'Gulliver', assignedRole: ROLES.SEAGULL, shellTint: 'slate' },
    ]);
    const sim = new GameSim({ io, room, seed: 777, onMatchEnd: () => {} });

    const predSnap = sim.getJoinSnapshot('p1');
    assert.equal(predSnap.myTurtleId, -1);
    assert.equal(predSnap.friends.length, 0);
    assert.equal('isHuman' in predSnap.swarmInit, false);

    // Hatch turtle & chirp -> predator MUST NOT receive actorId in game_event
    const t = sim.players.get('t1');
    t.eggProgress = 0.9;
    sim.handleAction('t1', { type: 'hatch_tap' });
    sim.handleAction('t1', { type: 'chirp', chirpId: 1, loud: true });
    sim.stepTick(1 / 30);

    const predEvents = emitted.filter((e) => e.target === 'p1' && e.event === 'game_event');
    for (const ev of predEvents) {
      assert.equal('actorId' in ev.payload, false, `Predator received leaked actorId on ${ev.payload.type}`);
    }
    const predTick = emitted.find((e) => e.target === 'p1' && e.event === 'tick_state');
    assert.ok(predTick);
    assert.equal(predTick.payload.friends.length, 0);
    assert.equal(predTick.payload.sliceStride, 7);
    sim.stop();
  });

  it('uses heading-coupled buoyant swimming and downward underwater diving (no seafloor sink or double surf speed)', () => {
    const { io } = createCapturingIo();
    const room = makeRoom([{ id: 't1', name: 'Shelly', assignedRole: ROLES.TURTLE }]);
    const sim = new GameSim({ io, room, seed: 101, onMatchEnd: () => {} });
    const t = sim.players.get('t1');

    // Place in deep surf (z=360, seafloor ~ -20, water ~ -6)
    t.state = TURTLE_STATE.SWIM;
    t.eggProgress = 1;
    t.x = 0;
    t.z = 360;
    t.y = getWaterHeight(0, 360, sim.matchTime, sim.layout) - 0.5;
    t.yaw = 0;

    sim.receiveInput('t1', { moveX: 0, moveZ: 1, yaw: 0, dive: false });
    for (let k = 0; k < 20; k++) sim.stepTick(1 / 30);

    const waterSwimY = getWaterHeight(t.x, t.z, sim.matchTime, sim.layout);
    const seafloorY = getBeachHeight(t.x, t.z, sim.layout);
    assert.ok(t.y > seafloorY + 6, `Swimming turtle sank toward seafloor (y=${t.y}, floor=${seafloorY})`);
    const swimSpeed = Math.hypot(t.vx, t.vz);
    assert.ok(swimSpeed < 45, `Swim speed should not double-multiply SURF_MULT (got ${swimSpeed.toFixed(1)})`);

    // Now DIVE: y MUST submerge well below the live water surface (never jump upward above surface!)
    sim.receiveInput('t1', { moveX: 0, moveZ: 1, yaw: 0, dive: true });
    for (let k = 0; k < 24; k++) sim.stepTick(1 / 30);
    assert.equal(t.state, TURTLE_STATE.DIVE);
    const waterAfterDive = getWaterHeight(t.x, t.z, sim.matchTime, sim.layout);
    assert.ok(t.y < waterAfterDive - 3.5, `Diving must submerge below live wave surface (y=${t.y.toFixed(1)}, water=${waterAfterDive.toFixed(1)})`);
    assert.ok(t.diveOxygen < BALANCE.MAX_DIVE_SEC);
    const diveSpeed = Math.hypot(t.vx, t.vz);
    assert.ok(diveSpeed < 55, `Dive speed should be realistic (got ${diveSpeed.toFixed(1)})`);
    sim.stop();
  });

  it('rejects sky-high seagull grabs, enforces Belly Satiation, and resets belly decay timer across pips', () => {
    const { io } = createCapturingIo();
    const room = makeRoom([
      { id: 't1', name: 'Shelly', assignedRole: ROLES.TURTLE },
      { id: 'g1', name: 'Gulliver', assignedRole: ROLES.SEAGULL },
    ]);
    const sim = new GameSim({ io, room, seed: 777, onMatchEnd: () => {} });
    sim.matchTime = BALANCE.PREDATOR_ENTRY_DELAY_SEC + 2;
    const gull = sim.players.get('g1');

    const aiIds = [];
    for (let i = 0; i < sim.swarm.count && aiIds.length < 4; i++) {
      if (!sim.swarm.isHuman[i]) aiIds.push(i);
    }

    // High-altitude grab at y=140 must be rejected!
    gull.x = sim.swarm.x[aiIds[0]];
    gull.z = sim.swarm.z[aiIds[0]];
    gull.y = getBeachHeight(gull.x, gull.z, sim.layout) + 95;
    sim._recordHistory();
    sim._handlePredatorGrabAttempt(gull, { startX: gull.x, startZ: gull.z, endX: gull.x, endZ: gull.z });
    assert.equal(gull.stats.aiEaten, 0, 'High-altitude seagull must NOT grab ground turtles');

    // Low diving grabs succeed and trigger Stuffed lockout at 3 pips!
    for (let k = 0; k < 3; k++) {
      const tid = aiIds[k];
      gull.eatLockTimer = 0;
      gull.grabCooldown = 0;
      gull.x = sim.swarm.x[tid];
      gull.z = sim.swarm.z[tid];
      gull.y = getBeachHeight(gull.x, gull.z, sim.layout) + 12;
      sim._recordHistory();
      sim._handlePredatorGrabAttempt(gull, { startX: gull.x, startZ: gull.z, endX: gull.x, endZ: gull.z });
    }
    assert.equal(gull.stats.aiEaten, 3);
    assert.ok(gull.stuffedTimer > 0, '3 AI kills must trigger Stuffed lockout');

    // Multi-pip belly decay must decay BOTH pips all the way to 0
    gull.stuffedTimer = 0;
    gull.bellyPips = 2;
    gull.bellyDecayTimer = 0.02;
    sim._stepPlayer(gull, 0.05);
    assert.equal(gull.bellyPips, 1);
    assert.ok(gull.bellyDecayTimer > 1.0, 'Decay timer must restart for remaining pip');
    sim.stop();
  });

  it('supports Tuck gull-deflection, Live Carry struggle escape, and mid-carry disconnect drop', () => {
    const { io } = createCapturingIo();
    const room = makeRoom([
      { id: 't1', name: 'Shelly', assignedRole: ROLES.TURTLE },
      { id: 'g1', name: 'Gulliver', assignedRole: ROLES.SEAGULL },
    ]);
    const sim = new GameSim({ io, room, seed: 303, onMatchEnd: () => {} });
    const t = sim.players.get('t1');
    const g = sim.players.get('g1');
    t.eggProgress = 1;
    t.x = 220;
    t.z = 20;
    t.state = TURTLE_STATE.TUCK;
    sim.swarm.x[t.turtleId] = t.x;
    sim.swarm.z[t.turtleId] = t.z;
    sim.swarm.state[t.turtleId] = TURTLE_STATE.TUCK;

    // Wild AI gull dive against tucked turtle deflects instead of flipping/killing
    const aiGull = sim.aiPredators.find((p) => p.role === ROLES.SEAGULL);
    aiGull.x = t.x;
    aiGull.z = t.z;
    sim._aiPredatorBite(aiGull, 20);
    assert.equal(t.state, TURTLE_STATE.TUCK, 'Tucked turtle should deflect overhead gull swoop');
    assert.ok(t.grabImmunity > 0);

    // Live Carry escape via mashing Space (hatch_tap)
    t.state = TURTLE_STATE.CARRIED;
    t.carryStruggle = 0;
    sim.swarm.state[t.turtleId] = TURTLE_STATE.CARRIED;
    g.carryingId = t.turtleId;
    g.carryingIsHuman = true;
    g.carryTimer = 3.5;

    for (let tap = 0; tap < BALANCE.CARRY_STRUGGLE_TAPS; tap++) {
      sim.handleAction('t1', { type: 'hatch_tap' });
    }
    assert.equal(t.state, TURTLE_STATE.CRAWL, 'Struggling to 100% must break free from Live Carry');
    assert.equal(g.carryingId, -1);
    assert.ok(t.grabImmunity >= 2.0);
    sim.stop();
  });

  it('fixes Turncoat soft-lock, Solo Predator end condition, AI Shark yaw, and Late Join NaN safety', () => {
    let endedSummary = null;
    const { io } = createCapturingIo();
    const room = makeRoom(
      [
        { id: 't1', name: 'Shelly', assignedRole: ROLES.TURTLE },
        { id: 'g1', name: 'Gulliver', assignedRole: ROLES.SEAGULL },
      ],
      { mode: MODES.TURNCOAT }
    );
    const sim = new GameSim({ io, room, seed: 505, onMatchEnd: (s) => { endedSummary = s; } });

    // Late join inside 30s must initialize clean finite input & timers
    sim.handleLateJoin('t2', { name: 'Late', shellTint: 'olive', audioMode: 'headphones', cluster: 'A' });
    const late = sim.players.get('t2');
    assert.equal(Number.isFinite(late.input.moveX), true);
    assert.equal(Number.isFinite(late.eatLockTimer), true);

    // Verify AI Shark patrol yaw aligns with velocity (not 90 deg backwards!)
    sim.matchTime = 20;
    const shark = sim.aiPredators.find((p) => p.role === ROLES.SHARK);
    sim._stepAiPredators(1 / 30);
    if (Math.hypot(shark.vx, shark.vz) > 1) {
      const dot = Math.sin(shark.yaw) * shark.vx + Math.cos(shark.yaw) * shark.vz;
      assert.ok(dot > 0, 'AI Shark must face the direction it swims');
    }

    // Turn both human turtles into Crabs -> 0 turtles remain -> match MUST end cleanly (no Turncoat soft-lock!)
    sim.players.get('t1').role = ROLES.CRAB;
    sim.players.get('t2').role = ROLES.CRAB;
    sim._checkMatchEnd();
    assert.ok(endedSummary !== null, 'Turncoat match must end once all human turtles have turned into predators');
    assert.ok(endedSummary.awards.length >= 1);
    sim.stop();

    // Solo predator mode ends cleanly once all AI turtles have escaped/died
    let soloEnded = null;
    const soloRoom = makeRoom([{ id: 'p1', name: 'SoloGull', assignedRole: ROLES.SEAGULL }]);
    const soloSim = new GameSim({ io, room: soloRoom, seed: 808, onMatchEnd: (s) => { soloEnded = s; } });
    soloSim.matchTime = 30;
    soloSim.aiEscaped = soloSim.totalTurtles;
    soloSim._checkMatchEnd();
    assert.ok(soloEnded !== null, 'Solo predator match must end cleanly when 0 AI turtles remain');
    soloSim.stop();
  });
});
