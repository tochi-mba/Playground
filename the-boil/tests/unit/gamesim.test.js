import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ROLES, MODES, TURTLE_STATE, BALANCE, CARRY_PROFILES, WORLD } from '../../shared/constants.js';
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

    // Wriggle free from AI Gull carry via Space taps (advancing time past 85ms anti-macro rate limit)!
    for (let tap = 0; tap < BALANCE.CARRY_STRUGGLE_TAPS; tap++) {
      sim.matchTime += 0.1;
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
    sim.matchTime = 20;
    sim._aiPredatorBite(aiShark, 22);
    assert.equal(t.state, TURTLE_STATE.CARRIED, 'AI Shark bite must trigger fair live-carry struggle instead of 1-frame delete');
    assert.equal(t.carryByRole, ROLES.SHARK);
    for (let k = 0; k < 30 && !t.dead; k++) sim._stepAiPredators(0.1);
    assert.equal(t.dead, true, 'Failing to escape AI Shark carry must complete the lethal kill');
    sim.stop();
  });

  it('supports underwater kelp stealth vs Sharks and Dive close-call stamina dodge rewards', () => {
    const { io, emitted } = createCapturingIo();
    const room = makeRoom([{ id: 't1', name: 'Shelly', assignedRole: ROLES.TURTLE }]);
    const sim = new GameSim({ io, room, seed: 551, onMatchEnd: () => {} });
    sim.matchTime = 20;
    const t = sim.players.get('t1');
    t.eggProgress = 1;
    t.stamina = 40;

    // 1. Inside reef kelp bed -> AI Shark pickAiTarget ignores turtle completely
    const bed = sim.layout.kelpBeds[0];
    sim.swarm.state.fill(TURTLE_STATE.EGG);
    sim.swarm.state[t.turtleId] = TURTLE_STATE.SWIM;
    sim.swarm.x[t.turtleId] = bed.x;
    sim.swarm.z[t.turtleId] = bed.z;
    assert.equal(sim._pickAiTarget(bed.x + 10, bed.z + 10, 260, true), null, 'Kelp bed must hide swimmer from AI Sharks');

    // 2. Diving past a lunging Shark rewards a Close-Call dodge!
    t.x = 0;
    t.z = 360;
    t.state = TURTLE_STATE.DIVE;
    t.diveOxygen = 4.0;
    t.input.dive = true;
    const aiShark = sim.aiPredators.find((p) => p.role === ROLES.SHARK);
    aiShark.x = 20;
    aiShark.z = 360;
    aiShark.state = 'lunge';
    sim._stepPlayer(t, 1 / 30);
    assert.ok(t.stamina > 60, 'Shark dive-dodge must award adrenaline stamina');
    assert.ok(emitted.some((e) => e.event === 'game_event' && e.payload.type === 'close_call' && e.payload.kind === 'shark_dodge'));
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
      sim.matchTime += 0.1;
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

describe('Role controls and combat regressions', () => {
  for (const role of [ROLES.TURTLE, ROLES.CRAB, ROLES.RACCOON, ROLES.SEAGULL, ROLES.SHARK]) {
    it(role + ' moves or steers to screen right at zero camera yaw', () => {
      const { io } = createCapturingIo();
      const room = makeRoom([{ id: 'p', name: 'Player', assignedRole: role }]);
      const sim = new GameSim({ io, room, seed: 321, onMatchEnd: () => {} });
      const actor = sim.players.get('p');
      if (role === ROLES.CRAB) {
        assert.ok(sim.layout.burrows.every(b => Math.hypot(b.x - actor.x, b.z - actor.z) > b.radius));
        assert.ok(sim.aiPredators.filter(ai => ai.role === role)
          .every(ai => Math.hypot(ai.x - actor.x, ai.z - actor.z) > 24));
      }
      Object.assign(actor, { x: 0, z: role === ROLES.SHARK ? 350 : -310, yaw: 0 });
      if (role === ROLES.TURTLE) {
        actor.state = TURTLE_STATE.CRAWL;
        actor.eggProgress = 1;
      }
      sim.receiveInput('p', { moveX: 1, moveZ: 0, yaw: 0 });
      for (let tick = 0; tick < 12; tick++) sim.stepTick(1 / 30);
      assert.ok(actor.x < 0, 'Expected negative world X when the camera looks down +Z');
      sim.stop();
    });
  }

  it('keeps recently freed players alive during grab immunity', () => {
    const { io } = createCapturingIo();
    const room = makeRoom([
      { id: 'hunter', name: 'Hunter', assignedRole: ROLES.CRAB },
      { id: 'player', name: 'Player', assignedRole: ROLES.TURTLE },
    ]);
    const sim = new GameSim({ io, room, seed: 142, onMatchEnd: () => {} });
    const crab = sim.players.get('hunter');
    const player = sim.players.get('player');
    sim.matchTime = 10;
    Object.assign(crab, { x: 0, z: 0, yaw: 0 });
    Object.assign(player, { x: 0, z: 15, state: TURTLE_STATE.CRAWL, grabImmunity: 1 });
    sim.swarm.state.fill(TURTLE_STATE.EGG);
    sim.swarm.x[player.turtleId] = player.x;
    sim.swarm.z[player.turtleId] = player.z;
    sim.swarm.state[player.turtleId] = player.state;
    sim._recordHistory();
    sim.handleAction('hunter', { type: 'grab_attempt' });
    assert.ok(sim.swarm.isAlive(player.turtleId));
    assert.equal(crab.carryingId, -1);
    assert.equal(crab.stats.aiEaten, 0);
    sim.stop();
  });

  for (const role of [ROLES.CRAB, ROLES.RACCOON]) {
    it(role + ' flips a turtle that can tap to recover and briefly avoid another hit', () => {
      const { io } = createCapturingIo();
      const room = makeRoom([{ id: 't', name: 'Shelly', assignedRole: ROLES.TURTLE }]);
      const sim = new GameSim({ io, room, seed: 50, onMatchEnd: () => {} });
      const player = sim.players.get('t');
      sim.swarm.state.fill(TURTLE_STATE.EGG);
      player.state = TURTLE_STATE.CRAWL;
      player.eggProgress = 1;
      sim.swarm.state[player.turtleId] = player.state;
      const attacker = { role, x: player.x, z: player.z };
      sim._aiPredatorBite(attacker, 15);
      assert.equal(player.state, TURTLE_STATE.FLIPPED);
      for (let taps = 0; taps < 12; taps++) sim.handleAction('t', { type: 'hatch_tap' });
      sim.stepTick(1 / 30);
      assert.equal(player.state, TURTLE_STATE.CRAWL);
      assert.ok(player.grabImmunity > 0);
      sim._aiPredatorBite(attacker, 15);
      assert.equal(player.state, TURTLE_STATE.CRAWL);
      sim.stop();
    });
  }

  for (const role of [ROLES.RACCOON, ROLES.SHARK]) {
    it(role + ' senses nearby movement once per cooldown', () => {
      const { io, emitted } = createCapturingIo();
      const room = makeRoom([{ id: 'p', name: 'Hunter', assignedRole: role }]);
      const sim = new GameSim({ io, room, seed: 63, onMatchEnd: () => {} });
      const actor = sim.players.get('p');
      sim.swarm.x[0] = actor.x;
      sim.swarm.z[0] = actor.z;
      sim.swarm.state[0] = role === ROLES.SHARK ? TURTLE_STATE.DIVE : TURTLE_STATE.SPRINT;
      sim.handleAction('p', { type: 'ability' });
      sim.handleAction('p', { type: 'ability' });
      const signals = emitted.filter(e => e.event === 'sense_pings');
      assert.equal(signals.length, 1);
      assert.equal(signals[0].target, 'p');
      assert.ok(signals[0].payload.pings.some(ping => Math.hypot(ping.x - actor.x, ping.z - actor.z) < 0.01));
      sim.stop();
    });
  }

  for (const submerged of [false, true]) {
    it('shark strike checks dive depth before breaching, submerged=' + submerged, () => {
      const { io } = createCapturingIo();
      const room = makeRoom([{ id: 'shark', name: 'Hunter', assignedRole: ROLES.SHARK }]);
      const sim = new GameSim({ io, room, seed: 103, onMatchEnd: () => {} });
      const shark = sim.players.get('shark');
      Object.assign(shark, { x: 0, z: 350, yaw: 0, submerged });
      sim.swarm.state.fill(TURTLE_STATE.EGG);
      sim.swarm.state[0] = TURTLE_STATE.DIVE;
      sim.swarm.x[0] = 0;
      sim.swarm.z[0] = 370;
      sim._recordHistory();
      sim.handleAction('shark', { type: 'grab_attempt' });
      assert.equal(shark.stats.aiEaten, submerged ? 1 : 0);
      assert.equal(Boolean(sim.swarm.isAlive(0)), !submerged);
      sim.stop();
    });
  }
});

it('shows distant turtle teammates, restricts player cameras to spectators and removes lost targets', () => {
  const { io, emitted } = createCapturingIo();
  const room = makeRoom([
    { id: 'one', name: 'One', assignedRole: ROLES.TURTLE },
    { id: 'two', name: 'Two', assignedRole: ROLES.TURTLE },
    { id: 'bird', name: 'Bird', assignedRole: ROLES.SEAGULL },
  ]);
  const sim = new GameSim({ io, room, seed: 513, onMatchEnd: () => {} });
  const one = sim.players.get('one');
  const two = sim.players.get('two');
  two.x = 550;
  two.state = TURTLE_STATE.CRAWL;
  two.eggProgress = 1;
  const latest = id => emitted.findLast(e => e.event === 'tick_state' && e.target === id).payload;
  sim.stepTick(1 / 30);
  assert.equal(latest('one').friends[0].name, 'Two');
  assert.equal(latest('two').friends[0].name, 'One');
  assert.deepEqual(latest('bird').friends, []);
  assert.equal(latest('bird').viewpoints, undefined);
  assert.equal(latest('one').viewpoints, undefined);
  Object.assign(one, { dead: true, isSpectating: true, state: TURTLE_STATE.DEAD });
  sim.stepTick(1 / 30);
  assert.deepEqual(latest('one').viewpoints.map(p => p.id), ['two', 'bird']);
  assert.deepEqual(latest('two').friends, []);
  two.disconnected = true;
  sim.stepTick(1 / 30);
  assert.deepEqual(latest('one').viewpoints.map(p => p.id), ['bird']);
  sim.stop();
});

describe('Role bonuses', () => {
  function solo(assignedRole) {
    const { io } = createCapturingIo();
    const room = makeRoom([{ id: 'p', name: 'Player', assignedRole, shellTint: 'amber' }]);
    const sim = new GameSim({ io, room, seed: 777, onMatchEnd: () => {} });
    sim.matchTime = 10;
    return [sim, sim.players.get('p')];
  }

  it('discounts sprint cost only with two nearby peers', () => {
    const [sim, a] = solo(ROLES.TURTLE);
    a.state = TURTLE_STATE.CRAWL;
    Object.assign(a.input, { sprint: true, moveZ: 1 });
    sim.swarm.countNearbyPeers = () => 2;
    sim._stepPlayer(a, 1 / 30);
    assert.equal(a.stamina, 99.3);
    sim.swarm.countNearbyPeers = () => 1;
    sim._stepPlayer(a, 1 / 30);
    assert.equal(a.stamina, 98.3);
  });

  it('charges a crab ambush and spends the charge once', () => {
    const [sim, a] = solo(ROLES.CRAB);
    sim.handleAction('p', { type: 'ability' });
    for (let i = 0; i < 40; i++) sim._stepPlayer(a, 1 / 30);
    assert.ok(a.ambushTime >= 1.25);
    sim.handleAction('p', { type: 'grab_attempt' });
    assert.equal(a.lungeSpeed, 190);
    assert.equal(a.ambushTime, 0);
    assert.equal(a.burrowed, false);
  });

  it('ends the raccoon chase boost after flushing seaweed', () => {
    const [sim, a] = solo(ROLES.RACCOON);
    const { x, z } = sim.layout.seaweeds[0];
    Object.assign(a, { x, z });
    sim.handleAction('p', { type: 'interact' });
    assert.equal(a.chaseTimer, 2.5);
    for (let i = 0; i < 76; i++) sim._stepPlayer(a, 1 / 30);
    assert.equal(a.chaseTimer, 0);
  });

  it('breaches above the waves and returns underwater on a held dive', () => {
    const [sim, a] = solo(ROLES.SHARK);
    a.input.dive = true;
    a.z = 480; // Leave clearance below the shark throughout the shoreward lunge.
    const height = () => a.y - getWaterHeight(a.x, a.z, sim.matchTime, sim.layout);
    const advance = () => { for (let i = 0; i < 10; i++) sim._stepPlayer(a, 1 / 30); };
    advance();
    assert.ok(a.submerged);
    sim.handleAction('p', { type: 'grab_attempt' });
    advance();
    assert.ok(height() > 0 && !a.submerged);
    advance();
    advance();
    assert.ok(height() < 0 && a.submerged);
  });
});

describe('Asymmetric live-carry escape & predator counterplay', () => {
  it('scales carry escape difficulty by predator species and supports LMB Grip Clamp', () => {
    const { io, emitted } = createCapturingIo();
    const room = makeRoom([
      { id: 't1', name: 'Shelly', assignedRole: ROLES.TURTLE },
      { id: 'g1', name: 'Gull', assignedRole: ROLES.SEAGULL },
      { id: 's1', name: 'Shark', assignedRole: ROLES.SHARK },
    ]);
    const sim = new GameSim({ io, room, seed: 919, onMatchEnd: () => {} });
    sim.matchTime = 20;
    const t = sim.players.get('t1');
    const g = sim.players.get('g1');
    const s = sim.players.get('s1');
    t.eggProgress = 1;

    // 1. Gull carry at low altitude is easier to escape than Shark submerged Deep Drag
    t.state = TURTLE_STATE.CARRIED;
    t.carryStruggle = 0;
    t.carryByRole = ROLES.SEAGULL;
    sim.swarm.state[t.turtleId] = TURTLE_STATE.CARRIED;
    g.carryingId = t.turtleId;
    g.carryingIsHuman = true;
    g.carryTimer = CARRY_PROFILES.seagull.durSec;
    g.y = getBeachHeight(g.x, g.z, sim.layout) + 20;

    sim.handleAction('t1', { type: 'hatch_tap' });
    const gullOneTap = t.carryStruggle;

    // Predator LMB Grip Clamp knocks back victim struggle & cuts carry timer
    const beforeTimer = g.carryTimer;
    g.clampCooldown = 0;
    sim.handleAction('g1', { type: 'grab_attempt' });
    assert.ok(t.carryStruggle < gullOneTap, 'Predator Grip Clamp must knock back victim struggle');
    assert.ok(g.carryTimer < beforeTimer, 'Predator Grip Clamp must shorten carry kill timer');
    assert.ok(emitted.some((e) => e.event === 'game_event' && e.payload.type === 'carry_clamp'));

    // Reset to Shark submerged Deep Drag -> 1 tap must give much less struggle than Gull
    g.carryingId = -1;
    t.carryStruggle = 0;
    t.carryByRole = ROLES.SHARK;
    s.carryingId = t.turtleId;
    s.carryingIsHuman = true;
    s.carryTimer = CARRY_PROFILES.shark.durSec;
    s.submerged = true;
    sim.handleAction('t1', { type: 'hatch_tap' });
    assert.ok(t.carryStruggle < gullOneTap * 0.5, 'Shark submerged Deep Drag must be far harder to escape than low Gull');
    sim.stop();
  });

  it('triggers Crab Burrow Drag instant kill and allows AI hatchlings to break free from wild AI Gull', () => {
    const { io, emitted } = createCapturingIo();
    const room = makeRoom([
      { id: 't1', name: 'Shelly', assignedRole: ROLES.TURTLE },
      { id: 'c1', name: 'Pinchy', assignedRole: ROLES.CRAB },
    ]);
    const sim = new GameSim({ io, room, seed: 920, onMatchEnd: () => {} });
    const t = sim.players.get('t1');
    const c = sim.players.get('c1');
    t.eggProgress = 1;
    t.state = TURTLE_STATE.CARRIED;
    t.carryByRole = ROLES.CRAB;
    sim.swarm.state[t.turtleId] = TURTLE_STATE.CARRIED;

    // Place Crab directly at a sand burrow -> stepPredatorCarry must instantly finish the kill
    const burrow = sim.layout.burrows[0];
    c.x = burrow.x;
    c.z = burrow.z;
    c.carryingId = t.turtleId;
    c.carryingIsHuman = true;
    c.carryTimer = 3.0;
    sim._stepPlayer(c, 1 / 30);
    assert.equal(t.dead, true, 'Dragging carried prey into a sand burrow must instantly finish the takedown');
    assert.equal(c.carryingId, -1);

    // Wild AI Gull carrying an AI hatchling: AI hatchling struggles and breaks free!
    sim.matchTime = 20;
    const aiGull = sim.aiPredators.find((p) => p.role === ROLES.SEAGULL);
    const aiTid = t.turtleId === 0 ? 1 : 0;
    sim.swarm.state[aiTid] = TURTLE_STATE.CARRIED;
    aiGull.carryingId = aiTid;
    aiGull.carryTimer = 6.0;
    aiGull.carryStruggle = 0.92;
    aiGull.state = 'carry';
    for (let k = 0; k < 20 && aiGull.carryingId >= 0; k++) {
      sim._stepAiPredators(0.05);
    }
    assert.equal(aiGull.carryingId, -1, 'AI hatchling should wriggle free from AI Gull when struggle reaches 100%');
    assert.equal(sim.swarm.state[aiTid], TURTLE_STATE.CRAWL);
    assert.ok(emitted.some((e) => e.event === 'game_event' && e.payload.type === 'carry_escaped' && e.payload.turtleId === aiTid));
    sim.stop();
  });

  it('supports Gull hold-LMB auto-snatch skim and expanded deep-ocean Shark pelagic diving', () => {
    const { io } = createCapturingIo();
    // 1. Gull auto-snatches while holding LMB and skimming low over a crawling hatchling
    const gRoom = makeRoom([{ id: 'g1', name: 'Gull', assignedRole: ROLES.SEAGULL }]);
    const gSim = new GameSim({ io, room: gRoom, seed: 930, onMatchEnd: () => {} });
    gSim.matchTime = 12;
    const gull = gSim.players.get('g1');
    const tid = 1; // non-feisty AI hatchling
    gSim.swarm.state[tid] = TURTLE_STATE.CRAWL;
    gSim.swarm.x[tid] = 0;
    gSim.swarm.z[tid] = -80;
    gull.x = 0;
    gull.z = -92;
    gull.yaw = 0;
    gull.y = getBeachHeight(0, -92, gSim.layout) + 18;
    gull.input.yaw = 0;
    gull.input.attack = true;
    gSim._recordHistory();
    gSim._stepPlayer(gull, 1 / 30);
    assert.ok(gull.stats.aiEaten >= 1 || gull.carryingId >= 0, 'Hold-LMB low skim must auto-snatch prey cleanly');
    gSim.stop();

    // 2. Shark can swim deep into the expanded ocean beyond old z=560 & dive below -15u
    const sRoom = makeRoom([{ id: 's1', name: 'ReefShark', assignedRole: ROLES.SHARK }]);
    const sSim = new GameSim({ io, room: sRoom, seed: 931, onMatchEnd: () => {} });
    sSim.matchTime = 12;
    const shark = sSim.players.get('s1');
    shark.x = 0;
    shark.z = 740;
    shark.yaw = 0;
    shark.input.yaw = 0;
    shark.input.moveZ = 1;
    shark.input.dive = true;
    for (let k = 0; k < 25; k++) sSim._stepPlayer(shark, 1 / 30);
    assert.ok(shark.z > 740 && shark.z < WORLD.MAX_Z, `Shark should roam expanded deep ocean past z=740 (got z=${shark.z})`);
    const wy = getWaterHeight(shark.x, shark.z, sSim.matchTime, sSim.layout);
    assert.ok(shark.y < wy - 14, `Deep-ocean submerged Shark must dive deep beneath surface (y=${shark.y}, wy=${wy})`);
    sSim.stop();
  });
});
