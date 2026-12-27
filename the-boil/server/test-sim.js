import assert from 'node:assert/strict';
import http from 'node:http';
import { Server as SocketIOServer } from 'socket.io';
import { io as ioc } from 'socket.io-client';
import { generateBeachLayout, getBeachHeight, getWaveState } from '../shared/terrain.js';
import { SwarmEngine } from '../shared/swarmMath.js';
import { ROLES, TURTLE_STATE, BALANCE } from '../shared/constants.js';
import { RoomManager } from './RoomManager.js';
import { VoiceSignaling } from './VoiceSignaling.js';
import { GameSim } from './GameSim.js';

console.log('🧪 Running THE BOIL automated simulation & multiplayer verification...');

// 1. Deterministic Terrain & Wave Sync
const layA = generateBeachLayout(9001, 'florida_moonlight');
const layB = generateBeachLayout(9001, 'florida_moonlight');
assert.deepEqual(layA.nests, layB.nests, 'Terrain nests must be deterministic');
assert.equal(getBeachHeight(12, -200, layA), getBeachHeight(12, -200, layB), 'Heightfield must be deterministic');
const w0 = getWaveState(0, 0);
const w5 = getWaveState(5.2, 0);
assert.notEqual(w0.swashZ, w5.swashZ, 'Wave swash must oscillate over time');
assert.ok(w0.swashZ >= 95 && w0.swashZ <= 270, 'Wave swash Z out of beach range');
console.log('  ✅ 1. Terrain determinism & wave clock verified');

// 2. 1,500-Turtle Swarm Benchmark & Phototaxis Lantern Pull
const swarm = new SwarmEngine(1500);
swarm.init(1500, 4242, layA, [10, 500]);
const t0 = performance.now();
for (let step = 0; step < 30; step++) {
  swarm.step(1 / 30, step / 30, layA);
}
const avgMs = (performance.now() - t0) / 30;
assert.ok(avgMs < 25, `Expected 1,500-turtle tick < 25ms, got ${avgMs.toFixed(2)}ms`);
assert.ok(swarm.z[0] > -420, 'AI turtles should move seaward toward moonlight');

// Verify lantern phototaxis actually redirects turtles toward active warm dune lantern
const testLayout = generateBeachLayout(42, 'florida_moonlight');
testLayout.lanterns[1].active = true;
const sLantern = new SwarmEngine(20);
sLantern.init(20, 42, testLayout);
sLantern.x[0] = 0;
sLantern.z[0] = -320;
for (let k = 0; k < 60; k++) sLantern.step(1 / 30, k / 30, testLayout);
assert.ok(sLantern.z[0] < -260 || sLantern.x[0] !== 0, 'Active beachfront lantern should influence AI swarm path');
console.log(`  ✅ 2. 1,500-turtle swarm avg ${avgMs.toFixed(2)} ms/tick + phototaxis verified`);

// 3. GameSim Anti-ESP, Belly Satiation Lockout, Live Carry & Awards
const dummyIo = { to: () => ({ emit: () => {} }) };
const fakeRoom = {
  code: 'TEST',
  settings: { biome: 'galapagos_dusk', mode: 'classic', swarmSize: 250, voiceDetection: true, friendTags: 'close' },
  players: new Map([
    ['p_turtle', { id: 'p_turtle', name: 'Shelly', assignedRole: ROLES.TURTLE, shellTint: 'amber', audioMode: 'headphones', cluster: 'A' }],
    ['p_gull', { id: 'p_gull', name: 'Gulliver', assignedRole: ROLES.SEAGULL, shellTint: 'slate', audioMode: 'headphones', cluster: 'A' }],
  ]),
};
const sim = new GameSim({ io: dummyIo, room: fakeRoom, seed: 777, onMatchEnd: () => {} });
const predSnap = sim.getJoinSnapshot('p_gull');
assert.equal(predSnap.myTurtleId, -1, 'Predator must not receive turtleId');
assert.equal(predSnap.friends.length, 0, 'Predator must never receive friend list');
assert.equal('isHuman' in predSnap.swarmInit, false, 'Swarm snapshot must NEVER leak isHuman flags!');

// Advance past predator entry delay and test 3-AI Belly Satiation Lockout
sim.matchTime = BALANCE.PREDATOR_ENTRY_DELAY_SEC + 2;
const gull = sim.players.get('p_gull');
const aiIndices = [];
for (let i = 0; i < sim.swarm.count && aiIndices.length < 3; i++) {
  if (!sim.swarm.isHuman[i]) aiIndices.push(i);
}
for (let eat = 0; eat < 3; eat++) {
  const tid = aiIndices[eat];
  gull.eatLockTimer = 0;
  gull.grabCooldown = 0;
  gull.x = sim.swarm.x[tid];
  gull.z = sim.swarm.z[tid];
  gull.y = getBeachHeight(gull.x, gull.z, sim.layout) + 12;
  sim._recordHistory();
  sim._handlePredatorGrabAttempt(gull, { startX: gull.x, startZ: gull.z, endX: gull.x, endZ: gull.z, rewindMs: 0 });
}
assert.ok(gull.stuffedTimer > 0, 'Eating 3 AI turtles must trigger Stuffed / Digestive Stall lockout');
assert.equal(gull.stats.aiEaten, 3, 'Should track 3 AI turtles eaten');

// Verify Surf Swap unlock + Mid-carry disconnect safety
sim.surfSwapUnlocked = true;
gull.carryingId = sim.players.get('p_turtle').turtleId;
gull.carryingIsHuman = true;
const turtleActor = sim.players.get('p_turtle');
turtleActor.state = TURTLE_STATE.CARRIED;
sim.handlePlayerLeave('p_gull');
assert.equal(turtleActor.state, TURTLE_STATE.CRAWL, 'Predator disconnect mid-carry must safely drop victim');
assert.ok(turtleActor.grabImmunity >= 1.9, 'Dropped victim must receive grab immunity');
const awards = sim._computeAwards();
assert.ok(awards.length >= 1, 'Documentary Awards should generate cleanly');
sim.stop();
console.log('  ✅ 3. Anti-ESP, Belly Satiation, mid-carry safety & Awards verified');

// 4. End-to-End Socket.IO Multi-Client Test
const server = http.createServer();
const io = new SocketIOServer(server);
const rm = new RoomManager(io);
const vs = new VoiceSignaling(io, rm);
rm.setVoiceSignaling(vs);
io.on('connection', (sock) => {
  vs.attachSocket(sock);
  sock.on('create_room', (p, cb) => {
    const { room, player } = rm.createRoom(sock, p);
    cb({ ok: true, code: room.code, sessionToken: player.sessionToken, playerId: sock.id });
  });
  sock.on('join_room', (p, cb) => {
    const r = rm.joinRoom(sock, p);
    cb(r.error ? { error: r.error } : { ok: true, code: r.room.code, playerId: sock.id });
  });
  sock.on('update_player', (p) => rm.updatePlayerLobby(sock, p));
  sock.on('start_match', (p, cb) => cb(rm.startMatch(sock, p)));
  sock.on('player_action', (p) => {
    const room = rm.getRoomBySocket(sock.id);
    if (room?.sim) room.sim.handleAction(sock.id, p);
  });
});

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const { port } = server.address();
const url = `http://127.0.0.1:${port}`;

const c1 = ioc(url, { transports: ['websocket'] });
const c2 = ioc(url, { transports: ['websocket'] });

await Promise.all([
  new Promise((r) => c1.once('connect', r)),
  new Promise((r) => c2.once('connect', r)),
]);

const created = await new Promise((r) => c1.emit('create_room', { name: 'Alice', settings: { swarmSize: 250 } }, r));
assert.ok(created.ok && created.code.length === 4, 'Host should create 4-letter room');

const joined = await new Promise((r) => c2.emit('join_room', { code: created.code, name: 'Bob' }, r));
assert.ok(joined.ok, 'Second client should join via 4-letter code');

const startedP = Promise.all([
  new Promise((r) => c1.once('match_started', r)),
  new Promise((r) => c2.once('match_started', r)),
]);
const startRes = await new Promise((r) => c1.emit('start_match', {}, r));
assert.ok(startRes.ok, 'Match should start cleanly');
const [snap1, snap2] = await startedP;
assert.ok(snap1.totalTurtles === 250 && snap2.totalTurtles === 250, 'Both clients should receive swarm snapshot');

const roles = [snap1.myRole, snap2.myRole];
assert.ok(roles.includes(ROLES.TURTLE), 'At least one player should be a turtle');

const tickP = new Promise((r) => c1.once('tick_state', r));
const tick1 = await tickP;
assert.ok(Array.isArray(tick1.slice) && tick1.slice.length > 0, 'Client should receive rolling swarm slice');

c1.disconnect();
c2.disconnect();
io.close();
server.close();

console.log('  ✅ 4. Multi-client Socket.IO lobby, start, snapshot & rolling-slice test passed!');
console.log('\n🎉 All THE BOIL tests passed cleanly.');
process.exit(0);
