import {
  WORLD,
  ROLES,
  MODES,
  TURTLE_STATE,
  TICK_RATE,
  TICK_DT,
  HISTORY_TICKS,
  MAX_REWIND_MS,
  BALANCE,
  ACTS,
} from '../shared/constants.js';
import {
  createRng,
  clamp,
  generateBeachLayout,
  getBeachHeight,
  getBeachNormal,
  getWaterHeight,
  getWaveState,
  getSurfaceType,
  isInsideSeaweed,
  isInsideSeaOats,
  isInsideFootprint,
  resolveObstacleCollision,
} from '../shared/terrain.js';
import { SwarmEngine } from '../shared/swarmMath.js';

function distPointToSegment2D(px, pz, ax, az, bx, bz) {
  const abx = bx - ax;
  const abz = bz - az;
  const denom = abx * abx + abz * abz;
  const t = denom > 0.0001 ? clamp(((px - ax) * abx + (pz - az) * abz) / denom, 0, 1) : 0;
  return Math.hypot(px - (ax + abx * t), pz - (az + abz * t));
}

export class GameSim {
  constructor({ io, room, seed, onMatchEnd }) {
    this.io = io;
    this.room = room;
    this.seed = seed;
    this.onMatchEnd = onMatchEnd;
    this.rng = createRng(seed ^ 0xa2b4c6);

    this.settings = room.settings;
    this.layout = generateBeachLayout(seed, this.settings.biome);
    this.totalTurtles = Math.min(1500, Math.max(250, this.settings.swarmSize || 800));
    this.swarm = new SwarmEngine(this.totalTurtles);

    // Actors indexed by socketId
    this.players = new Map();
    // Map turtleId -> socketId for human turtles (SERVER-ONLY, never sent to predators!)
    this.humanTurtleMap = new Map();
    // AI predator entities filling unpicked niches + ambient wildlife
    this.aiPredators = [];

    // Ring buffer of turtle positions for lag-compensated swept-capsule hit detection
    this.historyHead = 0;
    this.historyTicks = new Array(HISTORY_TICKS).fill(0);
    this.histX = Array.from({ length: HISTORY_TICKS }, () => new Float32Array(this.totalTurtles));
    this.histZ = Array.from({ length: HISTORY_TICKS }, () => new Float32Array(this.totalTurtles));

    // Rolling slice cursor (7 integers per entry: id, x*10, z*10, yaw*100, state, wet*100, y*10)
    this.sliceCursor = 0;
    this.sliceStride = 7;

    // Match clock & AI Director state
    this.running = false;
    this.ended = false;
    this.tick = 0;
    this.matchTime = 0;
    this.actId = 1;
    this.sunlineZ = WORLD.MIN_Z - 40;
    this.fogBoost = 0;
    this.lanternEventTimer = 0;
    this.surfSwapUnlocked = false;
    this.lateBoilTriggered = false;
    this.lanternRubberBandDone = false;
    this.screechEvents = [];
    this.noiseRipples = [];
    this.bannerText = '';
    this.bannerTimer = 0;
    this.timerHandle = null;
    this.lastRealTs = Date.now();
    this.aiEscaped = 0;
    this.aiDead = 0;
    this._tmpNorm = { x: 0, y: 1, z: 0 };

    // Snoozing Sea Lion / Monk Seal giant
    this.seaLion = {
      x: this.layout.seaLionSpot.x,
      z: this.layout.seaLionSpot.z,
      y: getBeachHeight(this.layout.seaLionSpot.x, this.layout.seaLionSpot.z, this.layout) + 4,
      yaw: 0.4,
      awake: false,
      wakeTimer: 0,
      barkCooldown: 0,
      inSurf: false,
    };

    this._initEntities();
  }

  _createActor(id, name, role, opts = {}) {
    const isTurtle = role === ROLES.TURTLE;
    return {
      id,
      name: name || 'Hatchling',
      role,
      originalRole: opts.originalRole || role,
      shellTint: opts.shellTint || 'olive',
      audioMode: opts.audioMode || 'headphones',
      cluster: opts.cluster || 'A',
      turtleId: opts.turtleId ?? -1,
      x: opts.x ?? 0,
      y: opts.y ?? 0,
      z: opts.z ?? 0,
      vx: 0,
      vy: 0,
      vz: 0,
      yaw: opts.yaw ?? 0,
      pitch: 0,
      roll: 0,
      gaitPhase: this.rng() * Math.PI * 2,
      surface: 'dry_sand',
      state: opts.state ?? (isTurtle ? TURTLE_STATE.EGG : 0),
      eggProgress: opts.eggProgress ?? 0,
      stamina: 100,
      sprintExhausted: false,
      hydration: 100,
      diveOxygen: BALANCE.MAX_DIVE_SEC,
      grabImmunity: opts.grabImmunity ?? 0,
      selfRightProg: 0,
      carryStruggle: 0,
      lastCloseCallSec: -10,
      lastChirpSec: -10,
      lastWaveTumbleSec: -10,
      facecampTimer: 0,
      campTimer: 0,
      afkTimer: 0,
      disconnected: false,
      dead: Boolean(opts.dead),
      survived: false,
      isSpectating: Boolean(opts.isSpectating),
      spiritCooldown: 0,
      // Predator state
      bellyPips: 0,
      bellyDecayTimer: 0,
      eatLockTimer: 0,
      stuffedTimer: 0,
      abilityCooldown: 0,
      grabCooldown: 0,
      carryingId: -1,
      carryingIsHuman: false,
      carryTimer: 0,
      diving: false,
      diveTimer: 0,
      diveLockYaw: 0,
      burrowed: false,
      wetFeathersTimer: 0,
      voiceLevel: 0,
      voiceSnr: 0,
      // Live input snapshot (always fully initialized — zero NaN!)
      input: {
        moveX: 0,
        moveZ: 0,
        yaw: opts.yaw ?? 0,
        pitch: 0,
        sprint: false,
        blend: false,
        tuck: false,
        dive: false,
        interact: false,
        attack: false,
        ability: false,
        hatchTap: false,
        rockSide: 0,
        seq: 0,
      },
      // Nature documentary stats
      stats: {
        aiEaten: 0,
        humanCatches: 0,
        friendsFlipped: 0,
        noiseAlerts: 0,
        peakSnr: 0,
        closeCalls: 0,
        wavesDucked: 0,
        timeInFootprints: 0,
        survived: false,
        caughtAtSec: -1,
        lastAlertSec: -10,
      },
    };
  }

  _initEntities() {
    const playerList = Array.from(this.room.players.values());
    const humanTurtles = playerList.filter((p) => p.assignedRole === ROLES.TURTLE);

    // Shuffle human hatchling IDs uniformly across 0..totalTurtles-1 (anti-ESP!)
    const chosenIds = [];
    const usedIds = new Set();
    while (chosenIds.length < humanTurtles.length && chosenIds.length < this.totalTurtles) {
      const id = Math.floor(this.rng() * this.totalTurtles);
      if (!usedIds.has(id)) {
        usedIds.add(id);
        chosenIds.push(id);
      }
    }

    this.swarm.init(this.totalTurtles, this.seed, this.layout, chosenIds);

    const homeNest = this.layout.nests[1] || this.layout.nests[0];
    let hIdx = 0;
    for (const p of playerList) {
      const role = p.assignedRole;
      const isTurtle = role === ROLES.TURTLE;
      const actor = this._createActor(p.id, p.name, role, {
        shellTint: p.shellTint,
        audioMode: p.audioMode,
        cluster: p.cluster,
      });

      if (isTurtle) {
        const tid = chosenIds[hIdx++];
        actor.turtleId = tid;
        this.humanTurtleMap.set(tid, p.id);
        const angle = (hIdx / Math.max(1, humanTurtles.length)) * Math.PI * 2;
        const r = Math.min(18, 6 + hIdx * 4);
        actor.x = homeNest.x + Math.cos(angle) * r;
        actor.z = homeNest.z + Math.sin(angle) * r;
        actor.y = getBeachHeight(actor.x, actor.z, this.layout) + 0.38;
        actor.yaw = 0;
        actor.state = TURTLE_STATE.EGG;
        this.swarm.x[tid] = actor.x;
        this.swarm.z[tid] = actor.z;
        this.swarm.y[tid] = actor.y;
        this.swarm.state[tid] = TURTLE_STATE.EGG;
      } else {
        this._spawnPredatorActor(actor, role);
      }

      this.players.set(p.id, actor);
    }

    this._spawnAiPredators(playerList);
    this._recordHistory();
  }

  _spawnPredatorActor(actor, role) {
    actor.role = role;
    actor.vx = 0;
    actor.vy = 0;
    actor.vz = 0;
    actor.diving = false;
    actor.diveTimer = 0;
    actor.burrowed = false;
    actor.carryingId = -1;
    actor.carryingIsHuman = false;
    actor.carryTimer = 0;
    actor.eatLockTimer = 0;
    actor.stuffedTimer = 0;
    actor.bellyPips = 0;
    actor.bellyDecayTimer = 0;
    if (role === ROLES.SEAGULL) {
      actor.x = -240 + this.rng() * 480;
      actor.z = -180 + this.rng() * 260;
      actor.y = 135;
      actor.yaw = 0.5;
    } else if (role === ROLES.CRAB) {
      const burrow = this.layout.burrows[Math.floor(this.rng() * this.layout.burrows.length)];
      actor.x = burrow.x;
      actor.z = burrow.z;
      actor.y = getBeachHeight(actor.x, actor.z, this.layout) + 0.5;
    } else if (role === ROLES.RACCOON) {
      actor.x = -300 + this.rng() * 600;
      actor.z = -240;
      actor.y = getBeachHeight(actor.x, actor.z, this.layout) + 0.6;
    } else if (role === ROLES.SHARK) {
      actor.x = -260 + this.rng() * 520;
      actor.z = 330;
      actor.y = getWaterHeight(actor.x, actor.z, this.matchTime, this.layout) - 3.2;
    }
  }

  _spawnAiPredators(playerList) {
    const humanRoles = new Set(playerList.map((p) => p.assignedRole));
    const isCoop = this.settings.mode === MODES.COOP;
    const isSolo = playerList.length === 1;

    const specs = [
      { role: ROLES.SEAGULL, count: isCoop || isSolo ? 2 : humanRoles.has(ROLES.SEAGULL) ? 1 : 2 },
      { role: ROLES.CRAB, count: isCoop || isSolo ? 3 : humanRoles.has(ROLES.CRAB) ? 2 : 3 },
      { role: ROLES.RACCOON, count: isCoop ? 2 : humanRoles.has(ROLES.RACCOON) ? 0 : 1 },
      { role: ROLES.SHARK, count: isCoop || isSolo ? 2 : humanRoles.has(ROLES.SHARK) ? 1 : 2 },
    ];

    let idx = 0;
    for (const s of specs) {
      for (let k = 0; k < s.count; k++) {
        const ai = {
          id: `ai_${s.role}_${idx++}`,
          role: s.role,
          x: -360 + this.rng() * 720,
          y: s.role === ROLES.SEAGULL ? 130 + this.rng() * 40 : 0,
          z: s.role === ROLES.SHARK ? 300 + this.rng() * 140 : -180 + this.rng() * 340,
          vx: 0,
          vz: 0,
          yaw: this.rng() * Math.PI * 2,
          pitch: 0,
          state: 'patrol', // patrol | telegraph | dive | lunge | retreat
          timer: 1.5 + this.rng() * 3.5,
          targetX: 0,
          targetZ: 0,
          eatLock: 0,
          orbitAngle: this.rng() * Math.PI * 2,
          orbitDir: this.rng() < 0.5 ? 1 : -1,
          homeBurrow: this.layout.burrows[idx % this.layout.burrows.length],
          patrolDir: this.rng() < 0.5 ? 1 : -1,
        };
        if (s.role === ROLES.CRAB) {
          ai.x = ai.homeBurrow.x + (this.rng() - 0.5) * 40;
          ai.z = ai.homeBurrow.z + (this.rng() - 0.5) * 40;
          ai.y = getBeachHeight(ai.x, ai.z, this.layout) + 0.5;
        } else if (s.role === ROLES.RACCOON) {
          ai.z = -240 + this.rng() * 90;
          ai.y = getBeachHeight(ai.x, ai.z, this.layout) + 0.6;
        } else if (s.role === ROLES.SHARK) {
          ai.y = getWaterHeight(ai.x, ai.z, 0, this.layout) - 3.2;
        }
        this.aiPredators.push(ai);
      }
    }
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.lastRealTs = Date.now();
    this.timerHandle = setInterval(() => this._fixedTick(), Math.round(1000 / TICK_RATE));
    setTimeout(() => {
      if (!this.running || this.ended) return;
      for (const a of this.players.values()) {
        let text = 'ACT I · THE BOIL — Break out of your egg & reach the Sargassum raft!';
        if (a.role === ROLES.SEAGULL) text = 'ACT I · THE BOIL — Circle the dunes & hold LMB to stoop-dive on stragglers!';
        else if (a.role === ROLES.CRAB) text = 'ACT I · THE BOIL — Burrow near dry trails [Q/RMB] & ambush loud hatchlings!';
        else if (a.role === ROLES.RACCOON) text = 'ACT I · THE BOIL — Flush seaweed & flip lanterns [E] to scatter the boil!';
        else if (a.role === ROLES.SHARK) text = 'ACT I · THE BOIL — Patrol the breaking surf for the first swimmers!';
        this.io.to(a.id).emit('director_banner', { text, duration: 5.0 });
      }
    }, 80);
  }

  stop() {
    this.running = false;
    if (this.timerHandle) {
      clearInterval(this.timerHandle);
      this.timerHandle = null;
    }
  }

  _setBanner(text, duration = 4.0) {
    this.bannerText = text;
    this.bannerTimer = duration;
    this.io.to(this.room.code).emit('director_banner', { text, duration });
  }

  /**
   * Anti-ESP helper: emits a privacy-safe event (full actorId to turtle teammates,
   * anonymized coordinates only to predators so human identities never leak!).
   */
  _emitSafeGameEvent(fullEvent, anonymizedEvent = null) {
    for (const p of this.players.values()) {
      if (p.role === ROLES.TURTLE || !anonymizedEvent) {
        this.io.to(p.id).emit('game_event', fullEvent);
      } else {
        this.io.to(p.id).emit('game_event', anonymizedEvent);
      }
    }
  }

  getJoinSnapshot(socketId) {
    const actor = this.players.get(socketId);
    const isPredator = actor && actor.role !== ROLES.TURTLE;
    const isTurtle = actor && actor.role === ROLES.TURTLE;

    const initX = new Float32Array(this.swarm.count);
    const initZ = new Float32Array(this.swarm.count);
    const initYaw = new Float32Array(this.swarm.count);
    const initState = new Uint8Array(this.swarm.count);
    const initTint = new Uint8Array(this.swarm.count);
    for (let i = 0; i < this.swarm.count; i++) {
      initX[i] = this.swarm.x[i];
      initZ[i] = this.swarm.z[i];
      initYaw[i] = this.swarm.yaw[i];
      initState[i] = this.swarm.state[i];
      initTint[i] = this.swarm.tint[i];
    }

    return {
      seed: this.seed,
      biome: this.settings.biome,
      mode: this.settings.mode,
      settings: this.settings,
      layout: this.layout,
      totalTurtles: this.swarm.count,
      matchTime: this.matchTime,
      actId: this.actId,
      myId: socketId,
      myRole: actor?.role || ROLES.TURTLE,
      myTurtleId: isTurtle ? actor.turtleId : -1,
      mySpawn: actor ? { x: actor.x, y: actor.y, z: actor.z, yaw: actor.yaw } : { x: 0, y: 40, z: -380, yaw: 0 },
      isPredator,
      friends: isTurtle && this.settings.friendTags !== 'off'
        ? Array.from(this.players.values())
            .filter((p) => p.role === ROLES.TURTLE && p.id !== socketId)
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

  receiveInput(socketId, inp = {}) {
    const a = this.players.get(socketId);
    if (!a) return;
    const prevMove = Math.abs(a.input.moveX) + Math.abs(a.input.moveZ);
    a.input.moveX = clamp(Number(inp.moveX) || 0, -1, 1);
    a.input.moveZ = clamp(Number(inp.moveZ) || 0, -1, 1);
    a.input.yaw = Number.isFinite(inp.yaw) ? inp.yaw : a.input.yaw;
    a.input.pitch = clamp(Number(inp.pitch) || 0, -1.25, 1.25);
    a.input.sprint = Boolean(inp.sprint);
    a.input.blend = Boolean(inp.blend);
    a.input.tuck = Boolean(inp.tuck);
    a.input.dive = Boolean(inp.dive);
    a.input.interact = Boolean(inp.interact);
    a.input.attack = Boolean(inp.attack);
    a.input.ability = Boolean(inp.ability);
    a.input.hatchTap = Boolean(inp.hatchTap);
    a.input.rockSide = clamp(Number(inp.rockSide) || 0, -1, 1);
    if (Number.isFinite(inp.seq)) a.input.seq = inp.seq;

    if (
      Math.abs(a.input.moveX) > 0.05 ||
      Math.abs(a.input.moveZ) > 0.05 ||
      inp.hatchTap ||
      inp.attack ||
      inp.interact ||
      inp.ability ||
      prevMove > 0.1
    ) {
      a.afkTimer = 0;
    }
  }

  _completeHatch(a) {
    a.eggProgress = 1;
    a.state = TURTLE_STATE.CRAWL;
    if (a.turtleId >= 0) this.swarm.state[a.turtleId] = TURTLE_STATE.CRAWL;
    this._emitSafeGameEvent(
      { type: 'hatched', actorId: a.id, x: a.x, z: a.z },
      { type: 'hatched', x: a.x, z: a.z }
    );
  }

  _tryEscapeCarry(victim) {
    victim.carryStruggle = Math.min(1, victim.carryStruggle + 1 / BALANCE.CARRY_STRUGGLE_TAPS);
    if (victim.carryStruggle >= 1) {
      for (const pred of this.players.values()) {
        if (pred.carryingId === victim.turtleId) {
          pred.carryingId = -1;
          pred.carryingIsHuman = false;
          pred.carryTimer = 0;
          pred.eatLockTimer = 1.8;
          break;
        }
      }
      victim.state = TURTLE_STATE.CRAWL;
      victim.carryStruggle = 0;
      victim.grabImmunity = 2.4;
      victim.y = getBeachHeight(victim.x, victim.z, this.layout) + 0.4;
      if (victim.turtleId >= 0) this.swarm.state[victim.turtleId] = TURTLE_STATE.CRAWL;
      this._emitSafeGameEvent(
        { type: 'carry_escaped', victimId: victim.id, x: victim.x, z: victim.z },
        { type: 'carry_escaped', x: victim.x, z: victim.z }
      );
    }
  }

  handleAction(socketId, payload = {}) {
    const a = this.players.get(socketId);
    if (!a || this.ended) return;

    if (payload.type === 'hatch_tap') {
      if (a.state === TURTLE_STATE.EGG) {
        a.eggProgress = Math.min(1, a.eggProgress + 0.22);
        a.afkTimer = 0;
        if (a.eggProgress >= 1) this._completeHatch(a);
        return;
      }
      // Pressing Space / tapping while carried builds escape struggle!
      if (a.role === ROLES.TURTLE && a.state === TURTLE_STATE.CARRIED) {
        this._tryEscapeCarry(a);
        return;
      }
      // Pressing Space while flipped accelerates self-righting!
      if (a.role === ROLES.TURTLE && a.state === TURTLE_STATE.FLIPPED) {
        a.selfRightProg += 0.26;
        return;
      }
      return;
    }

    if (payload.type === 'chirp') {
      const chirpId = clamp(Number(payload.chirpId) || 1, 1, 4);
      const loud = Boolean(payload.loud);

      if (a.dead || a.isSpectating) {
        if (a.spiritCooldown > 0) return;
        a.spiritCooldown = 15;
        this.io.to(this.room.code).emit('game_event', {
          type: 'spirit_chirp',
          chirpId,
          x: Number(payload.x) || a.x,
          z: Number(payload.z) || a.z,
        });
        return;
      }

      // Rate limit living chirps to prevent packet/ripple spam
      if (this.matchTime - a.lastChirpSec < 0.85) return;
      a.lastChirpSec = this.matchTime;

      if (a.role === ROLES.TURTLE && a.state === TURTLE_STATE.EGG) {
        a.eggProgress = Math.min(1, a.eggProgress + 0.16);
        if (a.eggProgress >= 1) this._completeHatch(a);
      }

      const radius = loud ? BALANCE.VOICE_SHOUT_RADIUS : BALANCE.VOICE_WHISPER_RADIUS;
      this.noiseRipples.push({ x: a.x, z: a.z, radius, life: 1.4, loud, kind: 'chirp' });
      this._emitSafeGameEvent(
        { type: 'chirp', actorId: a.id, chirpId, loud, x: a.x, y: a.y, z: a.z, radius },
        { type: 'chirp', chirpId, loud, x: a.x, y: a.y, z: a.z, radius }
      );
      if (loud) {
        this._checkWakeSeaLion(a.x, a.z, 260);
        if (a.role === ROLES.TURTLE && this.matchTime - a.stats.lastAlertSec > 3) {
          a.stats.noiseAlerts++;
          a.stats.lastAlertSec = this.matchTime;
        }
      }
      return;
    }

    if (payload.type === 'grab_attempt' && a.role !== ROLES.TURTLE && !a.dead) {
      this._handlePredatorGrabAttempt(a, payload);
      return;
    }

    if (payload.type === 'ability' && a.role !== ROLES.TURTLE && !a.dead) {
      this._handlePredatorAbility(a);
      return;
    }

    if (payload.type === 'interact') {
      this._handleInteract(a);
      return;
    }

    if (payload.type === 'surf_swap' && this.surfSwapUnlocked) {
      if ((a.role === ROLES.CRAB || a.role === ROLES.RACCOON) && a.carryingId < 0) {
        this._spawnPredatorActor(a, ROLES.SHARK);
        this._setBanner(`${a.name} entered the surf as a Blacktip Reef Shark!`, 3.5);
        this.io.to(this.room.code).emit('game_event', {
          type: 'role_swapped',
          actorId: a.id,
          newRole: ROLES.SHARK,
          x: a.x,
          y: a.y,
          z: a.z,
        });
      }
    }
  }

  reportVoiceActivity(socketId, { level, snrDb, flatlineSec, audioMode }) {
    const a = this.players.get(socketId);
    if (!a || !this.settings.voiceDetection) return;
    a.voiceLevel = level;
    a.voiceSnr = snrDb;
    // Only turtles generate prey noise ripples and "Loudest Snack" alerts!
    if (a.role !== ROLES.TURTLE) return;
    if (snrDb > a.stats.peakSnr) a.stats.peakSnr = Math.round(snrDb);

    if (a.state === TURTLE_STATE.EGG && snrDb >= 10) {
      a.eggProgress = Math.min(1, a.eggProgress + 0.045);
      if (a.eggProgress >= 1) this._completeHatch(a);
    }

    // Flatline / hardware-mute cheese detection (honors couchMode!)
    if (!this.settings.couchMode && audioMode !== 'couch' && !a.dead && !a.survived && flatlineSec > 18) {
      this.noiseRipples.push({ x: a.x, z: a.z, radius: 220, life: 1.2, loud: false, kind: 'nervous' });
    }

    const surfMask = a.z > 130 ? 0.52 : 1.0;
    if (snrDb >= 18 && !a.dead && !a.survived && this.matchTime - a.stats.lastAlertSec > 2.0) {
      const radius = (snrDb >= 28 ? BALANCE.VOICE_SHOUT_RADIUS : BALANCE.VOICE_TALK_RADIUS) * surfMask;
      this.noiseRipples.push({ x: a.x, z: a.z, radius, life: 1.5, loud: snrDb >= 28, kind: 'voice' });
      a.stats.noiseAlerts++;
      a.stats.lastAlertSec = this.matchTime;
      this._checkWakeSeaLion(a.x, a.z, radius * 0.8);
      if (snrDb >= 30) {
        a.stamina = Math.min(100, a.stamina + 18);
      }
      this.io.to(this.room.code).emit('game_event', {
        type: 'noise_ripple',
        x: a.x,
        z: a.z,
        radius,
        loud: snrDb >= 28,
      });
    }
  }

  _checkWakeSeaLion(x, z, radius) {
    if (this.seaLion.barkCooldown > 0) return;
    const d = Math.hypot(x - this.seaLion.x, z - this.seaLion.z);
    if (d < radius + 40) {
      this.seaLion.awake = true;
      this.seaLion.wakeTimer = 7.0;
      this.seaLion.barkCooldown = 9.0;
      this.swarm.applyScatterImpulse(this.seaLion.x, this.seaLion.z, 130, 52);
      // Scare overhead AI AND human gulls — and startle any predator carrying a turtle nearby!
      for (const ai of this.aiPredators) {
        if (ai.role === ROLES.SEAGULL && Math.hypot(ai.x - this.seaLion.x, ai.z - this.seaLion.z) < 300) {
          ai.state = 'retreat';
          ai.timer = 4.5;
        }
      }
      for (const p of this.players.values()) {
        if (p.role === ROLES.TURTLE || p.dead) continue;
        const pd = Math.hypot(p.x - this.seaLion.x, p.z - this.seaLion.z);
        if (p.role === ROLES.SEAGULL && pd < 260) {
          p.y = Math.max(p.y + 42, 145);
          p.diving = false;
        }
        if (p.carryingId >= 0 && pd < 160) {
          const vid = this.humanTurtleMap.get(p.carryingId);
          const v = vid ? this.players.get(vid) : null;
          p.carryingId = -1;
          p.carryingIsHuman = false;
          p.eatLockTimer = 2.0;
          if (v) {
            v.state = TURTLE_STATE.CRAWL;
            v.carryStruggle = 0;
            v.grabImmunity = 2.5;
            v.y = getBeachHeight(v.x, v.z, this.layout) + 0.4;
            if (v.turtleId >= 0) this.swarm.state[v.turtleId] = TURTLE_STATE.CRAWL;
          }
        }
      }
      this.io.to(this.room.code).emit('game_event', {
        type: 'sealion_bark',
        x: this.seaLion.x,
        y: this.seaLion.y,
        z: this.seaLion.z,
      });
    }
  }

  _handleInteract(a) {
    if (a.dead) return;
    if (a.role === ROLES.TURTLE) {
      for (const other of this.players.values()) {
        if (other.id === a.id || other.role !== ROLES.TURTLE || other.dead) continue;
        if (other.state === TURTLE_STATE.FLIPPED && Math.hypot(other.x - a.x, other.z - a.z) < 30) {
          other.state = TURTLE_STATE.CRAWL;
          other.selfRightProg = 0;
          other.grabImmunity = 1.6;
          a.stats.friendsFlipped++;
          if (other.turtleId >= 0) this.swarm.state[other.turtleId] = TURTLE_STATE.CRAWL;
          this._emitSafeGameEvent(
            { type: 'friend_flipped', byId: a.id, targetId: other.id, x: other.x, z: other.z },
            { type: 'sand_puff', x: other.x, z: other.z }
          );
          return;
        }
      }
      return;
    }

    if (a.role === ROLES.RACCOON) {
      // 1) Flush nearby seaweed cover
      for (const sw of this.layout.seaweeds) {
        if (sw.scatteredTimer <= 0 && Math.hypot(sw.x - a.x, sw.z - a.z) < sw.radius + 28) {
          sw.scatteredTimer = 18;
          this.swarm.applyScatterImpulse(sw.x, sw.z, 75, 48);
          this.io.to(this.room.code).emit('game_event', { type: 'seaweed_flushed', id: sw.id, x: sw.x, z: sw.z });
          return;
        }
      }
      // 2) Roll/flip nearby driftwood to flush hiding hatchlings
      for (const d of this.layout.driftwoods) {
        if (Math.hypot(d.x - a.x, d.z - a.z) < d.len * 0.55 + 24) {
          d.flipped = !d.flipped;
          this.swarm.applyScatterImpulse(d.x, d.z, 82, 50);
          this.io.to(this.room.code).emit('game_event', { type: 'driftwood_flipped', id: d.id, x: d.x, z: d.z });
          return;
        }
      }
      // 3) Toggle beachfront lantern phototaxis trap
      for (const L of this.layout.lanterns) {
        if (Math.hypot(L.x - a.x, L.z - a.z) < 48) {
          L.active = !L.active;
          this.io.to(this.room.code).emit('game_event', { type: 'lantern_toggle', id: L.id, active: L.active, x: L.x, z: L.z });
          return;
        }
      }
    }
  }

  _handlePredatorAbility(a) {
    if (a.abilityCooldown > 0 || a.stuffedTimer > 0) return;

    if (a.role === ROLES.SEAGULL) {
      a.abilityCooldown = 9.5;
      this.swarm.applyScatterImpulse(a.x, a.z, 200, 58);
      this.io.to(this.room.code).emit('game_event', {
        type: 'gull_screech',
        actorId: a.id,
        x: a.x,
        y: a.y,
        z: a.z,
      });
    } else if (a.role === ROLES.CRAB) {
      a.burrowed = !a.burrowed;
      a.abilityCooldown = 0.8;
      this.io.to(this.room.code).emit('game_event', {
        type: 'crab_burrow',
        actorId: a.id,
        burrowed: a.burrowed,
        x: a.x,
        z: a.z,
      });
    } else if (a.role === ROLES.RACCOON || a.role === ROLES.SHARK) {
      a.abilityCooldown = 7.5;
      const pings = [];
      for (const other of this.players.values()) {
        if (other.role !== ROLES.TURTLE || other.dead || other.survived) continue;
        if (other.state === TURTLE_STATE.TUCK) continue; // Tucked turtles hide from predator sense!
        const d = Math.hypot(other.x - a.x, other.z - a.z);
        if (d < 340 && (other.state === TURTLE_STATE.SPRINT || other.state === TURTLE_STATE.SWIM || other.voiceSnr > 12)) {
          pings.push({ x: other.x, z: other.z, strength: 1 });
        }
      }
      let decoys = 0;
      for (let i = 0; i < this.swarm.count && decoys < 3; i += 17) {
        if (this.swarm.isHuman[i] || !this.swarm.isAlive(i)) continue;
        const d = Math.hypot(this.swarm.x[i] - a.x, this.swarm.z[i] - a.z);
        if (d < 280) {
          pings.push({ x: this.swarm.x[i], z: this.swarm.z[i], strength: 0.65 });
          decoys++;
        }
      }
      this.io.to(a.id).emit('sense_pings', { role: a.role, pings });
    }
  }

  /**
   * Lag-compensated swept-capsule hit detection + altitude/range validation + Belly Satiation lockout!
   */
  _handlePredatorGrabAttempt(a, payload = {}) {
    if (this.matchTime < BALANCE.PREDATOR_ENTRY_DELAY_SEC && this.players.size > 1) return;
    if (a.carryingId >= 0 || a.eatLockTimer > 0 || a.stuffedTimer > 0 || a.grabCooldown > 0) return;

    a.grabCooldown = a.role === ROLES.CRAB ? 1.35 : a.role === ROLES.SHARK ? 1.55 : 1.1;
    a.burrowed = false;

    // Seagull must actually dive low enough to snatch prey off the sand!
    if (a.role === ROLES.SEAGULL) {
      const groundAtGull = getBeachHeight(a.x, a.z, this.layout);
      if (a.y > groundAtGull + 44) {
        a.eatLockTimer = 0.45;
        this.io.to(this.room.code).emit('game_event', {
          type: 'grab_miss',
          actorId: a.id,
          role: a.role,
          x: a.x,
          z: a.z,
          reason: 'too_high',
        });
        return;
      }
    }

    const reqMs = clamp(Number(payload.rewindMs) || 0, 0, MAX_REWIND_MS);
    const ticksBack = Math.min(HISTORY_TICKS - 1, Math.round((reqMs / 1000) * TICK_RATE));
    const slot = (this.historyHead - ticksBack + HISTORY_TICKS) % HISTORY_TICKS;
    const hX = this.histX[slot];
    const hZ = this.histZ[slot];

    // Server-validated capsule endpoints (clamped within legitimate reach of actor position!)
    const maxOffset = 22;
    const maxLunge = 38;
    let sx = Number.isFinite(payload.startX) ? payload.startX : a.x;
    let sz = Number.isFinite(payload.startZ) ? payload.startZ : a.z;
    const ds = Math.hypot(sx - a.x, sz - a.z);
    if (ds > maxOffset) {
      sx = a.x + ((sx - a.x) / ds) * maxOffset;
      sz = a.z + ((sz - a.z) / ds) * maxOffset;
    }
    let ex = Number.isFinite(payload.endX) ? payload.endX : sx + Math.sin(a.yaw) * 28;
    let ez = Number.isFinite(payload.endZ) ? payload.endZ : sz + Math.cos(a.yaw) * 28;
    const de = Math.hypot(ex - sx, ez - sz);
    if (de > maxLunge) {
      ex = sx + ((ex - sx) / de) * maxLunge;
      ez = sz + ((ez - sz) / de) * maxLunge;
    }

    const baseRadius =
      a.role === ROLES.SEAGULL ? 24 : a.role === ROLES.SHARK ? 26 : a.role === ROLES.CRAB ? 20 : 22;

    let bestId = -1;
    let bestDist = baseRadius;
    for (let i = 0; i < this.swarm.count; i++) {
      if (!this.swarm.isAlive(i)) continue;
      const st = this.swarm.state[i];
      if (st === TURTLE_STATE.EGG || st === TURTLE_STATE.CARRIED || st === TURTLE_STATE.DIVE) continue;

      const tx = hX[i];
      const tz = hZ[i];
      if (a.role === ROLES.SEAGULL && (isInsideSeaweed(tx, tz, this.layout) || isInsideSeaOats(tx, tz, this.layout))) {
        continue;
      }

      // Tucked hatchlings dramatically shrink their grab profile (and gulls glance off tucked shells!)
      const effRadius = st === TURTLE_STATE.TUCK ? (a.role === ROLES.SEAGULL ? baseRadius * 0.42 : baseRadius * 0.65) : baseRadius;
      const d = distPointToSegment2D(tx, tz, sx, sz, ex, ez);
      if (d < Math.min(bestDist, effRadius)) {
        bestDist = d;
        bestId = i;
      }
    }

    if (bestId === -1) {
      a.eatLockTimer = 0.65;
      this.io.to(this.room.code).emit('game_event', {
        type: 'grab_miss',
        actorId: a.id,
        role: a.role,
        x: ex,
        z: ez,
      });
      return;
    }

    const humanSocketId = this.humanTurtleMap.get(bestId);
    if (humanSocketId) {
      const victim = this.players.get(humanSocketId);
      if (victim && !victim.dead && !victim.survived && victim.grabImmunity <= 0) {
        victim.state = TURTLE_STATE.CARRIED;
        victim.carryStruggle = 0;
        this.swarm.state[bestId] = TURTLE_STATE.CARRIED;
        a.carryingId = bestId;
        a.carryingIsHuman = true;
        a.carryTimer = BALANCE.LIVE_CARRY_SEC;
        this.io.to(this.room.code).emit('game_event', {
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

    // Grabbed an AI decoy turtle -> Belly Satiation anti-spam penalty + localized scatter puff!
    this.swarm.markDead(bestId);
    this.aiDead++;
    a.stats.aiEaten++;
    a.bellyPips++;
    a.bellyDecayTimer = BALANCE.CHOKE_WINDOW_SEC;
    a.eatLockTimer = BALANCE.AI_EAT_LOCK_SEC;

    this.swarm.applyScatterImpulse(hX[bestId], hZ[bestId], 78, 52);

    let penaltyType = 'chew';
    if (a.bellyPips >= BALANCE.BELLY_MAX_PIPS) {
      a.stuffedTimer = BALANCE.STUFFED_STALL_SEC;
      a.bellyPips = 0;
      a.bellyDecayTimer = 0;
      penaltyType = 'stuffed';
    } else if (a.bellyPips === 2) {
      a.eatLockTimer = BALANCE.AI_EAT_LOCK_SEC + BALANCE.CHOKE_STALL_SEC * 0.6;
      penaltyType = 'choke';
    }

    this.io.to(this.room.code).emit('game_event', {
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

  _finishCarryKill(predator) {
    const tid = predator.carryingId;
    const victimId = this.humanTurtleMap.get(tid);
    const victim = victimId ? this.players.get(victimId) : null;
    predator.carryingId = -1;
    predator.carryingIsHuman = false;
    predator.carryTimer = 0;
    predator.eatLockTimer = 1.6;
    predator.stats.humanCatches++;
    this.swarm.markDead(tid);

    if (victim && !victim.dead) {
      victim.dead = true;
      victim.state = TURTLE_STATE.DEAD;
      victim.stats.caughtAtSec = Math.round(this.matchTime);
      if (this.settings.mode === MODES.TURNCOAT) {
        victim.isSpectating = true;
        setTimeout(() => {
          if (!this.running || this.ended) return;
          victim.dead = false;
          victim.isSpectating = false;
          this._spawnPredatorActor(victim, ROLES.CRAB);
          this._setBanner(`${victim.name} hatched back as a Ghost Crab!`, 3.5);
          this.io.to(victim.id).emit('role_changed', { role: ROLES.CRAB, spawn: { x: victim.x, y: victim.y, z: victim.z } });
        }, 4000);
      } else {
        victim.isSpectating = true;
      }

      this.io.to(this.room.code).emit('game_event', {
        type: 'human_eliminated',
        predatorId: predator.id,
        predatorName: predator.name,
        victimId: victim.id,
        victimName: victim.name,
        turtleId: tid,
        turncoat: this.settings.mode === MODES.TURNCOAT,
      });
    }
  }

  markPlayerDisconnected(socketId) {
    const a = this.players.get(socketId);
    if (!a) return;
    a.disconnected = true;
  }

  reconnectPlayer(oldId, newId) {
    const a = this.players.get(oldId);
    if (!a) return;
    this.players.delete(oldId);
    a.id = newId;
    a.disconnected = false;
    this.players.set(newId, a);
    if (a.turtleId >= 0) this.humanTurtleMap.set(a.turtleId, newId);
  }

  handleLateJoin(socketId, player) {
    if (this.matchTime <= BALANCE.LATE_JOIN_SEC) {
      let pickedId = -1;
      for (let i = 0; i < this.swarm.count; i++) {
        if (!this.swarm.isHuman[i] && this.swarm.isAlive(i)) {
          pickedId = i;
          break;
        }
      }
      if (pickedId !== -1) {
        this.swarm.isHuman[pickedId] = 1;
        this.humanTurtleMap.set(pickedId, socketId);
        player.assignedRole = ROLES.TURTLE;
        this.players.set(
          socketId,
          this._createActor(socketId, player.name, ROLES.TURTLE, {
            shellTint: player.shellTint,
            audioMode: player.audioMode,
            cluster: player.cluster,
            turtleId: pickedId,
            x: this.swarm.x[pickedId],
            y: this.swarm.y[pickedId],
            z: this.swarm.z[pickedId],
            yaw: this.swarm.yaw[pickedId],
            state: TURTLE_STATE.CRAWL,
            eggProgress: 1,
            grabImmunity: 2.0,
          })
        );
        return;
      }
    }

    this.players.set(
      socketId,
      this._createActor(socketId, player.name, ROLES.TURTLE, {
        dead: true,
        isSpectating: true,
        x: 0,
        y: 80,
        z: 0,
        state: TURTLE_STATE.DEAD,
        eggProgress: 1,
      })
    );
  }

  handlePlayerLeave(socketId) {
    const a = this.players.get(socketId);
    if (!a) return;

    if (a.state === TURTLE_STATE.CARRIED) {
      for (const pred of this.players.values()) {
        if (pred.carryingId === a.turtleId) {
          pred.carryingIsHuman = false;
        }
      }
      this.humanTurtleMap.delete(a.turtleId);
      if (a.turtleId >= 0) this.swarm.isHuman[a.turtleId] = 0;
    }

    if (a.carryingId >= 0 && a.carryingIsHuman) {
      const victimId = this.humanTurtleMap.get(a.carryingId);
      const victim = victimId ? this.players.get(victimId) : null;
      if (victim) {
        victim.state = TURTLE_STATE.CRAWL;
        victim.carryStruggle = 0;
        victim.grabImmunity = 2.0;
        victim.y = getBeachHeight(victim.x, victim.z, this.layout) + 0.4;
        this.swarm.state[a.carryingId] = TURTLE_STATE.CRAWL;
      }
    }

    if (a.turtleId >= 0) {
      this.humanTurtleMap.delete(a.turtleId);
      this.swarm.isHuman[a.turtleId] = 0;
    }
    this.players.delete(socketId);
  }

  _fixedTick() {
    if (!this.running || this.ended) return;
    const now = Date.now();
    const dt = Math.min(0.05, Math.max(0.008, (now - this.lastRealTs) / 1000));
    this.lastRealTs = now;
    this.stepTick(dt);
  }

  /**
   * Deterministic single simulation tick (also callable directly by unit tests!).
   */
  stepTick(dt = TICK_DT) {
    if (this.ended) return;
    this.tick++;
    this.matchTime += dt;

    for (const sw of this.layout.seaweeds) {
      if (sw.scatteredTimer > 0) sw.scatteredTimer = Math.max(0, sw.scatteredTimer - dt);
    }
    for (let i = this.noiseRipples.length - 1; i >= 0; i--) {
      this.noiseRipples[i].life -= dt;
      if (this.noiseRipples[i].life <= 0) this.noiseRipples.splice(i, 1);
    }
    if (this.bannerTimer > 0) {
      this.bannerTimer -= dt;
      if (this.bannerTimer <= 0) this.bannerText = '';
    }

    this._stepDirector(dt);

    for (const a of this.players.values()) {
      this._stepPlayer(a, dt);
    }

    const newlyEscaped = this.swarm.step(dt, this.matchTime, this.layout);
    if (newlyEscaped > 0) this.aiEscaped += newlyEscaped;

    this._stepAiPredators(dt);
    this._stepSeaLion(dt);
    this._recordHistory();
    this._checkMatchEnd();
    this._broadcastState();
  }

  _stepDirector(dt) {
    let nextAct = 1;
    for (const act of ACTS) {
      if (this.matchTime >= act.startSec) nextAct = act.id;
    }
    if (nextAct !== this.actId) {
      this.actId = nextAct;
      const act = ACTS.find((x) => x.id === nextAct);
      if (act) this._setBanner(`ACT ${act.id} · ${act.name} — ${act.hint}`, 4.5);
    }

    // Advancing Dawn Scorch Sunline creeps seaward starting Act II (24s)
    if (this.matchTime > 26) {
      this.sunlineZ = Math.min(90, WORLD.MIN_Z + (this.matchTime - 26) * 4.4);
    }

    // Unlock Surf-Swap-to-Reef-Shark once vanguard hits wet sand!
    if (!this.surfSwapUnlocked) {
      let vanguard = -400;
      for (let i = 0; i < this.swarm.count; i += 8) {
        if (this.swarm.isAlive(i) && this.swarm.z[i] > vanguard) vanguard = this.swarm.z[i];
      }
      if (vanguard >= BALANCE.SURF_SWAP_Z || this.matchTime > 52) {
        this.surfSwapUnlocked = true;
        this.io.to(this.room.code).emit('surf_swap_unlocked');
        if (this.players.size > 1) {
          this._setBanner('The swarm hits the surf — Crabs & Raccoons can press [E] to swap into Reef Shark!', 5.0);
        } else {
          for (const a of this.players.values()) {
            const msg = a.role === ROLES.CRAB || a.role === ROLES.RACCOON
              ? 'The swarm hits the surf — press [E] to become a Blacktip Reef Shark!'
              : 'The swarm hits the breaking surf — blacktip sharks prowl the foam!';
            this.io.to(a.id).emit('director_banner', { text: msg, duration: 4.5 });
          }
        }
      }
    }

    let totalCatches = 0;
    let aliveHumans = 0;
    let totalHumanTurtles = 0;
    for (const p of this.players.values()) {
      totalCatches += p.stats.humanCatches;
      if (p.role === ROLES.TURTLE) {
        totalHumanTurtles++;
        if (!p.dead && !p.survived) aliveHumans++;
      }
    }

    // Phototaxis Beach Lantern event during Act II (~34s) while herd is crossing the upper/mid beach!
    if (!this.lanternRubberBandDone && this.matchTime > 34 && totalCatches === 0) {
      this.lanternRubberBandDone = true;
      this.lanternEventTimer = 24;
      for (const L of this.layout.lanterns) L.active = true;
      this._setBanner('Beach Lanterns flickered on! Disoriented hatchlings are veering inland — follow the Moonlight Road!', 5.5);
      this.io.to(this.room.code).emit('game_event', { type: 'lantern_trap', active: true });
    }
    if (this.lanternEventTimer > 0) {
      this.lanternEventTimer -= dt;
      if (this.lanternEventTimer <= 0) {
        for (const L of this.layout.lanterns) L.active = false;
        this.io.to(this.room.code).emit('game_event', { type: 'lantern_trap', active: false });
      }
    }

    // Sea-Fog + Late Boil Surge if predators eliminate >=50% early
    if (!this.lateBoilTriggered && totalHumanTurtles >= 2 && this.matchTime < 95 && aliveHumans <= totalHumanTurtles * 0.5) {
      this.lateBoilTriggered = true;
      this.fogBoost = 16;
      const spawned = this.swarm.spawnLateBoil(160, this.seed ^ this.tick, this.layout);
      this._setBanner(`Sea fog rolls in! +${spawned} late hatchlings burst from the dunes!`, 5.0);
    }
    if (this.fogBoost > 0) this.fogBoost = Math.max(0, this.fogBoost - dt);
  }

  _stepPlayer(a, dt) {
    a.afkTimer += dt;
    if (a.spiritCooldown > 0) a.spiritCooldown = Math.max(0, a.spiritCooldown - dt);
    if (a.grabImmunity > 0) a.grabImmunity = Math.max(0, a.grabImmunity - dt);
    if (a.eatLockTimer > 0) a.eatLockTimer = Math.max(0, a.eatLockTimer - dt);
    if (a.stuffedTimer > 0) a.stuffedTimer = Math.max(0, a.stuffedTimer - dt);
    if (a.abilityCooldown > 0) a.abilityCooldown = Math.max(0, a.abilityCooldown - dt);
    if (a.grabCooldown > 0) a.grabCooldown = Math.max(0, a.grabCooldown - dt);
    if (a.wetFeathersTimer > 0) a.wetFeathersTimer = Math.max(0, a.wetFeathersTimer - dt);

    // Properly restart belly decay timer until all pips decay to 0!
    if (a.bellyDecayTimer > 0) {
      a.bellyDecayTimer -= dt;
      if (a.bellyDecayTimer <= 0) {
        a.bellyPips = Math.max(0, a.bellyPips - 1);
        a.bellyDecayTimer = a.bellyPips > 0 ? BALANCE.CHOKE_WINDOW_SEC : 0;
      }
    }

    if (a.dead || a.survived) return;

    // Live carry countdown
    if (a.carryingId >= 0) {
      a.carryTimer -= dt;
      const victimId = this.humanTurtleMap.get(a.carryingId);
      const victim = victimId ? this.players.get(victimId) : null;
      if (victim) {
        victim.x = a.x;
        victim.y = a.y - (a.role === ROLES.SEAGULL ? 5 : 1);
        victim.z = a.z;
        this.swarm.x[a.carryingId] = victim.x;
        this.swarm.y[a.carryingId] = victim.y;
        this.swarm.z[a.carryingId] = victim.z;
      }
      if (a.carryTimer <= 0) {
        this._finishCarryKill(a);
      }
    }

    if (a.role === ROLES.TURTLE) {
      this._stepTurtlePlayer(a, dt);
    } else {
      this._stepPredatorPlayer(a, dt);
    }
  }

  _stepTurtlePlayer(a, dt) {
    if (a.state === TURTLE_STATE.CARRIED) {
      // Allow rhythmic rocking while carried to assist wriggle escape
      if (Math.abs(a.input.rockSide) > 0.25) {
        a.carryStruggle = Math.min(0.95, a.carryStruggle + dt * 0.12);
      }
      return;
    }

    // Nest Collapse / AFK auto-hatch
    if (a.state === TURTLE_STATE.EGG) {
      if (this.matchTime >= BALANCE.NEST_COLLAPSE_SEC || a.afkTimer >= BALANCE.AFK_AUTOPILOT_SEC) {
        this._completeHatch(a);
      } else {
        a.eggProgress = Math.min(1, a.eggProgress + dt * 0.045);
        return;
      }
    }

    // Close-call proximity tracking & adrenaline stamina refill!
    let nearThreat = false;
    for (const p of this.players.values()) {
      if (p.role === ROLES.TURTLE || p.dead) continue;
      const d = Math.hypot(p.x - a.x, p.z - a.z);
      if (d < 75) a.stats.closeCalls += dt;
      if (d < 36 && (p.diving || p.role !== ROLES.SEAGULL)) nearThreat = true;
    }
    for (const ai of this.aiPredators) {
      const d = Math.hypot(ai.x - a.x, ai.z - a.z);
      if (d < 68) a.stats.closeCalls += dt;
      if (d < 34 && (ai.state === 'dive' || ai.state === 'lunge')) nearThreat = true;
    }
    if (nearThreat && this.matchTime - a.lastCloseCallSec > 5.0) {
      a.lastCloseCallSec = this.matchTime;
      a.stamina = Math.min(100, a.stamina + 16);
      this.io.to(a.id).emit('game_event', { type: 'close_call', kind: 'predator', x: a.x, z: a.z });
    }

    // Wake snoozing Sea Lion if player physically bumps into it!
    if (Math.hypot(a.x - this.seaLion.x, a.z - this.seaLion.z) < 30) {
      this._checkWakeSeaLion(a.x, a.z, 35);
    }

    if (isInsideFootprint(a.x, a.z, this.layout)) {
      a.stats.timeInFootprints += dt;
    }

    // Upside-down flipped recovery (fair solo recovery + anti-facecamp 2x boost!)
    if (a.state === TURTLE_STATE.FLIPPED) {
      a.vx *= Math.max(0, 1 - dt * 8);
      a.vz *= Math.max(0, 1 - dt * 8);
      let predatorNear = false;
      for (const p of this.players.values()) {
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
      if (a.turtleId >= 0) this.swarm.state[a.turtleId] = a.state;
      return;
    }

    const wave = getWaveState(this.matchTime, a.x);
    const inSwash = a.z >= wave.swashZ - 8;
    const inSurf = a.z >= wave.swashZ + 30;
    const inSeaweed = isInsideSeaweed(a.x, a.z, this.layout);
    a.surface = getSurfaceType(a.x, a.z, this.matchTime, this.layout);

    // Dumb AFK / Disconnect autopilot (crawls forward slowly, STOPS at surf line!)
    let mx = a.input.moveX;
    let mz = a.input.moveZ;
    const isAutopilot = a.disconnected || a.afkTimer >= BALANCE.AFK_AUTOPILOT_SEC;
    if (isAutopilot) {
      if (a.z < 115) {
        mx = 0;
        mz = 0.72;
      } else {
        mx = 0;
        mz = 0;
      }
    }

    // Scorch Sunline dehydration behind dunes
    if (a.z < this.sunlineZ && !inSwash && !inSeaweed) {
      a.hydration = Math.max(0, a.hydration - dt * 5.2);
    } else if (inSwash) {
      a.hydration = Math.min(100, a.hydration + dt * 30);
    }

    // Kelp Mites / Sneeze flush for camping motionless >14s
    const speedMag = Math.hypot(mx, mz);
    if (speedMag < 0.08 && !isAutopilot) {
      a.campTimer += dt;
      if (a.campTimer > BALANCE.KELP_CAMP_FLUSH_SEC) {
        a.campTimer = 6;
        this.noiseRipples.push({ x: a.x, z: a.z, radius: 180, life: 1.2, loud: false, kind: 'sneeze' });
        this._emitSafeGameEvent(
          { type: 'kelp_sneeze', actorId: a.id, x: a.x, z: a.z },
          { type: 'noise_ripple', x: a.x, z: a.z, radius: 180, loud: false }
        );
      }
    } else {
      a.campTimer = 0;
    }

    // Stamina hysteresis (eliminates sprint chatter around 4%!)
    if (a.stamina <= 3) a.sprintExhausted = true;
    else if (a.stamina >= BALANCE.TURTLE_STAMINA_EXHAUST_THRESH) a.sprintExhausted = false;

    const canSprint = a.input.sprint && !a.sprintExhausted && !a.input.tuck && !a.input.blend;
    const wantDive = inSurf && a.input.dive && a.diveOxygen > 0.12 && !a.input.tuck;

    // Determine target speed & state (clean non-overlapping branches — NO double SURF_MULT!)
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
        baseSpeed *= 1.22;
        a.stamina = Math.max(0, a.stamina - dt * 20);
      } else {
        a.stamina = Math.min(100, a.stamina + dt * 12);
      }
      a.state = TURTLE_STATE.SWIM;
    } else if (canSprint && speedMag > 0.05) {
      baseSpeed *= BALANCE.TURTLE_SPRINT_MULT;
      a.stamina = Math.max(0, a.stamina - dt * 24);
      a.diveOxygen = Math.min(BALANCE.MAX_DIVE_SEC, a.diveOxygen + dt * 1.2);
      a.state = TURTLE_STATE.SPRINT;
    } else {
      a.stamina = Math.min(100, a.stamina + dt * 15);
      a.diveOxygen = Math.min(BALANCE.MAX_DIVE_SEC, a.diveOxygen + dt * 1.2);
      a.state = speedMag > 0.05 ? TURTLE_STATE.CRAWL : TURTLE_STATE.PAUSE;
    }

    // Surface multipliers (applied once!)
    if (!inSurf && inSwash) baseSpeed *= BALANCE.TURTLE_WET_MULT;
    if (!inSurf && inSeaweed) baseSpeed *= BALANCE.TURTLE_SEAWEED_MULT;
    if (a.hydration < 25) baseSpeed *= 0.74;

    // Smart AI Camo ("Blend Walk"): matches exact nearby AI crawl cadence!
    if (a.input.blend && !inSurf && !a.input.tuck) {
      baseSpeed = Math.min(baseSpeed, BALANCE.TURTLE_CRAWL_SPEED * 0.96);
      // Periodic subtle 0.4s micro-pause blend rhythm when holding F
      const blendCycle = (this.matchTime * 0.65 + (a.turtleId % 7)) % 4.0;
      if (blendCycle > 3.45 && speedMag > 0.05) {
        baseSpeed *= 0.15;
        a.state = TURTLE_STATE.PAUSE;
      }
    }

    // Camera-relative desired movement vector
    const camYaw = a.input.yaw || 0;
    const fx = Math.sin(camYaw);
    const fz = Math.cos(camYaw);
    const rx = Math.cos(camYaw);
    const rz = -Math.sin(camYaw);
    const wx = isAutopilot ? 0 : fx * mz + rx * mx;
    const wz = isAutopilot ? 1 : fz * mz + rz * mx;
    const wLen = Math.hypot(wx, wz);

    // Terrain normal & slope incline physics
    const norm = getBeachNormal(a.x, a.z, this.layout, this._tmpNorm);
    const headX = Math.sin(a.yaw);
    const headZ = Math.cos(a.yaw);
    const slopeGrade = -(headX * norm.x + headZ * norm.z); // >0 uphill, <0 downhill
    const slopeSpeedMod = inSurf ? 1.0 : clamp(1.0 - slopeGrade * 0.65, 0.56, 1.24);
    if (!inSurf && slopeGrade > 0.28 && wLen > 0.05 && a.state === TURTLE_STATE.CRAWL) {
      a.state = TURTLE_STATE.CLIMB;
    }

    // Heading-coupled turning + organic flipper-stroke propulsion (ZERO crab-sliding!)
    let thrustX = 0;
    let thrustZ = 0;
    if (wLen > 0.02 && baseSpeed > 0.05) {
      const targetYaw = Math.atan2(wx, wz);
      let dy = targetYaw - a.yaw;
      while (dy > Math.PI) dy -= Math.PI * 2;
      while (dy < -Math.PI) dy += Math.PI * 2;
      const turnRate = (inSurf ? BALANCE.TURTLE_TURN_RATE * 1.45 : BALANCE.TURTLE_TURN_RATE * 1.75);
      a.yaw += clamp(dy, -turnRate * dt, turnRate * dt);

      // Forward alignment factor: tight turns gently ease forward speed before digging in!
      const align = Math.max(0.28, Math.cos(dy * 0.85));
      const strokePulse = inSurf
        ? 0.84 + 0.28 * Math.max(0, Math.sin(a.gaitPhase))
        : 0.78 + 0.38 * Math.abs(Math.sin(a.gaitPhase));
      const mag = Math.min(1, wLen) * baseSpeed * slopeSpeedMod * align * strokePulse;
      thrustX = Math.sin(a.yaw) * mag;
      thrustZ = Math.cos(a.yaw) * mag;
    }

    // Velocity integration with surface-specific acceleration & sand/water drag!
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

    // Ocean wave surge/backwash & breaking wave crest tumble/dive-dodge!
    if (inSwash) {
      const pull = a.state === TURTLE_STATE.DIVE ? 0.10 : a.state === TURTLE_STATE.TUCK ? 0.14 : inSurf ? 0.36 : 0.52;
      a.vz += (wave.flowVelZ * pull - a.vz * 0.15) * Math.min(1, dt * 3.2);

      // Breaking wave crest encounter!
      const nearBreaker = wave.breakerHeight > 6.5 && Math.abs(a.z - wave.breakCrestZ) < 17;
      if (nearBreaker && this.matchTime - a.lastWaveTumbleSec > 4.5) {
        if (a.state === TURTLE_STATE.DIVE) {
          // Clean wave duck! Reward with adrenaline stamina burst!
          a.lastWaveTumbleSec = this.matchTime;
          a.stamina = Math.min(100, a.stamina + 18);
          a.stats.wavesDucked++;
          this.io.to(a.id).emit('game_event', { type: 'close_call', kind: 'wave_duck', x: a.x, z: a.z });
        } else if (a.state !== TURTLE_STATE.TUCK && a.grabImmunity <= 0 && !isAutopilot) {
          // Un-ducked breaker knocks you backward (and can flip if right on the shallow foam!)
          a.lastWaveTumbleSec = this.matchTime;
          a.vz -= 24;
          if (!inSurf || a.z < wave.swashZ + 55) {
            a.state = TURTLE_STATE.FLIPPED;
            a.selfRightProg = 0.6;
            a.grabImmunity = 2.0;
            this.io.to(a.id).emit('game_event', { type: 'wave_tumble', x: a.x, z: a.z });
          }
        }
      }
    }

    a.x += a.vx * dt;
    a.z += a.vz * dt;

    resolveObstacleCollision(a, 1.8, this.layout);
    a.x = clamp(a.x, WORLD.MIN_X + 20, WORLD.MAX_X - 20);
    a.z = clamp(a.z, WORLD.MIN_Z + 18, WORLD.MAX_Z);

    // Advance continuous gait phase proportional to true speed
    const curSpeed = Math.hypot(a.vx, a.vz);
    a.gaitPhase += dt * (curSpeed > 0.8 ? 0.54 * curSpeed : 1.0);

    // True buoyant surface swimming & downward underwater diving (NEVER crawls on -34 seafloor!)
    const groundY = getBeachHeight(a.x, a.z, this.layout);
    const floorY = groundY + 0.38;
    if (inSurf) {
      const waterY = getWaterHeight(a.x, a.z, this.matchTime, this.layout);
      const targetY = a.state === TURTLE_STATE.DIVE
        ? Math.max(floorY + 0.4, waterY - 6.8)
        : Math.max(floorY, waterY - 0.55);
      a.y += (targetY - a.y) * Math.min(1, dt * 8.5);
    } else {
      a.y = floorY;
    }

    // Mirror human turtle position into unified swarm pool (shuffled anti-ESP ID!)
    if (a.turtleId >= 0) {
      this.swarm.x[a.turtleId] = a.x;
      this.swarm.y[a.turtleId] = a.y;
      this.swarm.z[a.turtleId] = a.z;
      this.swarm.vx[a.turtleId] = a.vx;
      this.swarm.vz[a.turtleId] = a.vz;
      this.swarm.yaw[a.turtleId] = a.yaw;
      this.swarm.phase[a.turtleId] = a.gaitPhase;
      this.swarm.state[a.turtleId] = a.state;
      this.swarm.wetness[a.turtleId] = inSwash ? 1.0 : Math.max(0.1, this.swarm.wetness[a.turtleId] - dt * 0.04);
    }

    // Ocean Extraction Victory!
    if (a.z >= WORLD.EXTRACTION_Z && !isAutopilot) {
      a.survived = true;
      a.stats.survived = true;
      a.state = TURTLE_STATE.ESCAPED;
      a.isSpectating = true;
      if (a.turtleId >= 0) this.swarm.markEscaped(a.turtleId);
      this.io.to(this.room.code).emit('game_event', {
        type: 'human_escaped',
        actorId: a.id,
        name: a.name,
        x: a.x,
        z: a.z,
      });
    }
  }

  _stepPredatorPlayer(a, dt) {
    const stallMult = a.stuffedTimer > 0 ? 0.42 : a.eatLockTimer > 0 ? 0.55 : 1.0;
    const camYaw = a.input.yaw || a.yaw;
    a.pitch = a.input.pitch || 0;

    // Smooth yaw turn (faster for agile crab/raccoon, weighted turn-radius for shark/gull)
    let dy = camYaw - a.yaw;
    while (dy > Math.PI) dy -= Math.PI * 2;
    while (dy < -Math.PI) dy += Math.PI * 2;
    const maxTurn = a.role === ROLES.SHARK ? 4.2 : a.role === ROLES.SEAGULL ? 5.2 : 9.0;
    a.yaw += clamp(dy, -maxTurn * dt, maxTurn * dt);

    const fx = Math.sin(camYaw);
    const fz = Math.cos(camYaw);
    const rx = Math.cos(camYaw);
    const rz = -Math.sin(camYaw);
    const wx = fx * a.input.moveZ + rx * a.input.moveX;
    const wz = fz * a.input.moveZ + rz * a.input.moveX;
    const wLen = Math.hypot(wx, wz);

    if (a.role === ROLES.SEAGULL) {
      a.diving = Boolean(a.input.attack && a.stuffedTimer <= 0);
      const stoopBoost = a.diving ? 1.32 : 1.0;
      const baseSpeed = (a.input.sprint ? 124 : 90) * stoopBoost * stallMult * (a.wetFeathersTimer > 0 ? 0.68 : 1);
      const dirX = wLen > 0.05 ? wx / wLen : Math.sin(a.yaw) * 0.72;
      const dirZ = wLen > 0.05 ? wz / wLen : Math.cos(a.yaw) * 0.72;
      a.vx += (dirX * baseSpeed - a.vx) * Math.min(1, dt * 4.5);
      a.vz += (dirZ * baseSpeed - a.vz) * Math.min(1, dt * 4.5);
      a.x += a.vx * dt;
      a.z += a.vz * dt;

      const groundY = getBeachHeight(a.x, a.z, this.layout);
      const targetAlt = a.diving ? groundY + 12 : a.input.dive ? 170 : a.stuffedTimer > 0 ? 38 : 112;
      const climbRate = a.diving ? 5.8 : 3.2;
      a.y += (targetAlt - a.y) * Math.min(1, dt * climbRate);
      const floor = groundY + 6;
      if (a.y < floor) a.y = floor;
      // Wet feathers if skimming too low over breaking surf!
      const wave = getWaveState(this.matchTime, a.x);
      if (a.z > wave.swashZ + 35 && a.y < 14) a.wetFeathersTimer = 2.4;
    } else if (a.role === ROLES.CRAB) {
      const speed = (a.burrowed ? 8 : a.input.sprint ? 90 : 62) * stallMult;
      const tvx = wLen > 0.02 ? (wx / wLen) * speed : 0;
      const tvz = wLen > 0.02 ? (wz / wLen) * speed : 0;
      a.vx += (tvx - a.vx) * Math.min(1, dt * 9.0);
      a.vz += (tvz - a.vz) * Math.min(1, dt * 9.0);
      a.x += a.vx * dt;
      a.z += a.vz * dt;
      if (!a.burrowed) resolveObstacleCollision(a, 5.5, this.layout);
      const wave = getWaveState(this.matchTime, a.x);
      if (a.z > wave.swashZ + 55) a.z = wave.swashZ + 55;
      const targetY = getBeachHeight(a.x, a.z, this.layout) + (a.burrowed ? -4.2 : 0.5);
      a.y += (targetY - a.y) * Math.min(1, dt * 8.0);
    } else if (a.role === ROLES.RACCOON) {
      const speed = (a.input.sprint ? 78 : 52) * stallMult;
      const tvx = wLen > 0.02 ? (wx / wLen) * speed : 0;
      const tvz = wLen > 0.02 ? (wz / wLen) * speed : 0;
      a.vx += (tvx - a.vx) * Math.min(1, dt * 7.5);
      a.vz += (tvz - a.vz) * Math.min(1, dt * 7.5);
      a.x += a.vx * dt;
      a.z += a.vz * dt;
      resolveObstacleCollision(a, 7.0, this.layout);
      const wave = getWaveState(this.matchTime, a.x);
      if (wave.isSurging && a.z > wave.swashZ + 20) a.z -= 28 * dt;
      a.y = getBeachHeight(a.x, a.z, this.layout) + 0.6;
    } else if (a.role === ROLES.SHARK) {
      const wave = getWaveState(this.matchTime, a.x);
      const crestBonus = Math.abs(a.z - wave.breakCrestZ) < 28 ? 1.24 : 1.0;
      const speed = (a.input.sprint ? 108 : 74) * crestBonus * stallMult;
      const dirX = wLen > 0.02 ? wx / wLen : Math.sin(a.yaw) * 0.35;
      const dirZ = wLen > 0.02 ? wz / wLen : Math.cos(a.yaw) * 0.35;
      a.vx += (dirX * speed - a.vx) * Math.min(1, dt * 4.5);
      a.vz += (dirZ * speed - a.vz) * Math.min(1, dt * 4.5);
      a.x += a.vx * dt;
      a.z += a.vz * dt;
      const minZ = Math.max(165, wave.swashZ + 18);
      if (a.z < minZ) a.z = minZ;
      const waterY = getWaterHeight(a.x, a.z, this.matchTime, this.layout);
      const floorY = getBeachHeight(a.x, a.z, this.layout) + 2.4;
      a.y = Math.max(floorY, waterY - 3.2);
    }

    a.x = clamp(a.x, WORLD.MIN_X + 25, WORLD.MAX_X - 25);
    a.z = clamp(a.z, WORLD.MIN_Z + 20, WORLD.MAX_Z - 15);
  }

  _stepAiPredators(dt) {
    if (this.matchTime < BALANCE.PREDATOR_ENTRY_DELAY_SEC * 0.65) return;

    for (const ai of this.aiPredators) {
      if (ai.eatLock > 0) {
        ai.eatLock -= dt;
        ai.vx *= Math.max(0, 1 - dt * 5);
        ai.vz *= Math.max(0, 1 - dt * 5);
        continue;
      }
      ai.timer -= dt;

      if (ai.role === ROLES.SEAGULL) {
        ai.orbitAngle += ai.orbitDir * dt * 0.55;
        if (ai.state === 'retreat') {
          ai.y += 45 * dt;
          ai.z += 30 * dt;
          if (ai.timer <= 0) ai.state = 'patrol';
          continue;
        }
        if (ai.state === 'patrol') {
          const vx = Math.cos(ai.orbitAngle) * 76;
          const vz = Math.sin(ai.orbitAngle) * 60;
          ai.vx = vx;
          ai.vz = vz;
          ai.x = clamp(ai.x + vx * dt, -560, 560);
          ai.z = clamp(ai.z + vz * dt, -350, 260);
          ai.y += (118 - ai.y) * Math.min(1, dt * 2.5);
          ai.yaw = Math.atan2(vx, vz);
          if (ai.timer <= 0) {
            const target = this._pickAiTarget(ai.x, ai.z, 270, false);
            if (target) {
              // Telegraph warning beat before stoop dive so players can Tuck / dodge!
              ai.state = 'telegraph';
              ai.targetX = target.x;
              ai.targetZ = target.z;
              ai.timer = 0.65;
              this.io.to(this.room.code).emit('game_event', {
                type: 'predator_telegraph',
                role: ROLES.SEAGULL,
                x: target.x,
                z: target.z,
              });
            } else {
              ai.timer = 2.6;
            }
          }
        } else if (ai.state === 'telegraph') {
          // Bank toward target and begin steep pitch
          const dx = ai.targetX - ai.x;
          const dz = ai.targetZ - ai.z;
          const d = Math.hypot(dx, dz) || 1;
          ai.vx = (dx / d) * 65;
          ai.vz = (dz / d) * 65;
          ai.x += ai.vx * dt;
          ai.z += ai.vz * dt;
          ai.y -= 28 * dt;
          ai.yaw = Math.atan2(dx, dz);
          if (ai.timer <= 0) {
            ai.state = 'dive';
            ai.timer = 1.45;
          }
        } else if (ai.state === 'dive') {
          const dx = ai.targetX - ai.x;
          const dz = ai.targetZ - ai.z;
          const d = Math.hypot(dx, dz) || 1;
          ai.vx = (dx / d) * 134;
          ai.vz = (dz / d) * 134;
          ai.x += (dx / d) * Math.min(d, 134 * dt);
          ai.z += (dz / d) * Math.min(d, 134 * dt);
          const groundY = getBeachHeight(ai.x, ai.z, this.layout) + 4;
          ai.y += (groundY - ai.y) * Math.min(1, dt * 4.8);
          ai.yaw = Math.atan2(dx, dz);
          if (d < 16 || ai.timer <= 0) {
            this._aiPredatorBite(ai, 20);
            ai.state = 'patrol';
            ai.timer = 4.2 + this.rng() * 4.0;
            ai.eatLock = 2.0;
          }
        }
      } else if (ai.role === ROLES.CRAB) {
        const target = this._pickAiTarget(ai.x, ai.z, 155, false);
        if (ai.state === 'telegraph') {
          ai.vx = 0;
          ai.vz = 0;
          if (ai.timer <= 0) {
            ai.state = 'lunge';
            ai.timer = 1.6;
          }
        } else if (ai.state === 'lunge' && target) {
          const dx = target.x - ai.x;
          const dz = target.z - ai.z;
          const d = Math.hypot(dx, dz) || 1;
          ai.vx = (dx / d) * 46;
          ai.vz = (dz / d) * 46;
          ai.x += (dx / d) * Math.min(d, 46 * dt);
          ai.z += (dz / d) * Math.min(d, 46 * dt);
          resolveObstacleCollision(ai, 5.5, this.layout);
          ai.yaw = Math.atan2(dx, dz) + Math.PI / 2;
          if (d < 14 || ai.timer <= 0) {
            if (d < 16) this._aiPredatorBite(ai, 15);
            ai.state = 'patrol';
            ai.eatLock = 3.6;
            ai.timer = 2.4;
          }
        } else if (target && ai.timer <= 0) {
          ai.state = 'telegraph';
          ai.targetX = target.x;
          ai.targetZ = target.z;
          ai.timer = 0.45;
          this.io.to(this.room.code).emit('game_event', {
            type: 'predator_telegraph',
            role: ROLES.CRAB,
            x: ai.x,
            z: ai.z,
          });
        } else {
          ai.state = 'patrol';
          const bx = ai.homeBurrow.x + Math.sin(this.matchTime * 0.7 + ai.orbitAngle) * 58;
          const bz = ai.homeBurrow.z + Math.cos(this.matchTime * 0.5 + ai.orbitAngle) * 38;
          const dx = bx - ai.x;
          const dz = bz - ai.z;
          const d = Math.hypot(dx, dz) || 1;
          ai.vx = (dx / d) * 30;
          ai.vz = (dz / d) * 30;
          ai.x += ai.vx * dt;
          ai.z += ai.vz * dt;
          resolveObstacleCollision(ai, 5.5, this.layout);
          ai.yaw = Math.atan2(dx, dz) + Math.PI / 2;
        }
        ai.y = getBeachHeight(ai.x, ai.z, this.layout) + 0.5;
      } else if (ai.role === ROLES.RACCOON) {
        const target = this._pickAiTarget(ai.x, ai.z, 185, false);
        if (target) {
          const dx = target.x - ai.x;
          const dz = target.z - ai.z;
          const d = Math.hypot(dx, dz) || 1;
          ai.vx = (dx / d) * 38;
          ai.vz = (dz / d) * 38;
          ai.x += (dx / d) * Math.min(d, 38 * dt);
          ai.z += (dz / d) * Math.min(d, 38 * dt);
          resolveObstacleCollision(ai, 6.5, this.layout);
          ai.yaw = Math.atan2(dx, dz);
          if (d < 15) {
            this._aiPredatorBite(ai, 15);
            ai.eatLock = 3.8;
          }
        } else {
          // Active dune & debris-line patrol (never stands frozen!)
          const vx = ai.patrolDir * 28;
          const vz = Math.sin(this.matchTime * 0.45 + ai.orbitAngle) * 14;
          ai.vx = vx;
          ai.vz = vz;
          ai.x += vx * dt;
          ai.z += vz * dt;
          if (ai.x < -480) ai.patrolDir = 1;
          else if (ai.x > 480) ai.patrolDir = -1;
          resolveObstacleCollision(ai, 6.5, this.layout);
          ai.yaw = Math.atan2(vx, vz);
          // Flush any seaweed clump it prowls past!
          for (const sw of this.layout.seaweeds) {
            if (sw.scatteredTimer <= 0 && Math.hypot(sw.x - ai.x, sw.z - ai.z) < sw.radius + 12) {
              sw.scatteredTimer = 14;
              this.swarm.applyScatterImpulse(sw.x, sw.z, 65, 42);
              this.io.to(this.room.code).emit('game_event', { type: 'seaweed_flushed', id: sw.id, x: sw.x, z: sw.z });
              break;
            }
          }
        }
        ai.z = clamp(ai.z, -350, 90);
        ai.y = getBeachHeight(ai.x, ai.z, this.layout) + 0.6;
      } else if (ai.role === ROLES.SHARK) {
        const wave = getWaveState(this.matchTime, ai.x);
        const target = this._pickAiTarget(ai.x, ai.z, 200, true);
        if (target) {
          const dx = target.x - ai.x;
          const dz = target.z - ai.z;
          const d = Math.hypot(dx, dz) || 1;
          ai.vx = (dx / d) * 68;
          ai.vz = (dz / d) * 68;
          ai.x += (dx / d) * Math.min(d, 68 * dt);
          ai.z += (dz / d) * Math.min(d, 68 * dt);
          ai.yaw = Math.atan2(dx, dz);
          if (d < 18) {
            this._aiPredatorBite(ai, 18);
            ai.eatLock = 3.2;
          }
        } else {
          // Fixed patrol yaw: matches velocity direction (NEVER swims backwards!)
          const vx = Math.sin(this.matchTime * 0.4 + ai.orbitAngle) * 65;
          const vz = Math.cos(this.matchTime * 0.25 + ai.orbitAngle) * 14;
          ai.vx = vx;
          ai.vz = vz;
          ai.x = clamp(ai.x + vx * dt, -560, 560);
          ai.z += vz * dt;
          ai.yaw = Math.atan2(vx, vz);
        }
        ai.z = clamp(ai.z, Math.max(195, wave.swashZ + 32), 470);
        const waterY = getWaterHeight(ai.x, ai.z, this.matchTime, this.layout);
        const floorY = getBeachHeight(ai.x, ai.z, this.layout) + 2.4;
        ai.y = Math.max(floorY, waterY - 3.2);
      }
    }
  }

  _pickAiTarget(x, z, maxDist, waterOnly) {
    for (const nr of this.noiseRipples) {
      if (Math.hypot(nr.x - x, nr.z - z) < nr.radius * 0.8 + maxDist * 0.3) {
        if (!waterOnly || nr.z > 180) return { x: nr.x, z: nr.z };
      }
    }
    let best = null;
    let bestD = maxDist;
    // Rotate scan offset every tick so NO turtle is ever permanently skipped!
    const stride = 4;
    const startOffset = this.tick % stride;
    for (let i = startOffset; i < this.swarm.count; i += stride) {
      if (!this.swarm.isAlive(i)) continue;
      const tz = this.swarm.z[i];
      if (waterOnly && tz < 190) continue;
      const st = this.swarm.state[i];
      if (st === TURTLE_STATE.EGG || st === TURTLE_STATE.DIVE || st === TURTLE_STATE.TUCK) continue;
      const tx = this.swarm.x[i];
      if (isInsideSeaweed(tx, tz, this.layout) || isInsideSeaOats(tx, tz, this.layout)) continue;
      const d = Math.hypot(tx - x, tz - z);
      if (d < bestD) {
        bestD = d;
        best = { x: tx, z: tz };
      }
    }
    return best;
  }

  _aiPredatorBite(ai, radius) {
    for (let i = 0; i < this.swarm.count; i++) {
      if (!this.swarm.isAlive(i)) continue;
      const st = this.swarm.state[i];
      if (st === TURTLE_STATE.EGG || st === TURTLE_STATE.DIVE || st === TURTLE_STATE.CARRIED) continue;
      const d = Math.hypot(this.swarm.x[i] - ai.x, this.swarm.z[i] - ai.z);
      if (d > radius) continue;

      const hid = this.humanTurtleMap.get(i);
      if (hid) {
        const v = this.players.get(hid);
        if (v && !v.dead && !v.survived && v.grabImmunity <= 0) {
          // Tucked turtles deflect overhead gull swoops!
          if (v.state === TURTLE_STATE.TUCK && ai.role === ROLES.SEAGULL) {
            v.grabImmunity = 2.0;
            v.stamina = Math.min(100, v.stamina + 15);
            this.io.to(v.id).emit('game_event', { type: 'close_call', kind: 'tuck_deflect', x: v.x, z: v.z });
            return;
          }
          if (v.state !== TURTLE_STATE.FLIPPED) {
            v.state = TURTLE_STATE.FLIPPED;
            v.selfRightProg = 0;
            v.grabImmunity = 3.6; // Fair recovery window exceeding SELF_RIGHT_SOLO_SEC!
            this.swarm.state[i] = TURTLE_STATE.FLIPPED;
            this._emitSafeGameEvent(
              { type: 'ai_knocked_flip', victimId: v.id, role: ai.role, x: v.x, z: v.z },
              { type: 'sand_puff', x: v.x, z: v.z }
            );
          } else {
            v.dead = true;
            v.isSpectating = true;
            v.stats.caughtAtSec = Math.round(this.matchTime);
            this.swarm.markDead(i);
            this.io.to(this.room.code).emit('game_event', {
              type: 'human_eliminated',
              predatorId: ai.id,
              predatorName: `Wild ${ai.role}`,
              victimId: v.id,
              victimName: v.name,
              turtleId: i,
              turncoat: false,
            });
          }
          return;
        }
      } else {
        this.swarm.markDead(i);
        this.aiDead++;
        this.swarm.applyScatterImpulse(this.swarm.x[i], this.swarm.z[i], 60, 40);
        return;
      }
    }
  }

  _stepSeaLion(dt) {
    if (this.seaLion.barkCooldown > 0) this.seaLion.barkCooldown = Math.max(0, this.seaLion.barkCooldown - dt);
    if (this.seaLion.awake) {
      this.seaLion.wakeTimer -= dt;
      if (this.seaLion.wakeTimer <= 0) {
        this.seaLion.awake = false;
      }
    }
  }

  _recordHistory() {
    this.historyHead = (this.historyHead + 1) % HISTORY_TICKS;
    this.historyTicks[this.historyHead] = this.tick;
    this.histX[this.historyHead].set(this.swarm.x);
    this.histZ[this.historyHead].set(this.swarm.z);
  }

  _checkMatchEnd() {
    let totalHumanTurtles = 0;
    let aliveTurtles = 0;
    let escapedTurtles = 0;
    for (const a of this.players.values()) {
      if (a.originalRole === ROLES.TURTLE) {
        totalHumanTurtles++;
        if (a.survived) escapedTurtles++;
        // Fix Turncoat soft-lock: only count actors STILL playing as TURTLE!
        else if (!a.dead && a.role === ROLES.TURTLE) aliveTurtles++;
      }
    }

    const timeUp = this.matchTime >= BALANCE.MATCH_DURATION_SEC;
    const allHumansResolved = totalHumanTurtles > 0 && aliveTurtles === 0;
    // Solo predator mode: end cleanly if every AI turtle has already died/escaped!
    const aiRemaining = Math.max(0, this.totalTurtles - this.aiDead - this.aiEscaped - totalHumanTurtles);
    const soloPredDone = totalHumanTurtles === 0 && this.matchTime > 15 && aiRemaining === 0;

    if (timeUp || allHumansResolved || soloPredDone) {
      this._endMatch(escapedTurtles, totalHumanTurtles);
    }
  }

  _endMatch(escapedTurtles, totalHumans) {
    this.ended = true;
    this.stop();

    const quotaNeeded = Math.max(1, Math.ceil(totalHumans * BALANCE.SURVIVAL_QUOTA_RATIO));
    const turtlesWon = totalHumans > 0 ? escapedTurtles >= quotaNeeded : this.aiEscaped > this.totalTurtles * 0.4;

    let aiEscaped = 0;
    for (let i = 0; i < this.swarm.count; i++) {
      if (!this.swarm.isHuman[i] && this.swarm.state[i] === TURTLE_STATE.ESCAPED) aiEscaped++;
    }
    this.aiEscaped = aiEscaped;

    const awards = this._computeAwards();
    this.onMatchEnd({
      turtlesWon,
      escapedTurtles,
      totalHumans,
      quotaNeeded,
      aiEscaped,
      aiTotal: this.totalTurtles - totalHumans,
      durationSec: Math.round(this.matchTime),
      biome: this.settings.biome,
      awards,
    });
  }

  _computeAwards() {
    const list = Array.from(this.players.values());
    const awards = [];
    if (list.length === 0) return awards;

    const loudest = list.reduce((b, a) => (a.stats.noiseAlerts > b.stats.noiseAlerts ? a : b), list[0]);
    if (loudest.stats.noiseAlerts > 0) {
      awards.push({ title: 'Loudest Snack', winner: loudest.name, stat: `${loudest.stats.noiseAlerts} noise alerts (${loudest.stats.peakSnr} dB peak)` });
    }
    const npc = list.filter((p) => p.originalRole === ROLES.TURTLE).sort((a, b) => b.stats.closeCalls - a.stats.closeCalls)[0];
    if (npc && npc.stats.closeCalls > 1) {
      awards.push({ title: 'Oscar-Winning NPC', winner: npc.name, stat: `${npc.stats.closeCalls.toFixed(1)}s blending near predators` });
    }
    const surfer = [...list].sort((a, b) => b.stats.wavesDucked - a.stats.wavesDucked)[0];
    if (surfer && surfer.stats.wavesDucked > 0) {
      awards.push({ title: 'Wave Phantom', winner: surfer.name, stat: `${surfer.stats.wavesDucked} breaking waves ducked` });
    }
    const hero = [...list].sort((a, b) => b.stats.friendsFlipped - a.stats.friendsFlipped)[0];
    if (hero && hero.stats.friendsFlipped > 0) {
      awards.push({ title: 'Hero Flipper', winner: hero.name, stat: `${hero.stats.friendsFlipped} stranded friends rescued` });
    }
    const sniper = [...list].sort((a, b) => b.stats.humanCatches - a.stats.humanCatches)[0];
    if (sniper && sniper.stats.humanCatches > 0) {
      awards.push({ title: 'Apex Sniper', winner: sniper.name, stat: `${sniper.stats.humanCatches} hatchlings snatched` });
    }
    const buffet = [...list].sort((a, b) => b.stats.aiEaten - a.stats.aiEaten)[0];
    if (buffet && buffet.stats.aiEaten >= 2) {
      awards.push({ title: 'AI Buffet Champion', winner: buffet.name, stat: `${buffet.stats.aiEaten} innocent bots swallowed` });
    }
    const crater = [...list].sort((a, b) => b.stats.timeInFootprints - a.stats.timeInFootprints)[0];
    if (crater && crater.stats.timeInFootprints > 2) {
      awards.push({ title: 'Crater Victim', winner: crater.name, stat: `${crater.stats.timeInFootprints.toFixed(1)}s trapped in footprints` });
    }
    if (awards.length === 0) {
      const first = list[0];
      awards.push({ title: 'Brave Hatchling', winner: first.name, stat: first.survived ? 'Reached the Sargassum raft!' : 'Braved the moonlit beach' });
    }
    return awards;
  }

  _broadcastState() {
    const sliceLen = Math.min(BALANCE.ROLLING_SLICE_PER_TICK, this.swarm.count);
    const slice = new Array(sliceLen * this.sliceStride);
    for (let k = 0; k < sliceLen; k++) {
      const id = (this.sliceCursor + k) % this.swarm.count;
      this.swarm.packEntry(id, slice, k * this.sliceStride);
    }
    this.sliceCursor = (this.sliceCursor + sliceLen) % this.swarm.count;

    const predators = [];
    for (const p of this.players.values()) {
      if (p.role !== ROLES.TURTLE && !p.dead) {
        predators.push({
          id: p.id,
          name: p.name,
          role: p.role,
          x: Math.round(p.x * 10) / 10,
          y: Math.round(p.y * 10) / 10,
          z: Math.round(p.z * 10) / 10,
          vx: Math.round(p.vx * 10) / 10,
          vz: Math.round(p.vz * 10) / 10,
          yaw: Math.round(p.yaw * 100) / 100,
          diving: p.diving,
          burrowed: p.burrowed,
          stuffed: p.stuffedTimer > 0,
          carrying: p.carryingId >= 0,
        });
      }
    }
    const aiPreds = this.aiPredators.map((ai) => ({
      id: ai.id,
      role: ai.role,
      x: Math.round(ai.x * 10) / 10,
      y: Math.round(ai.y * 10) / 10,
      z: Math.round(ai.z * 10) / 10,
      vx: Math.round((ai.vx || 0) * 10) / 10,
      vz: Math.round((ai.vz || 0) * 10) / 10,
      yaw: Math.round(ai.yaw * 100) / 100,
      state: ai.state,
    }));

    const aliveMask = this.tick % 30 === 0 ? Array.from(this.swarm.aliveMask) : null;

    let humansEscaped = 0;
    let humansTotal = 0;
    let humansAlive = 0;
    for (const a of this.players.values()) {
      if (a.originalRole === ROLES.TURTLE) {
        humansTotal++;
        if (a.survived) humansEscaped++;
        else if (!a.dead && a.role === ROLES.TURTLE) humansAlive++;
      }
    }

    const common = {
      t: Math.round(this.matchTime * 100) / 100,
      tick: this.tick,
      act: this.actId,
      sunZ: Math.round(this.sunlineZ),
      fog: this.fogBoost > 0,
      lanterns: this.layout.lanterns.map((l) => l.active),
      predators,
      aiPreds,
      seaLion: { x: this.seaLion.x, y: this.seaLion.y, z: this.seaLion.z, awake: this.seaLion.awake },
      sliceStride: this.sliceStride,
      slice,
      aliveMask,
      humansEscaped,
      humansAlive,
      humansTotal,
      aiAlive: Math.max(0, this.totalTurtles - this.aiDead - this.aiEscaped - humansTotal),
    };

    for (const a of this.players.values()) {
      const friendPositions = [];
      if (a.role === ROLES.TURTLE && this.settings.friendTags !== 'off') {
        for (const other of this.players.values()) {
          if (other.id === a.id || other.role !== ROLES.TURTLE || other.dead || other.survived) continue;
          const dist = Math.hypot(other.x - a.x, other.z - a.z);
          if (this.settings.friendTags === 'on' || dist < 240) {
            friendPositions.push({
              id: other.id,
              name: other.name,
              x: Math.round(other.x * 10) / 10,
              y: Math.round(other.y * 10) / 10,
              z: Math.round(other.z * 10) / 10,
              state: other.state,
              flipped: other.state === TURTLE_STATE.FLIPPED,
              carried: other.state === TURTLE_STATE.CARRIED,
            });
          }
        }
      }

      this.io.to(a.id).emit('tick_state', {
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
          stamina: Math.round(a.stamina),
          sprintExhausted: a.sprintExhausted,
          hydration: Math.round(a.hydration),
          diveOxygen: Math.round(a.diveOxygen * 10) / 10,
          selfRightProg: Math.round((a.selfRightProg / BALANCE.SELF_RIGHT_SOLO_SEC) * 100) / 100,
          carryStruggle: Math.round(a.carryStruggle * 100) / 100,
          grabImmunity: Math.round(a.grabImmunity * 10) / 10,
          dead: a.dead,
          survived: a.survived,
          isSpectating: a.isSpectating,
          bellyPips: a.bellyPips,
          eatLock: Math.round(a.eatLockTimer * 10) / 10,
          stuffed: Math.round(a.stuffedTimer * 10) / 10,
          abilityCd: Math.round(a.abilityCooldown * 10) / 10,
          carrying: a.carryingId >= 0,
          diving: a.diving,
          burrowed: a.burrowed,
          surfSwapReady: this.surfSwapUnlocked && (a.role === ROLES.CRAB || a.role === ROLES.RACCOON),
          lastSeq: a.input.seq || 0,
        },
        friends: friendPositions,
      });
    }
  }
}
