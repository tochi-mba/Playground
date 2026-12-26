import { it } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { startHotelTunnel } from '../../server/hotelTunnel.js';

function setup() {
  const controller = new AbortController();
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.kill = () => {
    child.killed = true;
    child.emit('exit', 0);
  };
  let exits = 0;
  const origin = 'http://127.0.0.1:3197';
  const ready = startHotelTunnel(origin, controller.signal, () => exits++, (_, args) => {
    assert.equal(args.at(-1), origin);
    return child;
  });
  return { child, controller, ready, exits: () => exits };
}

it('assembles split cloudflared output across streams and stops on cancellation', async () => {
  const { child, controller, ready, exits } = setup();
  child.stdout.write('|  https://split-');
  child.stderr.write('Registered tunnel connection');
  child.stdout.write('test.trycloudflare.com  |');
  assert.equal(await ready, 'https://split-test.trycloudflare.com');
  controller.abort();
  assert.ok(child.killed);
  assert.equal(exits(), 1);
});

it('cancels pending startup when the host disconnects', async () => {
  const { child, controller, ready, exits } = setup();
  controller.abort();
  await assert.rejects(ready, { name: 'AbortError' });
  assert.ok(child.killed);
  assert.equal(exits(), 1);
});

it('reports a missing tunnel client', async () => {
  const { child, ready } = setup();
  child.emit('error', new Error('ENOENT'));
  await assert.rejects(ready, /Install cloudflared/);
});

it('rejects an invite if the process exits before connecting', async () => {
  const { child, ready } = setup();
  child.stderr.write('| https://failed.trycloudflare.com |');
  child.emit('exit', 1);
  await assert.rejects(ready, /disconnected/);
});
