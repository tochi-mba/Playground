import { io } from 'socket.io-client';
import {
  ACTS,
  BALANCE,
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

const $ = (id) => document.getElementById(id);

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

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

    // Preload Blender 5.3 sculpted PBR .glb models & seamless PBR textures immediately
    const maxAniso = this.sceneMgr.renderer.capabilities.getMaxAnisotropy?.() || 8;
    loadGameAssets(maxAniso).then((assets) => {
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
    this._renderActor = null;
    this.matchTime = 0;
    this.renderTime = 0; // Continuous smooth 60–144 FPS clock phase-locked to server matchTime!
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
    this.legendVisible = true;
    this.pingMs = 0;
    this.fps = 60;
    this._fpsAccum = 0;
    this._fpsFrames = 0;
    this._lastFrameTs = performance.now();
    this._inputSendTimer = 0;
    this._trackTimer = 0;
    this._swarmTrackTimer = 0;
    this._kickTimer = 0;
    this._captionTimer = 0;
    this._bannerTimer = 0;
    this._radarEntries = [];
    this._radarPool = [];
    this._soloRole = ROLES.TURTLE;

    // Input controller
    this.input = new InputManager(this.canvas, {
      isPlaying: () => this.screen === 'playing' && !this._anyModalOpen(),
      isEggMode: () =>
        this.screen === 'playing' &&
        this.myActor?.role === ROLES.TURTLE &&
        this.myActor?.state === TURTLE_STATE.EGG,
      shouldLockPointer: () =>
        this.screen === 'playing' && !this.myActor?.isSpectating && !this._anyModalOpen(),
      onHatchTap: () => this._onHatchTap(),
      onInteract: () => this._onInteract(),
      onAbility: () => this._onAbility(),
      onAttack: () => this._onAttack(),
      onChirp: (id, loud) => this._sendChirp(id, loud),
      onPtt: (active) => this.voice.setPtt(active),
      onToggleLegend: () => {
        this.legendVisible = !this.legendVisible;
        $('hud-controls-legend')?.classList.toggle('collapsed', !this.legendVisible);
      },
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

    const urlQuality = new URLSearchParams(window.location.search).get('quality');
    if (urlQuality === 'ultra' || urlQuality === 'balanced' || urlQuality === 'laptop') {
      this.sceneMgr.setQuality(urlQuality);
      if ($('opt-quality')) $('opt-quality').value = urlQuality;
    }

    window.addEventListener('resize', () => {
      this.sceneMgr.resize();
      this._syncTouchVisibility();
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

  _syncTouchVisibility() {
    // Only show touch joysticks on real touch devices during active non-spectating gameplay!
    const showTouch =
      this.screen === 'playing' &&
      this.input.isTouchDevice &&
      !this.myActor?.isSpectating &&
      this.myActor?.state !== TURTLE_STATE.EGG;
    $('touch-controls').classList.toggle('hidden', !showTouch);
    this._syncTouchRoleButtons();
  }

  _syncTouchRoleButtons() {
    const isPred = this.myRole !== ROLES.TURTLE;
    const blendBtn = $('tbtn-blend');
    const tuckBtn = $('tbtn-tuck');
    const primBtn = $('tbtn-primary');
    const diveBtn = $('tbtn-dive');
    const intBtn = $('tbtn-interact');
    if (!blendBtn || !primBtn) return;

    if (isPred) {
      blendBtn.innerHTML = 'ABILITY';
      tuckBtn.classList.add('hidden');
      primBtn.innerHTML = this.myRole === ROLES.SEAGULL ? 'DIVE<br />GRAB' : 'GRAB';
      diveBtn.innerHTML = this.myRole === ROLES.SEAGULL ? 'CLIMB' : 'SPRINT';
      intBtn.innerHTML = this.myRole === ROLES.RACCOON ? 'FLUSH' : 'SWAP';
    } else {
      blendBtn.innerHTML = 'CAMO';
      tuckBtn.classList.remove('hidden');
      primBtn.innerHTML = 'SPRINT';
      diveBtn.innerHTML = 'DIVE';
      intBtn.innerHTML = 'FLIP';
    }
  }

  _anyModalOpen() {
    return ['modal-solo', 'modal-join', 'modal-guide', 'modal-settings'].some(
      (id) => !$(id).classList.contains('hidden')
    );
  }

  _closeAllModals() {
    ['modal-solo', 'modal-join', 'modal-guide', 'modal-settings'].forEach((id) => $(id).classList.add('hidden'));
  }

  _playerName() {
    return ($('player-name-input').value || '').trim() || 'Hatchling';
  }

  _resetMenuPreview() {
    this.sceneMgr.setBiome(this.menuBiome);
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

    this._syncTouchVisibility();
  }

  _populateFieldGuide() {
    const grid = $('field-guide-grid');
    grid.innerHTML = FIELD_GUIDE_ANIMALS.map(
      (a) => `
      <article class="guide-card">
        <span class="latin">${escapeHtml(a.latin)}</span>
        <h3>${escapeHtml(a.name)}</h3>
        <p><strong>Habitat:</strong> ${escapeHtml(a.zone)}</p>
        <p>${escapeHtml(a.summary)}</p>
        <p><strong>Controls:</strong> ${escapeHtml(a.controls)}</p>
      </article>`
    ).join('');
  }

  _bindUI() {
    const unlockAudio = () => this.sound.unlock();
    document.addEventListener('pointerdown', unlockAudio, { once: true });
    document.addEventListener('keydown', unlockAudio, { once: true });

    // Close modals with Escape or backdrop click
    window.addEventListener('keydown', (e) => {
      if (e.code === 'Escape' && this._anyModalOpen()) {
        this._closeAllModals();
      }
    });
    document.querySelectorAll('.modal').forEach((modal) => {
      modal.addEventListener('click', (e) => {
        if (e.target === modal) modal.classList.add('hidden');
      });
    });

    // Start menu biome preview chips
    document.querySelectorAll('.biome-chip').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.biome-chip').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        this.menuBiome = btn.dataset.biome;
        this._resetMenuPreview();
      });
    });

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
      const nextVol = muted ? 0 : 0.8;
      this.sound.setVolume(nextVol);
      $('btn-hud-sound').textContent = muted ? 'MUTE' : 'SFX';
      $('opt-vol').value = String(Math.round(nextVol * 100));
      $('opt-vol-val').textContent = String(Math.round(nextVol * 100));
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
        if (res?.error) {
          const tip = $('lan-tip-text');
          if (tip) tip.textContent = res.error;
        }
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
      const v = Number(e.target.value);
      $('opt-vol-val').textContent = String(v);
      this.sound.setVolume(v / 100);
      $('btn-hud-sound').textContent = v <= 5 ? 'MUTE' : 'SFX';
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

    // Mobile Touch Joystick & Role-Adaptive Action Buttons
    this.input.attachJoystickElement($('touch-joystick'), $('touch-knob'));

    // Blend / Ability button (toggle for Turtle camo, press for Predator ability)
    $('tbtn-blend').addEventListener('pointerdown', (e) => {
      e.preventDefault();
      if (this.myRole !== ROLES.TURTLE) {
        this._onAbility();
      } else {
        this.input.touchButtons.blend = !this.input.touchButtons.blend;
        $('tbtn-blend').classList.toggle('active', this.input.touchButtons.blend);
      }
    });

    // Tuck button (toggle for Turtles so right thumb remains free to look!)
    $('tbtn-tuck').addEventListener('pointerdown', (e) => {
      e.preventDefault();
      this.input.touchButtons.tuck = !this.input.touchButtons.tuck;
      $('tbtn-tuck').classList.toggle('active', this.input.touchButtons.tuck);
    });

    // Primary button: Sprint for Turtles, Grab/Dive-Attack for Predators!
    const primEl = $('tbtn-primary');
    primEl.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      if (this.myRole !== ROLES.TURTLE) {
        this.input.touchButtons.attack = true;
        this._onAttack();
      } else {
        this.input.touchButtons.sprint = true;
      }
      primEl.classList.add('active');
    });
    const primUp = () => {
      this.input.touchButtons.attack = false;
      this.input.touchButtons.sprint = false;
      primEl.classList.remove('active');
    };
    primEl.addEventListener('pointerup', primUp);
    primEl.addEventListener('pointercancel', primUp);

    // Dive / Fly / Sprint button
    const diveEl = $('tbtn-dive');
    diveEl.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      if (this.myRole === ROLES.TURTLE || this.myRole === ROLES.SEAGULL) {
        this.input.touchButtons.dive = true;
      } else {
        this.input.touchButtons.sprint = true;
      }
      diveEl.classList.add('active');
    });
    const diveUp = () => {
      this.input.touchButtons.dive = false;
      this.input.touchButtons.sprint = false;
      diveEl.classList.remove('active');
    };
    diveEl.addEventListener('pointerup', diveUp);
    diveEl.addEventListener('pointercancel', diveUp);

    $('tbtn-interact').addEventListener('pointerdown', (e) => {
      e.preventDefault();
      this._onInteract();
    });

    // Toggle Gyro ON/OFF cleanly!
    $('tbtn-gyro').addEventListener('click', async () => {
      if (this.input.gyroEnabled) {
        this.input.disableGyro();
        $('tbtn-gyro').classList.remove('active');
        this._showCaption('[Gyro Steering Off]');
      } else {
        const ok = await this.input.enableGyro();
        $('tbtn-gyro').classList.toggle('active', ok);
        this._showCaption(ok ? '[Gyro Steering On]' : '[Gyro Requires HTTPS Phone]');
      }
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
              <strong>${escapeHtml(rm.code)}</strong> · ${escapeHtml(rm.hostName)}
              <div class="muted-copy">${Number(rm.playerCount)} players · ${escapeHtml(String(rm.biome).replace(/_/g, ' '))}</div>
            </div>
            <button class="btn btn-secondary btn-sm" data-quick-join="${escapeHtml(rm.code)}">Join</button>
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
        .map((it) => `<option value="${escapeHtml(it.address)}">${escapeHtml(it.address)} (${escapeHtml(it.name)})</option>`)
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

      // Actually disable host-only controls for guests (not just opacity!)
      const hostPanel = $('host-settings-panel');
      hostPanel.style.opacity = this.isHost ? '1' : '0.6';
      hostPanel.querySelectorAll('select, input').forEach((el) => {
        el.disabled = !this.isHost;
      });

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
            <span>${escapeHtml(p.name)} ${p.isHost ? '· Host' : ''}</span>
            <span class="badge ${p.ready ? 'ready' : ''}">
              ${escapeHtml(p.preferredRole)} ${p.ready ? '✓' : ''}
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
      this.renderTime = this.matchTime;
      this.actId = snap.actId || 1;
      this.friends = snap.friends || [];
      this.activeLanterns = [false, false, false];
      this.fogActive = false;
      this._radarEntries = [];
      this._bannerTimer = 0;
      this._captionTimer = 0;
      $('director-banner').classList.add('hidden');
      $('captions-box').classList.add('hidden');

      this.sceneMgr.setBiome(snap.biome);
      this.beach.build(this.layout, snap.biome);
      this.predatorModels.setSoftCrab(Boolean(snap.settings?.softCrab || $('opt-soft-crab').checked));

      // CRITICAL FIX: Properly initialize SwarmEngine with server seed & totalTurtles BEFORE overlaying
      // initial snapshot so ALL 800-1,500 turtles have valid speed/timer/quirk/phase (ZERO frozen swarm!)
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
        carrying: false,
        diving: false,
        burrowed: false,
        surfSwapReady: false,
      };
      this._renderActor = { ...this.myActor };
      this.input.yaw = this.myActor.yaw;
      this.input.pitch = 0.08;
      this.input.touchButtons.blend = false;
      this.input.touchButtons.tuck = false;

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
      // Gently lock continuous renderTime toward authoritative server matchTime (no 30 Hz freeze!)
      const drift = st.t - this.renderTime;
      if (Math.abs(drift) > 0.35) this.renderTime = st.t;
      else this.renderTime += drift * 0.25;

      this.actId = st.act;
      this.sunlineZ = st.sunZ;
      this.fogActive = st.fog;
      this.activeLanterns = st.lanterns || [false, false, false];
      this.remotePredators = st.predators || [];
      this.aiPreds = st.aiPreds || [];
      this.seaLion = st.seaLion || null;
      this.friends = st.friends || [];

      if (st.me) {
        const prevState = this.myActor?.state;
        this.myActor = { ...this.myActor, ...st.me };
        this.myRole = st.me.role;
        const isPred = this.myRole !== ROLES.TURTLE;
        $('hud-turtle-meters').classList.toggle('hidden', isPred);
        $('hud-pred-meters').classList.toggle('hidden', !isPred);
        if (prevState !== this.myActor.state) {
          this._syncTouchVisibility();
        }
      }

      // Smooth rolling-slice swarm reconciliation (handles stride 7 with yaw/100 & y/10!)
      if (st.slice) {
        const stride = st.sliceStride || 6;
        const yawDiv = stride >= 7 ? 100 : 10;
        for (let k = 0; k < st.slice.length; k += stride) {
          const id = st.slice[k];
          if (id < 0 || id >= this.swarm.count || id === this.myTurtleId) continue;
          const sx = st.slice[k + 1] / 10;
          const sz = st.slice[k + 2] / 10;
          const syaw = st.slice[k + 3] / yawDiv;
          // Gentle reconciliation avoids jarring jumps while staying tight with server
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
            this.swarm.y[id] = getBeachHeight(this.swarm.x[id], this.swarm.z[id], this.layout) + 0.35 + this.swarm.stackY[id];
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
      this._syncTouchVisibility();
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
      // Avoid double audio slapback for our own local chirp
      if (ev.actorId !== this.myId) {
        this.sound.playChirp(ev.chirpId, ev.loud, ev.x, ev.z);
      }
      this.vfx.spawnRipple(ev.x, ev.z, ev.loud ? 160 : 60, ev.loud ? 0xd98a3c : 0x4ca89f, this.layout);
      this._pushRadarPing(ev.x, ev.z, ev.loud ? '#d98a3c' : '#4ca89f');
    } else if (ev.type === 'noise_ripple') {
      this.vfx.spawnRipple(ev.x, ev.z, Math.min(220, ev.radius * 0.45), ev.loud ? 0xc95f4a : 0xd98a3c, this.layout);
      this._pushRadarPing(ev.x, ev.z, '#c95f4a');
      this._showCaption('[Loud Sound Rippling Across Sand]');
    } else if (ev.type === 'predator_telegraph') {
      // Readable danger warning: pulsing warm ring + directional swoosh/rumble!
      this.sound.playTelegraphWarning(ev.role, ev.x, ev.z);
      this.vfx.spawnRipple(ev.x, ev.z, ev.role === ROLES.SEAGULL ? 52 : 38, 0xe86c52, this.layout, 0.72);
      if (this.myActor && Math.hypot(ev.x - this.myActor.x, ev.z - this.myActor.z) < 70) {
        this._showCaption(ev.role === ROLES.SEAGULL ? '[GULL SWOOPING! PRESS C TO TUCK!]' : '[SAND TREMOR — CRAB AMBUSH!]');
      }
    } else if (ev.type === 'close_call') {
      this.sound.playCloseCall();
      this.sceneMgr.addShake(0.65);
      const msg =
        ev.kind === 'wave_duck'
          ? '[WAVE DUCKED! +Stamina]'
          : ev.kind === 'tuck_deflect'
            ? '[GULL DEFLECTED BY SHELL TUCK!]'
            : '[CLOSE CALL! +Adrenaline Stamina]';
      this._showCaption(msg);
    } else if (ev.type === 'wave_tumble') {
      this.sound.playSplash(ev.x, ev.z);
      this.sceneMgr.addShake(1.6);
      this.input.rumble(180, 0.5, 0.7);
      this.vfx.spawnSplash(ev.x, getBeachHeight(ev.x, ev.z, this.layout) + 2, ev.z, 22);
      this._showCaption('[TUMBLED BY BREAKER! HOLD SPACE TO DIVE UNDER WAVES!]');
    } else if (ev.type === 'carry_escaped') {
      this.sound.playFlipSuccess();
      this.vfx.spawnSandPuff(ev.x, getBeachHeight(ev.x, ev.z, this.layout) + 2, ev.z, 0xe8d9be, 20);
      if (ev.victimId === this.myId) this._showCaption('[WRIGGLED FREE! RUN!]');
    } else if (ev.type === 'gull_screech') {
      this.sound.playGullScreech(ev.x, ev.z);
      this.vfx.spawnRipple(ev.x, ev.z, 190, 0xf4ede1, this.layout);
      this._showCaption('[Gull Screech — Swarm Scattering!]');
      this._pushRadarPing(ev.x, ev.z, '#f4ede1');
    } else if (ev.type === 'sealion_bark') {
      this.sound.playSeaLionBark(ev.x, ev.z);
      this.vfx.spawnRipple(ev.x, ev.z, 210, 0x89c4d1, this.layout);
      this._showCaption('[Sea Lion Barked — Gulls Retreating!]');
    } else if (ev.type === 'ai_eaten' || ev.type === 'human_grabbed') {
      this.sound.playGrabSnap(ev.x, ev.z);
      this.vfx.spawnSandPuff(ev.x, getBeachHeight(ev.x, ev.z, this.layout) + 2, ev.z, 0xdccbb0, 18);
      if (ev.victimId === this.myId) {
        this.sceneMgr.addShake(2.4);
        this.input.rumble(260, 0.7, 0.9);
        this._showCaption(`[Grabbed by ${ev.predatorRole}! Mash SPACE to wriggle free!]`);
      } else if (ev.penaltyType === 'stuffed' && ev.actorId === this.myId) {
        this._showCaption('[STUFFED! Digesting AI bots — slowed down!]');
      }
    } else if (ev.type === 'grab_miss' && ev.actorId === this.myId) {
      this.vfx.spawnSandPuff(ev.x, getBeachHeight(ev.x, ev.z, this.layout) + 1.5, ev.z, 0xdccbb0, 10);
      if (ev.reason === 'too_high') this._showCaption('[HOLD LMB TO DIVE LOWER BEFORE GRABBING!]');
    } else if (ev.type === 'seaweed_flushed' || ev.type === 'driftwood_flipped') {
      this.vfx.spawnSandPuff(ev.x, getBeachHeight(ev.x, ev.z, this.layout) + 2, ev.z, 0x5c6f52, 16);
    } else if (ev.type === 'role_swapped' && ev.actorId === this.myId) {
      this.myRole = ev.newRole;
      this._updateControlsLegend();
      this._syncTouchVisibility();
    } else if (ev.type === 'friend_flipped') {
      this.sound.playFlipSuccess();
      this._showCaption('[Rescued an upside-down hatchling!]');
    } else if (ev.type === 'hatched' && ev.actorId === this.myId) {
      this.input.rumble(140, 0.5, 0.7);
      this.vfx.spawnSandPuff(ev.x, (this.myActor?.y || 30) + 2, ev.z, 0xe8d9be, 26);
    } else if (ev.type === 'human_escaped' && ev.actorId === this.myId) {
      this.sound.playVictory();
      this._showCaption('[YOU REACHED THE SARGASSUM RAFT!]');
    } else if (ev.type === 'ai_knocked_flip' && ev.victimId === this.myId) {
      this.sceneMgr.addShake(1.8);
      this.input.rumble(200, 0.5, 0.8);
      this._showCaption(`[Flipped by wild ${ev.role}! Tap A/D or SPACE to right yourself!]`);
    }
  }

  _pushRadarPing(tx, tz, color) {
    if (!this.myActor || !this.showSoundRadar) return;
    // Store world (tx, tz) so bearing updates dynamically as player turns camera!
    this._radarEntries.push({ tx, tz, color, life: 1.5, maxLife: 1.5 });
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
      this.sceneMgr.addShake(0.65);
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
      if (this.myActor.state === TURTLE_STATE.EGG || this.myActor.state === TURTLE_STATE.CARRIED) {
        this._onHatchTap();
      }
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
        ? 'W/S Move · A/D Steer · Q/E Orbit · Shift Sprint · F Camo · C Tuck · Space Dive · H Hide'
        : 'WASD Move · Mouse Look · Shift Sprint · F Camo · C Tuck · E Flip · Space Dive · H Hide';
    } else {
      el.textContent =
        this.myRole === ROLES.SEAGULL
          ? 'WASD/Mouse Glide · Space Climb · Hold LMB Stoop-Dive & Grab · Q/RMB Screech'
          : this.myRole === ROLES.CRAB
            ? 'WASD Scuttle · LMB Grab · Q/RMB Burrow · E Swap Shark (Surf)'
            : this.myRole === ROLES.RACCOON
              ? 'WASD Prowl · LMB Grab · Q/RMB Keen Ears · E Flip Kelp/Driftwood/Lantern'
              : 'WASD Swim · LMB Lunge · Q/RMB Electro-Sense';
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

    // Environmental vignette overlay (underwater, danger, dehydrated, burrowed)
    const overlay = $('env-overlay');
    const isUnder = this.myActor?.state === TURTLE_STATE.DIVE;
    overlay.classList.toggle('underwater', isUnder);
    overlay.classList.toggle('danger', this.myActor?.state === TURTLE_STATE.CARRIED);
    overlay.classList.toggle('dehydrated', this.myActor?.role === ROLES.TURTLE && (this.myActor?.hydration ?? 100) < 28);
    overlay.classList.toggle('burrowed', Boolean(this.myActor?.burrowed));

    if (!this.myActor) return;

    // Coastline Journey Progress bar (Nest -385 -> Sargassum Extraction 500)
    const progWrap = $('hud-journey-wrap');
    if (progWrap) {
      const showProg = this.myActor.role === ROLES.TURTLE && !this.myActor.dead && !this.myActor.survived;
      progWrap.classList.toggle('hidden', !showProg);
      if (showProg) {
        const pct = Math.max(0, Math.min(100, ((this.myActor.z - WORLD.NEST_Z) / (WORLD.EXTRACTION_Z - WORLD.NEST_Z)) * 100));
        $('hud-journey-fill').style.width = `${pct.toFixed(1)}%`;
      }
    }

    // Egg Hatch prompt
    const inEgg = this.myActor.role === ROLES.TURTLE && this.myActor.state === TURTLE_STATE.EGG;
    $('egg-prompt').classList.toggle('hidden', !inEgg);
    if (inEgg) {
      $('egg-bar-fill').style.width = `${Math.round((this.myActor.eggProgress || 0) * 100)}%`;
    }

    // Turtle vs Predator meters (incl. Dive Oxygen bar!)
    if (this.myActor.role === ROLES.TURTLE) {
      $('bar-stamina').style.width = `${this.myActor.stamina}%`;
      $('bar-stamina').classList.toggle('exhausted', Boolean(this.myActor.sprintExhausted));
      $('bar-hydration').style.width = `${this.myActor.hydration}%`;
      const oxyRow = $('row-oxygen');
      if (oxyRow) {
        const inSurfZone = this.myActor.z > 140 || this.myActor.diveOxygen < BALANCE.MAX_DIVE_SEC - 0.1;
        oxyRow.classList.toggle('hidden', !inSurfZone);
        $('bar-oxygen').style.width = `${Math.round(((this.myActor.diveOxygen ?? BALANCE.MAX_DIVE_SEC) / BALANCE.MAX_DIVE_SEC) * 100)}%`;
      }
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
              : this.myActor.burrowed
                ? 'BURROWED · AMBUSH READY'
                : this.myActor.abilityCd > 0
                  ? `ABILITY ${this.myActor.abilityCd}s`
                  : 'READY TO HUNT';
    }

    // Contextual top-center prompt (NEVER covers the turtle shell!)
    const ctxEl = $('context-prompt');
    let prompt = '';
    if (this.myActor.state === TURTLE_STATE.CARRIED) {
      prompt = `GRABBED! MASH [SPACE] TO WRIGGLE FREE (${Math.round((this.myActor.carryStruggle || 0) * 100)}%)`;
    } else if (this.myActor.state === TURTLE_STATE.FLIPPED) {
      prompt = `FLIPPED! TAP [A/D] OR [SPACE] TO RIGHT YOURSELF (${Math.round((this.myActor.selfRightProg || 0) * 100)}%)`;
    } else if (this.myActor.surfSwapReady) {
      prompt = 'THE SWARM REACHES THE SURF — PRESS [E] TO BECOME REEF SHARK';
    } else if (this.myActor.role === ROLES.TURTLE && this.myActor.z > 165 && !this.myActor.dead && !this.myActor.survived) {
      prompt = 'SWIM TO THE SARGASSUM KELP RAFT · HOLD [SPACE] TO DIVE UNDER BREAKERS';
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

  _updateSoundRadar(dt) {
    const radarEl = $('sound-radar');
    if (!radarEl || !this.myActor) return;

    for (let i = this._radarEntries.length - 1; i >= 0; i--) {
      this._radarEntries[i].life -= dt;
      if (this._radarEntries[i].life <= 0) this._radarEntries.splice(i, 1);
    }

    // Reuse pooled DOM pip nodes (zero per-frame innerHTML thrashing!)
    while (this._radarPool.length < this._radarEntries.length) {
      const span = document.createElement('span');
      span.className = 'radar-pip';
      radarEl.appendChild(span);
      this._radarPool.push(span);
    }

    for (let i = 0; i < this._radarPool.length; i++) {
      const node = this._radarPool[i];
      if (i < this._radarEntries.length) {
        const p = this._radarEntries[i];
        const dx = p.tx - this.myActor.x;
        const dz = p.tz - this.myActor.z;
        // Corrected bearing sign: right-side sounds appear on the right side of the ring!
        const relAngle = this.input.yaw - Math.atan2(dx, dz);
        const rx = Math.sin(relAngle) * 96;
        const ry = -Math.cos(relAngle) * 96;
        node.style.display = 'block';
        node.style.transform = `translate(${rx.toFixed(1)}px,${ry.toFixed(1)}px)`;
        node.style.background = p.color;
        node.style.opacity = String((p.life / p.maxLife).toFixed(2));
      } else {
        node.style.display = 'none';
      }
    }
  }

  _renderEndScreen(summary) {
    $('end-headline').textContent = summary.turtlesWon
      ? 'The Generation Reaches the Deep'
      : 'The Tide Belongs to the Hunters';
    $('end-stats-line').textContent =
      `${summary.escapedTurtles} of ${summary.totalHumans} human hatchlings escaped (quota ${summary.quotaNeeded}) · ` +
      `${summary.aiEscaped} of ${summary.aiTotal} AI turtles reached the Sargassum raft in ${summary.durationSec}s.`;

    $('btn-rematch').textContent = this.isHost ? 'Next Beach!' : 'Back to Nest';

    $('awards-grid').innerHTML = (summary.awards || [])
      .map(
        (aw, idx) => `
        <div class="award-card" style="animation-delay:${idx * 90}ms">
          <div class="award-title">${escapeHtml(aw.title)}</div>
          <div class="award-winner">${escapeHtml(aw.winner)}</div>
          <div class="award-stat">${escapeHtml(aw.stat)}</div>
        </div>`
      )
      .join('');
  }

  _stepClientPrediction(dt) {
    if (!this.myActor || !this._renderActor) return;
    // Extrapolate local actor smoothly at 60-144 FPS using server velocity + exponential reconciliation!
    const a = this.myActor;
    const r = this._renderActor;

    const predX = a.x + (a.vx || 0) * Math.min(0.05, dt);
    const predZ = a.z + (a.vz || 0) * Math.min(0.05, dt);
    const kPos = 1 - Math.exp(-18 * dt);
    const kYaw = 1 - Math.exp(-18 * dt);

    r.x += (predX - r.x) * kPos;
    r.y += (a.y - r.y) * kPos;
    r.z += (predZ - r.z) * kPos;
    let dy = (a.yaw || 0) - (r.yaw || 0);
    while (dy > Math.PI) dy -= Math.PI * 2;
    while (dy < -Math.PI) dy += Math.PI * 2;
    r.yaw += dy * kYaw;

    // Copy non-positional status fields immediately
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
    r.burrowed = a.burrowed;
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
      const pct = Math.min(100, Math.round(this.voice.lastLevel * 100));
      $('mic-bar-fill').style.width = `${pct}%`;
    }

    if (this._bannerTimer > 0) {
      this._bannerTimer -= dt;
      if (this._bannerTimer <= 0) $('director-banner').classList.add('hidden');
    }
    if (this._captionTimer > 0) {
      this._captionTimer -= dt;
      if (this._captionTimer <= 0) $('captions-box').classList.add('hidden');
    }

    if (this.screen === 'menu') {
      this.swarm.step(dt, sec, this.layout, { resolveObstacles: false });
      this.beach.update(sec, dt, -540, [false, false, false]);
      this.swarmRenderer.syncFromSwarm(this.swarm, sec, this.layout, -1);
      this.sceneMgr.updateMenuCamera(sec, this.layout, dt);
      const wave = getWaveState(sec, 0);
      this.vfx.updateAmbient(sec, dt, this.sceneMgr.camPos, wave);
      this.vfx.update(dt);
      this.sound.update(sec, dt, { zone: 'dry_sand', distToShore: 320 });
    } else if (this.screen === 'lobby') {
      this.beach.update(sec, dt, -540, [true, false, false]);
      this.swarmRenderer.updateLobbyEggs(sec);
      this.sceneMgr.updateLobbyCamera(sec, this.layout.nests[1], this.layout, dt);
      this.sound.update(sec, dt, { zone: 'nest', distToShore: 550 });
    } else if (this.screen === 'playing' && this.myActor) {
      // Smooth continuous renderTime (ZERO 30 Hz freeze/stutter across animations & waves!)
      this.renderTime += dt;
      const tNow = this.renderTime;

      // Sample & send input at rock-steady 30 Hz (drift-free accumulator!)
      const inp = this.input.sample(dt);
      this._inputSendTimer += dt;
      if (this._inputSendTimer >= 1 / 30) {
        this._inputSendTimer -= 1 / 30;
        if (this._inputSendTimer > 0.1) this._inputSendTimer = 0;
        this.socket.emit('player_input', inp);
      }

      this._stepClientPrediction(dt);
      const visActor = this._renderActor || this.myActor;

      // Advance local swarm smoothly between rolling-slice reconciliations
      this.swarm.step(dt, tNow, this.layout, { resolveObstacles: true });
      this.beach.update(tNow, dt, this.sunlineZ, this.activeLanterns);
      this.sceneMgr.setFogBoost(this.fogActive, dt);

      // Stamp player flipper tracks & tactile sand-spray kicks!
      this._trackTimer += dt;
      this._kickTimer += dt;
      const turtleMoving =
        visActor.role === ROLES.TURTLE &&
        (visActor.state === TURTLE_STATE.CRAWL ||
          visActor.state === TURTLE_STATE.SPRINT ||
          visActor.state === TURTLE_STATE.CLIMB);
      const turtleSwimming =
        visActor.role === ROLES.TURTLE && visActor.state === TURTLE_STATE.SWIM;

      if (turtleMoving && this._trackTimer > 0.13) {
        this._trackTimer = 0;
        this.beach.stampTurtleTrack(visActor.x, visActor.z, visActor.yaw, visActor.state === TURTLE_STATE.SPRINT);
      }
      if ((turtleMoving || turtleSwimming) && this._kickTimer > (visActor.state === TURTLE_STATE.SPRINT ? 0.12 : 0.28)) {
        this._kickTimer = 0;
        this.vfx.spawnFlipperKick(
          visActor.x,
          visActor.y,
          visActor.z,
          visActor.yaw,
          visActor.state === TURTLE_STATE.SPRINT,
          turtleSwimming
        );
      }

      // Stamp rolling nearby swarm flipper trails so the whole boil carves real paths down the dunes!
      this._swarmTrackTimer += dt;
      if (this._swarmTrackTimer > 0.16) {
        this._swarmTrackTimer = 0;
        this.beach.stampSwarmTracks(this.swarm, visActor.x, visActor.z, 12);
      }

      this.swarmRenderer.syncFromSwarm(this.swarm, tNow, this.layout, this.myTurtleId);
      this.swarmRenderer.updateHeroTurtle(visActor, tNow, this.layout);
      this.eggSeq.update(visActor, visActor.eggProgress || 0, tNow);

      const allPreds = [...this.remotePredators, ...this.aiPreds];
      this.predatorModels.sync(allPreds, tNow, this.layout, this.myId);
      this.predatorModels.updateSeaLion(this.seaLion, tNow);

      const wave = getWaveState(tNow, visActor.x);
      this.vfx.updateAmbient(tNow, dt, visActor, wave);
      this.vfx.update(dt);

      const specTarget = this.friends[0] || allPreds[0] || visActor;
      this.sceneMgr.updateGameplayCamera({
        dt,
        time: tNow,
        actor: visActor,
        yaw: this.input.yaw,
        pitch: this.input.pitch,
        layout: this.layout,
        eggMode: visActor.role === ROLES.TURTLE && visActor.state === TURTLE_STATE.EGG,
        spectating: visActor.isSpectating,
        spectatorTarget: specTarget,
      });

      this._updateSoundRadar(dt);

      // Continuous 6-zone 3D audio + dynamic surf ducking!
      this.sound.setListenerPose(visActor.x, visActor.z, this.input.yaw);
      let zone = getSurfaceType(visActor.x, visActor.z, tNow, this.layout);
      if (visActor.role === ROLES.TURTLE && visActor.state === TURTLE_STATE.EGG) zone = 'egg';
      else if (visActor.state === TURTLE_STATE.DIVE || visActor.role === ROLES.SHARK) zone = 'underwater';
      else if (visActor.role === ROLES.SEAGULL || visActor.state === TURTLE_STATE.CARRIED) zone = 'airborne';
      const distShore = Math.max(0, wave.swashZ - visActor.z);
      const actuallyMoving =
        Math.hypot(visActor.vx || 0, visActor.vz || 0) > 2.5 &&
        visActor.state !== TURTLE_STATE.TUCK &&
        visActor.state !== TURTLE_STATE.FLIPPED &&
        !visActor.burrowed;

      this.sound.update(tNow, dt, {
        zone,
        distToShore: distShore,
        voiceSpeaking: this.voice.anyRemoteSpeaking,
        moving: actuallyMoving,
        sprinting: visActor.state === TURTLE_STATE.SPRINT,
        x: visActor.x,
      });

      const remoteMap = new Map();
      for (const f of this.friends) remoteMap.set(f.id, f);
      for (const p of this.remotePredators) remoteMap.set(p.id, p);
      this.voice.updateSpatial({ ...visActor, yaw: this.input.yaw }, remoteMap, true);

      if (this.debugOpen) {
        $('debug-hud').textContent =
          `FPS: ${this.fps} | Ping: ${this.pingMs} ms | Role: ${this.myRole}\n` +
          `Pos: (${visActor.x.toFixed(1)}, ${visActor.y.toFixed(1)}, ${visActor.z.toFixed(1)}) Vel: ${Math.hypot(visActor.vx || 0, visActor.vz || 0).toFixed(1)}\n` +
          `Zone: ${zone} | SwashZ: ${wave.swashZ.toFixed(0)} | SunZ: ${this.sunlineZ}\n` +
          `Swarm: ${this.swarm.count} instanced | Mic SNR: ${this.voice.lastSnrDb.toFixed(1)} dB`;
      }
    }

    this.sceneMgr.render(sec);
    requestAnimationFrame((next) => this._loop(next));
  }
}

window.addEventListener('DOMContentLoaded', () => {
  window.__BOIL_APP__ = new BoilApp();
});
