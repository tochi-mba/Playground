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
  PREDATOR_ROLES,
} from '../shared/constants.js';
import {
  createRng,
  clamp,
  generateBeachLayout,
  getBeachHeight,
  getWaveState,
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

    // Rolling slice cursor
    this.sliceCursor = 0;
    this.sliceBuf = new Float32Array(BALANCE.ROLLING_SLICE_PER_TICK * 6);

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

  _initEntities() {
    const playerList = Array.from(this.room.players.values());
    const humanTurtles = playerList.filter((p) => p.assignedRole === ROLES.TURTLE);

    // Shuffle human hatchling IDs uniformly across the entire 0..totalTurtles-1 pool (anti-ESP!)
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

    // Place human hatchlings together inside the central nest clutches so proximity chat works right away!
    const homeNest = this.layout.nests[1] || this.layout.nests[0];
    let hIdx = 0;
    for (const p of playerList) {
      const role = p.assignedRole;
      const isTurtle = role === ROLES.TURTLE;
      const actor = {
        id: p.id,
        name: p.name,
        role,
        originalRole: role,
        shellTint: p.shellTint,
        audioMode: p.audioMode || 'headphones',
        cluster: p.cluster || 'A',
        turtleId: -1,
        x: 0,
        y: 0,
        z: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        yaw: 0,
        pitch: 0,
        state: isTurtle ? TURTLE_STATE.EGG : 0,
        eggProgress: 0,
        stamina: 100,
        hydration: 100,
        diveOxygen: BALANCE.MAX_DIVE_SEC,
        grabImmunity: 0,
        selfRightProg: 0,
        facecampTimer: 0,
        campTimer: 0,
        afkTimer: 0,
        disconnected: false,
        dead: false,
        survived: false,
        isSpectating: false,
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
        // Live input snapshot
        input: {
          moveX: 0,
          moveZ: 0,
          yaw: 0,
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
        },
        // Nature documentary stats
        stats: {
          aiEaten: 0,
          humanCatches: 0,
          friendsFlipped: 0,
          noiseAlerts: 0,
          peakSnr: 0,
          closeCalls: 0,
          timeInFootprints: 0,
          survived: false,
          caughtAtSec: -1,
          lastAlertSec: -10,
        },
      };

      if (isTurtle) {
        const tid = chosenIds[hIdx++];
        actor.turtleId = tid;
        this.humanTurtleMap.set(tid, p.id);
        const angle = (hIdx / Math.max(1, humanTurtles.length)) * Math.PI * 2;
        const r = Math.min(18, 6 + hIdx * 4);
        actor.x = homeNest.x + Math.cos(angle) * r;
        actor.z = homeNest.z + Math.sin(angle) * r;
        actor.y = getBeachHeight(actor.x, actor.z, this.layout) + 0.8;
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

    // Spawn AI predators so beach stays thrilling even in Solo / 2-player lobbies!
    this._spawnAiPredators(playerList);
    this._recordHistory();
  }

  _spawnPredatorActor(actor, role) {
    actor.role = role;
    actor.diving = false;
    actor.burrowed = false;
    actor.carryingId = -1;
    actor.carryingIsHuman = false;
    actor.carryTimer = 0;
    actor.eatLockTimer = 0;
    actor.stuffedTimer = 0;
    actor.bellyPips = 0;
    if (role === ROLES.SEAGULL) {
      actor.x = -240 + this.rng() * 480;
      actor.z = -180 + this.rng() * 260;
      actor.y = 140;
      actor.yaw = 0.5;
    } else if (role === ROLES.CRAB) {
      const burrow = this.layout.burrows[Math.floor(this.rng() * this.layout.burrows.length)];
      actor.x = burrow.x;
      actor.z = burrow.z;
      actor.y = getBeachHeight(actor.x, actor.z, this.layout) + 1.8;
    } else if (role === ROLES.RACCOON) {
      actor.x = -300 + this.rng() * 600;
      actor.z = -240;
      actor.y = getBeachHeight(actor.x, actor.z, this.layout) + 4.0;
    } else if (role === ROLES.SHARK) {
      actor.x = -260 + this.rng() * 520;
      actor.z = 320;
      actor.y = -5.5;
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
          y: s.role === ROLES.SEAGULL ? 130 + this.rng() * 45 : 0,
          z: s.role === ROLES.SHARK ? 290 + this.rng() * 140 : -180 + this.rng() * 340,
          yaw: this.rng() * Math.PI * 2,
          pitch: 0,
          state: 'patrol',
          timer: 1.5 + this.rng() * 4,
          targetX: 0,
          targetZ: 0,
          diveStartX: 0,
          diveStartZ: 0,
          diveStartY: 140,
          eatLock: 0,
          orbitAngle: this.rng() * Math.PI * 2,
          orbitDir: this.rng() < 0.5 ? 1 : -1,
          homeBurrow: this.layout.burrows[idx % this.layout.burrows.length],
        };
        if (s.role === ROLES.CRAB) {
          ai.x = ai.homeBurrow.x + (this.rng() - 0.5) * 40;
          ai.z = ai.homeBurrow.z + (this.rng() - 0.5) * 40;
          ai.y = getBeachHeight(ai.x, ai.z, this.layout) + 1.8;
        } else if (s.role === ROLES.RACCOON) {
          ai.z = -240 + this.rng() * 90;
          ai.y = getBeachHeight(ai.x, ai.z, this.layout) + 4.0;
        } else if (s.role === ROLES.SHARK) {
          ai.y = -4.5;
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
    // Role-specific opening banners sent shortly after match_started renders
    setTimeout(() => {
      if (!this.running || this.ended) return;
      for (const a of this.players.values()) {
        let text = 'ACT I · THE BOIL — Break out of your egg & reach the Sargassum raft!';
        if (a.role === ROLES.SEAGULL) text = 'ACT I · THE BOIL — Circle the dunes & watch for turtles breaking rhythm!';
        else if (a.role === ROLES.CRAB) text = 'ACT I · THE BOIL — Burrow near dry trails & ambush loud hatchlings!';
        else if (a.role === ROLES.RACCOON) text = 'ACT I · THE BOIL — Flip seaweed cover & listen for panicked voices!';
        else if (a.role === ROLES.SHARK) text = 'ACT I · THE BOIL — Patrol the shorebreak for the first swimmers!';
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

  getJoinSnapshot(socketId) {
    const actor = this.players.get(socketId);
    const isPredator = actor && actor.role !== ROLES.TURTLE;
    const isTurtle = actor && actor.role === ROLES.TURTLE;

    // Initial full turtle position snapshot — NEVER exposes which IDs are human!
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
      // Keep turtles blind to enemy IDs and predators blind to human turtle IDs!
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

    if (payload.type === 'hatch_tap' && a.state === TURTLE_STATE.EGG) {
      a.eggProgress = Math.min(1, a.eggProgress + 0.22);
      a.afkTimer = 0;
      if (a.eggProgress >= 1) {
        a.state = TURTLE_STATE.CRAWL;
        if (a.turtleId >= 0) this.swarm.state[a.turtleId] = TURTLE_STATE.CRAWL;
        this.io.to(this.room.code).emit('game_event', {
          type: 'hatched',
          actorId: a.id,
          x: a.x,
          z: a.z,
        });
      }
      return;
    }

    if (payload.type === 'chirp') {
      const chirpId = clamp(Number(payload.chirpId) || 1, 1, 4);
      const loud = Boolean(payload.loud);
      // Dead / Ocean Spirit can emit subtle decoy chirps on 15s cooldown!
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

      if (a.role === ROLES.TURTLE && a.state === TURTLE_STATE.EGG) {
        // Real turtle embryos chirp inside the nest to coordinate hatching!
        a.eggProgress = Math.min(1, a.eggProgress + 0.14);
        if (a.eggProgress >= 1) {
          a.state = TURTLE_STATE.CRAWL;
          if (a.turtleId >= 0) this.swarm.state[a.turtleId] = TURTLE_STATE.CRAWL;
        }
      }

      const radius = loud ? BALANCE.VOICE_SHOUT_RADIUS : BALANCE.VOICE_WHISPER_RADIUS;
      this.noiseRipples.push({ x: a.x, z: a.z, radius, life: 1.4, loud, kind: 'chirp' });
      this.io.to(this.room.code).emit('game_event', {
        type: 'chirp',
        actorId: a.id,
        chirpId,
        loud,
        x: a.x,
        y: a.y,
        z: a.z,
        radius,
      });
      if (loud) {
        this._checkWakeSeaLion(a.x, a.z, 260);
        if (this.matchTime - a.stats.lastAlertSec > 3) {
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

  reportVoiceActivity(socketId, { level, snrDb, flatlineSec }) {
    const a = this.players.get(socketId);
    if (!a || !this.settings.voiceDetection) return;
    a.voiceLevel = level;
    a.voiceSnr = snrDb;
    if (snrDb > a.stats.peakSnr) a.stats.peakSnr = Math.round(snrDb);

    // Real-world egg chirping boosts hatch sync!
    if (a.role === ROLES.TURTLE && a.state === TURTLE_STATE.EGG && snrDb >= 10) {
      a.eggProgress = Math.min(1, a.eggProgress + 0.04);
      if (a.eggProgress >= 1) {
        a.state = TURTLE_STATE.CRAWL;
        if (a.turtleId >= 0) this.swarm.state[a.turtleId] = TURTLE_STATE.CRAWL;
      }
    }

    // Flatline / hardware-mute cheese detection -> gentle nervous chirp!
    if (a.role === ROLES.TURTLE && !a.dead && !a.survived && flatlineSec > 18) {
      this.noiseRipples.push({ x: a.x, z: a.z, radius: 220, life: 1.2, loud: false, kind: 'nervous' });
    }

    // Surf acoustic white-noise masking near shoreline!
    const surfMask = a.z > 130 ? 0.52 : 1.0;
    if (snrDb >= 18 && !a.dead && !a.survived && this.matchTime - a.stats.lastAlertSec > 2.0) {
      const radius = (snrDb >= 28 ? BALANCE.VOICE_SHOUT_RADIUS : BALANCE.VOICE_TALK_RADIUS) * surfMask;
      this.noiseRipples.push({ x: a.x, z: a.z, radius, life: 1.5, loud: snrDb >= 28, kind: 'voice' });
      a.stats.noiseAlerts++;
      a.stats.lastAlertSec = this.matchTime;
      this._checkWakeSeaLion(a.x, a.z, radius * 0.8);
      if (a.role === ROLES.TURTLE && snrDb >= 30) {
        // Panic spike grants a tiny adrenaline burst at risk of alerting every predator!
        a.stamina = Math.min(100, a.stamina + 18);
      }
      this.io.to(this.room.code).emit('game_event', {
        type: 'noise_ripple',
        x: a.x,
        z: a.z,
        radius,
        loud: snrDb >= 28,
        // Never leak exact turtle identity!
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
      // Scaring overhead gulls!
      for (const ai of this.aiPredators) {
        if (ai.role === ROLES.SEAGULL && Math.hypot(ai.x - this.seaLion.x, ai.z - this.seaLion.z) < 280) {
          ai.state = 'retreat';
          ai.timer = 4.0;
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
      // Flip nearby upside-down friend (silent 0.8s heroic boop-flip!)
      for (const other of this.players.values()) {
        if (other.id === a.id || other.role !== ROLES.TURTLE || other.dead) continue;
        if (other.state === TURTLE_STATE.FLIPPED && Math.hypot(other.x - a.x, other.z - a.z) < 28) {
          other.state = TURTLE_STATE.CRAWL;
          other.selfRightProg = 0;
          other.grabImmunity = 1.2;
          a.stats.friendsFlipped++;
          if (other.turtleId >= 0) this.swarm.state[other.turtleId] = TURTLE_STATE.CRAWL;
          this.io.to(this.room.code).emit('game_event', {
            type: 'friend_flipped',
            byId: a.id,
            targetId: other.id,
            x: other.x,
            z: other.z,
          });
          return;
        }
      }
      return;
    }

    if (a.role === ROLES.RACCOON) {
      // Flush nearby seaweed cover or toggle beachfront lantern!
      for (const sw of this.layout.seaweeds) {
        if (sw.scatteredTimer <= 0 && Math.hypot(sw.x - a.x, sw.z - a.z) < sw.radius + 26) {
          sw.scatteredTimer = 18;
          this.swarm.applyScatterImpulse(sw.x, sw.z, 70, 44);
          this.io.to(this.room.code).emit('game_event', {
            type: 'seaweed_flushed',
            id: sw.id,
            x: sw.x,
            z: sw.z,
          });
          return;
        }
      }
      for (const L of this.layout.lanterns) {
        if (Math.hypot(L.x - a.x, L.z - a.z) < 42) {
          L.active = !L.active;
          this.io.to(this.room.code).emit('game_event', {
            type: 'lantern_toggle',
            id: L.id,
            active: L.active,
            x: L.x,
            z: L.z,
          });
          return;
        }
      }
    }
  }

  _handlePredatorAbility(a) {
    if (a.abilityCooldown > 0 || a.stuffedTimer > 0) return;

    if (a.role === ROLES.SEAGULL) {
      // Gull Screech scatters AI turtles to expose real humans!
      a.abilityCooldown = 10.0;
      this.swarm.applyScatterImpulse(a.x, a.z, 190, 58);
      this.io.to(this.room.code).emit('game_event', {
        type: 'gull_screech',
        actorId: a.id,
        x: a.x,
        y: a.y,
        z: a.z,
      });
    } else if (a.role === ROLES.CRAB) {
      // Toggle Sand Burrow ambush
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
      // Keen Ears / Electro-Sense ping highlighting nearby moving/noisy turtles
      a.abilityCooldown = 8.0;
      const pings = [];
      for (const other of this.players.values()) {
        if (other.role !== ROLES.TURTLE || other.dead || other.survived) continue;
        const d = Math.hypot(other.x - a.x, other.z - a.z);
        if (d < 340 && (other.state === TURTLE_STATE.SPRINT || other.state === TURTLE_STATE.SWIM || other.voiceSnr > 12)) {
          pings.push({ x: other.x, z: other.z, strength: 1 });
        }
      }
      // Mix in a couple AI decoys so sense gives suspicion, never certainty!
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
   * Lag-compensated swept-capsule hit detection + Belly Satiation anti-spam lockout!
   */
  _handlePredatorGrabAttempt(a, payload = {}) {
    if (this.matchTime < BALANCE.PREDATOR_ENTRY_DELAY_SEC && this.players.size > 1) return;
    if (a.carryingId >= 0 || a.eatLockTimer > 0 || a.stuffedTimer > 0 || a.grabCooldown > 0) return;

    a.grabCooldown = a.role === ROLES.CRAB ? 1.4 : a.role === ROLES.SHARK ? 1.6 : 1.1;
    a.burrowed = false;

    // Clamped rewind lookup (MAX_REWIND_MS = 150 ms)
    const reqMs = clamp(Number(payload.rewindMs) || 0, 0, MAX_REWIND_MS);
    const ticksBack = Math.min(HISTORY_TICKS - 1, Math.round((reqMs / 1000) * TICK_RATE));
    const slot = (this.historyHead - ticksBack + HISTORY_TICKS) % HISTORY_TICKS;
    const hX = this.histX[slot];
    const hZ = this.histZ[slot];

    const sx = Number.isFinite(payload.startX) ? payload.startX : a.x;
    const sz = Number.isFinite(payload.startZ) ? payload.startZ : a.z;
    const ex = Number.isFinite(payload.endX) ? payload.endX : a.x + Math.sin(a.yaw) * 28;
    const ez = Number.isFinite(payload.endZ) ? payload.endZ : a.z + Math.cos(a.yaw) * 28;

    const grabRadius =
      a.role === ROLES.SEAGULL ? 24 : a.role === ROLES.SHARK ? 26 : a.role === ROLES.CRAB ? 20 : 22;

    // Find closest alive turtle inside swept capsule (prefer exact nearest — never auto-aim humans!)
    let bestId = -1;
    let bestDist = grabRadius;
    for (let i = 0; i < this.swarm.count; i++) {
      if (!this.swarm.isAlive(i)) continue;
      const st = this.swarm.state[i];
      if (st === TURTLE_STATE.EGG || st === TURTLE_STATE.CARRIED || st === TURTLE_STATE.DIVE) continue;

      const tx = hX[i];
      const tz = hZ[i];
      // Seagulls cannot grab turtles safely tucked under intact seaweed or dune sea oats!
      if (a.role === ROLES.SEAGULL && (isInsideSeaweed(tx, tz, this.layout) || isInsideSeaOats(tx, tz, this.layout))) {
        continue;
      }

      const d = distPointToSegment2D(tx, tz, sx, sz, ex, ez);
      if (d < bestDist) {
        bestDist = d;
        bestId = i;
      }
    }

    if (bestId === -1) {
      // Missed grab — still commit brief recovery so spamming misses hurts!
      a.eatLockTimer = 0.7;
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
        // Trigger Live Carry (3.5 s struggle window — screaming Doppler fades into sky!)
        victim.state = TURTLE_STATE.CARRIED;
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
        // Turncoat Party Mode: caught turtle respawns as a Ghost Crab after 4s!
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
      // Possess a rear living AI turtle seamlessly!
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
        this.players.set(socketId, {
          id: socketId,
          name: player.name,
          role: ROLES.TURTLE,
          originalRole: ROLES.TURTLE,
          shellTint: player.shellTint,
          turtleId: pickedId,
          x: this.swarm.x[pickedId],
          y: this.swarm.y[pickedId],
          z: this.swarm.z[pickedId],
          vx: 0,
          vy: 0,
          vz: 0,
          yaw: 0,
          pitch: 0,
          state: TURTLE_STATE.CRAWL,
          eggProgress: 1,
          stamina: 100,
          hydration: 100,
          diveOxygen: BALANCE.MAX_DIVE_SEC,
          grabImmunity: 2,
          selfRightProg: 0,
          facecampTimer: 0,
          campTimer: 0,
          afkTimer: 0,
          disconnected: false,
          dead: false,
          survived: false,
          isSpectating: false,
          spiritCooldown: 0,
          voiceLevel: 0,
          voiceSnr: 0,
          bellyPips: 0,
          input: {},
          stats: { aiEaten: 0, humanCatches: 0, friendsFlipped: 0, noiseAlerts: 0, peakSnr: 0, closeCalls: 0, timeInFootprints: 0, survived: false, caughtAtSec: -1, lastAlertSec: -10 },
        });
        return;
      }
    }
    // Late join >30s -> Ocean Spirit spectator until next beach
    this.players.set(socketId, {
      id: socketId,
      name: player.name,
      role: ROLES.TURTLE,
      dead: true,
      isSpectating: true,
      turtleId: -1,
      spiritCooldown: 0,
      x: 0,
      y: 80,
      z: 0,
      input: {},
      stats: { aiEaten: 0, humanCatches: 0, friendsFlipped: 0, noiseAlerts: 0, peakSnr: 0, closeCalls: 0, timeInFootprints: 0, survived: false, caughtAtSec: -1, lastAlertSec: -10 },
    });
  }

  handlePlayerLeave(socketId) {
    const a = this.players.get(socketId);
    if (!a) return;

    // Mid-carry disconnect safety:
    // 1. If a turtle leaves while carried -> convert cleanly to AI ragdoll kill
    if (a.state === TURTLE_STATE.CARRIED) {
      for (const pred of this.players.values()) {
        if (pred.carryingId === a.turtleId) {
          pred.carryingIsHuman = false;
        }
      }
      this.humanTurtleMap.delete(a.turtleId);
      if (a.turtleId >= 0) this.swarm.isHuman[a.turtleId] = 0;
    }

    // 2. If a predator leaves while carrying a human -> safe drop + 2s grab immunity!
    if (a.carryingId >= 0 && a.carryingIsHuman) {
      const victimId = this.humanTurtleMap.get(a.carryingId);
      const victim = victimId ? this.players.get(victimId) : null;
      if (victim) {
        victim.state = TURTLE_STATE.CRAWL;
        victim.grabImmunity = 2.0;
        victim.y = getBeachHeight(victim.x, victim.z, this.layout) + 0.8;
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
    this.tick++;
    this.matchTime += dt;

    // Decay seaweed scatter timers & noise ripples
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

    // Update 4-Act AI Director
    this._stepDirector(dt);

    // Update human players
    for (const a of this.players.values()) {
      this._stepPlayer(a, dt);
    }

    // Update AI swarm (1,500 typed-array turtles!)
    this.swarm.step(dt, this.matchTime, this.layout);

    // Update AI predators & neutral Sea Lion
    this._stepAiPredators(dt);
    this._stepSeaLion(dt);

    // Record lag-comp ring buffer
    this._recordHistory();

    // Check match end conditions
    this._checkMatchEnd();

    // Broadcast compact tick state to room
    this._broadcastState();
  }

  _stepDirector(dt) {
    // Act progression
    let nextAct = 1;
    for (const act of ACTS) {
      if (this.matchTime >= act.startSec) nextAct = act.id;
    }
    if (nextAct !== this.actId) {
      this.actId = nextAct;
      const act = ACTS.find((x) => x.id === nextAct);
      if (act) this._setBanner(`ACT ${act.id} · ${act.name} — ${act.hint}`, 4.5);
    }

    // Advancing Dawn Scorch Sunline creeps seaward from dunes starting Act II
    if (this.matchTime > 40) {
      this.sunlineZ = Math.min(80, WORLD.MIN_Z + (this.matchTime - 40) * 3.8);
    }

    // Unlock Surf-Swap-to-Reef-Shark once vanguard hits wet sand!
    if (!this.surfSwapUnlocked) {
      let vanguard = -400;
      for (let i = 0; i < this.swarm.count; i += 8) {
        if (this.swarm.isAlive(i) && this.swarm.z[i] > vanguard) vanguard = this.swarm.z[i];
      }
      if (vanguard >= BALANCE.SURF_SWAP_Z || this.matchTime > 65) {
        this.surfSwapUnlocked = true;
        this.io.to(this.room.code).emit('surf_swap_unlocked');
        if (this.players.size > 1) {
          this._setBanner('The swarm hits the surf — Crabs & Raccoons can press [E] to swap into Reef Shark!', 5.0);
        } else {
          for (const a of this.players.values()) {
            const msg = a.role === ROLES.CRAB || a.role === ROLES.RACCOON
              ? 'The swarm hits the surf — press [E] to become a Blacktip Reef Shark!'
              : 'The swarm hits the breaking surf — reef sharks prowl the shallows!';
            this.io.to(a.id).emit('director_banner', { text: msg, duration: 4.5 });
          }
        }
      }
    }

    // Rubber-banding #1: Beach Lantern Phototaxis Trap if predators have 0 catches by 80s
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

    if (!this.lanternRubberBandDone && this.matchTime > 72 && totalCatches === 0) {
      this.lanternRubberBandDone = true;
      this.lanternEventTimer = 26;
      for (const L of this.layout.lanterns) L.active = true;
      this._setBanner('Beach Lanterns flickered on! AI turtles are veering inland toward the glow.', 5.0);
      this.io.to(this.room.code).emit('game_event', { type: 'lantern_trap', active: true });
    }
    if (this.lanternEventTimer > 0) {
      this.lanternEventTimer -= dt;
      if (this.lanternEventTimer <= 0) {
        for (const L of this.layout.lanterns) L.active = false;
        this.io.to(this.room.code).emit('game_event', { type: 'lantern_trap', active: false });
      }
    }

    // Rubber-banding #2: Sea-Fog + Late Boil Surge if predators eliminate >50% early
    if (!this.lateBoilTriggered && totalHumanTurtles >= 2 && this.matchTime < 120 && aliveHumans <= totalHumanTurtles * 0.5) {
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
    if (a.bellyDecayTimer > 0) {
      a.bellyDecayTimer -= dt;
      if (a.bellyDecayTimer <= 0) a.bellyPips = Math.max(0, a.bellyPips - 1);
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
    if (a.state === TURTLE_STATE.CARRIED) return;

    // Nest Collapse / AFK auto-hatch so nobody stalls in the egg forever
    if (a.state === TURTLE_STATE.EGG) {
      if (this.matchTime >= BALANCE.NEST_COLLAPSE_SEC || a.afkTimer >= BALANCE.AFK_AUTOPILOT_SEC) {
        a.state = TURTLE_STATE.CRAWL;
        a.eggProgress = 1;
        if (a.turtleId >= 0) this.swarm.state[a.turtleId] = TURTLE_STATE.CRAWL;
      } else {
        a.eggProgress = Math.min(1, a.eggProgress + dt * 0.045);
        return;
      }
    }

    // Track close calls near predators for "Oscar-Winning NPC" award!
    for (const p of this.players.values()) {
      if (p.role === ROLES.TURTLE || p.dead) continue;
      if (Math.hypot(p.x - a.x, p.z - a.z) < 75) {
        a.stats.closeCalls += dt;
      }
    }
    for (const ai of this.aiPredators) {
      if (Math.hypot(ai.x - a.x, ai.z - a.z) < 68) a.stats.closeCalls += dt;
    }

    // Footprint time tracking
    if (isInsideFootprint(a.x, a.z, this.layout)) {
      a.stats.timeInFootprints += dt;
    }

    // Handle upside-down flipped recovery (with anti-facecamp speedup!)
    if (a.state === TURTLE_STATE.FLIPPED) {
      let predatorNear = false;
      for (const p of this.players.values()) {
        if (p.role !== ROLES.TURTLE && !p.dead && Math.hypot(p.x - a.x, p.z - a.z) < BALANCE.FACECAMP_RANGE) {
          predatorNear = true;
        }
      }
      a.facecampTimer = predatorNear ? a.facecampTimer + dt : 0;
      const rate = (Math.abs(a.input.rockSide) > 0.2 || Math.abs(a.input.moveX) > 0.2 ? 1.35 : 0.75) *
        (a.facecampTimer > BALANCE.FACECAMP_TIME_SEC ? 2.0 : 1.0);
      a.selfRightProg += dt * rate;
      if (a.selfRightProg >= BALANCE.SELF_RIGHT_SOLO_SEC) {
        a.state = TURTLE_STATE.CRAWL;
        a.selfRightProg = 0;
        a.facecampTimer = 0;
        a.grabImmunity = 1.5;
      }
      if (a.turtleId >= 0) this.swarm.state[a.turtleId] = a.state;
      return;
    }

    const wave = getWaveState(this.matchTime, a.x);
    const inSwash = a.z >= wave.swashZ - 8;
    const inSurf = a.z >= wave.swashZ + 32;

    // Dumb AFK / Disconnect autopilot (crawls forward slowly, STOPS at surf line so cannot AFK-win!)
    let mx = a.input.moveX;
    let mz = a.input.moveZ;
    const isAutopilot = a.disconnected || a.afkTimer >= BALANCE.AFK_AUTOPILOT_SEC;
    if (isAutopilot) {
      if (a.z < 115) {
        mx = 0;
        mz = 0.75;
      } else {
        mx = 0;
        mz = 0;
      }
    }

    // Scorch Sunline dehydration behind dunes
    if (a.z < this.sunlineZ && !inSwash && !isInsideSeaweed(a.x, a.z, this.layout)) {
      a.hydration = Math.max(0, a.hydration - dt * 5.2);
    } else if (inSwash) {
      a.hydration = Math.min(100, a.hydration + dt * 28);
    }

    // Kelp Mites / Sneeze flush for camping motionless >14s
    const speedMag = Math.hypot(mx, mz);
    if (speedMag < 0.08 && !isAutopilot) {
      a.campTimer += dt;
      if (a.campTimer > BALANCE.KELP_CAMP_FLUSH_SEC) {
        a.campTimer = 6;
        this.noiseRipples.push({ x: a.x, z: a.z, radius: 180, life: 1.2, loud: false, kind: 'sneeze' });
        this.io.to(this.room.code).emit('game_event', { type: 'kelp_sneeze', actorId: a.id, x: a.x, z: a.z });
      }
    } else {
      a.campTimer = 0;
    }

    // Movement speed computation
    let speed = BALANCE.TURTLE_CRAWL_SPEED;
    const canSprint = a.input.sprint && a.stamina > 4 && !a.input.tuck && !a.input.blend;
    if (a.input.tuck) {
      speed = 0;
      a.state = TURTLE_STATE.TUCK;
      a.stamina = Math.min(100, a.stamina + dt * 16);
    } else if (inSurf && a.input.dive && a.diveOxygen > 0.1) {
      a.diveOxygen = Math.max(0, a.diveOxygen - dt);
      speed *= BALANCE.TURTLE_SURF_MULT * 1.1;
      a.state = TURTLE_STATE.DIVE;
    } else if (canSprint && speedMag > 0.05) {
      speed *= BALANCE.TURTLE_SPRINT_MULT;
      a.stamina = Math.max(0, a.stamina - dt * 24);
      a.state = TURTLE_STATE.SPRINT;
    } else {
      a.stamina = Math.min(100, a.stamina + dt * 14);
      a.diveOxygen = Math.min(BALANCE.MAX_DIVE_SEC, a.diveOxygen + dt * 1.1);
      if (inSurf) a.state = TURTLE_STATE.SWIM;
      else if (speedMag > 0.05) a.state = TURTLE_STATE.CRAWL;
      else a.state = TURTLE_STATE.PAUSE;
    }

    // AI Camo ("Blend Walk"): forces exact steady AI speed!
    if (a.input.blend) {
      speed = Math.min(speed, BALANCE.TURTLE_CRAWL_SPEED * 0.96);
    }
    if (inSwash && !inSurf) speed *= BALANCE.TURTLE_WET_MULT;
    if (inSurf) speed *= BALANCE.TURTLE_SURF_MULT;
    if (a.hydration < 25) speed *= 0.72;

    // Input direction relative to camera yaw
    const camYaw = a.input.yaw || 0;
    const fx = Math.sin(camYaw);
    const fz = Math.cos(camYaw);
    const rx = Math.cos(camYaw);
    const rz = -Math.sin(camYaw);
    const wx = isAutopilot ? 0 : fx * mz + rx * mx;
    const wz = isAutopilot ? 1 : fz * mz + rz * mx;
    const wLen = Math.hypot(wx, wz);

    if (wLen > 0.02 && speed > 0) {
      const targetYaw = Math.atan2(wx, wz);
      let dy = targetYaw - a.yaw;
      while (dy > Math.PI) dy -= Math.PI * 2;
      while (dy < -Math.PI) dy += Math.PI * 2;
      a.yaw += clamp(dy, -BALANCE.TURTLE_TURN_RATE * 1.6 * dt, BALANCE.TURTLE_TURN_RATE * 1.6 * dt);
      a.x += (wx / wLen) * speed * Math.min(1, wLen) * dt;
      a.z += (wz / wLen) * speed * Math.min(1, wLen) * dt;
    }

    // Ocean wave surge/backwash physics
    if (inSwash) {
      const pull = a.state === TURTLE_STATE.DIVE ? 0.12 : inSurf ? 0.36 : 0.56;
      a.z += wave.flowVelZ * pull * dt;
    }

    resolveObstacleCollision(a, 1.8, this.layout);
    a.x = clamp(a.x, WORLD.MIN_X + 20, WORLD.MAX_X - 20);
    a.z = clamp(a.z, WORLD.MIN_Z + 18, WORLD.MAX_Z);

    // Post-physics floor clamp — zero tunneling!
    const groundY = getBeachHeight(a.x, a.z, this.layout);
    a.y = a.state === TURTLE_STATE.DIVE ? Math.max(groundY + 0.6, -9.0) : groundY + 0.8;

    // Mirror human turtle position into the unified swarm pool (shuffled anti-ESP ID!)
    if (a.turtleId >= 0) {
      this.swarm.x[a.turtleId] = a.x;
      this.swarm.y[a.turtleId] = a.y;
      this.swarm.z[a.turtleId] = a.z;
      this.swarm.yaw[a.turtleId] = a.yaw;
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
    // Freeze speed during AI chew/stuffed lockout penalty!
    const stallMult = a.stuffedTimer > 0 ? 0.42 : a.eatLockTimer > 0 ? 0.55 : 1.0;
    const camYaw = a.input.yaw || a.yaw;
    a.yaw = camYaw;
    a.pitch = a.input.pitch || 0;

    const fx = Math.sin(camYaw);
    const fz = Math.cos(camYaw);
    const rx = Math.cos(camYaw);
    const rz = -Math.sin(camYaw);
    const wx = fx * a.input.moveZ + rx * a.input.moveX;
    const wz = fz * a.input.moveZ + rz * a.input.moveX;
    const wLen = Math.hypot(wx, wz);

    if (a.role === ROLES.SEAGULL) {
      const baseSpeed = (a.input.sprint ? 128 : 94) * stallMult * (a.wetFeathersTimer > 0 ? 0.68 : 1);
      // Seagulls auto-glide forward gently; climb with Space, dive with LMB/Ctrl
      const glideX = wLen > 0.05 ? wx / wLen : fx * 0.65;
      const glideZ = wLen > 0.05 ? wz / wLen : fz * 0.65;
      a.x += glideX * baseSpeed * dt;
      a.z += glideZ * baseSpeed * dt;
      const targetAlt = a.input.attack ? 18 : a.input.dive ? 175 : a.stuffedTimer > 0 ? 38 : 115;
      a.y += (targetAlt - a.y) * Math.min(1, dt * 3.2);
      const floor = getBeachHeight(a.x, a.z, this.layout) + 6;
      if (a.y < floor) a.y = floor;
    } else if (a.role === ROLES.CRAB) {
      const speed = (a.burrowed ? 18 : a.input.sprint ? 96 : 68) * stallMult;
      if (wLen > 0.02) {
        a.x += (wx / wLen) * speed * dt;
        a.z += (wz / wLen) * speed * dt;
      }
      const wave = getWaveState(this.matchTime, a.x);
      if (a.z > wave.swashZ + 55) a.z = wave.swashZ + 55;
      a.y = getBeachHeight(a.x, a.z, this.layout) + (a.burrowed ? -2.0 : 1.8);
    } else if (a.role === ROLES.RACCOON) {
      const speed = (a.input.sprint ? 82 : 56) * stallMult;
      if (wLen > 0.02) {
        a.x += (wx / wLen) * speed * dt;
        a.z += (wz / wLen) * speed * dt;
      }
      const wave = getWaveState(this.matchTime, a.x);
      if (wave.isSurging && a.z > wave.swashZ + 20) a.z -= 28 * dt;
      a.y = getBeachHeight(a.x, a.z, this.layout) + 4.0;
    } else if (a.role === ROLES.SHARK) {
      const speed = (a.input.sprint ? 115 : 80) * stallMult;
      if (wLen > 0.02) {
        a.x += (wx / wLen) * speed * dt;
        a.z += (wz / wLen) * speed * dt;
      }
      const wave = getWaveState(this.matchTime, a.x);
      const minZ = Math.max(150, wave.swashZ + 12);
      if (a.z < minZ) a.z = minZ;
      a.y = -4.2;
    }

    a.x = clamp(a.x, WORLD.MIN_X + 25, WORLD.MAX_X - 25);
    a.z = clamp(a.z, WORLD.MIN_Z + 20, WORLD.MAX_Z - 15);
  }

  _stepAiPredators(dt) {
    if (this.matchTime < BALANCE.PREDATOR_ENTRY_DELAY_SEC * 0.65) return;

    for (const ai of this.aiPredators) {
      if (ai.eatLock > 0) {
        ai.eatLock -= dt;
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
          ai.x += Math.cos(ai.orbitAngle) * 78 * dt;
          ai.z += Math.sin(ai.orbitAngle) * 62 * dt;
          ai.x = clamp(ai.x, -560, 560);
          ai.z = clamp(ai.z, -350, 260);
          ai.y += (120 - ai.y) * Math.min(1, dt * 2.5);
          ai.yaw = Math.atan2(Math.cos(ai.orbitAngle), Math.sin(ai.orbitAngle));
          if (ai.timer <= 0) {
            const target = this._pickAiTarget(ai.x, ai.z, 260, false);
            if (target) {
              ai.state = 'dive';
              ai.targetX = target.x;
              ai.targetZ = target.z;
              ai.timer = 1.6;
            } else {
              ai.timer = 3.0;
            }
          }
        } else if (ai.state === 'dive') {
          const dx = ai.targetX - ai.x;
          const dz = ai.targetZ - ai.z;
          const d = Math.hypot(dx, dz) || 1;
          ai.x += (dx / d) * Math.min(d, 130 * dt);
          ai.z += (dz / d) * Math.min(d, 130 * dt);
          const groundY = getBeachHeight(ai.x, ai.z, this.layout) + 4;
          ai.y += (groundY - ai.y) * Math.min(1, dt * 4.2);
          ai.yaw = Math.atan2(dx, dz);
          if (d < 16 || ai.timer <= 0) {
            this._aiPredatorBite(ai, 20);
            ai.state = 'patrol';
            ai.timer = 4.2 + this.rng() * 4.5;
            ai.eatLock = 1.5;
          }
        }
      } else if (ai.role === ROLES.CRAB) {
        const target = this._pickAiTarget(ai.x, ai.z, 150, false);
        if (target && ai.timer <= 0) {
          const dx = target.x - ai.x;
          const dz = target.z - ai.z;
          const d = Math.hypot(dx, dz) || 1;
          ai.x += (dx / d) * Math.min(d, 58 * dt);
          ai.z += (dz / d) * Math.min(d, 58 * dt);
          ai.yaw = Math.atan2(dx, dz) + Math.PI / 2; // sideways scuttle!
          if (d < 14) {
            this._aiPredatorBite(ai, 14);
            ai.eatLock = 3.2;
            ai.timer = 2.0;
          }
        } else {
          // Patrol near burrow
          const bx = ai.homeBurrow.x + Math.sin(this.matchTime * 0.7 + ai.orbitAngle) * 55;
          const bz = ai.homeBurrow.z + Math.cos(this.matchTime * 0.5 + ai.orbitAngle) * 35;
          const dx = bx - ai.x;
          const dz = bz - ai.z;
          const d = Math.hypot(dx, dz) || 1;
          ai.x += (dx / d) * 32 * dt;
          ai.z += (dz / d) * 32 * dt;
          ai.yaw = Math.atan2(dx, dz) + Math.PI / 2;
        }
        ai.y = getBeachHeight(ai.x, ai.z, this.layout) + 1.8;
      } else if (ai.role === ROLES.RACCOON) {
        const target = this._pickAiTarget(ai.x, ai.z, 180, false);
        if (target) {
          const dx = target.x - ai.x;
          const dz = target.z - ai.z;
          const d = Math.hypot(dx, dz) || 1;
          ai.x += (dx / d) * Math.min(d, 40 * dt);
          ai.z += (dz / d) * Math.min(d, 40 * dt);
          ai.yaw = Math.atan2(dx, dz);
          if (d < 15) {
            this._aiPredatorBite(ai, 15);
            ai.eatLock = 3.5;
          }
        }
        ai.z = clamp(ai.z, -350, 90);
        ai.y = getBeachHeight(ai.x, ai.z, this.layout) + 4.0;
      } else if (ai.role === ROLES.SHARK) {
        const wave = getWaveState(this.matchTime, ai.x);
        const target = this._pickAiTarget(ai.x, ai.z, 190, true);
        if (target) {
          const dx = target.x - ai.x;
          const dz = target.z - ai.z;
          const d = Math.hypot(dx, dz) || 1;
          ai.x += (dx / d) * Math.min(d, 72 * dt);
          ai.z += (dz / d) * Math.min(d, 72 * dt);
          ai.yaw = Math.atan2(dx, dz);
          if (d < 18) {
            this._aiPredatorBite(ai, 18);
            ai.eatLock = 2.8;
          }
        } else {
          ai.x += Math.sin(this.matchTime * 0.4 + ai.orbitAngle) * 65 * dt;
          ai.yaw = Math.cos(this.matchTime * 0.4 + ai.orbitAngle) > 0 ? Math.PI / 2 : -Math.PI / 2;
        }
        ai.z = clamp(ai.z, Math.max(195, wave.swashZ + 30), 470);
        ai.y = -4.2;
      }
    }
  }

  _pickAiTarget(x, z, maxDist, waterOnly) {
    // Prioritize loud noise ripples first!
    for (const nr of this.noiseRipples) {
      if (Math.hypot(nr.x - x, nr.z - z) < nr.radius * 0.8 + maxDist * 0.3) {
        if (!waterOnly || nr.z > 180) return { x: nr.x, z: nr.z };
      }
    }
    let best = null;
    let bestD = maxDist;
    for (let i = 0; i < this.swarm.count; i += 6) {
      if (!this.swarm.isAlive(i)) continue;
      const tz = this.swarm.z[i];
      if (waterOnly && tz < 190) continue;
      if (this.swarm.state[i] === TURTLE_STATE.EGG || this.swarm.state[i] === TURTLE_STATE.DIVE) continue;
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
          // Flip or gentle knock with warning for solo fairness, lethal on second un-dodged hit
          if (v.state !== TURTLE_STATE.FLIPPED) {
            v.state = TURTLE_STATE.FLIPPED;
            v.selfRightProg = 0;
            v.grabImmunity = 2.6;
            this.swarm.state[i] = TURTLE_STATE.FLIPPED;
            this.io.to(this.room.code).emit('game_event', {
              type: 'ai_knocked_flip',
              victimId: v.id,
              role: ai.role,
              x: v.x,
              z: v.z,
            });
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
    let totalHumans = 0;
    let aliveTurtles = 0;
    let escapedTurtles = 0;
    for (const a of this.players.values()) {
      if (a.originalRole === ROLES.TURTLE || a.role === ROLES.TURTLE) {
        totalHumans++;
        if (a.survived) escapedTurtles++;
        else if (!a.dead) aliveTurtles++;
      }
    }

    const timeUp = this.matchTime >= BALANCE.MATCH_DURATION_SEC;
    const allResolved = totalHumans > 0 && aliveTurtles === 0;
    if (timeUp || allResolved) {
      this._endMatch(escapedTurtles, totalHumans);
    }
  }

  _endMatch(escapedTurtles, totalHumans) {
    this.ended = true;
    this.stop();

    const quotaNeeded = Math.max(1, Math.ceil(totalHumans * BALANCE.SURVIVAL_QUOTA_RATIO));
    const turtlesWon = escapedTurtles >= quotaNeeded;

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
    const hero = list.sort((a, b) => b.stats.friendsFlipped - a.stats.friendsFlipped)[0];
    if (hero && hero.stats.friendsFlipped > 0) {
      awards.push({ title: 'Hero Flipper', winner: hero.name, stat: `${hero.stats.friendsFlipped} stranded friends rescued` });
    }
    const sniper = list.sort((a, b) => b.stats.humanCatches - a.stats.humanCatches)[0];
    if (sniper && sniper.stats.humanCatches > 0) {
      awards.push({ title: 'Apex Sniper', winner: sniper.name, stat: `${sniper.stats.humanCatches} hatchlings snatched` });
    }
    const buffet = list.sort((a, b) => b.stats.aiEaten - a.stats.aiEaten)[0];
    if (buffet && buffet.stats.aiEaten >= 2) {
      awards.push({ title: 'AI Buffet Champion', winner: buffet.name, stat: `${buffet.stats.aiEaten} innocent bots swallowed` });
    }
    const crater = list.sort((a, b) => b.stats.timeInFootprints - a.stats.timeInFootprints)[0];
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
    // Rolling-slice quantized swarm update (90 turtles/tick, uniform anti-ESP!)
    const sliceLen = Math.min(BALANCE.ROLLING_SLICE_PER_TICK, this.swarm.count);
    const slice = [];
    for (let k = 0; k < sliceLen; k++) {
      const id = (this.sliceCursor + k) % this.swarm.count;
      slice.push(
        id,
        Math.round(this.swarm.x[id] * 10),
        Math.round(this.swarm.z[id] * 10),
        Math.round((((this.swarm.yaw[id] % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2)) * 10),
        this.swarm.state[id],
        Math.round(this.swarm.wetness[id] * 100)
      );
    }
    this.sliceCursor = (this.sliceCursor + sliceLen) % this.swarm.count;

    // Public Predator positions (visible to all)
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
          yaw: Math.round(p.yaw * 100) / 100,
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
        else if (!a.dead) humansAlive++;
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
      slice,
      aliveMask,
      humansEscaped,
      humansAlive,
      humansTotal,
      aiAlive: Math.max(0, this.totalTurtles - this.aiDead - this.aiEscaped - humansTotal),
    };

    // Personalized private state per socket (so predators NEVER receive human turtle identity list!)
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
              flipped: other.state === TURTLE_STATE.FLIPPED,
            });
          }
        }
      }

      this.io.to(a.id).emit('tick_state', {
        ...common,
        me: {
          role: a.role,
          x: Math.round(a.x * 10) / 10,
          y: Math.round(a.y * 10) / 10,
          z: Math.round(a.z * 10) / 10,
          yaw: Math.round(a.yaw * 100) / 100,
          state: a.state,
          eggProgress: Math.round(a.eggProgress * 100) / 100,
          stamina: Math.round(a.stamina),
          hydration: Math.round(a.hydration),
          diveOxygen: Math.round(a.diveOxygen * 10) / 10,
          selfRightProg: Math.round((a.selfRightProg / BALANCE.SELF_RIGHT_SOLO_SEC) * 100) / 100,
          dead: a.dead,
          survived: a.survived,
          isSpectating: a.isSpectating,
          bellyPips: a.bellyPips,
          eatLock: Math.round(a.eatLockTimer * 10) / 10,
          stuffed: Math.round(a.stuffedTimer * 10) / 10,
          abilityCd: Math.round(a.abilityCooldown * 10) / 10,
          carrying: a.carryingId >= 0,
          burrowed: a.burrowed,
          surfSwapReady: this.surfSwapUnlocked && (a.role === ROLES.CRAB || a.role === ROLES.RACCOON),
        },
        friends: friendPositions,
      });
    }
  }
}
