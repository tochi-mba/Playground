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
const DIST_DIR = path.resolve(__dirname, '../dist');
const HTTP_PORT = Number(process.env.PORT || 3000);
const HTTPS_PORT = Number(process.env.HTTPS_PORT || 3443);

const VIRTUAL_IFACE_RE = /(docker|br-|veth|vmnet|vbox|wsl|lo$|tun|tap|utun|wg|tailscale|virbr)/i;

function getLanIPv4Candidates() {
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

const app = express();
app.use(express.json());

const httpServer = http.createServer(app);
const lanCandidates = getLanIPv4Candidates();
const certs = ensureLanCertificates(lanCandidates.map((c) => c.address));
const httpsServer = certs ? https.createServer({ key: certs.key, cert: certs.cert }, app) : null;

const io = new SocketIOServer({
  cors: { origin: true, credentials: true },
  pingInterval: 10000,
  pingTimeout: 20000, // Resilient against mesh Wi-Fi roaming drops!
});

io.attach(httpServer);
if (httpsServer) io.attach(httpsServer);

const roomManager = new RoomManager(io);
const voiceSignaling = new VoiceSignaling(io, roomManager);
roomManager.setVoiceSignaling(voiceSignaling);

async function buildLanInfo(requestedIp = null, roomCode = '') {
  const candidates = getLanIPv4Candidates();
  const primaryIp =
    candidates.find((c) => c.address === requestedIp)?.address ||
    candidates[0]?.address ||
    '127.0.0.1';
  const cleanCode = typeof roomCode === 'string' ? roomCode.trim().toUpperCase() : '';
  const queryStr = cleanCode ? `?join=${encodeURIComponent(cleanCode)}` : '';

  const httpUrl = `http://${primaryIp}:${HTTP_PORT}/${queryStr}`;
  const httpsUrl = httpsServer ? `https://${primaryIp}:${HTTPS_PORT}/${queryStr}` : null;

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
    httpPort: HTTP_PORT,
    httpsPort: httpsServer ? HTTPS_PORT : null,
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

// API: LAN info + QR codes for zero-friction phone joining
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
if (fs.existsSync(DIST_DIR)) {
  app.use(express.static(DIST_DIR));
  // Express 5 safe fallback (never use app.get('*'))
  app.use((req, res, next) => {
    if (req.path.startsWith('/api') || req.path.startsWith('/socket.io')) return next();
    res.sendFile(path.join(DIST_DIR, 'index.html'));
  });
}

// Socket.IO gameplay + lobby + voice handlers
io.on('connection', (socket) => {
  voiceSignaling.attachSocket(socket);

  socket.on('get_lan_info', async (payload, cb) => {
    if (typeof cb !== 'function') return;
    try {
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

  socket.on('leave_room', () => roomManager.leaveRoom(socket));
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

httpServer.listen(HTTP_PORT, '0.0.0.0', () => {
  const primary = lanCandidates[0]?.address || '127.0.0.1';
  console.log(`\n🐢  THE BOIL LAN Server listening:`);
  console.log(`    HTTP  (PC/Fallback):  http://${primary}:${HTTP_PORT}`);
  if (httpsServer) {
    httpsServer.listen(HTTPS_PORT, '0.0.0.0', () => {
      console.log(`    HTTPS (Phone Mic):    https://${primary}:${HTTPS_PORT}`);
      console.log(`    Local Browser:        http://localhost:${HTTP_PORT}\n`);
    });
  } else {
    console.log(`    Local Browser:        http://localhost:${HTTP_PORT}\n`);
  }
});
