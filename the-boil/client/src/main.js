import { io } from 'socket.io-client';
import {
  ACTS,
  FIELD_GUIDE_ANIMALS,
  PROTOCOL_VERSION,
  ROLES,
  TURTLE_STATE,
  WORLD,
} from '@shared/constants.js';
import {
  generateBeachLayout,
  getBeachHeight,
  getSurfaceType,
  getWaveState,
} from '@shared/terrain.js';
import { SwarmEngine } from '@shared/swarmMath.js';
import { SceneManager } from './render/SceneManager.js';
import { BeachWorld } from './render/BeachWorld.js';
import { EggHatchSequence } from './render/EggHatchSequence.js';
import { TurtleSwarmRenderer } from './render/TurtleSwarmRenderer.js';
import { PredatorModels } from './render/PredatorModels.js';
import { VisualEffects } from './render/VisualEffects.js';
import { SoundscapeEngine } from './audio/SoundscapeEngine.js';
import { VoiceManager } from './audio/VoiceManager.js';
import { InputManager } from './input/InputManager.js';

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

    // Audio & Voice
    this.sound = new SoundscapeEngine();
    this.voice = new VoiceManager(this.socket, this.sound);

    // Local preview swarm for live Start Menu!
    this.menuBiome = 'florida_moonlight';
    this.layout = generateBeachLayout(1337, this.menuBiome);
    this.beach.build(this.layout, this.menuBiome);
    this.swarm = new SwarmEngine(1500);
    this.swarm.init(420, 1337, this.layout);

    // Session & game state
    this.screen = 'menu'; // menu | lobby | playing | end
    this.myId = null;
    this.sessionToken = null;
    this.roomCode = null;
    this.isHost = false;
    this.lobbyState = null;
    this.lanInfo = null;
    this.qrMode = 'https';
    this.selectedIfaceIp = null;
    this.myReady = false;
    this.myRole = ROLES.TURTLE;
    this.myTurtleId = -1;
    this.myActor = null;
    this.matchTime = 0;
    this.actId = 1;
    this.sunlineZ = -540;
    this.activeLanterns = [false, false, false];
    this.fogActive = false;
    this.remotePredators = [];
    this.aiPreds = [];
    this.seaLion = null;
    this.friends = [];
    this.hudAliveText = '';
    this.debugOpen = false;
    this.showSoundRadar = true;
    this.pingMs = 0;
    this.fps = 60;
    this._fpsAccum = 0;
    this._fpsFrames = 0;
    this._lastFrameTs = performance.now();
    this._inputSendTimer = 0;
    this._trackTimer = 0;
    this._captionTimer = 0;
    this._bannerTimer = 0;
    this._radarEntries = [];
    this._isSoloPending = false;
    this._soloRole = ROLES.TURTLE;

    // Input controller
    this.input = new InputManager(this.canvas, {
      shouldLockPointer: () => this.screen === 'playing' && !this.myActor?.isSpectating && !this._anyModalOpen(),
      onHatchTap: () => this._onHatchTap(),
      onInteract: () => this._onInteract(),
      onAbility: () => this._onAbility(),
      onAttack: () => this._onAttack(),
      onChirp: (id, loud) => this._sendChirp(id, loud),
      onPtt: (active) => this.voice.setPtt(active),
      onToggleDebug: () => {
        this.debugOpen = !this.debugOpen;
        $('debug-hud').classList.toggle('hidden', !this.debugOpen);
      },
      onGamepadChange: (type) => {
        if (type !== 'none') this._showCaption(`[Controller Connected: ${type.toUpperCase()}]`);
      },
    });

    this._populateFieldGuide();
    this._bindUI();
    this._bindSocketEvents();
    this._checkUrlJoinParam();

    // Auto-start subtle ambient preview on resize & loop
    window.addEventListener('resize', () => {
      this.sceneMgr.resize();
      this._syncTouchVisibility();
    });
    requestAnimationFrame((ts) => this._loop(ts));

    // Periodic ping telemetry
    setInterval(() => {
      if (!this.socket.connected) return;
      const t0 = performance.now();
      this.socket.emit('ping_check', t0, () => {
        this.pingMs = Math.round(performance.now() - t0);
      });
    }, 2500);
  }

  _syncTouchVisibility() {
    const showTouch =
      this.screen === 'playing' &&
      (this.input.isTouchDevice || window.innerWidth <= 900 || window.innerHeight <= 460);
    $('touch-controls').classList.toggle('hidden', !showTouch);
  }

  _anyModalOpen() {
    return ['modal-solo', 'modal-join', 'modal-guide', 'modal-settings'].some(
      (id) => !$(id).classList.contains('hidden')
    );
  }

  _playerName() {
    return ($('player-name-input').value || '').trim() || 'Hatchling';
  }

  _setScreen(name) {
    this.screen = name;
    $('screen-menu').classList.toggle('hidden', name !== 'menu');
    $('screen-menu').classList.toggle('active', name === 'menu');
    $('screen-lobby').classList.toggle('hidden', name !== 'lobby');
    $('hud').classList.toggle('hidden', name !== 'playing');
    $('screen-end').classList.toggle('hidden', name !== 'end');

    if (name !== 'playing' && document.pointerLockElement === this.canvas) {
      document.exitPointerLock?.();
    }
    if (name === 'lobby') {
      this.swarmRenderer.showLobbyEggs(this.lobbyState?.players || [], this.layout.nests[1], this.layout);
    } else {
      this.swarmRenderer.hideLobbyEggs();
    }

    this._syncTouchVisibility();
  }

  _populateFieldGuide() {
    const grid = $('field-guide-grid');
    grid.innerHTML = FIELD_GUIDE_ANIMALS.map(
      (a) => `
      <article class="guide-card">
        <span class="latin">${a.latin}</span>
        <h3>${a.name}</h3>
        <p><strong>Habitat:</strong> ${a.zone}</p>
        <p>${a.summary}</p>
        <p><strong>Controls:</strong> ${a.controls}</p>
      </article>`
    ).join('');
  }

  _bindUI() {
    const unlockAudio = () => this.sound.unlock();
    document.addEventListener('pointerdown', unlockAudio, { once: true });
    document.addEventListener('keydown', unlockAudio, { once: true });

    // Start menu biome preview chips
    document.querySelectorAll('.biome-chip').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.biome-chip').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        this.menuBiome = btn.dataset.biome;
        this.sceneMgr.setBiome(this.menuBiome);
        this.layout = generateBeachLayout(1337, this.menuBiome);
        this.beach.build(this.layout, this.menuBiome);
        this.swarm.init(420, 1337, this.layout);
      });
    });

    // Main Menu buttons
    $('btn-solo').addEventListener('click', () => {
      this.sound.unlock();
      $('modal-solo').classList.remove('hidden');
    });

    document.querySelectorAll('[data-solo-role]').forEach((btn) => {
      btn.addEventListener('click', () => {
        $('modal-solo').classList.add('hidden');
        this._startSolo(btn.dataset.soloRole);
      });
    });

    $('btn-host').addEventListener('click', () => {
      this.sound.unlock();
      this.socket.emit(
        'create_room',
        { name: this._playerName(), settings: { biome: this.menuBiome } },
        (res) => {
          if (res?.ok) {
            this.myId = res.playerId;
            this.roomCode = res.code;
            this.sessionToken = res.sessionToken;
            this.isHost = true;
            this._setScreen('lobby');
            this._fetchLanInfo();
          }
        }
      );
    });

    $('btn-join').addEventListener('click', () => {
      this.sound.unlock();
      $('join-error').textContent = '';
      $('modal-join').classList.remove('hidden');
      this._refreshRoomsList();
    });
    $('btn-refresh-rooms').addEventListener('click', () => this._refreshRoomsList());
    $('btn-join-submit').addEventListener('click', () => {
      const code = ($('join-code-input').value || '').trim().toUpperCase();
      if (code.length < 4) {
        $('join-error').textContent = 'Enter a 4-letter beach code.';
        return;
      }
      this._joinRoomByCode(code);
    });

    $('btn-field-guide').addEventListener('click', () => $('modal-guide').classList.remove('hidden'));
    $('btn-settings').addEventListener('click', () => $('modal-settings').classList.remove('hidden'));
    $('btn-hud-settings').addEventListener('click', () => $('modal-settings').classList.remove('hidden'));
    $('btn-hud-sound').addEventListener('click', () => {
      const muted = this.sound.volume > 0.05;
      this.sound.setVolume(muted ? 0 : 0.8);
      $('btn-hud-sound').textContent = muted ? 'MUTE' : 'SFX';
    });

    document.querySelectorAll('[data-close]').forEach((btn) => {
      btn.addEventListener('click', () => $(btn.dataset.close).classList.add('hidden'));
    });

    // Lobby actions
    $('btn-leave-lobby').addEventListener('click', () => {
      this.socket.emit('leave_room');
      this.roomCode = null;
      this._setScreen('menu');
    });
    $('btn-ready').addEventListener('click', () => {
      this.myReady = !this.myReady;
      $('btn-ready').textContent = this.myReady ? 'Ready ✓' : 'Ready Up';
      this.socket.emit('update_player', { ready: this.myReady });
    });
    $('btn-start-match').addEventListener('click', () => {
      this.socket.emit('start_match', {}, (res) => {
        if (res?.error) alert(res.error);
      });
    });

    document.querySelectorAll('#lobby-role-buttons .chip').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('#lobby-role-buttons .chip').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        this.socket.emit('update_player', { preferredRole: btn.dataset.role });
      });
    });

    // Host settings sync
    const pushHostSettings = () => {
      if (!this.isHost) return;
      this.socket.emit('update_settings', {
        mode: $('setting-mode').value,
        biome: $('setting-biome').value,
        swarmSize: Number($('setting-swarm').value),
        voiceDetection: $('setting-voice-detect').checked,
        softCrab: $('setting-soft-crab').checked,
      });
      this.predatorModels.setSoftCrab($('setting-soft-crab').checked);
    };
    ['setting-mode', 'setting-biome', 'setting-swarm', 'setting-voice-detect', 'setting-soft-crab'].forEach((id) => {
      $(id).addEventListener('change', pushHostSettings);
    });

    // QR Code toggles & interface selector
    $('qr-mode-https').addEventListener('click', () => {
      this.qrMode = 'https';
      $('qr-mode-https').classList.add('active');
      $('qr-mode-http').classList.remove('active');
      this._renderQr();
    });
    $('qr-mode-http').addEventListener('click', () => {
      this.qrMode = 'http';
      $('qr-mode-http').classList.add('active');
      $('qr-mode-https').classList.remove('active');
      this._renderQr();
    });
    $('lan-iface-select').addEventListener('change', (e) => {
      this.selectedIfaceIp = e.target.value;
      this._fetchLanInfo();
    });

    // Voice controls in lobby
    $('btn-enable-mic').addEventListener('click', async () => {
      const ok = await this.voice.enableMic();
      $('mic-status-text').textContent = ok ? 'Mic active (AGC off)' : this.voice.micError;
      if (ok && this.lobbyState) this.voice.syncPeers(this.lobbyState.players, this.myId);
    });
    $('btn-calibrate-mic').addEventListener('click', async () => {
      $('mic-status-text').textContent = 'Listening to room silence (3s)...';
      const floor = await this.voice.calibrateNoiseFloor(3.0);
      $('mic-status-text').textContent = `Noise floor set (${floor.toFixed(0)} dB)`;
    });
    $('audio-mode-select').addEventListener('change', (e) => {
      this.voice.setConfig({ audioMode: e.target.value });
    });
    $('cluster-select').addEventListener('change', (e) => {
      this.voice.setConfig({ cluster: e.target.value });
    });
    $('toggle-ptt').addEventListener('change', (e) => {
      this.voice.setConfig({ usePtt: e.target.checked });
    });

    // HUD chirp buttons (tap = whisper, press >250ms = shout)
    document.querySelectorAll('.chirp-btn').forEach((btn) => {
      let downAt = 0;
      btn.addEventListener('pointerdown', () => {
        downAt = Date.now();
      });
      btn.addEventListener('pointerup', () => {
        this._sendChirp(Number(btn.dataset.chirp), Date.now() - downAt > 260);
      });
    });

    // Spectator & End screen buttons
    $('btn-spirit-chirp').addEventListener('click', () => {
      this.socket.emit('player_action', {
        type: 'chirp',
        chirpId: 3,
        loud: true,
        x: this.sceneMgr.camLook.x,
        z: this.sceneMgr.camLook.z,
      });
      this._showCaption('[Ocean Spirit: Decoy Chirp Sent]');
    });
    $('btn-return-lobby').addEventListener('click', () => {
      this.socket.emit('return_to_lobby');
    });
    $('btn-rematch').addEventListener('click', () => {
      if (this.isHost) {
        this.socket.emit('start_match', { overrideRole: this.lobbyState?.isSolo ? this.myRole : null });
      } else {
        this._setScreen('lobby');
      }
    });
    $('btn-end-lobby').addEventListener('click', () => this._setScreen('lobby'));
    $('btn-end-menu').addEventListener('click', () => {
      this.socket.emit('leave_room');
      this._setScreen('menu');
    });

    // Settings / Comfort controls
    $('opt-quality').addEventListener('change', (e) => this.sceneMgr.setQuality(e.target.value));
    $('opt-fov').addEventListener('input', (e) => {
      $('opt-fov-val').textContent = e.target.value;
      this.sceneMgr.setFov(Number(e.target.value));
    });
    $('opt-bob').addEventListener('input', (e) => {
      $('opt-bob-val').textContent = e.target.value;
      this.sceneMgr.cameraBob = Number(e.target.value) / 100;
    });
    $('opt-vol').addEventListener('input', (e) => {
      $('opt-vol-val').textContent = e.target.value;
      this.sound.setVolume(Number(e.target.value) / 100);
    });
    $('opt-rumble').addEventListener('input', (e) => {
      $('opt-rumble-val').textContent = e.target.value;
      this.input.rumbleScale = Number(e.target.value) / 100;
    });
    $('opt-trackpad').addEventListener('change', (e) => {
      this.input.trackpadMode = e.target.checked;
      this._updateControlsLegend();
    });
    $('opt-soft-crab').addEventListener('change', (e) => {
      this.predatorModels.setSoftCrab(e.target.checked);
    });
    $('opt-sound-radar').addEventListener('change', (e) => {
      this.showSoundRadar = e.target.checked;
      $('sound-radar').classList.toggle('hidden', !e.target.checked);
    });
    $('btn-recenter-gyro').addEventListener('click', () => this.input.recenterGyro());
    $('btn-settings-leave').addEventListener('click', () => {
      $('modal-settings').classList.add('hidden');
      this.socket.emit('leave_room');
      this._setScreen('menu');
    });

    // Mobile Touch Joystick & Action Arc
    this.input.attachJoystickElement($('touch-joystick'), $('touch-knob'));
    const bindTouchHold = (id, key) => {
      const el = $(id);
      el.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        this.input.touchButtons[key] = true;
        el.classList.add('active');
        if (key === 'attack') this._onAttack();
      });
      const up = () => {
        this.input.touchButtons[key] = false;
        el.classList.remove('active');
      };
      el.addEventListener('pointerup', up);
      el.addEventListener('pointercancel', up);
    };
    bindTouchHold('tbtn-blend', 'blend');
    bindTouchHold('tbtn-tuck', 'tuck');
    bindTouchHold('tbtn-primary', 'sprint');
    bindTouchHold('tbtn-dive', 'dive');
    $('tbtn-interact').addEventListener('pointerdown', (e) => {
      e.preventDefault();
      this._onInteract();
    });
    $('tbtn-gyro').addEventListener('click', async () => {
      const ok = await this.input.enableGyro();
      $('tbtn-gyro').classList.toggle('active', ok);
      this._showCaption(ok ? '[Gyro Steering On]' : '[Gyro Requires HTTPS Phone]');
    });
  }

  _startSolo(role = ROLES.TURTLE) {
    this._soloRole = role;
    this.socket.emit(
      'create_room',
      {
        name: this._playerName(),
        isSolo: true,
        preferredRole: role,
        settings: { biome: this.menuBiome, swarmSize: 800, mode: 'classic' },
      },
      (res) => {
        if (!res?.ok) return;
        this.myId = res.playerId;
        this.roomCode = res.code;
        this.sessionToken = res.sessionToken;
        this.isHost = true;
        this.socket.emit('start_match', { overrideRole: role });
      }
    );
  }

  _joinRoomByCode(code) {
    this.socket.emit(
      'join_room',
      {
        code,
        name: this._playerName(),
        clientVersion: PROTOCOL_VERSION,
      },
      (res) => {
        if (res?.error) {
          $('join-error').textContent = res.error;
          return;
        }
        this.myId = res.playerId;
        this.roomCode = res.code;
        this.sessionToken = res.sessionToken;
        this.isHost = false;
        $('modal-join').classList.add('hidden');
        if (this.screen === 'menu') this._setScreen('lobby');
        this._fetchLanInfo();
      }
    );
  }

  _checkUrlJoinParam() {
    const params = new URLSearchParams(window.location.search);
    const code = params.get('join');
    if (code && code.length === 4) {
      $('join-code-input').value = code.toUpperCase();
      $('modal-join').classList.remove('hidden');
    }
  }

  async _refreshRoomsList() {
    const render = (data) => {
      const box = $('nearby-rooms-list');
      if (!data?.rooms || data.rooms.length === 0) {
        box.innerHTML = '<p class="muted-copy">No public LAN beaches active yet. Host one from the title screen.</p>';
        return;
      }
      box.innerHTML = data.rooms
        .map(
          (rm) => `
          <div class="room-row">
            <div>
              <strong>${rm.code}</strong> · ${rm.hostName}
              <div class="muted-copy">${rm.playerCount} players · ${rm.biome.replace(/_/g, ' ')}</div>
            </div>
            <button class="btn btn-secondary btn-sm" data-quick-join="${rm.code}">Join</button>
          </div>`
        )
        .join('');
      box.querySelectorAll('[data-quick-join]').forEach((b) => {
        b.addEventListener('click', () => this._joinRoomByCode(b.dataset.quickJoin));
      });
    };
    if (this.socket.connected) {
      this.socket.emit('get_rooms', {}, (data) => render(data));
      return;
    }
    try {
      const r = await fetch('/api/rooms');
      render(await r.json());
    } catch {}
  }

  _applyLanInfo(info) {
    if (!info || info.error) return;
    this.lanInfo = info;
    const sel = $('lan-iface-select');
    if (sel.options.length === 0 && info.interfaces) {
      sel.innerHTML = info.interfaces
        .map((it) => `<option value="${it.address}">${it.address} (${it.name})</option>`)
        .join('');
    }
    $('lan-tip-text').textContent = info.tips?.micNote || '';
    this._renderQr();
  }

  async _fetchLanInfo() {
    const payload = {
      room: this.roomCode || '',
      ip: this.selectedIfaceIp || null,
    };
    if (this.socket.connected) {
      this.socket.emit('get_lan_info', payload, (info) => this._applyLanInfo(info));
      return;
    }
    try {
      const qs = new URLSearchParams();
      if (this.roomCode) qs.set('room', this.roomCode);
      if (this.selectedIfaceIp) qs.set('ip', this.selectedIfaceIp);
      const r = await fetch(`/api/lan-info?${qs.toString()}`);
      this._applyLanInfo(await r.json());
    } catch {}
  }

  _renderQr() {
    if (!this.lanInfo) return;
    const useHttps = this.qrMode === 'https' && Boolean(this.lanInfo.qrHttps);
    $('lan-qr-img').src = useHttps ? this.lanInfo.qrHttps : this.lanInfo.qrHttp;
    $('lan-url-text').textContent = useHttps ? this.lanInfo.httpsUrl : this.lanInfo.httpUrl;
  }

  _bindSocketEvents() {
    this.socket.on('lobby_state', (state) => {
      this.lobbyState = state;
      this.isHost = state.hostId === this.myId;
      $('lobby-code').textContent = state.code;
      $('lobby-player-count').textContent = `${state.players.length} ${state.players.length === 1 ? 'player' : 'players'}`;
      $('btn-start-match').classList.toggle('hidden', !this.isHost);
      $('host-settings-panel').style.opacity = this.isHost ? '1' : '0.6';

      // Keep lobby dropdowns synced to room state (e.g. biome picked on Start Menu!)
      if (state.settings) {
        $('setting-mode').value = state.settings.mode;
        $('setting-biome').value = state.settings.biome;
        $('setting-swarm').value = String(state.settings.swarmSize);
        $('setting-voice-detect').checked = Boolean(state.settings.voiceDetection);
        $('setting-soft-crab').checked = Boolean(state.settings.softCrab);
      }

      $('lobby-player-list').innerHTML = state.players
        .map(
          (p) => `
          <li class="player-item">
            <span>${p.name} ${p.isHost ? '· Host' : ''}</span>
            <span class="badge ${p.ready ? 'ready' : ''}">
              ${p.preferredRole} ${p.ready ? '✓' : ''}
            </span>
          </li>`
        )
        .join('');

      if (this.screen === 'lobby') {
        this.sceneMgr.setBiome(state.settings.biome);
        this.swarmRenderer.showLobbyEggs(state.players, this.layout.nests[1], this.layout);
        this.voice.syncPeers(state.players, this.myId);
      }
    });

    this.socket.on('match_started', (snap) => {
      this.layout = snap.layout;
      this.myRole = snap.myRole;
      this.myTurtleId = snap.myTurtleId;
      this.matchTime = snap.matchTime || 0;
      this.actId = snap.actId || 1;
      this.friends = snap.friends || [];
      this.activeLanterns = [false, false, false];
      this.fogActive = false;

      this.sceneMgr.setBiome(snap.biome);
      this.beach.build(this.layout, snap.biome);
      this.predatorModels.setSoftCrab(Boolean(snap.settings?.softCrab || $('opt-soft-crab').checked));

      // Initialize local flat typed-array swarm identically from server snapshot
      this.swarm.count = snap.totalTurtles;
      for (let i = 0; i < snap.totalTurtles; i++) {
        this.swarm.x[i] = snap.swarmInit.x[i];
        this.swarm.z[i] = snap.swarmInit.z[i];
        this.swarm.y[i] = getBeachHeight(this.swarm.x[i], this.swarm.z[i], this.layout) + 0.5;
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
        yaw: snap.mySpawn.yaw || 0,
        state: snap.myRole === ROLES.TURTLE ? TURTLE_STATE.EGG : 0,
        eggProgress: 0,
        stamina: 100,
        hydration: 100,
        diveOxygen: 2.8,
        dead: false,
        survived: false,
        isSpectating: false,
        bellyPips: 0,
        eatLock: 0,
        stuffed: 0,
        abilityCd: 0,
        carrying: false,
        burrowed: false,
        surfSwapReady: false,
      };
      this.input.yaw = this.myActor.yaw;

      const isPred = snap.myRole !== ROLES.TURTLE;
      $('hud-turtle-meters').classList.toggle('hidden', isPred);
      $('hud-pred-meters').classList.toggle('hidden', !isPred);
      $('sound-radar').classList.toggle('hidden', !this.showSoundRadar);
      this._updateControlsLegend();
      this._setScreen('playing');
    });

    this.socket.on('tick_state', (st) => {
      if (this.screen !== 'playing') return;
      this.matchTime = st.t;
      this.actId = st.act;
      this.sunlineZ = st.sunZ;
      this.fogActive = st.fog;
      this.activeLanterns = st.lanterns || [false, false, false];
      this.remotePredators = st.predators || [];
      this.aiPreds = st.aiPreds || [];
      this.seaLion = st.seaLion || null;
      this.friends = st.friends || [];

      if (st.me) {
        this.myActor = { ...this.myActor, ...st.me };
        this.myRole = st.me.role;
        const isPred = this.myRole !== ROLES.TURTLE;
        $('hud-turtle-meters').classList.toggle('hidden', isPred);
        $('hud-pred-meters').classList.toggle('hidden', !isPred);
      }

      // Apply rolling-slice swarm reconciliation (smoothly heals drift without jitter!)
      if (st.slice) {
        for (let k = 0; k < st.slice.length; k += 6) {
          const id = st.slice[k];
          if (id < 0 || id >= this.swarm.count) continue;
          const sx = st.slice[k + 1] / 10;
          const sz = st.slice[k + 2] / 10;
          this.swarm.x[id] += (sx - this.swarm.x[id]) * 0.65;
          this.swarm.z[id] += (sz - this.swarm.z[id]) * 0.65;
          this.swarm.yaw[id] = st.slice[k + 3] / 10;
          this.swarm.state[id] = st.slice[k + 4];
          this.swarm.wetness[id] = st.slice[k + 5] / 100;
          this.swarm.y[id] = getBeachHeight(this.swarm.x[id], this.swarm.z[id], this.layout) + 0.5;
        }
      }

      // Alive bitmask self-healing
      if (st.aliveMask) {
        for (let i = 0; i < this.swarm.count; i++) {
          const alive = (st.aliveMask[i >> 3] & (1 << (i & 7))) !== 0;
          if (!alive && this.swarm.state[i] !== TURTLE_STATE.DEAD && this.swarm.state[i] !== TURTLE_STATE.ESCAPED) {
            this.swarm.state[i] = TURTLE_STATE.DEAD;
          }
        }
      }

      this.hudAliveText =
        st.humansTotal > 0
          ? `${st.humansEscaped}/${st.humansTotal} escaped · ${st.aiAlive} swarm`
          : `${st.aiAlive} swarm alive`;
      this._updateHud();
    });

    this.socket.on('director_banner', ({ text, duration }) => {
      const el = $('director-banner');
      el.textContent = text;
      el.classList.remove('hidden');
      this._bannerTimer = duration || 4.0;
    });

    this.socket.on('game_event', (ev) => this._handleGameEvent(ev));

    this.socket.on('sense_pings', ({ pings }) => {
      for (const p of pings) {
        this.vfx.spawnRipple(p.x, p.z, 90, 0x6ce5c4, this.layout);
      }
      this._showCaption('[Sense Pulse Detected Movement!]');
    });

    this.socket.on('role_changed', ({ role, spawn }) => {
      this.myRole = role;
      if (this.myActor) {
        this.myActor.role = role;
        this.myActor.dead = false;
        this.myActor.isSpectating = false;
        if (spawn) Object.assign(this.myActor, spawn);
      }
      this._updateControlsLegend();
    });

    this.socket.on('returned_to_lobby', () => this._setScreen('lobby'));

    this.socket.on('match_ended', (summary) => {
      this._renderEndScreen(summary);
      this._setScreen('end');
      if (summary.turtlesWon) this.sound.playVictory();
    });
  }

  _handleGameEvent(ev) {
    if (ev.type === 'chirp' || ev.type === 'spirit_chirp') {
      this.sound.playChirp(ev.chirpId, ev.loud);
      this.vfx.spawnRipple(ev.x, ev.z, ev.loud ? 160 : 60, ev.loud ? 0xd98a3c : 0x4ca89f, this.layout);
      this._pushRadarPing(ev.x, ev.z, ev.loud ? '#d98a3c' : '#4ca89f');
    } else if (ev.type === 'noise_ripple') {
      this.vfx.spawnRipple(ev.x, ev.z, Math.min(220, ev.radius * 0.45), ev.loud ? 0xc95f4a : 0xd98a3c, this.layout);
      this._pushRadarPing(ev.x, ev.z, '#c95f4a');
      this._showCaption('[Loud Sound Rippling Across Sand]');
    } else if (ev.type === 'gull_screech') {
      this.sound.playGullScreech();
      this.vfx.spawnRipple(ev.x, ev.z, 190, 0xf4ede1, this.layout);
      this._showCaption('[Gull Screech — Swarm Scattering!]');
      this._pushRadarPing(ev.x, ev.z, '#f4ede1');
    } else if (ev.type === 'sealion_bark') {
      this.sound.playSeaLionBark();
      this.vfx.spawnRipple(ev.x, ev.z, 210, 0x89c4d1, this.layout);
      this._showCaption('[Sea Lion Barked — Gulls Retreating!]');
    } else if (ev.type === 'ai_eaten' || ev.type === 'human_grabbed') {
      this.sound.playGrabSnap();
      this.vfx.spawnSandPuff(ev.x, getBeachHeight(ev.x, ev.z, this.layout) + 2, ev.z, 0xdccbb0, 18);
      if (ev.victimId === this.myId) {
        this.sceneMgr.addShake(2.8);
        this.input.rumble(260, 0.7, 0.9);
        this._showCaption(`[Grabbed by ${ev.predatorRole}! Struggle!]`);
      } else if (ev.penaltyType === 'stuffed') {
        this._showCaption('[STUFFED! Digesting AI bots — slowed down!]');
      }
    } else if (ev.type === 'friend_flipped') {
      this.sound.playFlipSuccess();
      this._showCaption('[Rescued an upside-down hatchling!]');
    } else if (ev.type === 'hatched' && ev.actorId === this.myId) {
      this.sound.playEggCrack();
      this.input.rumble(140, 0.5, 0.7);
      this.vfx.spawnSandPuff(ev.x, this.myActor.y + 2, ev.z, 0xe8d9be, 22);
    } else if (ev.type === 'human_escaped' && ev.actorId === this.myId) {
      this.sound.playVictory();
      this._showCaption('[YOU REACHED THE SARGASSUM RAFT!]');
    } else if (ev.type === 'ai_knocked_flip' && ev.victimId === this.myId) {
      this.sceneMgr.addShake(2.0);
      this.input.rumble(200, 0.5, 0.8);
      this._showCaption(`[Flipped by wild ${ev.role}! Rock A/D!]`);
    }
  }

  _pushRadarPing(tx, tz, color) {
    if (!this.myActor || !this.showSoundRadar) return;
    const dx = tx - this.myActor.x;
    const dz = tz - this.myActor.z;
    const angle = Math.atan2(dx, dz) - this.input.yaw;
    this._radarEntries.push({ angle, color, life: 1.5 });
  }

  _showCaption(text) {
    const el = $('captions-box');
    if (!this.showSoundRadar) return;
    el.textContent = text;
    el.classList.remove('hidden');
    this._captionTimer = 2.6;
  }

  _onHatchTap() {
    if (this.screen !== 'playing' || !this.myActor) return;
    if (this.myActor.role === ROLES.TURTLE && this.myActor.state === TURTLE_STATE.EGG) {
      this.sound.playEggCrack();
      this.sceneMgr.addShake(0.8);
      this.socket.emit('player_action', { type: 'hatch_tap' });
    }
  }

  _onInteract() {
    if (this.screen !== 'playing' || !this.myActor) return;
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

  _onAttack() {
    if (this.screen !== 'playing' || !this.myActor) return;
    if (this.myActor.role === ROLES.TURTLE) {
      if (this.myActor.state === TURTLE_STATE.EGG) this._onHatchTap();
      return;
    }
    const sx = this.myActor.x;
    const sz = this.myActor.z;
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

  _sendChirp(chirpId, loud) {
    if (this.screen !== 'playing') return;
    this.sound.playChirp(chirpId, loud);
    this.socket.emit('player_action', { type: 'chirp', chirpId, loud });
  }

  _updateControlsLegend() {
    const el = $('hud-controls-legend');
    if (this.myRole === ROLES.TURTLE) {
      el.textContent = this.input.trackpadMode
        ? 'W/S Move · A/D Steer · Q/E Orbit · Shift Sprint · F AI Camo · C Tuck · Space Dive'
        : 'WASD Move · Mouse Look · Shift Sprint · F AI Camo · C Tuck · E Flip Friend · Space Dive';
    } else {
      el.textContent =
        this.myRole === ROLES.SEAGULL
          ? 'WASD/Mouse Glide · Space Climb · Click Dive-Grab · Q Screech'
          : this.myRole === ROLES.CRAB
            ? 'WASD Scuttle · Click Grab · Q Burrow · E Swap Shark (Surf)'
            : this.myRole === ROLES.RACCOON
              ? 'WASD Run · Click Grab · Q Keen Ears · E Flip Kelp/Lantern'
              : 'WASD Swim · Click Lunge · Q Electro-Sense';
    }
  }

  _updateHud() {
    const actObj = ACTS.find((a) => a.id === this.actId) || ACTS[0];
    $('hud-act').textContent = `ACT ${actObj.id} · ${actObj.name}`;
    const mm = String(Math.floor(this.matchTime / 60)).padStart(2, '0');
    const ss = String(Math.floor(this.matchTime % 60)).padStart(2, '0');
    $('hud-timer').textContent = `${mm}:${ss}`;
    $('hud-alive').textContent = this.hudAliveText;

    // Live mic ring state
    const snr = this.voice.lastSnrDb;
    const ring = $('hud-mic-ring');
    ring.classList.toggle('talk', snr >= 10 && snr < 22);
    ring.classList.toggle('loud', snr >= 22);
    $('hud-mic-label').textContent = snr >= 22 ? 'ALERT' : snr >= 10 ? 'TALK' : 'QUIET';

    // Environmental vignette overlay
    const overlay = $('env-overlay');
    const isUnder = this.myActor?.state === TURTLE_STATE.DIVE;
    overlay.classList.toggle('underwater', isUnder);
    overlay.classList.toggle('danger', this.myActor?.state === TURTLE_STATE.CARRIED);

    if (!this.myActor) return;

    // Egg Hatch prompt
    const inEgg = this.myActor.role === ROLES.TURTLE && this.myActor.state === TURTLE_STATE.EGG;
    $('egg-prompt').classList.toggle('hidden', !inEgg);
    if (inEgg) {
      $('egg-bar-fill').style.width = `${Math.round((this.myActor.eggProgress || 0) * 100)}%`;
    }

    // Turtle vs Predator meters
    if (this.myActor.role === ROLES.TURTLE) {
      $('bar-stamina').style.width = `${this.myActor.stamina}%`;
      $('bar-hydration').style.width = `${this.myActor.hydration}%`;
    } else {
      const pips = document.querySelectorAll('#belly-pips .pip');
      pips.forEach((p, idx) => p.classList.toggle('full', idx < (this.myActor.bellyPips || 0)));
      $('hud-pred-status').textContent =
        this.myActor.stuffed > 0
          ? `STUFFED (${this.myActor.stuffed}s)`
          : this.myActor.eatLock > 0
            ? `CHEWING (${this.myActor.eatLock}s)`
            : this.myActor.carrying
              ? 'CARRYING PREY!'
              : this.myActor.abilityCd > 0
                ? `ABILITY ${this.myActor.abilityCd}s`
                : 'READY TO HUNT';
    }

    // Contextual center prompt
    const ctxEl = $('context-prompt');
    let prompt = '';
    if (this.myActor.state === TURTLE_STATE.FLIPPED) {
      prompt = `FLIPPED! TAP A/D TO ROCK UPRIGHT (${Math.round((this.myActor.selfRightProg || 0) * 100)}%)`;
    } else if (this.myActor.surfSwapReady) {
      prompt = 'THE SWARM REACHES THE SURF — PRESS [E] TO BECOME REEF SHARK';
    } else if (this.myActor.role === ROLES.TURTLE && this.myActor.z > 165 && !this.myActor.dead) {
      prompt = 'SWIM TO THE GLOWING SARGASSUM RAFT · HOLD [SPACE] TO DIVE';
    } else if (this.myActor.role === ROLES.TURTLE && !this.myActor.dead) {
      const nearFlip = this.friends.some((f) => f.flipped && Math.hypot(f.x - this.myActor.x, f.z - this.myActor.z) < 42);
      if (nearFlip) prompt = '[E] FLIP YOUR FRIEND UPRIGHT!';
    }
    ctxEl.textContent = prompt;
    ctxEl.classList.toggle('hidden', !prompt);

    // Spectator bar
    $('spectator-bar').classList.toggle('hidden', !this.myActor.isSpectating);
    if (this.myActor.isSpectating) {
      $('spectator-label').textContent = this.myActor.survived
        ? 'ESCAPED TO THE DEEP · WATCHING STRAGGLERS'
        : 'SPECTATING · OCEAN SPIRIT';
    }
  }

  _renderEndScreen(summary) {
    $('end-headline').textContent = summary.turtlesWon
      ? 'The Generation Reaches the Deep'
      : 'The Tide Belongs to the Hunters';
    $('end-stats-line').textContent =
      `${summary.escapedTurtles} of ${summary.totalHumans} human hatchlings escaped (quota ${summary.quotaNeeded}) · ` +
      `${summary.aiEscaped} of ${summary.aiTotal} AI turtles reached the Sargassum raft in ${summary.durationSec}s.`;

    $('awards-grid').innerHTML = (summary.awards || [])
      .map(
        (aw) => `
        <div class="award-card">
          <div class="award-title">${aw.title}</div>
          <div class="award-winner">${aw.winner}</div>
          <div class="award-stat">${aw.stat}</div>
        </div>`
      )
      .join('');
  }

  _loop(ts) {
    const dt = Math.min(0.05, Math.max(0.001, (ts - this._lastFrameTs) / 1000));
    this._lastFrameTs = ts;
    const sec = ts / 1000;

    // FPS tracker
    this._fpsAccum += dt;
    this._fpsFrames++;
    if (this._fpsAccum >= 0.5) {
      this.fps = Math.round(this._fpsFrames / this._fpsAccum);
      this._fpsAccum = 0;
      this._fpsFrames = 0;
    }

    // Lobby live mic bar update
    if (this.screen === 'lobby') {
      const pct = Math.min(100, Math.round(this.voice.lastLevel * 100));
      $('mic-bar-fill').style.width = `${pct}%`;
    }

    // Fade director banner / captions
    if (this._bannerTimer > 0) {
      this._bannerTimer -= dt;
      if (this._bannerTimer <= 0) $('director-banner').classList.add('hidden');
    }
    if (this._captionTimer > 0) {
      this._captionTimer -= dt;
      if (this._captionTimer <= 0) $('captions-box').classList.add('hidden');
    }

    // Render sound radar pips
    if (this._radarEntries.length > 0) {
      const radarEl = $('sound-radar');
      let html = '';
      for (let i = this._radarEntries.length - 1; i >= 0; i--) {
        const p = this._radarEntries[i];
        p.life -= dt;
        if (p.life <= 0) this._radarEntries.splice(i, 1);
        else {
          const rx = Math.sin(p.angle) * 96;
          const ry = -Math.cos(p.angle) * 96;
          html += `<span class="radar-pip" style="transform:translate(${rx}px,${ry}px);background:${p.color};opacity:${p.life / 1.5}"></span>`;
        }
      }
      radarEl.innerHTML = html;
    }

    if (this.screen === 'menu') {
      this.swarm.step(dt, sec, this.layout, { resolveObstacles: false });
      this.beach.update(sec, dt, -540, [false, false, false]);
      this.swarmRenderer.syncFromSwarm(this.swarm, sec, this.layout, -1);
      this.sceneMgr.updateMenuCamera(sec, this.layout);
      this.sound.update(sec, dt, { zone: 'dry_sand', distToShore: 320 });
    } else if (this.screen === 'lobby') {
      this.beach.update(sec, dt, -540, [true, false, false]);
      this.swarmRenderer.updateLobbyEggs(sec);
      this.sceneMgr.updateLobbyCamera(sec, this.layout.nests[1], this.layout);
      this.sound.update(sec, dt, { zone: 'nest', distToShore: 550 });
    } else if (this.screen === 'playing' && this.myActor) {
      // Sample & send input at 30 Hz
      const inp = this.input.sample(dt);
      this._inputSendTimer += dt;
      if (this._inputSendTimer >= 1 / 30) {
        this._inputSendTimer = 0;
        this.socket.emit('player_input', inp);
      }

      // Advance local swarm smoothly between rolling-slice reconciliations
      this.swarm.step(dt, this.matchTime, this.layout, { resolveObstacles: false });
      this.beach.update(this.matchTime, dt, this.sunlineZ, this.activeLanterns);
      this.sceneMgr.setFogBoost(this.fogActive, dt);

      // Stamp player flipper tracks in sand!
      this._trackTimer += dt;
      if (
        this.myActor.role === ROLES.TURTLE &&
        (this.myActor.state === TURTLE_STATE.CRAWL || this.myActor.state === TURTLE_STATE.SPRINT) &&
        this._trackTimer > 0.14
      ) {
        this._trackTimer = 0;
        this.beach.stampTurtleTrack(this.myActor.x, this.myActor.z, this.myActor.yaw, this.myActor.state === TURTLE_STATE.SPRINT);
      }

      this.swarmRenderer.syncFromSwarm(this.swarm, this.matchTime, this.layout, this.myTurtleId);
      this.swarmRenderer.updateHeroTurtle(this.myActor, this.matchTime);
      this.eggSeq.update(this.myActor, this.myActor.eggProgress || 0, this.matchTime);

      const allPreds = [...this.remotePredators, ...this.aiPreds];
      this.predatorModels.sync(allPreds, this.matchTime, this.layout, this.myId);
      this.predatorModels.updateSeaLion(this.seaLion, this.matchTime);
      this.vfx.update(dt);

      const specTarget = this.friends[0] || allPreds[0] || this.myActor;
      this.sceneMgr.updateGameplayCamera({
        dt,
        time: this.matchTime,
        actor: this.myActor,
        yaw: this.input.yaw,
        pitch: this.input.pitch,
        layout: this.layout,
        eggMode: this.myActor.role === ROLES.TURTLE && this.myActor.state === TURTLE_STATE.EGG,
        spectating: this.myActor.isSpectating,
        spectatorTarget: specTarget,
      });

      // Continuous 6-zone audio + dynamic surf ducking!
      const wave = getWaveState(this.matchTime, this.myActor.x);
      let zone = getSurfaceType(this.myActor.x, this.myActor.z, this.matchTime, this.layout);
      if (this.myActor.role === ROLES.TURTLE && this.myActor.state === TURTLE_STATE.EGG) zone = 'egg';
      else if (this.myActor.state === TURTLE_STATE.DIVE || this.myActor.role === ROLES.SHARK) zone = 'underwater';
      else if (this.myActor.role === ROLES.SEAGULL || this.myActor.state === TURTLE_STATE.CARRIED) zone = 'airborne';
      const distShore = Math.max(0, wave.swashZ - this.myActor.z);
      this.sound.update(this.matchTime, dt, {
        zone,
        distToShore: distShore,
        voiceSpeaking: this.voice.anyRemoteSpeaking,
        moving: Math.hypot(inp.moveX, inp.moveZ) > 0.1,
      });

      // Spatial proximity voice update
      const remoteMap = new Map();
      for (const f of this.friends) remoteMap.set(f.id, f);
      for (const p of this.remotePredators) remoteMap.set(p.id, p);
      this.voice.updateSpatial({ ...this.myActor, yaw: this.input.yaw }, remoteMap);

      // F3 Debug Telemetry HUD
      if (this.debugOpen) {
        $('debug-hud').textContent =
          `FPS: ${this.fps} | Ping: ${this.pingMs} ms | Role: ${this.myRole}\n` +
          `Pos: (${this.myActor.x.toFixed(1)}, ${this.myActor.y.toFixed(1)}, ${this.myActor.z.toFixed(1)})\n` +
          `Zone: ${zone} | SwashZ: ${wave.swashZ.toFixed(0)} | SunZ: ${this.sunlineZ}\n` +
          `Swarm: ${this.swarm.count} instanced | Mic SNR: ${this.voice.lastSnrDb.toFixed(1)} dB`;
      }
    }

    this.sceneMgr.render();
    requestAnimationFrame((next) => this._loop(next));
  }
}

window.addEventListener('DOMContentLoaded', () => {
  window.__BOIL_APP__ = new BoilApp();
});
