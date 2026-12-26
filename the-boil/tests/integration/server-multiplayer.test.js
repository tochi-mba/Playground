import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { io as ioc } from 'socket.io-client';
import { createBoilServer } from '../../server/index.js';
import { PROTOCOL_VERSION, ROLES } from '../../shared/constants.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DIST_DIR = path.resolve(__dirname, '../../dist');

describe('Integration: real Express 5 + Socket.IO LAN server & 3-client match flow', () => {
  let srv;
  let baseUrl;

  before(async () => {
    srv = createBoilServer({ httpPort: 0, enableHttps: false, distDir: DIST_DIR });
    const { httpPort } = await srv.listen('127.0.0.1');
    baseUrl = `http://127.0.0.1:${httpPort}`;
  });

  after(async () => {
    if (srv) await srv.close();
  });

  it('serves /api/health, /api/rooms, /api/lan-info (with QR), and Express 5 SPA fallback', async () => {
    const health = await fetch(`${baseUrl}/api/health`).then((r) => r.json());
    assert.equal(health.ok, true);
    assert.equal(health.protocolVersion, PROTOCOL_VERSION);

    const rooms = await fetch(`${baseUrl}/api/rooms`).then((r) => r.json());
    assert.ok(Array.isArray(rooms.rooms));

    const lan = await fetch(`${baseUrl}/api/lan-info?room=ABCD`).then((r) => r.json());
    assert.ok(lan.httpUrl.includes('?join=ABCD'));
    assert.ok(lan.qrHttp.startsWith('data:image/png;base64,'));

    // Built static client & Blender GLB assets return HTTP 200
    const htmlRes = await fetch(`${baseUrl}/`);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.ok(html.includes('THE BOIL'));

    const glbRes = await fetch(`${baseUrl}/models/hatchling_hero.glb`);
    assert.equal(glbRes.status, 200);
    const glbBuf = Buffer.from(await glbRes.arrayBuffer());
    assert.equal(glbBuf.subarray(0, 4).toString('ascii'), 'glTF');
  });

  it('runs a full 3-client lobby -> start -> live ticks (anti-ESP) -> reconnect -> return to lobby flow', async () => {
    const c1 = ioc(baseUrl, { transports: ['websocket'] });
    const c2 = ioc(baseUrl, { transports: ['websocket'] });
    const c3 = ioc(baseUrl, { transports: ['websocket'] });

    try {
      await Promise.all([
        new Promise((r) => c1.once('connect', r)),
        new Promise((r) => c2.once('connect', r)),
        new Promise((r) => c3.once('connect', r)),
      ]);

      const created = await new Promise((r) =>
        c1.emit('create_room', { name: 'HostTurtle', preferredRole: ROLES.TURTLE, settings: { swarmSize: 250 } }, r)
      );
      assert.ok(created.ok && created.code.length === 4);

      const j2 = await new Promise((r) =>
        c2.emit('join_room', { code: created.code, name: 'FriendTurtle', clientVersion: PROTOCOL_VERSION }, r)
      );
      const j3 = await new Promise((r) =>
        c3.emit('join_room', { code: created.code, name: 'HunterGull', clientVersion: PROTOCOL_VERSION }, r)
      );
      assert.ok(j2.ok && j3.ok);

      c2.emit('update_player', { preferredRole: ROLES.TURTLE, ready: true });
      c3.emit('update_player', { preferredRole: ROLES.SEAGULL, ready: true });
      await new Promise((r) => setTimeout(r, 80));

      const startedP = Promise.all([
        new Promise((r) => c1.once('match_started', r)),
        new Promise((r) => c2.once('match_started', r)),
        new Promise((r) => c3.once('match_started', r)),
      ]);
      const startRes = await new Promise((r) => c1.emit('start_match', {}, r));
      assert.ok(startRes.ok);
      const [s1, s2, s3] = await startedP;

      assert.equal(s1.totalTurtles, 250);
      assert.equal(s3.myRole, ROLES.SEAGULL);
      assert.equal(s3.myTurtleId, -1);
      assert.equal(s3.friends.length, 0);

      // Send live input + actions and verify tick_state stride-7 rolling slice & anti-ESP
      c1.emit('player_action', { type: 'hatch_tap' });
      c1.emit('player_input', { moveX: 0, moveZ: 1, yaw: 0, sprint: true, seq: 1 });
      c3.emit('player_action', { type: 'ability' });

      const [t1, t3] = await Promise.all([
        new Promise((r) => c1.once('tick_state', r)),
        new Promise((r) => c3.once('tick_state', r)),
      ]);
      assert.equal(t1.sliceStride, 7);
      assert.ok(t1.slice.length > 0 && t1.slice.length % 7 === 0);
      assert.equal(t3.friends.length, 0, 'Predator must receive 0 friends in tick_state');
      assert.equal('isHuman' in t3, false);

      // Reconnect c2 via sessionToken
      const c2Token = j2.sessionToken;
      c2.disconnect();
      await new Promise((r) => setTimeout(r, 50));
      const c2Re = ioc(baseUrl, { transports: ['websocket'] });
      await new Promise((r) => c2Re.once('connect', r));
      const reconRes = await new Promise((r) =>
        c2Re.emit('join_room', { code: created.code, sessionToken: c2Token }, r)
      );
      assert.equal(reconRes.ok, true);
      assert.equal(reconRes.reconnected, true);

      // Host returns everyone to lobby
      const returnedP = new Promise((r) => c3.once('returned_to_lobby', r));
      c1.emit('return_to_lobby');
      await returnedP;

      c2Re.disconnect();
    } finally {
      c1.disconnect();
      c2.disconnect();
      c3.disconnect();
    }
  });
});

it('restricts public invites to the local host, shares one tunnel and cleans up on leave', async () => {
  const tunnels = [];
  const server = createBoilServer({
    httpPort: 0,
    enableHttps: false,
    openTunnel: async (origin, signal) => {
      tunnels.push({ origin, signal });
      return 'https://test.trycloudflare.com';
    },
  });
  const { httpPort } = await server.listen('127.0.0.1');
  const origin = 'http://127.0.0.1:' + httpPort;
  const connect = headers => ioc(origin, { transports: ['websocket'], extraHeaders: { Origin: origin, ...headers } });
  const host = connect();
  const guest = connect();
  const forwarded = connect({ 'X-Forwarded-For': '192.0.2.1' });
  const invite = (socket, enabled = true) => socket.timeout(2500).emitWithAck('hotel_wifi', { enabled });
  try {
    const { code } = await host.timeout(2500).emitWithAck('create_room', { name: 'Host' });
    await guest.timeout(2500).emitWithAck('join_room', { name: 'Guest', code, clientVersion: PROTOCOL_VERSION });
    await forwarded.timeout(2500).emitWithAck('create_room', { name: 'Other' });
    assert.ok((await invite(guest)).error);
    assert.ok((await invite(forwarded)).error);
    assert.equal(tunnels.length, 0);
    const [first, second] = await Promise.all([invite(host), invite(host)]);
    assert.equal(first.url, 'https://test.trycloudflare.com/?join=' + code);
    assert.match(first.qr, /^data:image\/png;base64,/);
    assert.deepEqual(first, second);
    assert.equal(tunnels.length, 1);
    assert.equal(tunnels[0].origin, origin);
    assert.ok((await invite(guest, false)).error);
    assert.equal(tunnels[0].signal.aborted, false);
    assert.ok((await invite(host, false)).stopped);
    assert.equal(tunnels[0].signal.aborted, true);
    await invite(host);
    host.emit('leave_room');
    await host.timeout(2500).emitWithAck('get_rooms', {});
    assert.equal(tunnels[1].signal.aborted, true);
  } finally {
    for (const client of [host, guest, forwarded]) client.close();
    await server.close();
  }
});
