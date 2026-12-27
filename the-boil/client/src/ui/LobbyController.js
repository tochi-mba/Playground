import { FIELD_GUIDE_ANIMALS, PROTOCOL_VERSION, ROLES } from '@shared/constants.js';

const $ = (id) => document.getElementById(id);

export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Manages Start Menu, Solo Role Picker, Join Nearby Beach, Nest Lobby,
 * LAN QR / Interface Picker, Voice Calibration, Field Guide, Settings Modal,
 * and Mobile Touch button bindings.
 */
export class LobbyController {
  constructor(app) {
    this.app = app;
    this.lanInfo = null;
    this.qrMode = 'https';
    this.selectedIfaceIp = null;
    this.myReady = false;
  }

  init() {
    this._populateFieldGuide();
    this._bindUI();
    this._checkUrlJoinParam();
  }

  anyModalOpen() {
    return ['modal-solo', 'modal-join', 'modal-guide', 'modal-settings'].some(
      (id) => !$(id).classList.contains('hidden')
    );
  }

  closeAllModals() {
    ['modal-solo', 'modal-join', 'modal-guide', 'modal-settings'].forEach((id) =>
      $(id).classList.add('hidden')
    );
  }

  playerName() {
    return ($('player-name-input').value || '').trim() || 'Hatchling';
  }

  _populateFieldGuide() {
    const grid = $('field-guide-grid');
    const touchControls = {
      turtle: 'Drag on the left to move and on the right to look. Push farther to sprint. Stay near two turtles to save stamina. Tap Camo to blend in, Tuck to shield yourself or Flip to help a friend. Hold Dive under waves. Tap repeatedly to escape a grab.',
      seagull: 'Steer with the left thumb. Hold Dive Grab to swoop and auto-snatch, then Climb for another pass. Screech scatters the swarm.',
      crab: 'Move sideways for extra speed. Tap Burrow on dry sand to sense footsteps. Wait 1.25s for a longer Grab.',
      raccoon: 'Listen for rustling. Use seaweed or driftwood for a speed boost, then Grab to pounce.',
      shark: 'Steer with the left thumb. Sense reveals movement in the water. Hold Dive and tap Lunge to breach and catch divers. Ride crests for a speed boost.',
    };
    grid.innerHTML = FIELD_GUIDE_ANIMALS.map(
      (a) => `
      <article class="guide-card">
        <span class="latin">${escapeHtml(a.latin)}</span>
        <h3>${escapeHtml(a.name)}</h3>
        <p><strong>Habitat:</strong> ${escapeHtml(a.zone)}</p>
        <p>${escapeHtml(a.summary)}</p>
        <p><strong>Controls:</strong> ${escapeHtml(this.app.input.isTouchDevice ? touchControls[a.id] ?? a.controls : a.controls)}</p>
      </article>`
    ).join('');
  }

  _bindUI() {
    const app = this.app;
    const unlockAudio = () => app.sound.unlock();
    document.addEventListener('pointerdown', unlockAudio, { once: true });
    document.addEventListener('keydown', unlockAudio, { once: true });

    window.addEventListener('keydown', (e) => {
      if (e.code === 'Escape' && this.anyModalOpen()) this.closeAllModals();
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
        app.menuBiome = btn.dataset.biome;
        app._resetMenuPreview();
      });
    });

    $('btn-solo').addEventListener('click', () => {
      app.sound.unlock();
      $('modal-solo').classList.remove('hidden');
    });

    document.querySelectorAll('[data-solo-role]').forEach((btn) => {
      btn.addEventListener('click', () => {
        $('modal-solo').classList.add('hidden');
        this.startSolo(btn.dataset.soloRole);
      });
    });

    $('btn-host').addEventListener('click', () => {
      app.sound.unlock();
      app.socket.emit(
        'create_room',
        { name: this.playerName(), settings: { biome: app.menuBiome, chaosMode: true } },
        (res) => {
          if (res?.ok) {
            app.myId = res.playerId;
            app.roomCode = res.code;
            app.sessionToken = res.sessionToken;
            app.isHost = true;
            app._setScreen('lobby');
            this.fetchLanInfo();
          }
        }
      );
    });

    $('btn-join').addEventListener('click', () => {
      app.sound.unlock();
      $('join-error').textContent = '';
      $('modal-join').classList.remove('hidden');
      this.refreshRoomsList();
    });
    $('btn-refresh-rooms').addEventListener('click', () => this.refreshRoomsList());
    $('btn-join-submit').addEventListener('click', () => {
      const code = ($('join-code-input').value || '').trim().toUpperCase();
      if (code.length < 4) {
        $('join-error').textContent = 'Enter a 4-character beach code.';
        return;
      }
      this.joinRoomByCode(code);
    });

    $('btn-field-guide').addEventListener('click', () => $('modal-guide').classList.remove('hidden'));
    $('btn-settings').addEventListener('click', () => $('modal-settings').classList.remove('hidden'));
    $('btn-hud-settings').addEventListener('click', () => {
      app.input.resetTouch?.();
      $('modal-settings').classList.remove('hidden');
    });
    if (app.input.isTouchDevice && document.fullscreenEnabled) {
      const button = $('btn-landscape');
      button.classList.remove('hidden');
      button.addEventListener('click', async () => {
        if (document.fullscreenElement) return document.exitFullscreen();
        try {
          await document.documentElement.requestFullscreen();
          await screen.orientation?.lock?.('landscape');
        } catch {
          app.hud.showCaption('Turn your phone sideways for landscape');
        }
      });
      document.addEventListener('fullscreenchange', () => {
        button.textContent = document.fullscreenElement ? 'Exit full' : 'Full screen';
      });
    }
    $('btn-hud-sound').addEventListener('click', () => {
      const muted = app.sound.volume > 0.05;
      const nextVol = muted ? 0 : 0.8;
      app.sound.setVolume(nextVol);
      $('btn-hud-sound').textContent = muted ? 'MUTE' : 'SFX';
      $('opt-vol').value = String(Math.round(nextVol * 100));
      $('opt-vol-val').textContent = String(Math.round(nextVol * 100));
    });

    document.querySelectorAll('[data-close]').forEach((btn) => {
      btn.addEventListener('click', () => $(btn.dataset.close).classList.add('hidden'));
    });

    // Lobby actions
    $('btn-leave-lobby').addEventListener('click', () => {
      this.setHotel(null);
      app.socket.emit('leave_room');
      app.roomCode = null;
      app._setScreen('menu');
    });
    $('btn-ready').addEventListener('click', () => {
      this.myReady = !this.myReady;
      $('btn-ready').textContent = this.myReady ? 'Ready ✓' : 'Ready Up';
      app.socket.emit('update_player', { ready: this.myReady });
    });
    $('btn-start-match').addEventListener('click', () => {
      app.socket.emit('start_match', {}, (res) => {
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
        app.socket.emit('update_player', { preferredRole: btn.dataset.role });
      });
    });

    const pushHostSettings = () => {
      if (!app.isHost) return;
      app.socket.emit('update_settings', {
        mode: $('setting-mode').value,
        biome: $('setting-biome').value,
        swarmSize: Number($('setting-swarm').value),
        chaosMode: $('setting-chaos') ? $('setting-chaos').checked : true,
        voiceDetection: $('setting-voice-detect').checked,
        softCrab: $('setting-soft-crab').checked,
      });
      app.predatorModels.setSoftCrab($('setting-soft-crab').checked);
    };
    ['setting-mode', 'setting-biome', 'setting-swarm', 'setting-chaos', 'setting-voice-detect', 'setting-soft-crab'].forEach(
      (id) => {
        $(id)?.addEventListener('change', pushHostSettings);
      }
    );

    const hotelButton = $('hotel-wifi');
    hotelButton.addEventListener('click', () => {
      if (!app.socket.connected) return;
      const enabled = !this.hotel;
      const code = app.roomCode;
      hotelButton.disabled = true;
      $('hotel-status').textContent = enabled ? 'Creating a public invite…' : 'Closing public invite…';
      app.socket.timeout(35000).emit('hotel_wifi', { enabled }, (err, result) => {
        hotelButton.disabled = false;
        if (code !== app.roomCode) return;
        if (err || result?.error) {
          $('hotel-status').textContent = result?.error || 'Connection timed out. Try again.';
          return;
        }
        this.setHotel(result.stopped ? null : result);
      });
    });
    app.socket.on('hotel_closed', () => this.setHotel(null, 'Hotel Wi-Fi disconnected. Try again.'));
    app.socket.on('disconnect', () => this.setHotel(null));
    $('copy-invite').addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText($('lan-url-text').textContent);
        $('copy-invite').textContent = 'Copied!';
      } catch {
        $('hotel-status').textContent = 'Press and hold the link to copy it.';
      }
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
      this.fetchLanInfo();
    });

    // Voice controls in lobby
    $('btn-enable-mic').addEventListener('click', async () => {
      const ok = await app.voice.enableMic();
      $('mic-status-text').textContent = ok ? 'Mic active (AGC off)' : app.voice.micError;
      if (ok && app.lobbyState) app.voice.syncPeers(app.lobbyState.players, app.myId);
    });
    $('btn-calibrate-mic').addEventListener('click', async () => {
      $('mic-status-text').textContent = 'Listening to room silence (3s)...';
      const floor = await app.voice.calibrateNoiseFloor(3.0);
      $('mic-status-text').textContent = `Noise floor set (${floor.toFixed(0)} dB)`;
    });
    $('audio-mode-select').addEventListener('change', (e) => app.voice.setConfig({ audioMode: e.target.value }));
    $('cluster-select').addEventListener('change', (e) => app.voice.setConfig({ cluster: e.target.value }));
    $('toggle-ptt').addEventListener('change', (e) => app.voice.setConfig({ usePtt: e.target.checked }));

    // HUD chirp buttons
    document.querySelectorAll('.chirp-btn').forEach((btn) => {
      let downAt = 0;
      btn.addEventListener('pointerdown', () => {
        downAt = Date.now();
      });
      btn.addEventListener('pointerup', () => {
        app._sendChirp(Number(btn.dataset.chirp), Date.now() - downAt > 260);
      });
    });

    // Spectator & End screen buttons
    $('btn-spirit-chirp').addEventListener('click', () => {
      app.socket.emit('player_action', {
        type: 'chirp',
        chirpId: 3,
        loud: true,
        x: app.sceneMgr.camLook.x,
        z: app.sceneMgr.camLook.z,
      });
      app.hud.showCaption('[Ocean Spirit: Decoy Chirp Sent]');
    });
    $('btn-return-lobby').addEventListener('click', () => app.socket.emit('return_to_lobby'));
    $('btn-rematch').addEventListener('click', () => {
      if (app.isHost) {
        app.socket.emit('start_match', { overrideRole: app.lobbyState?.isSolo ? app.myRole : null });
      } else {
        app._setScreen('lobby');
      }
    });
    $('btn-end-lobby').addEventListener('click', () => app._setScreen('lobby'));
    $('btn-end-menu').addEventListener('click', () => {
      this.setHotel(null);
      app.socket.emit('leave_room');
      app._setScreen('menu');
    });

    // Settings / Comfort controls
    $('opt-quality').addEventListener('change', (e) => app.sceneMgr.setQuality(e.target.value));
    $('opt-fov').addEventListener('input', (e) => {
      $('opt-fov-val').textContent = e.target.value;
      app.sceneMgr.setFov(Number(e.target.value));
    });
    $('opt-bob').addEventListener('input', (e) => {
      $('opt-bob-val').textContent = e.target.value;
      app.sceneMgr.cameraBob = Number(e.target.value) / 100;
    });
    $('opt-vol').addEventListener('input', (e) => {
      const v = Number(e.target.value);
      $('opt-vol-val').textContent = String(v);
      app.sound.setVolume(v / 100);
      $('btn-hud-sound').textContent = v <= 5 ? 'MUTE' : 'SFX';
    });
    $('opt-rumble').addEventListener('input', (e) => {
      $('opt-rumble-val').textContent = e.target.value;
      app.input.rumbleScale = Number(e.target.value) / 100;
    });
    $('opt-trackpad').addEventListener('change', (e) => {
      app.input.trackpadMode = e.target.checked;
      app.hud.updateControlsLegend();
    });
    $('opt-soft-crab').addEventListener('change', (e) => app.predatorModels.setSoftCrab(e.target.checked));
    $('opt-spiderverse')?.addEventListener('change', (e) => {
      const on = e.target.checked;
      app.sceneMgr.setSpiderVerse(on);
      app.swarmRenderer.setSpiderVerse(on);
      app.predatorModels.setSpiderVerse(on);
    });
    $('opt-sound-radar').addEventListener('change', (e) => {
      app.hud.showSoundRadar = e.target.checked;
      $('sound-radar').classList.toggle('hidden', !e.target.checked);
    });
    $('btn-recenter-gyro').addEventListener('click', () => app.input.recenterGyro());
    $('btn-settings-leave').addEventListener('click', () => {
      $('modal-settings').classList.add('hidden');
      this.setHotel(null);
      app.socket.emit('leave_room');
      app._setScreen('menu');
    });

    this._bindTouchControls();
  }

  _bindTouchControls() {
    const app = this.app;
    app.input.attachJoystickElement($('touch-joystick'), $('touch-knob'));

    $('tbtn-blend').addEventListener('pointerdown', (e) => {
      e.preventDefault();
      if (app.myRole !== ROLES.TURTLE) {
        app._onAbility();
      } else {
        app.input.touchButtons.blend = !app.input.touchButtons.blend;
        $('tbtn-blend').classList.toggle('active', app.input.touchButtons.blend);
      }
    });

    $('tbtn-tuck').addEventListener('pointerdown', (e) => {
      e.preventDefault();
      app.input.touchButtons.tuck = !app.input.touchButtons.tuck;
      $('tbtn-tuck').classList.toggle('active', app.input.touchButtons.tuck);
    });

    const primEl = $('tbtn-primary');
    primEl.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      if (app.myRole !== ROLES.TURTLE) {
        app.input.touchButtons.attack = true;
        app._onAttack();
      } else {
        app.input.touchButtons.sprint = true;
      }
      primEl.setPointerCapture(e.pointerId);
      primEl.classList.add('active');
    });
    const primUp = () => {
      if (app.myRole !== ROLES.TURTLE && app.input.touchButtons.attack) app._onAttackRelease();
      app.input.touchButtons.attack = false;
      if (app.myRole === ROLES.TURTLE) app.input.touchButtons.sprint = false;
      primEl.classList.remove('active');
    };
    primEl.addEventListener('pointerup', primUp);
    primEl.addEventListener('pointercancel', primUp);

    const diveEl = $('tbtn-dive');
    diveEl.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      if (app.myRole === ROLES.TURTLE || app.myRole === ROLES.SEAGULL || app.myRole === ROLES.SHARK) {
        app.input.touchButtons.dive = true;
      } else {
        app.input.touchButtons.sprint = true;
      }
      diveEl.setPointerCapture(e.pointerId);
      diveEl.classList.add('active');
    });
    const diveUp = () => {
      app.input.touchButtons.dive = false;
      app.input.touchButtons.sprint = primEl.classList.contains('active') && app.myRole === ROLES.TURTLE;
      diveEl.classList.remove('active');
    };
    diveEl.addEventListener('pointerup', diveUp);
    diveEl.addEventListener('pointercancel', diveUp);

    $('tbtn-interact').addEventListener('pointerdown', (e) => {
      e.preventDefault();
      app._onInteract();
    });

    $('tbtn-gyro').addEventListener('click', async () => {
      if (app.input.gyroEnabled) {
        app.input.disableGyro();
        $('tbtn-gyro').classList.remove('active');
        app.hud.showCaption('[Gyro Steering Off]');
      } else {
        const ok = await app.input.enableGyro();
        $('tbtn-gyro').classList.toggle('active', ok);
        app.hud.showCaption(ok ? '[Gyro Steering On]' : '[Gyro Requires HTTPS Phone]');
      }
    });
  }

  startSolo(role = ROLES.TURTLE) {
    const app = this.app;
    app._soloRole = role;
    const chaosOn = $('setting-chaos') ? $('setting-chaos').checked : true;
    app.socket.emit(
      'create_room',
      {
        name: this.playerName(),
        isSolo: true,
        preferredRole: role,
        settings: { biome: app.menuBiome, swarmSize: 800, mode: 'classic', chaosMode: chaosOn },
      },
      (res) => {
        if (!res?.ok) return;
        app.myId = res.playerId;
        app.roomCode = res.code;
        app.sessionToken = res.sessionToken;
        app.isHost = true;
        app.socket.emit('start_match', { overrideRole: role });
      }
    );
  }

  joinRoomByCode(code) {
    const app = this.app;
    app.socket.emit(
      'join_room',
      { code, name: this.playerName(), clientVersion: PROTOCOL_VERSION },
      (res) => {
        if (res?.error) {
          $('join-error').textContent = res.error;
          return;
        }
        app.myId = res.playerId;
        app.roomCode = res.code;
        app.sessionToken = res.sessionToken;
        app.isHost = false;
        $('modal-join').classList.add('hidden');
        if (app.screen === 'menu') app._setScreen('lobby');
        this.fetchLanInfo();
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

  async refreshRoomsList() {
    const app = this.app;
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
        b.addEventListener('click', () => this.joinRoomByCode(b.dataset.quickJoin));
      });
    };
    if (app.socket.connected) {
      app.socket.emit('get_rooms', {}, (data) => render(data));
      return;
    }
    try {
      const r = await fetch('/api/rooms');
      render(await r.json());
    } catch {}
  }

  applyLobbyState(state) {
    const app = this.app;
    app.lobbyState = state;
    app.isHost = state.hostId === app.socket.id;
    const localHost = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
    $('hotel-wifi').classList.toggle('hidden', !app.isHost || !localHost);
    if (this.hotel && state.code !== app.roomCode) this.setHotel(null);
    const localPlayer = state.players.find(player => player.id === app.socket.id);
    this.myReady = Boolean(localPlayer?.ready);
    $('btn-ready').textContent = this.myReady ? 'Ready ✓' : 'Ready Up';
    $('lobby-code').textContent = state.code;
    $('lobby-player-count').textContent = `${state.players.length} ${state.players.length === 1 ? 'player' : 'players'}`;
    $('btn-start-match').classList.toggle('hidden', !app.isHost);

    const hostPanel = $('host-settings-panel');
    hostPanel.style.opacity = app.isHost ? '1' : '0.6';
    hostPanel.querySelectorAll('select, input').forEach((el) => {
      el.disabled = !app.isHost;
    });

    if (state.settings) {
      $('setting-mode').value = state.settings.mode;
      $('setting-biome').value = state.settings.biome;
      $('setting-swarm').value = String(state.settings.swarmSize);
      if ($('setting-chaos')) $('setting-chaos').checked = state.settings.chaosMode !== false;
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

    if (app.screen === 'lobby') {
      if (app.sceneMgr.biome.id !== state.settings.biome) {
        app.sceneMgr.setBiome(state.settings.biome);
        app.vfx.setBiome(state.settings.biome);
        app.swarmRenderer.setBiome(state.settings.biome);
        app.beach.build(app.layout, state.settings.biome);
      }
      app.swarmRenderer.showLobbyEggs(state.players, app.layout.nests[1], app.layout);
      app.voice.syncPeers(state.players, app.myId);
    }
  }

  _applyLanInfo(info) {
    if (!info || info.error) return;
    if (info.publicInvite) return this.setHotel(info.publicInvite);
    this.lanInfo = info;
    const sel = $('lan-iface-select');
    if (sel.options.length === 0 && info.interfaces) {
      sel.innerHTML = info.interfaces
        .map(
          (it) =>
            `<option value="${escapeHtml(it.address)}">${escapeHtml(it.address)} (${escapeHtml(it.name)})</option>`
        )
        .join('');
    }
    $('lan-tip-text').textContent = info.tips?.micNote || '';
    this._renderQr();
  }

  async fetchLanInfo() {
    const app = this.app;
    const payload = { room: app.roomCode || '', ip: this.selectedIfaceIp || null };
    if (app.socket.connected) {
      app.socket.emit('get_lan_info', payload, (info) => this._applyLanInfo(info));
      return;
    }
    try {
      const qs = new URLSearchParams();
      if (app.roomCode) qs.set('room', app.roomCode);
      if (this.selectedIfaceIp) qs.set('ip', this.selectedIfaceIp);
      const r = await fetch(`/api/lan-info?${qs.toString()}`);
      this._applyLanInfo(await r.json());
    } catch {}
  }

  setHotel(invite, message = '') {
    this.hotel = invite;
    $('hotel-wifi').textContent = invite ? 'Stop Hotel Wi-Fi' : 'Hotel Wi-Fi';
    $('hotel-wifi').setAttribute('aria-pressed', String(Boolean(invite)));
    $('hotel-status').textContent = invite ? 'Public invite active.' : message;
    $('lan-iface-select').classList.toggle('hidden', Boolean(invite));
    document.querySelector('.qr-toggle').classList.toggle('hidden', Boolean(invite));
    $('lan-tip-text').classList.toggle('hidden', Boolean(invite));
    $('copy-invite').classList.toggle('hidden', !invite);
    $('copy-invite').textContent = 'Copy link';
    this._renderQr();
  }

  _renderQr() {
    if (this.hotel) {
      $('lan-qr-img').src = this.hotel.qr;
      $('lan-url-text').textContent = this.hotel.url;
      return;
    }
    if (!this.lanInfo) return;
    const useHttps = this.qrMode === 'https' && Boolean(this.lanInfo.qrHttps);
    $('lan-qr-img').src = useHttps ? this.lanInfo.qrHttps : this.lanInfo.qrHttp;
    $('lan-url-text').textContent = useHttps ? this.lanInfo.httpsUrl : this.lanInfo.httpUrl;
  }
}
