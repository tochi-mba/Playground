/**
 * WebRTC proximity voice signaling + host-side cross-mic bleed suppression
 * + hardware flatline detection (anti-mute cheese).
 */
export class VoiceSignaling {
  constructor(io, roomManager) {
    this.io = io;
    this.roomManager = roomManager;
    // Per-room recent mic peaks for cross-mic correlated bleed suppression: roomCode -> Array
    this.recentPeaks = new Map();
    // Per-socket flatline tracking
    this.micMeta = new Map(); // socketId -> { audioMode, cluster, level, snr, muted, flatlineSec, lastTs }
  }

  attachSocket(socket) {
    this.micMeta.set(socket.id, {
      audioMode: 'headphones',
      cluster: 'A',
      level: 0,
      snr: 0,
      muted: false,
      flatlineSec: 0,
      lastTs: Date.now(),
    });

    socket.on('voice_config', (cfg = {}) => {
      const meta = this.micMeta.get(socket.id);
      if (!meta) return;
      if (['headphones', 'couch', 'nomic'].includes(cfg.audioMode)) {
        meta.audioMode = cfg.audioMode;
      }
      if (typeof cfg.cluster === 'string' && cfg.cluster.length > 0 && cfg.cluster.length <= 16) {
        meta.cluster = cfg.cluster;
      }
      meta.muted = Boolean(cfg.muted);
      const room = this.roomManager.getRoomBySocket(socket.id);
      if (room) {
        const player = room.players.get(socket.id);
        if (player) {
          player.audioMode = meta.audioMode;
          player.cluster = meta.cluster;
          this.roomManager.emitLobbyState(room);
        }
      }
    });

    socket.on('rtc_offer', ({ targetId, sdp }) => {
      if (!targetId || !sdp) return;
      const room = this.roomManager.getRoomBySocket(socket.id);
      if (!room || !room.players.has(targetId)) return;
      this.io.to(targetId).emit('rtc_offer', { fromId: socket.id, sdp });
    });

    socket.on('rtc_answer', ({ targetId, sdp }) => {
      if (!targetId || !sdp) return;
      const room = this.roomManager.getRoomBySocket(socket.id);
      if (!room || !room.players.has(targetId)) return;
      this.io.to(targetId).emit('rtc_answer', { fromId: socket.id, sdp });
    });

    socket.on('rtc_ice', ({ targetId, candidate }) => {
      if (!targetId || !candidate) return;
      const room = this.roomManager.getRoomBySocket(socket.id);
      if (!room || !room.players.has(targetId)) return;
      this.io.to(targetId).emit('rtc_ice', { fromId: socket.id, candidate });
    });

    socket.on('voice_level', (payload = {}) => {
      const room = this.roomManager.getRoomBySocket(socket.id);
      const meta = this.micMeta.get(socket.id);
      if (!meta) return;

      const now = Date.now();
      const dt = Math.min(1, Math.max(0.01, (now - meta.lastTs) / 1000));
      meta.lastTs = now;

      const rawLevel = Math.max(0, Math.min(1, Number(payload.level) || 0));
      const snrDb = Math.max(0, Math.min(60, Number(payload.snrDb) || 0));
      const isFlatline = Boolean(payload.flatline) && meta.audioMode !== 'nomic';

      if (isFlatline && rawLevel === 0) {
        meta.flatlineSec += dt;
      } else {
        meta.flatlineSec = 0;
      }

      meta.level = rawLevel;
      meta.snr = snrDb;

      // Restore audioMode/cluster from RoomManager if socket reconnected
      if (room) {
        const p = room.players.get(socket.id);
        if (p) {
          if (p.audioMode) meta.audioMode = p.audioMode;
          if (p.cluster) meta.cluster = p.cluster;
        }
      }

      if (!room || !room.sim || !room.sim.running) {
        // Still echo mic state inside The Nest Lobby for live voice bars
        if (room) {
          this.io.to(room.code).emit('lobby_voice_meter', {
            id: socket.id,
            level: rawLevel,
            snrDb,
          });
        }
        return;
      }

      // Cross-Mic Correlated Bleed Suppression for players in the same physical room cluster
      const cluster = meta.cluster || 'A';
      let roomPeaks = this.recentPeaks.get(room.code);
      if (!roomPeaks) {
        roomPeaks = [];
        this.recentPeaks.set(room.code, roomPeaks);
      }
      // Prune peaks older than 90 ms
      while (roomPeaks.length > 0 && now - roomPeaks[0].ts > 90) {
        roomPeaks.shift();
      }

      let suppressedAsBleed = false;
      if (snrDb >= 10 && meta.audioMode !== 'nomic') {
        for (let i = roomPeaks.length - 1; i >= 0; i--) {
          const p = roomPeaks[i];
          if (p.socketId !== socket.id && p.cluster === cluster && now - p.ts <= 50) {
            if (p.snrDb > snrDb + 5.5) {
              suppressedAsBleed = true;
              break;
            }
          }
        }
      }

      if (!suppressedAsBleed && snrDb >= 12) {
        roomPeaks.push({ socketId: socket.id, cluster, snrDb, ts: now });
      }

      const effectiveSnr = suppressedAsBleed ? Math.min(snrDb, 4) : snrDb;
      room.sim.reportVoiceActivity(socket.id, {
        level: rawLevel,
        snrDb: effectiveSnr,
        suppressedAsBleed,
        flatlineSec: meta.flatlineSec,
        audioMode: meta.audioMode,
      });
    });

    socket.on('disconnect', () => {
      this.micMeta.delete(socket.id);
    });
  }

  cleanupRoom(roomCode) {
    this.recentPeaks.delete(roomCode);
  }
}
