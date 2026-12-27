import { startHotelTunnel } from './hotelTunnel.js';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { Server as SocketIOServer } from 'socket.io';
import QRCode from 'qrcode';
import { ensureLanCertificates } from './certGen.js';
import { RoomManager } from './RoomManager.js';
import { VoiceSignaling } from './VoiceSignaling.js';
import { PROTOCOL_VERSION } from '../shared/constants.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_DIST_DIR = path.resolve(__dirname, '../dist');

export const VIRTUAL_IFACE_RE =
  /(docker|br-|veth|vmnet|vbox|wsl|vEthernet|hyper-v|loopback|zerotier|hamachi|radmin|lo$|tun|tap|utun|wg|tailscale|virbr)/i;

export function getLanIPv4Candidates() {
  const ifaces = os.networkInterfaces();
  const preferred = [];
  const secondary = [];
  for (const [name, list] of Object.entries(ifaces)) {
    if (!Array.isArray(list)) continue;
    for (const addr of list) {
      if (addr.family !== 'IPv4' || addr.internal) continue;
      if (addr.address.startsWith('169.254.')) continue; // link-local dead IP
      if (VIRTUAL_IFACE_RE.test(name)) {
        secondary.push({ name, address: addr.address });
      } else {
        preferred.push({ name, address: addr.address });
      }
    }
  }
  return [...preferred, ...secondary];
}

/**
 * Creates a fully wired THE BOIL Express 5 + Socket.IO + auto-HTTPS LAN server.
 * Exported cleanly so integration & E2E tests can mount ephemeral ports without side effects.
 */
export function createBoilServer({
  httpPort = Number(process.env.PORT || 3000),
  httpsPort = Number(process.env.HTTPS_PORT || 3443),
  enableHttps = process.env.ENABLE_HTTPS !== '0',
  distDir = DEFAULT_DIST_DIR,
  certDir = undefined,
  openTunnel = startHotelTunnel,
} = {}) {
  const app = express();
  app.use(express.json());

  const httpServer = http.createServer(app);
  const lanCandidates = getLanIPv4Candidates();
  const certs = enableHttps ? ensureLanCertificates(lanCandidates.map((c) => c.address), certDir) : null;
  const httpsServer = certs ? https.createServer({ key: certs.key, cert: certs.cert }, app) : null;

  const io = new SocketIOServer({
    cors: { origin: true, credentials: true },
    pingInterval: 10000,
    pingTimeout: 20000,
  });

  io.attach(httpServer);
  if (httpsServer) io.attach(httpsServer);

  const roomManager = new RoomManager(io);
  const voiceSignaling = new VoiceSignaling(io, roomManager);
  roomManager.setVoiceSignaling(voiceSignaling);

  function actualHttpPort() {
    const addr = httpServer.address();
    return addr && typeof addr === 'object' ? addr.port : httpPort;
  }

  function actualHttpsPort() {
    if (!httpsServer) return null;
    const addr = httpsServer.address();
    return addr && typeof addr === 'object' ? addr.port : httpsPort;
  }

  async function buildLanInfo(requestedIp = null, roomCode = '') {
    const candidates = getLanIPv4Candidates();
    const primaryIp =
      candidates.find((c) => c.address === requestedIp)?.address ||
      candidates[0]?.address ||
      '127.0.0.1';
    const cleanCode = typeof roomCode === 'string' ? roomCode.trim().toUpperCase() : '';
    const queryStr = cleanCode ? `?join=${encodeURIComponent(cleanCode)}` : '';

    const curHttpPort = actualHttpPort();
    const curHttpsPort = actualHttpsPort();
    const httpUrl = `http://${primaryIp}:${curHttpPort}/${queryStr}`;
    const httpsUrl = curHttpsPort ? `https://${primaryIp}:${curHttpsPort}/${queryStr}` : null;

    const qrHttp = await QRCode.toDataURL(httpUrl, {
      margin: 1,
      width: 220,
      color: { dark: '#07111a', light: '#f4ede1' },
    });
    const qrHttps = httpsUrl
      ? await QRCode.toDataURL(httpsUrl, {
          margin: 1,
          width: 220,
          color: { dark: '#07111a', light: '#f4ede1' },
        })
      : null;

    return {
      protocolVersion: PROTOCOL_VERSION,
      primaryIp,
      interfaces: candidates,
      httpPort: curHttpPort,
      httpsPort: curHttpsPort,
      httpUrl,
      httpsUrl,
      qrHttp,
      qrHttps,
      rooms: roomManager.listPublicRooms(),
      tips: {
        micNote: httpsUrl
          ? 'Scan the HTTPS QR on phones to unlock Microphone & Gyroscope (tap Advanced → Proceed once for local self-signed cert).'
          : 'HTTPS cert unavailable — phones can still join HTTP Couch Mode (Chirp wheel + touch controls).',
        apNote: 'On dorm/hotel guest Wi-Fi with AP isolation, switch everyone onto one phone or laptop hotspot.',
      },
    };
  }

  app.get('/api/lan-info', async (req, res) => {
    try {
      const info = await buildLanInfo(req.query.ip, req.query.room);
      res.json(info);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get('/api/rooms', (_req, res) => {
    res.json({ rooms: roomManager.listPublicRooms() });
  });

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, protocolVersion: PROTOCOL_VERSION, https: Boolean(httpsServer) });
  });

  app.get('/download/the-boil.zip', (_req, res) => {
    const zipPath = path.resolve(__dirname, '../the-boil.zip');
    if (!fs.existsSync(zipPath)) return res.status(404).send('Zip archive not built yet.');
    res.download(zipPath, 'the-boil.zip');
  });

  // Serve built production client
  if (distDir && fs.existsSync(distDir)) {
    app.use(express.static(distDir));
    // Express 5 safe fallback (never use app.get('*'))
    app.use((req, res, next) => {
      if (req.path.startsWith('/api') || req.path.startsWith('/socket.io')) return next();
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  let hotel;
  function stopHotel() {
    hotel?.controller.abort();
    hotel = null;
  }

  io.on('connection', (socket) => {
    voiceSignaling.attachSocket(socket);
    socket.on('disconnecting', () => {
      if (hotel?.room.hostId === socket.id) stopHotel();
    });

    socket.on('hotel_wifi', async (request, cb) => {
      if (typeof cb !== 'function') return;
      const room = roomManager.rooms.get(roomManager.socketToRoom.get(socket.id));
      const { address, headers } = socket.handshake;
      const local = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(address);
      const protocol = socket.handshake.secure ? 'https' : 'http';
      if (!local || headers['x-forwarded-for'] || headers['cf-connecting-ip'] ||
          !/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(headers.host) ||
          headers.origin !== protocol + '://' + headers.host || room?.hostId !== socket.id) {
        return cb({ error: 'Open the game on localhost as the beach host.' });
      }
      if (hotel && hotel.room !== room) return cb({ error: 'Another beach is using Hotel Wi-Fi.' });
      if (!request?.enabled) {
        stopHotel();
        return cb({ stopped: true });
      }
      if (!hotel) {
        const controller = new AbortController();
        const current = { room, controller };
        hotel = current;
        current.ready = openTunnel('http://127.0.0.1:' + actualHttpPort(), controller.signal, () => {
          if (hotel !== current) return;
          hotel = null;
          io.to(room.hostId).emit('hotel_closed');
        });
      }
      const current = hotel;
      try {
        const url = (await current.ready) + '/?join=' + encodeURIComponent(room.code);
        const qr = await QRCode.toDataURL(url, { width: 384, margin: 4 });
        if (hotel !== current) return cb({ stopped: true });
        cb({ url, qr });
      } catch (error) {
        if (hotel === current) stopHotel();
        cb({ error: error.message });
      }
    });

    socket.on('get_lan_info', async (payload, cb) => {
      if (typeof cb !== 'function') return;
      try {
        if (hotel && roomManager.socketToRoom.get(socket.id) === hotel.room.code &&
            socket.handshake.headers.host?.endsWith('.trycloudflare.com')) {
          const current = hotel;
          const url = (await current.ready) + '/?join=' + encodeURIComponent(current.room.code);
          return cb({ publicInvite: { url, qr: await QRCode.toDataURL(url, { width: 384 }) } });
        }
        cb(await buildLanInfo(payload?.ip, payload?.room));
      } catch (err) {
        cb({ error: err.message });
      }
    });

    socket.on('get_rooms', (_payload, cb) => {
      if (typeof cb === 'function') cb({ rooms: roomManager.listPublicRooms() });
    });

    socket.on('create_room', (payload, cb) => {
      const { room, player } = roomManager.createRoom(socket, payload || {});
      if (typeof cb === 'function') {
        cb({ ok: true, code: room.code, sessionToken: player.sessionToken, playerId: socket.id });
      }
    });

    socket.on('join_room', (payload, cb) => {
      const res = roomManager.joinRoom(socket, payload || {});
      if (res.error) {
        if (typeof cb === 'function') cb({ error: res.error });
        return;
      }
      if (typeof cb === 'function') {
        cb({
          ok: true,
          code: res.room.code,
          sessionToken: res.player.sessionToken,
          playerId: socket.id,
          reconnected: Boolean(res.reconnected),
        });
      }
    });

    socket.on('leave_room', () => {
      if (hotel?.room.hostId === socket.id) stopHotel();
      roomManager.leaveRoom(socket);
    });
    socket.on('update_settings', (patch) => roomManager.updateSettings(socket, patch));
    socket.on('update_player', (patch) => roomManager.updatePlayerLobby(socket, patch));

    socket.on('start_match', (payload, cb) => {
      const res = roomManager.startMatch(socket, payload || {});
      if (typeof cb === 'function') cb(res);
    });

    socket.on('return_to_lobby', () => roomManager.returnToLobby(socket));

    socket.on('player_input', (inp) => {
      const room = roomManager.getRoomBySocket(socket.id);
      if (room?.sim?.running) room.sim.receiveInput(socket.id, inp);
    });

    socket.on('player_action', (payload) => {
      const room = roomManager.getRoomBySocket(socket.id);
      if (room?.sim?.running) room.sim.handleAction(socket.id, payload);
    });

    socket.on('ping_check', (ts, cb) => {
      if (typeof cb === 'function') cb(ts);
    });

    socket.on('disconnect', () => {
      roomManager.handleDisconnect(socket);
    });
  });

  async function listen(host = '0.0.0.0') {
    await new Promise((resolve) => httpServer.listen(httpPort, host, resolve));
    if (httpsServer) {
      await new Promise((resolve) => httpsServer.listen(httpsPort, host, resolve));
    }
    return {
      httpPort: actualHttpPort(),
      httpsPort: actualHttpsPort(),
      primaryIp: lanCandidates[0]?.address || '127.0.0.1',
    };
  }

  async function close() {
    stopHotel();
    for (const room of Array.from(roomManager.rooms.values())) {
      if (room.sim) room.sim.stop();
      for (const p of room.players.values()) {
        if (p.disconnectTimer) clearTimeout(p.disconnectTimer);
      }
    }
    roomManager.rooms.clear();
    io.disconnectSockets(true);
    await new Promise((resolve) => io.close(() => resolve()));
    if (httpServer.listening) {
      httpServer.closeAllConnections?.();
      await new Promise((resolve) => httpServer.close(() => resolve()));
    }
    if (httpsServer && httpsServer.listening) {
      httpsServer.closeAllConnections?.();
      await new Promise((resolve) => httpsServer.close(() => resolve()));
    }
  }

  return { app, httpServer, httpsServer, io, roomManager, voiceSignaling, listen, close };
}

// Auto-start only when run directly as CLI entrypoint
const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const srv = createBoilServer();
  const shutdown = () => {
    srv.close().finally(() => process.exit(0));
    setTimeout(() => process.exit(0), 1500).unref();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  srv.listen('0.0.0.0').then(({ httpPort, httpsPort, primaryIp }) => {
    console.log(`\n🐢  THE BOIL LAN Server listening:`);
    console.log(`    HTTP  (PC/Fallback):  http://${primaryIp}:${httpPort}`);
    if (httpsPort) {
      console.log(`    HTTPS (Phone Mic):    https://${primaryIp}:${httpsPort}`);
    }
    console.log(`    Local Browser:        http://localhost:${httpPort}\n`);
  });
}
