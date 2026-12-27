import crypto from 'node:crypto';
import {
  BIOMES,
  MODES,
  ROLES,
  PREDATOR_ROLES,
  SWARM_SIZES,
  PROTOCOL_VERSION,
} from '../shared/constants.js';
import { GameSim } from './GameSim.js';

const ROOM_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

function makeRoomCode(existing) {
  for (let tries = 0; tries < 100; tries++) {
    let code = '';
    for (let i = 0; i < 4; i++) {
      code += ROOM_ALPHABET[Math.floor(Math.random() * ROOM_ALPHABET.length)];
    }
    if (!existing.has(code)) return code;
  }
  return Math.floor(1000 + Math.random() * 9000).toString();
}

const SHELL_TINTS = ['amber', 'olive', 'slate', 'kelp', 'coral', 'sand'];

export class RoomManager {
  constructor(io, voiceSignaling = null) {
    this.io = io;
    this.voiceSignaling = voiceSignaling;
    this.rooms = new Map();
    this.socketToRoom = new Map();
    this.sessionToRoom = new Map();
  }

  setVoiceSignaling(vs) {
    this.voiceSignaling = vs;
  }

  listPublicRooms() {
    const out = [];
    for (const room of this.rooms.values()) {
      if (room.isSolo) continue;
      out.push({
        code: room.code,
        hostName: room.players.get(room.hostId)?.name || 'Host',
        playerCount: room.players.size,
        biome: room.settings.biome,
        mode: room.settings.mode,
        inMatch: Boolean(room.sim && room.sim.running),
      });
    }
    return out;
  }

  getRoomBySocket(socketId) {
    const code = this.socketToRoom.get(socketId);
    return code ? this.rooms.get(code) : null;
  }

  _sanitizeName(name, fallback = 'Hatchling') {
    const clean = String(name || fallback).trim().replace(/[^\w\s-]/g, '').slice(0, 16);
    return clean || fallback;
  }

  _defaultSettings(overrides = {}) {
    return {
      biome: BIOMES[overrides.biome] ? overrides.biome : 'florida_moonlight',
      mode: Object.values(MODES).includes(overrides.mode) ? overrides.mode : MODES.CLASSIC,
      swarmSize: SWARM_SIZES.includes(Number(overrides.swarmSize)) ? Number(overrides.swarmSize) : 800,
      voiceDetection: overrides.voiceDetection !== false,
      couchMode: Boolean(overrides.couchMode),
      softCrab: Boolean(overrides.softCrab),
      chaosMode: overrides.chaosMode !== false,
    };
  }

  _createPlayer(socket, name, preferredRole = ROLES.RANDOM, existingToken = null) {
    const token = existingToken || crypto.randomBytes(12).toString('hex');
    return {
      id: socket.id,
      sessionToken: token,
      name: this._sanitizeName(name),
      preferredRole: Object.values(ROLES).includes(preferredRole) ? preferredRole : ROLES.RANDOM,
      assignedRole: ROLES.TURTLE,
      ready: false,
      predatorKarma: 1.0, // Increases +1.5x stacking each round missed Predator
      shellTint: SHELL_TINTS[Math.floor(Math.random() * SHELL_TINTS.length)],
      audioMode: 'headphones',
      cluster: 'A',
      connected: true,
      disconnectTimer: null,
    };
  }

  createRoom(socket, { name, settings, isSolo = false, preferredRole = ROLES.RANDOM } = {}) {
    this.leaveRoom(socket);
    const code = makeRoomCode(this.rooms);
    const player = this._createPlayer(socket, name, preferredRole);
    player.ready = isSolo;

    const room = {
      code,
      hostId: socket.id,
      isSolo: Boolean(isSolo),
      roundNumber: 0,
      settings: this._defaultSettings(settings),
      players: new Map([[socket.id, player]]),
      sim: null,
      lastAwards: null,
      createdAt: Date.now(),
    };

    this.rooms.set(code, room);
    this.socketToRoom.set(socket.id, code);
    this.sessionToRoom.set(player.sessionToken, { code, playerId: socket.id });
    socket.join(code);

    this.emitLobbyState(room);
    return { room, player };
  }

  joinRoom(socket, { code, name, sessionToken, clientVersion } = {}) {
    if (clientVersion && clientVersion !== PROTOCOL_VERSION) {
      return { error: `Version mismatch: Host v${PROTOCOL_VERSION} vs your v${clientVersion}` };
    }
    const cleanCode = String(code || '').trim().toUpperCase();
    const room = this.rooms.get(cleanCode);
    if (!room) return { error: `No beach found for code "${cleanCode}"` };

    // Handle mid-match reconnect via sessionToken
    if (sessionToken) {
      for (const [oldId, p] of room.players.entries()) {
        if (p.sessionToken === sessionToken) {
          if (p.disconnectTimer) clearTimeout(p.disconnectTimer);
          room.players.delete(oldId);
          this.socketToRoom.delete(oldId);
          p.id = socket.id;
          p.connected = true;
          p.disconnectTimer = null;
          room.players.set(socket.id, p);
          if (room.hostId === oldId) room.hostId = socket.id;
          this.socketToRoom.set(socket.id, cleanCode);
          this.sessionToRoom.set(p.sessionToken, { code: cleanCode, playerId: socket.id });
          socket.join(cleanCode);
          if (room.sim && room.sim.running) {
            room.sim.reconnectPlayer(oldId, socket.id);
            socket.emit('match_started', room.sim.getJoinSnapshot(socket.id));
          }
          this.emitLobbyState(room);
          return { room, player: p, reconnected: true };
        }
      }
    }

    if (room.players.size >= 24) {
      return { error: 'Beach is full (max 24 players).' };
    }

    this.leaveRoom(socket);
    const player = this._createPlayer(socket, name);
    room.players.set(socket.id, player);
    this.socketToRoom.set(socket.id, cleanCode);
    this.sessionToRoom.set(player.sessionToken, { code: cleanCode, playerId: socket.id });
    socket.join(cleanCode);

    // Late join during live match
    if (room.sim && room.sim.running) {
      room.sim.handleLateJoin(socket.id, player);
      socket.emit('match_started', room.sim.getJoinSnapshot(socket.id));
    }

    this.emitLobbyState(room);
    return { room, player };
  }

  leaveRoom(socket) {
    const code = this.socketToRoom.get(socket.id);
    if (!code) return;
    const room = this.rooms.get(code);
    this.socketToRoom.delete(socket.id);
    socket.leave(code);
    if (!room) return;

    const player = room.players.get(socket.id);
    if (room.sim && room.sim.running && player) {
      // Explicit leave cleans up immediately
      room.sim.handlePlayerLeave(socket.id);
    }
    if (player && player.disconnectTimer) clearTimeout(player.disconnectTimer);
    if (player) this.sessionToRoom.delete(player.sessionToken);
    room.players.delete(socket.id);

    if (room.players.size === 0) {
      this._destroyRoom(room);
      return;
    }

    if (room.hostId === socket.id) {
      room.hostId = Array.from(room.players.keys())[0];
    }
    this.emitLobbyState(room);
  }

  handleDisconnect(socket) {
    const code = this.socketToRoom.get(socket.id);
    if (!code) return;
    const room = this.rooms.get(code);
    if (!room) return;
    const player = room.players.get(socket.id);
    if (!player) return;

    player.connected = false;
    // In lobby, remove after brief grace; in match, give 20s AI autopilot grace!
    const graceMs = room.sim && room.sim.running ? 20000 : 4000;
    if (room.sim && room.sim.running) {
      room.sim.markPlayerDisconnected(socket.id);
    }
    player.disconnectTimer = setTimeout(() => {
      if (player.connected) return;
      if (room.sim && room.sim.running) {
        room.sim.handlePlayerLeave(socket.id);
      }
      room.players.delete(socket.id);
      this.socketToRoom.delete(socket.id);
      this.sessionToRoom.delete(player.sessionToken);
      if (room.players.size === 0) {
        this._destroyRoom(room);
      } else {
        if (room.hostId === socket.id) {
          room.hostId = Array.from(room.players.keys())[0];
        }
        this.emitLobbyState(room);
      }
    }, graceMs);
    this.emitLobbyState(room);
  }

  _destroyRoom(room) {
    if (room.sim) room.sim.stop();
    if (this.voiceSignaling) this.voiceSignaling.cleanupRoom(room.code);
    for (const p of room.players.values()) {
      this.sessionToRoom.delete(p.sessionToken);
    }
    this.rooms.delete(room.code);
  }

  updateSettings(socket, patch = {}) {
    const room = this.getRoomBySocket(socket.id);
    if (!room || room.hostId !== socket.id) return;
    room.settings = this._defaultSettings({ ...room.settings, ...patch });
    this.emitLobbyState(room);
  }

  updatePlayerLobby(socket, patch = {}) {
    const room = this.getRoomBySocket(socket.id);
    if (!room) return;
    const player = room.players.get(socket.id);
    if (!player) return;
    if (typeof patch.name === 'string') player.name = this._sanitizeName(patch.name, player.name);
    if (typeof patch.ready === 'boolean') player.ready = patch.ready;
    if (Object.values(ROLES).includes(patch.preferredRole)) {
      player.preferredRole = patch.preferredRole;
    }
    if (SHELL_TINTS.includes(patch.shellTint)) player.shellTint = patch.shellTint;
    this.emitLobbyState(room);
  }

  /**
   * Weighted Priority Karma role assignment:
   * Guarantees everyone gets a fair turn as Predator and handles 100% Turtle / 100% Predator edge cases!
   */
  _assignRoles(room) {
    const list = Array.from(room.players.values());
    if (list.length === 1) {
      const p = list[0];
      p.assignedRole = p.preferredRole === ROLES.RANDOM ? ROLES.TURTLE : p.preferredRole;
      return;
    }

    if (room.settings.mode === MODES.COOP) {
      for (const p of list) {
        p.assignedRole = ROLES.TURTLE;
      }
      return;
    }

    const wantedPred = list.filter((p) => PREDATOR_ROLES.includes(p.preferredRole));
    const wantedTurtle = list.filter((p) => p.preferredRole === ROLES.TURTLE);
    const flex = list.filter((p) => p.preferredRole === ROLES.RANDOM);

    // 100% picked Turtle Only -> smoothly launch Nature's Wrath Co-op PvE!
    if (wantedPred.length === 0 && flex.length === 0) {
      for (const p of list) p.assignedRole = ROLES.TURTLE;
      return;
    }

    // Desired predator count (~3:1 Turtle:Predator ratio, minimum 1)
    const predCount = Math.max(1, Math.min(list.length - 1, Math.round(list.length / 3.5)));

    // Sort predator candidates deterministically with precomputed tie-breakers
    const tie = new Map(list.map((p) => [p.id, Math.random() * 0.4]));
    const candidates = [...wantedPred, ...flex, ...wantedTurtle].sort((a, b) => {
      const aPref = PREDATOR_ROLES.includes(a.preferredRole) ? 2 : a.preferredRole === ROLES.RANDOM ? 1 : 0;
      const bPref = PREDATOR_ROLES.includes(b.preferredRole) ? 2 : b.preferredRole === ROLES.RANDOM ? 1 : 0;
      if (aPref !== bPref) return bPref - aPref;
      return (b.predatorKarma + tie.get(b.id)) - (a.predatorKarma + tie.get(a.id));
    });

    const chosenPreds = new Set(candidates.slice(0, predCount).map((p) => p.id));
    let predSlotIdx = 0;

    for (const p of list) {
      if (chosenPreds.has(p.id)) {
        // Reef shark can be chosen directly if user explicitly requested, or swapped in at surf
        if (PREDATOR_ROLES.includes(p.preferredRole)) {
          p.assignedRole = p.preferredRole;
        } else {
          // Rotate active beach predators (Gull -> Crab -> Raccoon)
          const starterPreds = [ROLES.SEAGULL, ROLES.CRAB, ROLES.RACCOON];
          p.assignedRole = starterPreds[predSlotIdx % starterPreds.length];
        }
        predSlotIdx++;
        p.predatorKarma = 1.0; // Reset karma
      } else {
        p.assignedRole = ROLES.TURTLE;
        p.predatorKarma = Math.min(6.0, p.predatorKarma * 1.5); // Boost next round!
      }
    }
  }

  startMatch(socket, { overrideRole = null } = {}) {
    const room = this.getRoomBySocket(socket.id);
    if (!room) return { error: 'Not in a room' };
    if (room.hostId !== socket.id) return { error: 'Only host can start the hatch' };

    if (room.sim) {
      room.sim.stop();
      room.sim = null;
    }

    room.roundNumber++;
    this._assignRoles(room);

    // Optional explicit solo role pick
    if (overrideRole && room.players.size === 1 && Object.values(ROLES).includes(overrideRole)) {
      const soloPlayer = Array.from(room.players.values())[0];
      soloPlayer.assignedRole = overrideRole === ROLES.RANDOM ? ROLES.TURTLE : overrideRole;
    }

    const seed = ((Date.now() ^ (room.roundNumber * 2654435761)) >>> 0) || 42;
    room.sim = new GameSim({
      io: this.io,
      room,
      seed,
      onMatchEnd: (summary) => {
        room.lastAwards = summary;
        for (const p of room.players.values()) p.ready = false;
        this.io.to(room.code).emit('match_ended', summary);
        this.emitLobbyState(room);
      },
    });
    room.sim.start();

    // Send personalized initial snapshot per player (zero leaked enemy info!)
    for (const p of room.players.values()) {
      this.io.to(p.id).emit('match_started', room.sim.getJoinSnapshot(p.id));
    }
    this.emitLobbyState(room);
    return { ok: true };
  }

  returnToLobby(socket) {
    const room = this.getRoomBySocket(socket.id);
    if (!room) return;
    // Prevent dead/spectating non-hosts from kicking everyone else mid-match!
    if (room.sim && room.hostId !== socket.id) {
      socket.emit('returned_to_lobby');
      return;
    }
    if (room.hostId === socket.id && room.sim) {
      room.sim.stop();
      room.sim = null;
    }
    this.io.to(room.code).emit('returned_to_lobby');
    this.emitLobbyState(room);
  }

  emitLobbyState(room) {
    const players = Array.from(room.players.values()).map((p) => ({
      id: p.id,
      name: p.name,
      preferredRole: p.preferredRole,
      assignedRole: p.assignedRole,
      ready: p.ready,
      shellTint: p.shellTint,
      audioMode: p.audioMode,
      cluster: p.cluster,
      connected: p.connected,
      isHost: p.id === room.hostId,
      predatorKarma: Number(p.predatorKarma.toFixed(1)),
    }));
    this.io.to(room.code).emit('lobby_state', {
      code: room.code,
      hostId: room.hostId,
      isSolo: room.isSolo,
      roundNumber: room.roundNumber,
      settings: room.settings,
      players,
      inMatch: Boolean(room.sim && room.sim.running),
      protocolVersion: PROTOCOL_VERSION,
    });
  }
}
