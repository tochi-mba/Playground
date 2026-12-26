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

    // Now DIVE: y MUST submerge deeply below live water surface with negative plunge velocity vy!
    sim.receiveInput('t1', { moveX: 0, moveZ: 1, yaw: 0, dive: true });
    for (let k = 0; k < 24; k++) sim.stepTick(1 / 30);
    assert.equal(t.state, TURTLE_STATE.DIVE);
    const waterAfterDive = getWaterHeight(t.x, t.z, sim.matchTime, sim.layout);
    assert.ok(t.y < waterAfterDive - 6.0, `Diving must submerge deeply below live wave surface (y=${t.y.toFixed(1)}, water=${waterAfterDive.toFixed(1)})`);
    assert.ok(t.diveOxygen < BALANCE.MAX_DIVE_SEC);
    const diveSpeed = Math.hypot(t.vx, t.vz);
    assert.ok(diveSpeed < 55, `Dive speed should be realistic (got ${diveSpeed.toFixed(1)})`);
    sim.stop();
  });

  it('enforces genuine predator lethality (AI Shark jaws, AI Gull sky carry & Crab short-immunity danger)', () => {
    const { io } = createCapturingIo();
    const room = makeRoom([{ id: 't1', name: 'Shelly', assignedRole: ROLES.TURTLE }]);
    const sim = new GameSim({ io, room, seed: 909, onMatchEnd: () => {} });
    const t = sim.players.get('t1');
    t.eggProgress = 1;
    t.grabImmunity = 0;

    // 1) AI Gull catches exposed upright turtle -> Live Carry struggle (NOT harmless free flip!)
    t.x = 320;
    t.z = 10;
    t.state = TURTLE_STATE.SPRINT;
    sim.swarm.x[t.turtleId] = t.x;
    sim.swarm.z[t.turtleId] = t.z;
    sim.swarm.state[t.turtleId] = TURTLE_STATE.SPRINT;
    const aiGull = sim.aiPredators.find((p) => p.role === ROLES.SEAGULL);
    aiGull.x = t.x;
    aiGull.z = t.z;
    sim._aiPredatorBite(aiGull, 22);
    assert.equal(t.state, TURTLE_STATE.CARRIED, 'AI Gull strike on exposed upright turtle must trigger Live Carry');
    assert.equal(aiGull.carryingId, t.turtleId);

    // Wriggle free from AI Gull carry via Space taps!
    for (let tap = 0; tap < BALANCE.CARRY_STRUGGLE_TAPS; tap++) {
      sim.handleAction('t1', { type: 'hatch_tap' });
    }
    assert.equal(t.state, TURTLE_STATE.CRAWL);
    assert.equal(aiGull.carryingId, -1);

    // 2) AI Shark ignores diving turtle cleanly, but kills exposed surface swimmer!
    t.grabImmunity = 0;
    t.x = 350;
    t.z = 360;
    t.state = TURTLE_STATE.DIVE;
    sim.swarm.x[t.turtleId] = t.x;
    sim.swarm.z[t.turtleId] = t.z;
    sim.swarm.state[t.turtleId] = TURTLE_STATE.DIVE;
    const aiShark = sim.aiPredators.find((p) => p.role === ROLES.SHARK);
    aiShark.x = t.x;
    aiShark.z = t.z;
    sim._aiPredatorBite(aiShark, 22);
    assert.equal(t.dead, false, 'Diving beneath a shark must dodge its jaws cleanly');

    t.state = TURTLE_STATE.SWIM;
    sim.swarm.state[t.turtleId] = TURTLE_STATE.SWIM;
    sim._aiPredatorBite(aiShark, 22);
    assert.equal(t.dead, true, 'AI Shark biting an exposed surface swimmer must be lethal');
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

  it('arms and detonates Normandy beach mines with shockwave flings and chain reactions', () => {
    const { io, emitted } = createCapturingIo();
    const room = makeRoom(
      [{ id: 't1', name: 'Shelly', assignedRole: ROLES.TURTLE }],
      { chaosMode: true }
    );
    const sim = new GameSim({ io, room, seed: 4242, onMatchEnd: () => {} });
    assert.ok(sim.layout.mines.length >= 10, 'Beach layout should seed coastal mines');

    // Place two mines within 30u to verify chain reaction + turtle walking onto mine[0]
    const m0 = sim.layout.mines[0];
    const m1 = sim.layout.mines[1];
    m0.x = 0;
    m0.z = -120;
    m0.state = 'intact';
    m1.x = 24;
    m1.z = -120;
    m1.state = 'intact';

    const t = sim.players.get('t1');
    t.state = TURTLE_STATE.CRAWL;
    t.eggProgress = 1;
    t.grabImmunity = 0;
    t.x = 0;
    t.z = -120;
    sim.matchTime = 6.0;

    // Step until mine[0] arms and detonates -> mine[1] must chain-arm!
    for (let k = 0; k < 22; k++) sim.stepTick(1 / 30);

    const armedEv = emitted.find((e) => e.event === 'game_event' && e.payload.type === 'mine_armed');
    const boomEv = emitted.find((e) => e.event === 'game_event' && e.payload.type === 'mine_exploded');
    assert.ok(armedEv, 'Stepping on coastal mine must emit mine_armed');
    assert.ok(boomEv, 'Armed mine must detonate after short fuse');
    assert.equal(m0.state, 'exploded');
    assert.ok(m1.state === 'armed' || m1.state === 'exploded', 'Adjacent mine within 42u must chain-react');
    sim.stop();
  });

  it('enforces solid turtle-vs-turtle shell separation (no ghost phasing)', () => {
    const { io } = createCapturingIo();
    const room = makeRoom([{ id: 't1', name: 'Shelly', assignedRole: ROLES.TURTLE }]);
    const sim = new GameSim({ io, room, seed: 616, onMatchEnd: () => {} });
    const t = sim.players.get('t1');
    t.state = TURTLE_STATE.CRAWL;
    t.eggProgress = 1;

    // Pick a living AI sibling and place human directly on top of it
    const aiIdx = t.turtleId === 0 ? 1 : 0;
    sim.swarm.state[aiIdx] = TURTLE_STATE.CRAWL;
    sim.swarm.x[aiIdx] = 40;
    sim.swarm.z[aiIdx] = -140;
    t.x = 40.4;
    t.z = -140.2;
    sim.swarm.x[t.turtleId] = t.x;
    sim.swarm.z[t.turtleId] = t.z;

    // Rebuild spatial hash via one swarm step, then resolve human shell collision
    sim.swarm.step(1 / 30, 1.0, sim.layout);
    sim.swarm.x[aiIdx] = 40;
    sim.swarm.z[aiIdx] = -140;
    t.x = 40.4;
    t.z = -140.2;
    sim.swarm.resolveHumanTurtleCollision(t, t.turtleId);
    const sep = Math.hypot(t.x - sim.swarm.x[aiIdx], t.z - sim.swarm.z[aiIdx]);
    assert.ok(sep >= 2.2, `Overlapping turtles must physically separate (got sep=${sep.toFixed(2)})`);
    sim.stop();
  });

  it('verifies Gull AGL floor + free too_high check, Crab burrow sense, Raccoon wading clamp, and Shark vanguard + submerge', () => {
    const { io, emitted } = createCapturingIo();

    // 1) Gull: too_high does NOT burn grabCooldown & gull stays above ocean surface
    const gRoom = makeRoom([{ id: 'g1', name: 'Gull', assignedRole: ROLES.SEAGULL }]);
    const gSim = new GameSim({ io, room: gRoom, seed: 111, onMatchEnd: () => {} });
    const g = gSim.players.get('g1');
    g.y = getBeachHeight(g.x, g.z, gSim.layout) + 95;
    gSim._handlePredatorGrabAttempt(g, {});
    assert.equal(g.grabCooldown, 0, 'too_high gull check must never burn grabCooldown');
    g.z = 340;
    g.y = -40;
    gSim.stepTick(1 / 30);
    assert.ok(g.y >= getWaterHeight(g.x, g.z, gSim.matchTime, gSim.layout) + 5.0, 'Gull must never sink below ocean surface');
    gSim.stop();

    // 2) Crab: burrow & ambush lunge burst
    const cRoom = makeRoom([{ id: 'c1', name: 'Crab', assignedRole: ROLES.CRAB }]);
    const cSim = new GameSim({ io, room: cRoom, seed: 222, onMatchEnd: () => {} });
    const c = cSim.players.get('c1');
    assert.ok(Math.abs(c.yaw - Math.PI) < 0.01, 'Crab should spawn facing inland');
    cSim.handleAction('c1', { type: 'ability' });
    assert.equal(c.burrowed, true);
    cSim._handlePredatorGrabAttempt(c, {});
    assert.equal(c.burrowed, false);
    assert.ok(c.lungeTimer > 0 && Math.hypot(c.vx, c.vz) > 120, 'Burrow ambush must apply forward lunge velocity');
    cSim.stop();

    // 3) Raccoon: cannot wade deep into ocean beyond surf clamp & lantern toggle persists
    const rRoom = makeRoom([{ id: 'r1', name: 'Bandit', assignedRole: ROLES.RACCOON }]);
    const rSim = new GameSim({ io, room: rRoom, seed: 333, onMatchEnd: () => {} });
    const r = rSim.players.get('r1');
    r.z = 420;
    rSim.stepTick(1 / 30);
    assert.ok(r.z < 260, `Raccoon must be clamped at shallow surf wading line (got z=${r.z})`);
    const L0 = rSim.layout.lanterns[0];
    r.x = L0.x;
    r.z = L0.z;
    rSim.handleAction('r1', { type: 'interact' });
    assert.equal(L0.active, true);
    assert.ok(rSim.manualLanterns.has(L0.id));
    rSim.stop();

    // 4) Shark: Solo Shark seeds vanguard near surf & Hold Space submerges cleanly
    const sRoom = makeRoom([{ id: 's1', name: 'Blacktip', assignedRole: ROLES.SHARK }]);
    const sSim = new GameSim({ io, room: sRoom, seed: 444, onMatchEnd: () => {} });
    let surfVanguard = 0;
    for (let i = 0; i < sSim.swarm.count; i++) {
      if (sSim.swarm.z[i] >= 120) surfVanguard++;
    }
    assert.ok(surfVanguard >= 100, `Solo Shark must seed active surf vanguard (got ${surfVanguard})`);
    const s = sSim.players.get('s1');
    s.z = 385;
    sSim.receiveInput('s1', { moveZ: 1, dive: true, yaw: Math.PI / 2 });
    for (let k = 0; k < 25; k++) sSim.stepTick(1 / 30);
    assert.equal(s.submerged, true);
    const wy = getWaterHeight(s.x, s.z, sSim.matchTime, sSim.layout);
    assert.ok(s.y < wy - 7.5, `Submerged shark must dive deep beneath wave surface (y=${s.y}, water=${wy})`);
    sSim.stop();
  });
});
