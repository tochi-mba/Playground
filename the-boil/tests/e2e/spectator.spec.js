import { test, expect } from '@playwright/test';
import { io } from 'socket.io-client';
import { createBoilServer } from '../../server/index.js';
import { PROTOCOL_VERSION, TURTLE_STATE } from '../../shared/constants.js';
import { getBeachHeight } from '../../shared/terrain.js';

test('turtle tags and post-elimination player camera on a landscape phone', async ({ browser }) => {
  const server = createBoilServer({ httpPort: 0, enableHttps: false });
  const { httpPort } = await server.listen('127.0.0.1');
  const origin = 'http://127.0.0.1:' + httpPort;
  const guest = io(origin, { transports: ['websocket'] });
  const page = await browser.newPage({ viewport: { width: 812, height: 375 }, hasTouch: true, isMobile: true });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    await page.goto(origin + '/?quality=laptop');
    await page.tap('#btn-host');
    await page.tap('[data-role="turtle"]');
    const code = await page.locator('#lobby-code').innerText();
    await guest.timeout(5000).emitWithAck('join_room', { code, name: 'Shelly', clientVersion: PROTOCOL_VERSION });
    guest.emit('update_player', { preferredRole: 'turtle' });
    await guest.timeout(5000).emitWithAck('get_rooms', {});
    await page.tap('#btn-start-match');
    await page.waitForSelector('#hud');
    const room = server.roomManager.rooms.get(code);
    const sim = room.sim;
    clearInterval(sim.timerHandle);
    const host = sim.players.get(room.hostId);
    const other = sim.players.get(guest.id);
    for (const actor of [host, other]) {
      actor.state = TURTLE_STATE.CRAWL;
      actor.eggProgress = 1;
      actor.x = 0;
      actor.z = actor === host ? -300 : -288;
      actor.y = getBeachHeight(actor.x, actor.z, sim.layout) + 0.4;
      actor.grabImmunity = 0;
    }
    sim.receiveInput(guest.id, { moveZ: 1, yaw: 0 });
    sim.stepTick();
    await expect(page.locator('.turtle-tag')).toHaveText('Shelly');
    await expect(page.locator('.turtle-tag')).toBeInViewport();
    await expect(page.locator('#watch-player')).toBeHidden();
    other.z += 14;
    other.y = getBeachHeight(other.x, other.z, sim.layout) + 0.4;
    sim.stepTick();
    await expect.poll(() => page.evaluate(() => window.__BOIL_APP__.beach.trailLife)).toBeGreaterThan(0);
    expect(other.trailHue).not.toBe(host.trailHue);
    server.io.to(code).emit('game_event', { type: 'wild_kill', x: 4, z: -298 });
    await page.waitForTimeout(900);
    await page.screenshot({ path: test.info().outputPath('boil-tags.jpg') });
    host.state = TURTLE_STATE.FLIPPED;
    host.grabImmunity = 0;
    sim.swarm.state[host.turtleId] = host.state;
    sim._aiPredatorBite({ role: 'shark', x: host.x, z: host.z, id: 'wild' }, 2);
    sim.stepTick();
    expect(host.isSpectating).toBe(true);
    const picker = page.locator('#watch-player');
    await expect(picker).toBeVisible();
    await picker.selectOption(guest.id);
    await expect.poll(() => page.evaluate(() => window.__BOIL_APP__.hud.watchedPlayer()?.name)).toBe('Shelly');
    await page.waitForTimeout(650);
    await page.screenshot({ path: test.info().outputPath('boil-watch.jpg') });
    other.disconnected = true;
    sim.stepTick();
    await expect(picker).toHaveValue('');
    await expect(page.locator('.turtle-tag')).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally {
    guest.close();
    await page.close();
    await server.close();
  }
});
