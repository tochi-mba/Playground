import { io } from 'socket.io-client';
import { BALANCE, ROLES, TURTLE_STATE } from '@shared/constants.js';
import {
  generateBeachLayout,
  getBeachHeight,
  getSurfaceType,
  getWaterHeight,
  getWaveState,
} from '@shared/terrain.js';
import { SwarmEngine } from '@shared/swarmMath.js';
import { loadGameAssets } from './render/AssetLoader.js';
import { SceneManager } from './render/SceneManager.js';
import { BeachWorld } from './render/BeachWorld.js';
import { EggHatchSequence } from './render/EggHatchSequence.js';
import { TurtleSwarmRenderer } from './render/TurtleSwarmRenderer.js';
import { PredatorModels } from './render/PredatorModels.js';
import { VisualEffects } from './render/VisualEffects.js';
import { SoundscapeEngine } from './audio/SoundscapeEngine.js';
import { VoiceManager } from './audio/VoiceManager.js';
import { InputManager } from './input/InputManager.js';
import { LobbyController } from './ui/LobbyController.js';
import { HudController, findNearestRaccoonInteractable } from './ui/HudController.js';
import { handleGameEvent, handleSensePings } from './ui/EventRouter.js';

const $ = (id) => document.getElementById(id);

class BoilApp {
  constructor() {
    this.canvas = $('game-canvas');
    this.socket = io({ transports: ['websocket', 'polling'] });

    // Visual 3D modules
    this.sceneMgr = new SceneManager(this.canvas);
    this.beach = new BeachWorld(this.sceneMgr.scene);
    this.eggSeq = new EggHatchSequence(this.sceneMgr.scene);
    this.swarmRenderer = new TurtleSwarmRenderer(this.sceneMgr.scene, 1500);
    this.predatorModels = new PredatorModels(this.sceneMgr.scene);
    this.vfx = new VisualEffects(this.sceneMgr.scene);

    // Preload Blender 5.3 sculpted PBR .glb models & seamless PBR textures progressively
    // so slow textures on mobile Wi-Fi NEVER stall already-downloaded turtle/predator models!
    const maxAniso = this.sceneMgr.renderer.capabilities.getMaxAnisotropy?.() || 8;
    loadGameAssets(maxAniso, (assets, { kind, key }) => {
      this.assets = assets;
      if (kind === 'model' && (key === 'hatchlingHero' || key === 'hatchlingSwarm')) {
        this.swarmRenderer.setAssets(assets);
      } else if (kind === 'model' && (key === 'gull' || key === 'crab' || key === 'crabSoft' || key === 'raccoon' || key === 'shark' || key === 'sealion')) {
        this.predatorModels.setAssets(assets);
      } else if (kind === 'texture' && (key === 'eggshellAlbedo' || key === 'eggshellNormal' || key === 'eggshellTransmittance')) {
        this.eggSeq.setAssets(assets);
      }
    }).then((assets) => {
      this.assets = assets;
      this.beach.setAssets(assets);
      this.swarmRenderer.setAssets(assets);
      this.predatorModels.setAssets(assets);
      this.vfx.setAssets(assets);
      this.eggSeq.setAssets(assets);
      if (this.screen === 'lobby') {
        this.swarmRenderer.showLobbyEggs(this.lobbyState?.players || [], this.layout.nests[1], this.layout);
      }
    });

    // Audio & Voice
    this.sound = new SoundscapeEngine();
    this.voice = new VoiceManager(this.socket, this.sound);

    // UI Controllers
    this.lobby = new LobbyController(this);
    this.hud = new HudController(this);

    // Local preview swarm for live Start Menu!
    this.menuBiome = 'florida_moonlight';
    this.layout = generateBeachLayout(1337, this.menuBiome);
    this.beach.build(this.layout, this.menuBiome);
    this.swarm = new SwarmEngine(1500);
    this.swarm.init(420, 1337, this.layout);

    // Session & game state
    this.screen = 'menu';
    this.myId = null;
    this.sessionToken = null;
    this.roomCode = null;
    this.isHost = false;
    this.lobbyState = null;
    this.myRole = ROLES.TURTLE;
    this.myTurtleId = -1;
    this.myActor = null;
    this._renderActor = null;
    this.matchTime = 0;
    this.renderTime = 0;
    this.actId = 1;
    this.sunlineZ = -540;
    this.activeLanterns = [false, false, false];
    this.envSync = { mines: null, scatteredSeaweeds: null, flippedDriftwoods: null };
    this.fogActive = false;
    this.remotePredators = [];
    this.aiPreds = [];
    this.seaLion = null;
    this.friends = [];
    this.debugOpen = false;
    this.pingMs = 0;
    this.fps = 60;
    this._fpsAccum = 0;
    this._fpsFrames = 0;
    this._lastFrameTs = performance.now();
    this._inputSendTimer = 0;
    this._trackTimer = 0;
    this._predTrackTimer = 0;
    this._swarmTrackTimer = 0;
    this._kickTimer = 0;
    this._soloRole = ROLES.TURTLE;
    this._insideNestPit = false;
    this._wasTurtleDiving = false;
    this._stoopPending = false;
    this._activeArtillery = [];

    // Unified cross-platform input controller
    $('btn-hatch').addEventListener('click', () => this._onHatchTap());
    this.input = new InputManager(this.canvas, {
      isPlaying: () => this.screen === 'playing' && !this.lobby.anyModalOpen(),
      isEggMode: () =>
        this.screen === 'playing' &&
        this.myActor?.role === ROLES.TURTLE &&
        this.myActor?.state === TURTLE_STATE.EGG,
      shouldLockPointer: () =>
        this.screen === 'playing' && !this.myActor?.isSpectating && !this.lobby.anyModalOpen(),
      isPredator: () => this.myRole !== ROLES.TURTLE,
      getPitchLimits: () => (this.myRole === ROLES.SEAGULL ? [-0.55, 1.05] : [-0.85, 0.85]),
      onHatchTap: () => this._onHatchTap(),
      onInteract: () => this._onInteract(),
      onAbility: () => this._onAbility(),
      onAttack: () => this._onAttack(),
      onAttackRelease: () => this._onAttackRelease(),
      onChirp: (id, loud) => this._sendChirp(id, loud),
      onPtt: (active) => this.voice.setPtt(active),
      onToggleLegend: () => this.hud.toggleLegend(),
      onToggleDebug: () => {
        this.debugOpen = !this.debugOpen;
        $('debug-hud').classList.toggle('hidden', !this.debugOpen);
      },
      onGamepadChange: (type) => {
        this.hud?.updateControlsLegend?.();
        const badge = $('menu-controller-status');
        if (badge) {
          badge.classList.toggle('hidden', type === 'none');
          if (type !== 'none') {
            const label = type === 'playstation' ? 'PlayStation' : type === 'switch' ? 'Switch' : 'Xbox/DS4W';
            badge.textContent = `Controller Ready (${label})`;
          }
        }
        if (this.screen === 'playing' && type !== 'none') {
          this.hud.showCaption(`[Controller Connected: ${type.toUpperCase()}]`);
        }
      },
    });

    this.lobby.init();
    this._bindSocketEvents();

    const urlQuality = new URLSearchParams(window.location.search).get('quality');
    if (urlQuality === 'ultra' || urlQuality === 'balanced' || urlQuality === 'laptop') {
      this.sceneMgr.setQuality(urlQuality);
      if ($('opt-quality')) $('opt-quality').value = urlQuality;
    }

    window.addEventListener('resize', () => {
      this.sceneMgr.resize();
      this.hud.syncTouchVisibility();
    });
    requestAnimationFrame((ts) => this._loop(ts));

    setInterval(() => {
      if (!this.socket.connected) return;
      const t0 = performance.now();
      this.socket.emit('ping_check', t0, () => {
        this.pingMs = Math.round(performance.now() - t0);
      });
    }, 2500);
  }

  _resetMenuPreview() {
    this.sceneMgr.setBiome(this.menuBiome);
    this.vfx.setBiome(this.menuBiome);
    this.swarmRenderer.setBiome(this.menuBiome);
    this.layout = generateBeachLayout(1337, this.menuBiome);
    this.beach.build(this.layout, this.menuBiome);
    this.swarm.init(420, 1337, this.layout);
  }

  _setScreen(name) {
    const prev = this.screen;
    this.screen = name;
    $('screen-menu').classList.toggle('hidden', name !== 'menu');
    $('screen-menu').classList.toggle('active', name === 'menu');
    $('screen-lobby').classList.toggle('hidden', name !== 'lobby');
    $('hud').classList.toggle('hidden', name !== 'playing');
    $('screen-end').classList.toggle('hidden', name !== 'end');

    if (name !== 'playing' && document.pointerLockElement === this.canvas) {
      document.exitPointerLock?.();
    }
    if (name === 'menu' && prev !== 'menu') {
      this._resetMenuPreview();
    }
    if (name === 'lobby') {
      this.swarmRenderer.showLobbyEggs(this.lobbyState?.players || [], this.layout.nests[1], this.layout);
    } else {
      this.swarmRenderer.hideLobbyEggs();
    }
    this.hud.syncTouchVisibility();
  }

  _bindSocketEvents() {
    this.socket.on('lobby_state', (state) => this.lobby.applyLobbyState(state));

    this.socket.on('match_started', (snap) => {
      this.layout = snap.layout;
      this.myRole = snap.myRole;
      this.myTurtleId = snap.myTurtleId;
      this.matchTime = snap.matchTime || 0;
      this.renderTime = this.matchTime;
      this.actId = snap.actId || 1;
      this.friends = snap.friends || [];
      this.activeLanterns = [false, false, false];
      this.envSync = { mines: null, scatteredSeaweeds: null, flippedDriftwoods: null };
      this.fogActive = false;
      this._activeArtillery = [];
      this._insideNestPit = false;
      this._wasTurtleDiving = false;
      this._stoopPending = false;

      this.sceneMgr.setBiome(snap.biome);
      this.vfx.setBiome(snap.biome);
      this.swarmRenderer.setBiome(snap.biome);
      this.beach.build(this.layout, snap.biome);
      this.predatorModels.setSoftCrab(Boolean(snap.settings?.softCrab || $('opt-soft-crab').checked));

      this.swarm.init(snap.totalTurtles, snap.seed, this.layout, snap.myTurtleId >= 0 ? [snap.myTurtleId] : []);
      for (let i = 0; i < snap.totalTurtles; i++) {
        this.swarm.x[i] = snap.swarmInit.x[i];
        this.swarm.z[i] = snap.swarmInit.z[i];
        this.swarm.y[i] = getBeachHeight(this.swarm.x[i], this.swarm.z[i], this.layout) + 0.35;
        this.swarm.yaw[i] = snap.swarmInit.yaw[i];
        this.swarm.state[i] = snap.swarmInit.state[i];
        this.swarm.tint[i] = snap.swarmInit.tint[i];
        this.swarm.wetness[i] = 0.85;
      }

      this.myActor = {
        role: snap.myRole,
        x: snap.mySpawn.x,
        y: snap.mySpawn.y,
        z: snap.mySpawn.z,
        vx: 0,
        vy: 0,
        vz: 0,
        yaw: snap.mySpawn.yaw || 0,
        gaitPhase: 0,
        surface: 'nest',
        state: snap.myRole === ROLES.TURTLE ? TURTLE_STATE.EGG : 0,
        eggProgress: 0,
        stamina: 100,
        sprintExhausted: false,
        hydration: 100,
        diveOxygen: BALANCE.MAX_DIVE_SEC,
        carryStruggle: 0,
        dead: false,
        survived: false,
        isSpectating: false,
        bellyPips: 0,
        eatLock: 0,
        stuffed: 0,
        abilityCd: 0,
        grabCd: 0,
        wetFeathers: 0,
        carryTimer: 0,
        entryDelay: 0,
        aiEaten: 0,
        soloTarget: 0,
        carrying: false,
        diving: false,
        lunge: false,
        submerged: false,
        burrowed: false,
        surfSwapReady: false,
      };
      this._renderActor = { ...this.myActor };
      this.input.yaw = this.myActor.yaw;
      this.input.pitch = snap.myRole === ROLES.SEAGULL ? 0.36 : 0.08;
      this.input.touchButtons.blend = false;
      this.input.touchButtons.tuck = false;

      this.hud.resetForMatch();
      this._setScreen('playing');
      this.hud.updateHud();
    });

    this.socket.on('tick_state', (st) => {
      if (this.screen !== 'playing') return;
      this.matchTime = st.t;
      const drift = st.t - this.renderTime;
      if (Math.abs(drift) > 0.35) this.renderTime = st.t;
      else this.renderTime += drift * 0.25;

      this.actId = st.act;
      this.sunlineZ = st.sunZ;
      this.fogActive = st.fog;
      this.activeLanterns = st.lanterns || [false, false, false];
      if (this.layout?.lanterns) {
        for (let i = 0; i < this.layout.lanterns.length; i++) {
          this.layout.lanterns[i].active = Boolean(this.activeLanterns[i]);
        }
      }
      this.envSync = {
        mines: st.mines || null,
        scatteredSeaweeds: st.scatteredSeaweeds || null,
        flippedDriftwoods: st.flippedDriftwoods || null,
      };
      this.remotePredators = st.predators || [];
      this.aiPreds = st.aiPreds || [];
      this.seaLion = st.seaLion || null;
      this.friends = st.friends || [];
      this.hud.syncViewpoints(st.viewpoints);
      if (st.me?.role === ROLES.TURTLE) this.beach.stampFriendTrails(this.friends);
      else if (this.beach.trailLife || this.beach.trailOrigins.size) this.beach.clearTrails();

      if (st.me) {
        const previous = this.myActor;
        this.myActor = { ...this.myActor, ...st.me };
        this.myRole = st.me.role;
        const gull = this.myActor;
        if (this.myRole === ROLES.SEAGULL && gull.diving && this.input.state.attack &&
            this._stoopPending && !gull.entryDelay && !gull.grabCd && !gull.carrying) {
          const surface = Math.max(getBeachHeight(gull.x, gull.z, this.layout),
            getWaterHeight(gull.x, gull.z, this.renderTime, this.layout));
          if (gull.y <= surface + 30) {
            this._stoopPending = false;
            this._emitGrabAttempt();
          }
        }
        if (previous.role !== this.myRole) this.input.resetTouch?.();
        if (previous.state !== this.myActor.state || previous.role !== this.myRole ||
            previous.isSpectating !== this.myActor.isSpectating) this.hud.syncTouchVisibility();
      }

      if (st.slice) {
        const stride = st.sliceStride || 6;
        const yawDiv = stride >= 7 ? 100 : 10;
        for (let k = 0; k < st.slice.length; k += stride) {
          const id = st.slice[k];
          if (id < 0 || id >= this.swarm.count || id === this.myTurtleId) continue;
          const sx = st.slice[k + 1] / 10;
          const sz = st.slice[k + 2] / 10;
          const syaw = st.slice[k + 3] / yawDiv;
          this.swarm.x[id] += (sx - this.swarm.x[id]) * 0.45;
          this.swarm.z[id] += (sz - this.swarm.z[id]) * 0.45;
          let dy = syaw - this.swarm.yaw[id];
          while (dy > Math.PI) dy -= Math.PI * 2;
          while (dy < -Math.PI) dy += Math.PI * 2;
          this.swarm.yaw[id] += dy * 0.55;
          this.swarm.state[id] = st.slice[k + 4];
          this.swarm.wetness[id] = st.slice[k + 5] / 100;
          if (stride >= 7) {
            const sy = st.slice[k + 6] / 10;
            this.swarm.y[id] += (sy - this.swarm.y[id]) * 0.5;
          } else {
            this.swarm.y[id] =
              getBeachHeight(this.swarm.x[id], this.swarm.z[id], this.layout) + 0.35 + this.swarm.stackY[id];
          }
        }
      }

      if (st.aliveMask) {
        for (let i = 0; i < this.swarm.count; i++) {
          const alive = (st.aliveMask[i >> 3] & (1 << (i & 7))) !== 0;
          if (!alive && this.swarm.state[i] !== TURTLE_STATE.DEAD && this.swarm.state[i] !== TURTLE_STATE.ESCAPED) {
            this.swarm.state[i] = TURTLE_STATE.DEAD;
          }
        }
      }

      this.hud.hudAliveText =
        st.humansTotal > 0
          ? `${st.humansEscaped}/${st.humansTotal} escaped · ${st.aiAlive} swarm`
          : `${st.aiAlive} swarm alive`;
      this.hud.updateHud();
    });

    this.socket.on('director_banner', ({ text, duration }) => this.hud.showBanner(text, duration || 4.0));
    this.socket.on('game_event', (ev) => handleGameEvent(this, ev));
    this.socket.on('sense_pings', (payload) => handleSensePings(this, payload));

    this.socket.on('role_changed', ({ role, spawn }) => {
      this.input.resetTouch?.();
      this.beach.clearTrails();
      this.myRole = role;
      if (this.myActor) {
        this.myActor.role = role;
        this.myActor.dead = false;
        this.myActor.isSpectating = false;
        if (spawn) Object.assign(this.myActor, spawn);
        if (this._renderActor) Object.assign(this._renderActor, this.myActor);
        if (spawn && Number.isFinite(spawn.yaw)) this.input.yaw = spawn.yaw;
      }
      this.hud.syncRoleVisibility();
      this.hud.updateControlsLegend();
      this.hud.syncTouchVisibility();
    });

    this.socket.on('returned_to_lobby', () => this._setScreen('lobby'));
    this.socket.on('match_ended', (summary) => {
      this.hud.renderEndScreen(summary);
      this._setScreen('end');
      if (summary.turtlesWon || (summary.totalHumans === 0 && !summary.turtlesWon)) {
        this.sound.playVictory();
      }
    });
  }

  _startSolo(role = ROLES.TURTLE) {
    return this.lobby.startSolo(role);
  }

  _onHatchTap() {
    if (this.screen !== 'playing' || !this.myActor) return;
    if (this.myActor.role === ROLES.TURTLE && this.myActor.state === TURTLE_STATE.EGG) {
      this.sound.playEggCrack();
      this.sceneMgr.addShake(0.65);
      // Optimistic local progress feedback so mobile taps over Wi-Fi feel instant!
      this.myActor.eggProgress = Math.min(0.95, (this.myActor.eggProgress || 0) + 1 / BALANCE.HATCH_TAPS);
      const fill = $('egg-bar-fill');
      if (fill) fill.style.width = `${Math.round(this.myActor.eggProgress * 100)}%`;
      this.socket.emit('player_action', { type: 'hatch_tap' });
    } else if (
      this.myActor.role === ROLES.TURTLE &&
      (this.myActor.state === TURTLE_STATE.CARRIED || this.myActor.state === TURTLE_STATE.FLIPPED)
    ) {
      this.socket.emit('player_action', { type: 'hatch_tap' });
    }
  }

  _onInteract() {
    if (this.screen !== 'playing' || !this.myActor) return;
    // Raccoon prioritizes nearby seaweed/driftwood/lantern before surf-swapping!
    if (this.myActor.role === ROLES.RACCOON) {
      if (findNearestRaccoonInteractable(this.myActor, this.layout, this.envSync)) {
        this.socket.emit('player_action', { type: 'interact' });
        return;
      }
    }
    if (this.myActor.surfSwapReady) {
      this.socket.emit('player_action', { type: 'surf_swap' });
    } else {
      this.socket.emit('player_action', { type: 'interact' });
    }
  }

  _onAbility() {
    if (this.screen !== 'playing' || !this.myActor) return;
    if (this.myActor.role !== ROLES.TURTLE) {
      this.socket.emit('player_action', { type: 'ability' });
    }
  }

  _emitGrabAttempt() {
    const a = this._renderActor || this.myActor;
    const sx = a.x + (a.role === ROLES.SHARK ? Math.sin(this.input.yaw) * 10 : 0);
    const sz = a.z + (a.role === ROLES.SHARK ? Math.cos(this.input.yaw) * 10 : 0);
    const ex = sx + Math.sin(this.input.yaw) * 34;
    const ez = sz + Math.cos(this.input.yaw) * 34;
    this.socket.emit('player_action', {
      type: 'grab_attempt',
      startX: sx,
      startZ: sz,
      endX: ex,
      endZ: ez,
      rewindMs: Math.min(150, this.pingMs),
    });
  }

  _onAttack() {
    if (this.screen !== 'playing' || !this.myActor) return;
    if (this.myActor.role === ROLES.TURTLE) {
      if (this.myActor.state === TURTLE_STATE.EGG || this.myActor.state === TURTLE_STATE.CARRIED) {
        this._onHatchTap();
      }
      return;
    }
    // While carrying struggling prey, LMB/primary ALWAYS triggers Grip Clamp / Thrash (even at high altitude)!
    if (this.myActor.carrying) {
      this._stoopPending = false;
      this._emitGrabAttempt();
      return;
    }
    if (this.myActor.role === ROLES.SEAGULL) {
      const a = this._renderActor || this.myActor;
      const surfY = Math.max(
        getBeachHeight(a.x, a.z, this.layout),
        getWaterHeight(a.x, a.z, this.renderTime, this.layout)
      );
      // High-altitude LMB hold stoops smoothly & auto-snatches when skimming low; low-altitude click snatches right away!
      if (a.y > surfY + 54) {
        this._stoopPending = true;
        return;
      }
      this._stoopPending = false;
    }
    this._emitGrabAttempt();
  }

  _onAttackRelease() {
    if (this.screen !== 'playing' || !this.myActor) return;
    // Server autoSkim handles hold-LMB low-skim snatches cleanly without client whiff-lock races!
    this._stoopPending = false;
  }

  _sendChirp(chirpId, loud) {
    if (this.screen !== 'playing' || this.myRole !== ROLES.TURTLE) return;
    this.sound.playChirp(chirpId, loud);
    this.socket.emit('player_action', { type: 'chirp', chirpId, loud });
  }

  _computeTurtleThreat(visActor, allPreds) {
    if (!visActor || visActor.role !== ROLES.TURTLE || visActor.dead || visActor.survived) return 0;
    if (visActor.state === TURTLE_STATE.EGG) return 0;
    if (visActor.state === TURTLE_STATE.CARRIED) return 1.0;

    let threat = visActor.state === TURTLE_STATE.FLIPPED ? 0.42 : 0;
    for (const p of allPreds) {
      if (p.burrowed) continue;
      const d = Math.hypot(p.x - visActor.x, p.z - visActor.z);
      if (p.role === ROLES.SEAGULL) {
        const diving = p.diving || p.state === 'dive' || p.state === 'telegraph';
        const r = diving ? 145 : 75;
        if (d < r) threat = Math.max(threat, (1 - d / r) * (diving ? 1.0 : 0.45));
      } else if (p.role === ROLES.SHARK) {
        if (d < 130 && visActor.z > 90) threat = Math.max(threat, (1 - d / 130) * 0.95);
      } else if (d < 98) {
        threat = Math.max(threat, (1 - d / 98) * 0.92);
      }
    }
    if (this.envSync?.mines && this.layout?.mines) {
      for (let i = 0; i < this.layout.mines.length; i++) {
        if (this.envSync.mines[i] === 1) {
          const m = this.layout.mines[i];
          const d = Math.hypot(m.x - visActor.x, m.z - visActor.z);
          if (d < 78) threat = Math.max(threat, (1 - d / 78) * 1.0);
        }
      }
    }
    for (const sh of this._activeArtillery) {
      const d = Math.hypot(sh.x - visActor.x, sh.z - visActor.z);
      if (d < 90) threat = Math.max(threat, (1 - d / 90) * 0.95);
    }
    return Math.max(0, Math.min(1, threat));
  }

  _stepClientPrediction(dt) {
    if (!this.myActor || !this._renderActor) return;
    const a = this.myActor;
    const r = this._renderActor;

    const predX = a.x + (a.vx || 0) * Math.min(0.05, dt);
    const predY = a.y + (a.vy || 0) * Math.min(0.05, dt);
    const predZ = a.z + (a.vz || 0) * Math.min(0.05, dt);
    const kPos = 1 - Math.exp(-18 * dt);
    const kYaw = 1 - Math.exp(-18 * dt);

    r.x += (predX - r.x) * kPos;
    r.y += (predY - r.y) * kPos;
    r.z += (predZ - r.z) * kPos;
    let dy = (a.yaw || 0) - (r.yaw || 0);
    while (dy > Math.PI) dy -= Math.PI * 2;
    while (dy < -Math.PI) dy += Math.PI * 2;
    r.yaw += dy * kYaw;

    r.role = a.role;
    r.vx = a.vx;
    r.vy = a.vy;
    r.vz = a.vz;
    r.state = a.state;
    r.gaitPhase = a.gaitPhase;
    r.eggProgress = a.eggProgress;
    r.dead = a.dead;
    r.survived = a.survived;
    r.isSpectating = a.isSpectating;
    r.diving = a.diving;
    r.lunge = a.lunge;
    r.submerged = a.submerged;
    r.burrowed = a.burrowed;
    r.carrying = a.carrying;
    r.stuffed = a.stuffed;
    r.wetFeathers = a.wetFeathers;
  }

  _loop(ts) {
    const dt = Math.min(0.05, Math.max(0.001, (ts - this._lastFrameTs) / 1000));
    this._lastFrameTs = ts;
    const sec = ts / 1000;

    this._fpsAccum += dt;
    this._fpsFrames++;
    if (this._fpsAccum >= 0.5) {
      this.fps = Math.round(this._fpsFrames / this._fpsAccum);
      this._fpsAccum = 0;
      this._fpsFrames = 0;
    }

    if (this.screen === 'lobby') {
      $('mic-bar-fill').style.width = `${Math.min(100, Math.round(this.voice.lastLevel * 100))}%`;
    }
    this.hud.tickTimers(dt);

    for (let i = this._activeArtillery.length - 1; i >= 0; i--) {
      this._activeArtillery[i].timer -= dt;
      if (this._activeArtillery[i].timer <= 0) this._activeArtillery.splice(i, 1);
    }

    if (this.screen !== 'playing') {
      this.input.pollGamepadPresence();
    }
    if (this.screen === 'menu') {
      this.swarm.step(dt, sec, this.layout, { resolveObstacles: false });
      this.beach.update(sec, dt, -540, [false, false, false], null);
      this.swarmRenderer.syncFromSwarm(this.swarm, sec, this.layout, -1);
      this.sceneMgr.updateMenuCamera(sec, this.layout, dt);
      this.vfx.updateAmbient(sec, dt, this.sceneMgr.camPos, getWaveState(sec, 0));
      this.vfx.update(dt);
      this.sound.update(sec, dt, { zone: 'dry_sand', distToShore: 320 });
    } else if (this.screen === 'lobby') {
      this.beach.update(sec, dt, -540, [true, false, false], null);
      this.swarmRenderer.updateLobbyEggs(sec);
      this.sceneMgr.updateLobbyCamera(sec, this.layout.nests[1], this.layout, dt);
      this.sound.update(sec, dt, { zone: 'nest', distToShore: 550 });
    } else if (this.screen === 'end') {
      // Smoothly exit underwater muffled audio/wind & orbit moonlit beach behind Documentary Awards!
      this.beach.update(sec, dt, -540, [true, true, true], null);
      this.sceneMgr.updateMenuCamera(sec * 0.7, this.layout, dt);
      this.vfx.update(dt);
      this.sound.update(sec, dt, { zone: 'dry_sand', distToShore: 280 });
    } else if (this.screen === 'playing' && this.myActor) {
      // Brief Spider-Verse hit-stop time dilation (0.15x) for tactile impact punches without pausing netcode!
      let effDt = dt;
      if (this.sceneMgr.hitStopTimer > 0) {
        this.sceneMgr.hitStopTimer = Math.max(0, this.sceneMgr.hitStopTimer - dt);
        effDt = dt * 0.15;
      }
      this.renderTime += effDt;
      const tNow = this.renderTime;

      // Flight and swimming need continuous turning even with the right thumb on attack.
      if ((this.myRole === ROLES.SEAGULL || this.myRole === ROLES.SHARK) &&
          this.input.touchMove.active && !this.input.touchLook.active) {
        this.input.yaw -= this.input.touchMove.x * dt * 2.15;
      }
      const inp = this.input.sample(dt);
      this._inputSendTimer += dt;
      if (this._inputSendTimer >= 1 / 30) {
        this._inputSendTimer -= 1 / 30;
        if (this._inputSendTimer > 0.1) this._inputSendTimer = 0;
        this.socket.emit('player_input', inp);
      }

      this._stepClientPrediction(dt);
      const visActor = this._renderActor || this.myActor;

      // Cap client-side swarm physics to fixed 30 Hz (matches server tick rate; saves 2-4x CPU on 60-144 Hz!)
      this._swarmStepAccum = (this._swarmStepAccum || 0) + dt;
      if (this._swarmStepAccum >= 1 / 30) {
        const stepDt = Math.min(0.05, this._swarmStepAccum);
        this._swarmStepAccum = 0;
        this.swarm.step(stepDt, tNow, this.layout, { resolveObstacles: true });
      }
      this.beach.update(tNow, dt, this.sunlineZ, this.activeLanterns, this.envSync);
      this.sceneMgr.setFogBoost(this.fogActive, dt);

      this._stepLocomotionEffects(visActor, dt, tNow);

      // Keep the tagged mesh on the same server sample as its name.
      for (const friend of this.friends) {
        const id = friend.turtleId;
        if (!Number.isInteger(id) || id < 0) continue;
        this.swarm.x[id] = friend.x;
        this.swarm.y[id] = friend.y;
        this.swarm.z[id] = friend.z;
        this.swarm.yaw[id] = friend.yaw;
        this.swarm.state[id] = friend.state;
      }
      this.swarmRenderer.syncFromSwarm(this.swarm, tNow, this.layout, this.myTurtleId);
      this.swarmRenderer.updateHeroTurtle(visActor, tNow, this.layout);
      this.eggSeq.update(visActor, visActor.eggProgress || 0, tNow, dt);

      // Substitute predicted local predator pose for zero-lag 60-144 FPS predator rendering!
      const allPreds = [];
      let foundLocal = false;
      for (const p of this.remotePredators) {
        if (p.id === this.myId && this.myRole !== ROLES.TURTLE && !visActor.dead) {
          foundLocal = true;
          allPreds.push({
            ...p,
            x: visActor.x,
            y: visActor.y,
            z: visActor.z,
            vx: visActor.vx,
            vy: visActor.vy,
            vz: visActor.vz,
            yaw: visActor.yaw,
            diving: visActor.diving,
            lunge: visActor.lunge,
            submerged: visActor.submerged,
            burrowed: visActor.burrowed,
            carrying: visActor.carrying,
          });
        } else {
          allPreds.push(p);
        }
      }
      if (!foundLocal && this.myRole !== ROLES.TURTLE && !visActor.dead) {
        allPreds.push({ id: this.myId, ...visActor });
      }
      for (const ai of this.aiPreds) allPreds.push(ai);

      this.predatorModels.sync(allPreds, tNow, this.layout, this.myId);
      this.predatorModels.updateAimRing(visActor, this.input.yaw, tNow, this.layout);
      this.predatorModels.updateSeaLion(this.seaLion, tNow);

      const wave = getWaveState(tNow, visActor.x);
      this.vfx.updateAmbient(tNow, dt, this.sceneMgr.camPos, wave, this.sceneMgr.underwaterBlend);
      this.vfx.update(dt);

      const watched = visActor.isSpectating ? this.hud.watchedPlayer() : null;
      const contact = this.beach.sandShader?.uniforms.uContact;
      if (contact) {
        const subject = watched || visActor;
        if (subject.role === ROLES.TURTLE && !subject.dead && !subject.survived) {
          contact.value.set(subject.x, subject.y, subject.z);
        } else contact.value.y = -1000;
      }
      const specTarget = this.friends[0] || allPreds[0] || visActor;
      this.sceneMgr.updateGameplayCamera({
        dt,
        time: tNow,
        actor: watched || visActor,
        yaw: watched?.yaw ?? this.input.yaw,
        pitch: watched?.pitch ?? this.input.pitch,
        layout: this.layout,
        eggMode: visActor.role === ROLES.TURTLE && visActor.state === TURTLE_STATE.EGG,
        spectating: visActor.isSpectating && !watched,
        spectatorTarget: specTarget,
      });

      this.hud.updateNameTags(this.sceneMgr.camera);
      this.hud.updateSoundRadar(dt);
      const threat01 = this._computeTurtleThreat(visActor, allPreds);
      this.hud.updateOverlay(threat01, tNow);
      this.sound.updateHeartbeat(dt, threat01);

      this._stepAudioAndVoice(visActor, tNow, dt, wave);
    }

    this.beach.setDirectOutput(this.sceneMgr.quality === 'laptop');
    this.sceneMgr.render(sec, dt);
    requestAnimationFrame((next) => this._loop(next));
  }

  _stepLocomotionEffects(visActor, dt, tNow) {
    this._trackTimer += dt;
    this._predTrackTimer += dt;
    this._kickTimer += dt;
    this._swarmTrackTimer += dt;

    const speed = Math.hypot(visActor.vx || 0, visActor.vz || 0);
    if (visActor.role === ROLES.TURTLE) {
      const turtleMoving =
        visActor.state === TURTLE_STATE.CRAWL ||
        visActor.state === TURTLE_STATE.SPRINT ||
        visActor.state === TURTLE_STATE.CLIMB;
      const turtleSwimming = visActor.state === TURTLE_STATE.SWIM;
      const turtleDiving = visActor.state === TURTLE_STATE.DIVE;

      if (turtleDiving && !this._wasTurtleDiving) {
        this.vfx.spawnDivePlunge(visActor.x, visActor.y, visActor.z);
        this.sound.playSplash(visActor.x, visActor.z);
        this.sceneMgr.addShake(0.45);
      } else if (!turtleDiving && this._wasTurtleDiving && turtleSwimming) {
        this.vfx.spawnDivePlunge(visActor.x, visActor.y, visActor.z);
        this.sound.playSplash(visActor.x, visActor.z);
      }
      this._wasTurtleDiving = turtleDiving;

      if (speed > 1 && turtleMoving && this._trackTimer > 0.13) {
        this._trackTimer = 0;
        this.beach.stampTurtleTrack(visActor.x, visActor.z, visActor.yaw, visActor.state === TURTLE_STATE.SPRINT);
      }
      if (speed > 1 && (turtleMoving || turtleSwimming) && this._kickTimer > (visActor.state === TURTLE_STATE.SPRINT ? 0.12 : 0.28)) {
        this._kickTimer = 0;
        this.vfx.spawnFlipperKick(visActor.x, visActor.y, visActor.z, visActor.yaw, visActor.state === TURTLE_STATE.SPRINT, turtleSwimming);
      }
      if (turtleDiving && this._kickTimer > 0.085) {
        this._kickTimer = 0;
        this.vfx.spawnDiveBubbles(visActor.x, visActor.y, visActor.z, visActor.yaw, 4);
      }
    } else if ((visActor.role === ROLES.CRAB || visActor.role === ROLES.RACCOON) && !visActor.burrowed && speed > 4) {
      if (this._predTrackTimer > 0.14) {
        this._predTrackTimer = 0;
        this.beach.stampPredatorTrack(visActor.x, visActor.z, visActor.yaw, visActor.role);
      }
      if (speed > 26 && this._kickTimer > 0.16) {
        this._kickTimer = 0;
        const sandHex =
          this.sceneMgr.biome.id === 'costa_rica_dawn'
            ? 0x3b342f
            : this.sceneMgr.biome.id === 'galapagos_dusk'
              ? 0x7e6a58
              : 0xd8c3a2;
        this.vfx.spawnSandPuff(visActor.x, visActor.y + 0.8, visActor.z, sandHex, visActor.role === ROLES.CRAB ? 5 : 7);
      }
    } else if (visActor.role === ROLES.SHARK && speed > 6) {
      if (this._kickTimer > (visActor.lunge ? 0.06 : 0.11)) {
        this._kickTimer = 0;
        const wy = getWaterHeight(visActor.x, visActor.z, tNow, this.layout);
        if (visActor.submerged) {
          this.vfx.spawnDiveBubbles(visActor.x, visActor.y, visActor.z, visActor.yaw, 4);
        } else {
          this.vfx.spawnSharkWake(visActor.x, wy, visActor.z, visActor.yaw, speed, Boolean(visActor.lunge));
        }
      }
    }

    // Render bright readable JAWS surface V-wakes for ALL nearby prowling Sharks (AI & human) so turtles can spot them!
    this._sharkWakeTimer = (this._sharkWakeTimer || 0) + dt;
    if (this._sharkWakeTimer > 0.12) {
      this._sharkWakeTimer = 0;
      const checkSharkWake = (p) => {
        if (!p || p.role !== ROLES.SHARK || p.submerged || p.id === this.myId) return;
        const d = Math.hypot(p.x - visActor.x, p.z - visActor.z);
        if (d > 480) return;
        const spd = Math.hypot(p.vx || 0, p.vz || 0);
        if (spd < 8) return;
        const wy = getWaterHeight(p.x, p.z, tNow, this.layout);
        this.vfx.spawnSharkWake(p.x, wy, p.z, p.yaw || 0, spd, Boolean(p.lunge || p.state === 'lunge' || p.state === 'telegraph'));
      };
      for (const p of this.remotePredators) checkSharkWake(p);
      for (const ai of this.aiPreds) checkSharkWake(ai);
    }

    if (this._swarmTrackTimer > 0.16) {
      this._swarmTrackTimer = 0;
      this.beach.stampSwarmTracks(this.swarm, visActor.x, visActor.z, 12);
    }
  }

  _stepAudioAndVoice(visActor, tNow, dt, wave) {
    this.sound.setListenerPose(visActor.x, visActor.z, this.input.yaw);
    let zone = getSurfaceType(visActor.x, visActor.z, tNow, this.layout);
    if (visActor.role === ROLES.TURTLE && visActor.state === TURTLE_STATE.EGG) zone = 'egg';
    else if (visActor.burrowed) zone = 'burrowed';
    else if (visActor.state === TURTLE_STATE.DIVE || (visActor.role === ROLES.SHARK && visActor.submerged)) zone = 'underwater';
    else if (visActor.role === ROLES.SEAGULL || visActor.state === TURTLE_STATE.CARRIED) zone = 'airborne';

    const distShore = Math.max(0, wave.swashZ - visActor.z);
    const speed = Math.hypot(visActor.vx || 0, visActor.vz || 0);
    const actuallyMoving =
      speed > 2.5 &&
      visActor.state !== TURTLE_STATE.TUCK &&
      visActor.state !== TURTLE_STATE.FLIPPED &&
      !visActor.burrowed;

    this.sound.update(tNow, dt, {
      zone,
      distToShore: distShore,
      voiceSpeaking: this.voice.anyRemoteSpeaking,
      moving: actuallyMoving,
      sprinting: visActor.state === TURTLE_STATE.SPRINT || this.input.state.sprint,
      x: visActor.x,
      role: visActor.role,
      speed,
      diving: Boolean(visActor.diving),
      underwaterBlend: this.sceneMgr.underwaterBlend || 0,
    });

    const remoteMap = new Map();
    for (const f of this.friends) remoteMap.set(f.id, f);
    for (const p of this.remotePredators) remoteMap.set(p.id, p);
    this.voice.updateSpatial({ ...visActor, yaw: this.input.yaw }, remoteMap, true);

    if (this.debugOpen) {
      const padLabel =
        this.input.gamepadType +
        (this.input._activeGamepadIndex !== null ? `#${this.input._activeGamepadIndex}` : '');
      $('debug-hud').textContent =
        `FPS: ${this.fps} | Ping: ${this.pingMs} ms | Role: ${this.myRole} | Pad: ${padLabel}\n` +
        `Pos: (${visActor.x.toFixed(1)}, ${visActor.y.toFixed(1)}, ${visActor.z.toFixed(1)}) Vel: ${speed.toFixed(1)}\n` +
        `Zone: ${zone} | SwashZ: ${wave.swashZ.toFixed(0)} | SunZ: ${this.sunlineZ}\n` +
        `Swarm: ${this.swarm.count} instanced | Mic SNR: ${this.voice.lastSnrDb.toFixed(1)} dB`;
    }
  }
}

window.addEventListener('DOMContentLoaded', () => {
  window.__BOIL_APP__ = new BoilApp();
});
