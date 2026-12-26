import {
  WORLD,
  ROLES,
  TURTLE_STATE,
  TICK_RATE,
  TICK_DT,
  HISTORY_TICKS,
  BALANCE,
  ACTS,
} from '../shared/constants.js';
import {
  createRng,
  clamp,
  generateBeachLayout,
  getBeachHeight,
  getWaterHeight,
  getWaveState,
} from '../shared/terrain.js';
import { SwarmEngine } from '../shared/swarmMath.js';
import { collectSwarmThreats, detonateBlast, stepNormandyChaos } from './sim/NormandyChaos.js';
import { completeHatch, tryEscapeCarry, stepTurtlePlayer } from './sim/TurtleSim.js';
import {
  spawnPredatorActor,
  emitCrabSeismicSense,
  handlePredatorAbility,
  handlePredatorGrabAttempt,
  finishCarryKill,
  stepPredatorPlayer,
} from './sim/PredatorSim.js';
import {
  spawnAiPredators,
  finishAiCarryKill,
  stepAiPredators,
  pickAiTarget,
  aiPredatorBite,
} from './sim/AiPredatorSim.js';
import { buildJoinSnapshot, computeAwards, broadcastState } from './sim/StateBroadcast.js';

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

    this.players = new Map();
    this.humanTurtleMap = new Map();
    this.aiPredators = [];

    this.historyHead = 0;
    this.historyTicks = new Array(HISTORY_TICKS).fill(0);
    this.histX = Array.from({ length: HISTORY_TICKS }, () => new Float32Array(this.totalTurtles));
    this.histZ = Array.from({ length: HISTORY_TICKS }, () => new Float32Array(this.totalTurtles));

    this.sliceCursor = 0;
    this.sliceStride = 7;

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
    this.chaosMode = this.settings.chaosMode !== false;
    this.artilleryQueue = [];
    this.nextArtillerySec = 14;
    this.nextFlareSec = 9;
    this.driftwoodCd = new Map();
    this.manualLanterns = new Set();
    this.soloPredTarget = 20;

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
      diveEnergy: 0,
      lungeTimer: 0,
      lungeSpeed: 0,
      snapTimer: 0,
      interactTimer: 0,
      senseTimer: 0,
      scaredTimer: 0,
      submerged: false,
      burrowSenseTimer: 0,
      burrowed: false,
      wetFeathersTimer: 0,
      voiceLevel: 0,
      voiceSnr: 0,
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
        coverFlushed: 0,
        lanternsToggled: 0,
      },
    };
  }

  _initEntities() {
    const playerList = Array.from(this.room.players.values());
    const humanTurtles = playerList.filter((p) => p.assignedRole === ROLES.TURTLE);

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

    const hasInitialShark = playerList.some((p) => p.assignedRole === ROLES.SHARK);
    if (hasInitialShark) {
      let seeded = 0;
      for (let i = 0; i < this.swarm.count && seeded < 140; i++) {
        if (this.swarm.isHuman[i]) continue;
        const vx = -360 + this.rng() * 720;
        const vz = 125 + this.rng() * 145;
        this.swarm.x[i] = vx;
        this.swarm.z[i] = vz;
        this.swarm.y[i] =
          vz >= 200
            ? Math.max(getBeachHeight(vx, vz, this.layout) + 0.4, getWaterHeight(vx, vz, 0, this.layout) - 0.55)
            : getBeachHeight(vx, vz, this.layout) + 0.35;
        this.swarm.state[i] = vz >= 200 ? TURTLE_STATE.SWIM : TURTLE_STATE.CRAWL;
        this.swarm.wetness[i] = 1.0;
        seeded++;
      }
    }

    const homeNest = this.layout.nests[1] || this.layout.nests[0];
    let hIdx = 0;
    for (const p of playerList) {
      const role = p.assignedRole;
      const actor = this._createActor(p.id, p.name, role, {
        shellTint: p.shellTint,
        audioMode: p.audioMode,
        cluster: p.cluster,
      });

      if (role === ROLES.TURTLE) {
        const tid = chosenIds[hIdx++];
        actor.turtleId = tid;
        this.humanTurtleMap.set(tid, p.id);
        const angle = (hIdx / Math.max(1, humanTurtles.length)) * Math.PI * 2;
        const r = humanTurtles.length === 1 ? 0 : Math.min(10, 3 + hIdx * 2.5);
        actor.x = homeNest.x + Math.cos(angle) * r;
        actor.z = homeNest.z - 5 + Math.sin(angle) * r * 0.7;
        actor.y = getBeachHeight(actor.x, actor.z, this.layout) + 0.38;
        actor.yaw = 0;
        actor.state = TURTLE_STATE.EGG;
        this.swarm.x[tid] = actor.x;
        this.swarm.z[tid] = actor.z;
        this.swarm.y[tid] = actor.y;
        this.swarm.state[tid] = TURTLE_STATE.EGG;
      } else {
        spawnPredatorActor(this, actor, role);
      }

      this.players.set(p.id, actor);
    }

    spawnAiPredators(this, playerList);
    this._recordHistory();
  }

  _spawnPredatorActor(actor, role) {
    return spawnPredatorActor(this, actor, role);
  }
  _emitCrabSeismicSense(a) {
    return emitCrabSeismicSense(this, a);
  }
  _handlePredatorAbility(a) {
    return handlePredatorAbility(this, a);
  }
  _handlePredatorGrabAttempt(a, payload) {
    return handlePredatorGrabAttempt(this, a, payload);
  }
  _finishCarryKill(pred) {
    return finishCarryKill(this, pred);
  }
  _finishAiCarryKill(ai) {
    return finishAiCarryKill(this, ai);
  }
  _stepAiPredators(dt) {
    return stepAiPredators(this, dt);
  }
  _pickAiTarget(x, z, maxDist, waterOnly) {
    return pickAiTarget(this, x, z, maxDist, waterOnly);
  }
  _aiPredatorBite(ai, radius) {
    return aiPredatorBite(this, ai, radius);
  }
  _detonateBlast(bx, bz, radius, kind = 'mine', mineId = -1) {
    return detonateBlast(this, bx, bz, radius, kind, mineId);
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
        else if (a.role === ROLES.SHARK) text = 'ACT I · THE BOIL — Patrol the breaking surf & hold Space to submerge-stalk!';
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
    return buildJoinSnapshot(this, socketId);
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

  handleAction(socketId, payload = {}) {
    const a = this.players.get(socketId);
    if (!a || this.ended) return;

    if (payload.type === 'hatch_tap') {
      if (a.state === TURTLE_STATE.EGG) {
        a.eggProgress = Math.min(1, a.eggProgress + 0.22);
        a.afkTimer = 0;
        if (a.eggProgress >= 1) completeHatch(this, a);
        return;
      }
      if (a.role === ROLES.TURTLE && a.state === TURTLE_STATE.CARRIED) {
        tryEscapeCarry(this, a);
        return;
      }
      if (a.role === ROLES.TURTLE && a.state === TURTLE_STATE.FLIPPED) {
        a.selfRightProg += 0.26;
      }
      return;
    }

    if (payload.type === 'chirp') {
      if (a.role !== ROLES.TURTLE && !a.dead && !a.isSpectating) return;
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

      if (this.matchTime - a.lastChirpSec < 0.85) return;
      a.lastChirpSec = this.matchTime;

      if (a.role === ROLES.TURTLE && a.state === TURTLE_STATE.EGG) {
        a.eggProgress = Math.min(1, a.eggProgress + 0.16);
        if (a.eggProgress >= 1) completeHatch(this, a);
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
      handlePredatorGrabAttempt(this, a, payload);
      return;
    }

    if (payload.type === 'ability' && a.role !== ROLES.TURTLE && !a.dead) {
      handlePredatorAbility(this, a);
      return;
    }

    if (payload.type === 'interact') {
      this._handleInteract(a);
      return;
    }

    if (payload.type === 'surf_swap' && this.surfSwapUnlocked) {
      if ((a.role === ROLES.CRAB || a.role === ROLES.RACCOON) && a.carryingId < 0) {
        spawnPredatorActor(this, a, ROLES.SHARK);
        this._setBanner(`${a.name} surged into the surf as a Blacktip Reef Shark!`, 3.5);
        this.io.to(this.room.code).emit('game_event', {
          type: 'role_swapped',
          actorId: a.id,
          newRole: ROLES.SHARK,
          x: a.x,
          y: a.y,
          z: a.z,
          yaw: a.yaw,
        });
      }
    }
  }

  reportVoiceActivity(socketId, { level, snrDb, flatlineSec, audioMode }) {
    const a = this.players.get(socketId);
    if (!a || !this.settings.voiceDetection) return;
    a.voiceLevel = level;
    a.voiceSnr = snrDb;
    if (a.role !== ROLES.TURTLE) return;
    if (snrDb > a.stats.peakSnr) a.stats.peakSnr = Math.round(snrDb);

    if (a.state === TURTLE_STATE.EGG && snrDb >= 10) {
      a.eggProgress = Math.min(1, a.eggProgress + 0.045);
      if (a.eggProgress >= 1) completeHatch(this, a);
    }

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
      if (snrDb >= 30) a.stamina = Math.min(100, a.stamina + 18);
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
    if (Math.hypot(x - this.seaLion.x, z - this.seaLion.z) < radius + 40) {
      this.seaLion.awake = true;
      this.seaLion.wakeTimer = 7.0;
      this.seaLion.barkCooldown = 9.0;
      this.swarm.applyScatterImpulse(this.seaLion.x, this.seaLion.z, 130, 52);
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
          p.scaredTimer = 2.0;
          p.diving = false;
        }
        if (p.carryingId >= 0 && pd < 160) {
          const vid = this.humanTurtleMap.get(p.carryingId);
          const v = vid ? this.players.get(vid) : null;
          p.carryingId = -1;
          p.carryingIsHuman = false;
          p.eatLockTimer = 2.0;
          if (v) {
            const wv = getWaveState(this.matchTime, v.x);
            const inW = v.z >= wv.swashZ + 20;
            v.state = inW ? TURTLE_STATE.SWIM : TURTLE_STATE.CRAWL;
            v.carryStruggle = 0;
            v.grabImmunity = 2.5;
            v.y = inW ? getWaterHeight(v.x, v.z, this.matchTime, this.layout) - 0.55 : getBeachHeight(v.x, v.z, this.layout) + 0.4;
            if (v.turtleId >= 0) this.swarm.state[v.turtleId] = v.state;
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
      for (const sw of this.layout.seaweeds) {
        if (sw.scatteredTimer <= 0 && Math.hypot(sw.x - a.x, sw.z - a.z) < sw.radius + 32) {
          sw.scatteredTimer = 18;
          a.interactTimer = 0.38;
          a.stats.coverFlushed++;
          this.swarm.applyScatterImpulse(sw.x, sw.z, 78, 52);
          this.io.to(this.room.code).emit('game_event', { type: 'seaweed_flushed', id: sw.id, actorId: a.id, x: sw.x, z: sw.z });
          return;
        }
      }
      for (const d of this.layout.driftwoods) {
        const lastFlip = this.driftwoodCd.get(d.id) ?? -99;
        if (this.matchTime - lastFlip >= 5.0 && Math.hypot(d.x - a.x, d.z - a.z) < d.len * 0.55 + 26) {
          d.flipped = !d.flipped;
          this.driftwoodCd.set(d.id, this.matchTime);
          a.interactTimer = 0.38;
          a.stats.coverFlushed++;
          this.swarm.applyScatterImpulse(d.x, d.z, 84, 54);
          this.io.to(this.room.code).emit('game_event', { type: 'driftwood_flipped', id: d.id, flipped: d.flipped, actorId: a.id, x: d.x, z: d.z });
          return;
        }
      }
      for (const L of this.layout.lanterns) {
        if (Math.hypot(L.x - a.x, L.z - a.z) < 52) {
          L.active = !L.active;
          if (L.active) this.manualLanterns.add(L.id);
          else this.manualLanterns.delete(L.id);
          a.interactTimer = 0.35;
          a.stats.lanternsToggled++;
          this.io.to(this.room.code).emit('game_event', { type: 'lantern_toggle', id: L.id, active: L.active, actorId: a.id, x: L.x, z: L.z });
          return;
        }
      }
    }
  }

  markPlayerDisconnected(socketId) {
    const a = this.players.get(socketId);
    if (a) a.disconnected = true;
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
        if (pred.carryingId === a.turtleId) pred.carryingIsHuman = false;
      }
      this.humanTurtleMap.delete(a.turtleId);
      if (a.turtleId >= 0) this.swarm.isHuman[a.turtleId] = 0;
    }

    if (a.carryingId >= 0 && a.carryingIsHuman) {
      const victimId = this.humanTurtleMap.get(a.carryingId);
      const victim = victimId ? this.players.get(victimId) : null;
      if (victim) {
        const wv = getWaveState(this.matchTime, victim.x);
        const inW = victim.z >= wv.swashZ + 20;
        victim.state = inW ? TURTLE_STATE.SWIM : TURTLE_STATE.CRAWL;
        victim.carryStruggle = 0;
        victim.grabImmunity = 2.0;
        victim.y = inW ? getWaterHeight(victim.x, victim.z, this.matchTime, this.layout) - 0.55 : getBeachHeight(victim.x, victim.z, this.layout) + 0.4;
        this.swarm.state[a.carryingId] = victim.state;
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
    for (const a of this.players.values()) this._stepPlayer(a, dt);

    const threats = collectSwarmThreats(this);
    const newlyEscaped = this.swarm.step(dt, this.matchTime, this.layout, { threats });
    if (newlyEscaped > 0) this.aiEscaped += newlyEscaped;

    stepNormandyChaos(this, dt);
    stepAiPredators(this, dt);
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

    if (this.matchTime > 18) {
      this.sunlineZ = Math.min(120, WORLD.MIN_Z + (this.matchTime - 18) * 5.4);
    }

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
            const msg =
              a.role === ROLES.CRAB || a.role === ROLES.RACCOON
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
        for (const L of this.layout.lanterns) {
          if (!this.manualLanterns.has(L.id)) L.active = false;
        }
        this.io.to(this.room.code).emit('game_event', { type: 'lantern_trap', active: false });
      }
    }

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
    if (a.lungeTimer > 0) a.lungeTimer = Math.max(0, a.lungeTimer - dt);
    if (a.snapTimer > 0) a.snapTimer = Math.max(0, a.snapTimer - dt);
    if (a.interactTimer > 0) a.interactTimer = Math.max(0, a.interactTimer - dt);
    if (a.senseTimer > 0) a.senseTimer = Math.max(0, a.senseTimer - dt);
    if (a.scaredTimer > 0) a.scaredTimer = Math.max(0, a.scaredTimer - dt);

    if (a.bellyDecayTimer > 0) {
      a.bellyDecayTimer -= dt;
      if (a.bellyDecayTimer <= 0) {
        a.bellyPips = Math.max(0, a.bellyPips - 1);
        a.bellyDecayTimer = a.bellyPips > 0 ? BALANCE.CHOKE_WINDOW_SEC : 0;
      }
    }

    if (a.dead || a.survived) return;

    if (a.carryingId >= 0) {
      a.carryTimer -= dt;
      const victimId = this.humanTurtleMap.get(a.carryingId);
      const victim = victimId ? this.players.get(victimId) : null;
      if (victim) {
        if (a.role === ROLES.SEAGULL) {
          victim.x = a.x + Math.sin(a.yaw) * 2.0;
          victim.y = a.y - 4.8;
          victim.z = a.z + Math.cos(a.yaw) * 2.0;
        } else if (a.role === ROLES.CRAB) {
          victim.x = a.x + Math.sin(a.yaw) * 7.4;
          victim.y = a.y + 3.6;
          victim.z = a.z + Math.cos(a.yaw) * 7.4;
        } else if (a.role === ROLES.RACCOON) {
          victim.x = a.x + Math.sin(a.yaw) * 14.0;
          victim.y = a.y + 6.0;
          victim.z = a.z + Math.cos(a.yaw) * 14.0;
        } else {
          victim.x = a.x + Math.sin(a.yaw) * 16.5;
          victim.y = a.y - 1.0;
          victim.z = a.z + Math.cos(a.yaw) * 16.5;
        }
        this.swarm.x[a.carryingId] = victim.x;
        this.swarm.y[a.carryingId] = victim.y;
        this.swarm.z[a.carryingId] = victim.z;
      }
      if (a.carryTimer <= 0) finishCarryKill(this, a);
    }

    if (a.role === ROLES.TURTLE) stepTurtlePlayer(this, a, dt);
    else stepPredatorPlayer(this, a, dt);
  }

  _stepSeaLion(dt) {
    if (this.seaLion.barkCooldown > 0) this.seaLion.barkCooldown = Math.max(0, this.seaLion.barkCooldown - dt);
    if (this.seaLion.awake) {
      this.seaLion.wakeTimer -= dt;
      if (this.seaLion.wakeTimer <= 0) this.seaLion.awake = false;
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
        else if (!a.dead && a.role === ROLES.TURTLE) aliveTurtles++;
      }
    }

    const timeUp = this.matchTime >= BALANCE.MATCH_DURATION_SEC;
    const allHumansResolved = totalHumanTurtles > 0 && aliveTurtles === 0;
    const aiRemaining = Math.max(0, this.totalTurtles - this.aiDead - this.aiEscaped - totalHumanTurtles);
    const soloPred = totalHumanTurtles === 0 && this.players.size === 1 ? Array.from(this.players.values())[0] : null;
    const soloPredWon = Boolean(soloPred && soloPred.stats.aiEaten >= this.soloPredTarget);
    const soloPredDone = totalHumanTurtles === 0 && ((this.matchTime > 15 && aiRemaining === 0) || soloPredWon);

    if (timeUp || allHumansResolved || soloPredDone) {
      this._endMatch(escapedTurtles, totalHumanTurtles);
    }
  }

  _endMatch(escapedTurtles, totalHumans) {
    this.ended = true;
    this.stop();

    const quotaNeeded = Math.max(1, Math.ceil(totalHumans * BALANCE.SURVIVAL_QUOTA_RATIO));
    const soloPred = totalHumans === 0 && this.players.size === 1 ? Array.from(this.players.values())[0] : null;
    const turtlesWon =
      totalHumans > 0
        ? escapedTurtles >= quotaNeeded
        : soloPred
          ? soloPred.stats.aiEaten < this.soloPredTarget
          : this.aiEscaped > this.totalTurtles * 0.4;

    let aiEscaped = 0;
    for (let i = 0; i < this.swarm.count; i++) {
      if (!this.swarm.isHuman[i] && this.swarm.state[i] === TURTLE_STATE.ESCAPED) aiEscaped++;
    }
    this.aiEscaped = aiEscaped;

    this.onMatchEnd({
      turtlesWon,
      escapedTurtles,
      totalHumans,
      quotaNeeded,
      aiEscaped,
      aiTotal: this.totalTurtles - totalHumans,
      durationSec: Math.round(this.matchTime),
      biome: this.settings.biome,
      awards: this._computeAwards(),
    });
  }

  _computeAwards() {
    return computeAwards(this);
  }

  _broadcastState() {
    return broadcastState(this);
  }
}
