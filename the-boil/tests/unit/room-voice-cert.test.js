import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { ROLES, MODES, PROTOCOL_VERSION } from '../../shared/constants.js';
import { RoomManager } from '../../server/RoomManager.js';
import { VoiceSignaling } from '../../server/VoiceSignaling.js';
import { ensureLanCertificates } from '../../server/certGen.js';

function makeMockSocket(id) {
  const handlers = new Map();
  const emitted = [];
  return {
    id,
    rooms: new Set(),
    emitted,
    on(ev, fn) { handlers.set(ev, fn); },
    trigger(ev, payload) { handlers.get(ev)?.(payload); },
    join(code) { this.rooms.add(code); },
    leave(code) { this.rooms.delete(code); },
    emit(ev, payload) { emitted.push({ ev, payload }); },
  };
}

describe('RoomManager, VoiceSignaling & pure-Node certGen', () => {
  it('enforces room validation, protocol version, karma rotation, and cleans up sessionToRoom', () => {
    const io = { to: () => ({ emit: () => {} }) };
    const rm = new RoomManager(io);

    const s1 = makeMockSocket('s1');
    const s2 = makeMockSocket('s2');
    const s3 = makeMockSocket('s3');
    const { room, player: p1 } = rm.createRoom(s1, { name: '<b>Alice</b>!' });
    assert.equal(p1.name, 'bAliceb', 'Name sanitization must strip HTML punctuation');

    const badVer = rm.joinRoom(s2, { code: room.code, name: 'Bob', clientVersion: '0.0.1' });
    assert.ok(badVer.error && badVer.error.includes(PROTOCOL_VERSION));

    const j2 = rm.joinRoom(s2, { code: room.code, name: 'Bob', clientVersion: PROTOCOL_VERSION });
    const j3 = rm.joinRoom(s3, { code: room.code, name: 'Cara', clientVersion: PROTOCOL_VERSION });
    assert.ok(!j2.error && !j3.error);

    // Non-host cannot mutate settings
    rm.updateSettings(s2, { mode: MODES.TURNCOAT });
    assert.equal(room.settings.mode, MODES.CLASSIC);
    rm.updateSettings(s1, { mode: MODES.TURNCOAT });
    assert.equal(room.settings.mode, MODES.TURNCOAT);

    // Weighted Priority Karma gives everyone fair turns
    rm._assignRoles(room);
    const assigned = Array.from(room.players.values()).map((p) => p.assignedRole);
    assert.ok(assigned.includes(ROLES.TURTLE));
    assert.ok(assigned.some((r) => r !== ROLES.TURTLE));

    // Leaving room must purge sessionToRoom (no memory leak!)
    const s2Tok = j2.player.sessionToken;
    assert.equal(rm.sessionToRoom.has(s2Tok), true);
    rm.leaveRoom(s2);
    assert.equal(rm.sessionToRoom.has(s2Tok), false);

    // Reconnect via sessionToken updates socketId cleanly
    const s3New = makeMockSocket('s3_reconn');
    const recon = rm.joinRoom(s3New, { code: room.code, sessionToken: j3.player.sessionToken });
    assert.equal(recon.reconnected, true);
    assert.equal(room.players.has('s3_reconn'), true);
    assert.equal(room.players.has('s3'), false);
  });

  it('suppresses cross-mic bleed inside the same physical cluster but not across rooms', () => {
    const reported = [];
    const io = { to: () => ({ emit: () => {} }) };
    const rm = new RoomManager(io);
    const vs = new VoiceSignaling(io, rm);
    rm.setVoiceSignaling(vs);

    const s1 = makeMockSocket('s1');
    const s2 = makeMockSocket('s2');
    const s3 = makeMockSocket('s3');
    vs.attachSocket(s1);
    vs.attachSocket(s2);
    vs.attachSocket(s3);

    const { room } = rm.createRoom(s1, { name: 'A' });
    rm.joinRoom(s2, { code: room.code, name: 'B' });
    rm.joinRoom(s3, { code: room.code, name: 'C' });
    room.sim = {
      running: true,
      reportVoiceActivity(id, data) { reported.push({ id, ...data }); },
    };

    s1.trigger('voice_config', { audioMode: 'headphones', cluster: 'A' });
    s2.trigger('voice_config', { audioMode: 'headphones', cluster: 'A' });
    s3.trigger('voice_config', { audioMode: 'headphones', cluster: 'B' });

    // s1 shouts in Room A (32 dB); s2 picks up 20 dB bleed in Room A; s3 speaks 20 dB in Room B
    s1.trigger('voice_level', { level: 0.9, snrDb: 32, flatline: false });
    s2.trigger('voice_level', { level: 0.6, snrDb: 20, flatline: false });
    s3.trigger('voice_level', { level: 0.6, snrDb: 20, flatline: false });

    const r2 = reported.find((r) => r.id === 's2');
    const r3 = reported.find((r) => r.id === 's3');
    assert.equal(r2.suppressedAsBleed, true, 'Same-cluster quieter bleed must be suppressed');
    assert.ok(r2.snrDb <= 4);
    assert.equal(r3.suppressedAsBleed, false, 'Different room cluster must NOT be suppressed');
    assert.equal(r3.snrDb, 20);
  });

  it('generates valid pure-Node X.509v3 HTTPS certificates with SANs and caches cleanly', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'the-boil-cert-'));
    try {
      const res1 = ensureLanCertificates(['192.168.1.42'], tmpDir);
      assert.ok(res1 && res1.cert && res1.key, 'Pure-Node certGen must succeed without external openssl');
      const x509 = new crypto.X509Certificate(res1.cert);
      assert.ok(x509.subject.includes('THE BOIL'));
      assert.ok(x509.subjectAltName.includes('DNS:localhost'));
      assert.ok(x509.subjectAltName.includes('IP Address:192.168.1.42'));
      assert.ok(Date.parse(x509.validTo) > Date.now() + 300 * 86400_000);

      // Second call reuses exact cached certificate
      const res2 = ensureLanCertificates(['192.168.1.42'], tmpDir);
      assert.equal(res1.cert.toString('utf8'), res2.cert.toString('utf8'));
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
