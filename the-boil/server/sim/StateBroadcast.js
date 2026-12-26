import { BALANCE, ROLES, TURTLE_STATE } from '../../shared/constants.js';

export function buildJoinSnapshot(sim, socketId) {
  const actor = sim.players.get(socketId);
  const isPredator = actor && actor.role !== ROLES.TURTLE;
  const isTurtle = actor && actor.role === ROLES.TURTLE;

  const initX = new Float32Array(sim.swarm.count);
  const initZ = new Float32Array(sim.swarm.count);
  const initYaw = new Float32Array(sim.swarm.count);
  const initState = new Uint8Array(sim.swarm.count);
  const initTint = new Uint8Array(sim.swarm.count);
  for (let i = 0; i < sim.swarm.count; i++) {
    initX[i] = sim.swarm.x[i];
    initZ[i] = sim.swarm.z[i];
    initYaw[i] = sim.swarm.yaw[i];
    initState[i] = sim.swarm.state[i];
    initTint[i] = sim.swarm.tint[i];
  }

  return {
    seed: sim.seed,
    biome: sim.settings.biome,
    mode: sim.settings.mode,
    settings: sim.settings,
    layout: sim.layout,
    totalTurtles: sim.swarm.count,
    matchTime: sim.matchTime,
    actId: sim.actId,
    myId: socketId,
    myRole: actor?.role || ROLES.TURTLE,
    myTurtleId: isTurtle ? actor.turtleId : -1,
    mySpawn: actor ? { x: actor.x, y: actor.y, z: actor.z, yaw: actor.yaw } : { x: 0, y: 40, z: -380, yaw: 0 },
    isPredator,
    friends:
      isTurtle
        ? Array.from(sim.players.values())
            .filter((p) => p.role === ROLES.TURTLE && p.id !== socketId && !p.dead && !p.survived && !p.disconnected)
            .map((p) => ({ id: p.id, name: p.name, shellTint: p.shellTint }))
        : [],
    swarmInit: {
      x: Array.from(initX, (v) => Math.round(v * 10) / 10),
      z: Array.from(initZ, (v) => Math.round(v * 10) / 10),
      yaw: Array.from(initYaw, (v) => Math.round(v * 100) / 100),
      state: Array.from(initState),
      tint: Array.from(initTint),
    },
  };
}

export function computeAwards(sim) {
  const list = Array.from(sim.players.values());
  const awards = [];
  if (list.length === 0) return awards;

  const loudest = list.reduce((b, a) => (a.stats.noiseAlerts > b.stats.noiseAlerts ? a : b), list[0]);
  if (loudest.stats.noiseAlerts > 0) {
    awards.push({
      title: 'Loudest Snack',
      winner: loudest.name,
      stat: `${loudest.stats.noiseAlerts} noise alerts (${loudest.stats.peakSnr} dB peak)`,
    });
  }
  const npc = list
    .filter((p) => p.originalRole === ROLES.TURTLE)
    .sort((a, b) => b.stats.closeCalls - a.stats.closeCalls)[0];
  if (npc && npc.stats.closeCalls > 1) {
    awards.push({
      title: 'Oscar-Winning NPC',
      winner: npc.name,
      stat: `${npc.stats.closeCalls.toFixed(1)}s blending near predators`,
    });
  }
  const surfer = [...list].sort((a, b) => b.stats.wavesDucked - a.stats.wavesDucked)[0];
  if (surfer && surfer.stats.wavesDucked > 0) {
    awards.push({
      title: 'Wave Phantom',
      winner: surfer.name,
      stat: `${surfer.stats.wavesDucked} breaking waves ducked`,
    });
  }
  const hero = [...list].sort((a, b) => b.stats.friendsFlipped - a.stats.friendsFlipped)[0];
  if (hero && hero.stats.friendsFlipped > 0) {
    awards.push({
      title: 'Hero Flipper',
      winner: hero.name,
      stat: `${hero.stats.friendsFlipped} stranded friends rescued`,
    });
  }
  const sniper = [...list].sort((a, b) => b.stats.humanCatches - a.stats.humanCatches)[0];
  if (sniper && sniper.stats.humanCatches > 0) {
    awards.push({
      title: 'Apex Sniper',
      winner: sniper.name,
      stat: `${sniper.stats.humanCatches} hatchlings snatched`,
    });
  }
  const buffet = [...list].sort((a, b) => b.stats.aiEaten - a.stats.aiEaten)[0];
  if (buffet && buffet.stats.aiEaten >= 2) {
    awards.push({
      title: 'AI Buffet Champion',
      winner: buffet.name,
      stat: `${buffet.stats.aiEaten} innocent bots swallowed`,
    });
  }
  const crater = [...list].sort((a, b) => b.stats.timeInFootprints - a.stats.timeInFootprints)[0];
  if (crater && crater.stats.timeInFootprints > 2) {
    awards.push({
      title: 'Crater Victim',
      winner: crater.name,
      stat: `${crater.stats.timeInFootprints.toFixed(1)}s trapped in footprints`,
    });
  }
  if (awards.length === 0) {
    const first = list[0];
    awards.push({
      title: 'Brave Hatchling',
      winner: first.name,
      stat: first.survived ? 'Reached the Sargassum raft!' : 'Braved the moonlit beach',
    });
  }
  return awards;
}

export function broadcastState(sim) {
  const sliceLen = Math.min(BALANCE.ROLLING_SLICE_PER_TICK, sim.swarm.count);
  const slice = new Array(sliceLen * sim.sliceStride);
  for (let k = 0; k < sliceLen; k++) {
    const id = (sim.sliceCursor + k) % sim.swarm.count;
    sim.swarm.packEntry(id, slice, k * sim.sliceStride);
  }
  sim.sliceCursor = (sim.sliceCursor + sliceLen) % sim.swarm.count;

  const predators = [];
  for (const p of sim.players.values()) {
    if (p.role !== ROLES.TURTLE && !p.dead) {
      predators.push({
        id: p.id,
        name: p.name,
        role: p.role,
        x: Math.round(p.x * 10) / 10,
        y: Math.round(p.y * 10) / 10,
        z: Math.round(p.z * 10) / 10,
        vx: Math.round(p.vx * 10) / 10,
        vy: Math.round(p.vy * 10) / 10,
        vz: Math.round(p.vz * 10) / 10,
        yaw: Math.round(p.yaw * 100) / 100,
        diving: p.diving,
        burrowed: p.burrowed,
        submerged: p.submerged,
        lunge: p.lungeTimer > 0,
        snap: p.snapTimer > 0,
        interact: p.interactTimer > 0,
        sense: p.senseTimer > 0,
        stuffed: p.stuffedTimer > 0,
        carrying: p.carryingId >= 0,
      });
    }
  }
  const aiPreds = sim.aiPredators.map((ai) => ({
    id: ai.id,
    role: ai.role,
    x: Math.round(ai.x * 10) / 10,
    y: Math.round(ai.y * 10) / 10,
    z: Math.round(ai.z * 10) / 10,
    vx: Math.round((ai.vx || 0) * 10) / 10,
    vz: Math.round((ai.vz || 0) * 10) / 10,
    yaw: Math.round(ai.yaw * 100) / 100,
    state: ai.state,
    carrying: ai.carryingId >= 0,
  }));

  const aliveMask = sim.tick % 30 === 0 ? Array.from(sim.swarm.aliveMask) : null;

  let humansEscaped = 0;
  let humansTotal = 0;
  let humansAlive = 0;
  for (const a of sim.players.values()) {
    if (a.originalRole === ROLES.TURTLE) {
      humansTotal++;
      if (a.survived) humansEscaped++;
      else if (!a.dead && a.role === ROLES.TURTLE) humansAlive++;
    }
  }

  const common = {
    t: Math.round(sim.matchTime * 100) / 100,
    tick: sim.tick,
    act: sim.actId,
    sunZ: Math.round(sim.sunlineZ),
    fog: sim.fogBoost > 0,
    lanterns: sim.layout.lanterns.map((l) => l.active),
    mines:
      sim.chaosMode && sim.layout.mines
        ? sim.layout.mines.map((m) => (m.state === 'exploded' ? 2 : m.state === 'armed' ? 1 : 0))
        : null,
    scatteredSeaweeds: sim.layout.seaweeds.map((sw) => (sw.scatteredTimer > 0 ? 1 : 0)),
    flippedDriftwoods: sim.layout.driftwoods.map((d) => (d.flipped ? 1 : 0)),
    predators,
    aiPreds,
    seaLion: { x: sim.seaLion.x, y: sim.seaLion.y, z: sim.seaLion.z, awake: sim.seaLion.awake },
    sliceStride: sim.sliceStride,
    slice,
    aliveMask,
    humansEscaped,
    humansAlive,
    humansTotal,
    aiAlive: Math.max(0, sim.totalTurtles - sim.aiDead - sim.aiEscaped - humansTotal),
  };

  const active = Array.from(sim.players.values()).filter(p =>
    !p.dead && !p.survived && !p.isSpectating && !p.disconnected);
  const turtles = active.filter(p => p.role === ROLES.TURTLE).map(p => ({
    id: p.id, name: p.name, turtleId: p.turtleId, trailHue: p.trailHue,
    x: p.x, y: p.y, z: p.z, yaw: p.yaw, state: p.state,
    flipped: p.state === TURTLE_STATE.FLIPPED,
    carried: p.state === TURTLE_STATE.CARRIED,
  }));
  const viewpoints = active.map(p => ({
    id: p.id, name: p.name, role: p.role, yaw: p.input.yaw, pitch: p.input.pitch,
  }));

  for (const a of sim.players.values()) {
    const friendPositions = a.role === ROLES.TURTLE ? turtles.filter(p => p.id !== a.id) : [];
    sim.io.to(a.id).emit('tick_state', {
      ...(a.isSpectating ? { viewpoints } : {}),
      ...common,
      me: {
        role: a.role,
        x: Math.round(a.x * 100) / 100,
        y: Math.round(a.y * 100) / 100,
        z: Math.round(a.z * 100) / 100,
        vx: Math.round(a.vx * 10) / 10,
        vy: Math.round(a.vy * 10) / 10,
        vz: Math.round(a.vz * 10) / 10,
        yaw: Math.round(a.yaw * 1000) / 1000,
        gaitPhase: Math.round(a.gaitPhase * 100) / 100,
        surface: a.surface,
        state: a.state,
        eggProgress: Math.round(a.eggProgress * 100) / 100,
        drafting: !!a.drafting,
        ambushReady: a.ambushTime >= 1.25,
        chase: a.chaseTimer || 0,
        breaching: a.breachTimer > 0,
        stamina: Math.round(a.stamina),
        sprintExhausted: a.sprintExhausted,
        hydration: Math.round(a.hydration),
        diveOxygen: Math.round(a.diveOxygen * 10) / 10,
        selfRightProg: Math.round((a.selfRightProg / BALANCE.SELF_RIGHT_SOLO_SEC) * 100) / 100,
        carryStruggle: Math.round(a.carryStruggle * 100) / 100,
        carryByRole: a.carryByRole || null,
        preyStruggle: Math.round((a.preyStruggle || 0) * 100) / 100,
        grabImmunity: Math.round(a.grabImmunity * 10) / 10,
        dead: a.dead,
        survived: a.survived,
        isSpectating: a.isSpectating,
        bellyPips: a.bellyPips,
        eatLock: Math.round(a.eatLockTimer * 10) / 10,
        stuffed: Math.round(a.stuffedTimer * 10) / 10,
        abilityCd: Math.round(a.abilityCooldown * 10) / 10,
        grabCd: Math.round(a.grabCooldown * 10) / 10,
        wetFeathers: Math.round(a.wetFeathersTimer * 10) / 10,
        carryTimer: Math.round(a.carryTimer * 10) / 10,
        entryDelay:
          sim.players.size > 1
            ? Math.max(0, Math.round((BALANCE.PREDATOR_ENTRY_DELAY_SEC - sim.matchTime) * 10) / 10)
            : 0,
        aiEaten: a.stats.aiEaten,
        soloTarget: sim.players.size === 1 && a.role !== ROLES.TURTLE ? sim.soloPredTarget : 0,
        carrying: a.carryingId >= 0,
        diving: a.diving,
        lunge: a.lungeTimer > 0,
        submerged: a.submerged,
        burrowed: a.burrowed,
        surfSwapReady: sim.surfSwapUnlocked && (a.role === ROLES.CRAB || a.role === ROLES.RACCOON) && a.z > 65,
        lastSeq: a.input.seq || 0,
      },
      friends: friendPositions,
    });
  }
}
