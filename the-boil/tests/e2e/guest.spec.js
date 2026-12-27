import { test, expect } from '@playwright/test';
import { io } from 'socket.io-client';
import { createBoilServer } from '../../server/index.js';
import { PROTOCOL_VERSION, TURTLE_STATE } from '../../shared/constants.js';

test('phone guest hatches and crawls with turtle models unavailable', async ({ browser }) => {
  const server = createBoilServer({ httpPort: 0, enableHttps: false });
  const { httpPort } = await server.listen('127.0.0.1');
  const origin = 'http://127.0.0.1:' + httpPort;
  const host = io(origin, { transports: ['websocket'] });
  const page = await browser.newPage({ viewport: { width: 844, height: 390 }, hasTouch: true, isMobile: true });
  try {
    const { code } = await host.timeout(5000).emitWithAck('create_room', { name: 'Host', clientVersion: PROTOCOL_VERSION });
    host.emit('update_player', { preferredRole: 'turtle' });
    await page.route('**/models/hatchling*.glb', route => route.abort());
    await page.goto(origin + '/?quality=laptop&join=' + code);
    await page.tap('#btn-join-submit');
    await page.tap('[data-role="turtle"]');
    const room = server.roomManager.rooms.get(code);
    const id = await page.evaluate(() => window.__BOIL_APP__.socket.id);
    await expect.poll(() => room.players.get(id)?.preferredRole).toBe('turtle');
    await host.timeout(5000).emitWithAck('start_match', {});
    const sim = room.sim;
    clearInterval(sim.timerHandle);
    const guest = sim.players.get(id);
    sim.stepTick();
    await expect(page.locator('#egg-prompt')).toBeVisible();
    await expect(page.locator('.turtle-tag')).toContainText('Host · Hatching');
    for (let i = 1; i <= 5; i++) {
      await page.tap('#btn-hatch');
      await expect.poll(() => guest.eggProgress).toBeGreaterThanOrEqual(Math.min(1, i * 0.22));
      sim.stepTick();
    }
    expect(guest.state).not.toBe(TURTLE_STATE.EGG);
    await expect(page.locator('#touch-controls')).toBeVisible();
    const session = await page.context().newCDPSession(page);
    const touch = (type, touchPoints) => session.send('Input.dispatchTouchEvent', { type, touchPoints });
    await touch('touchStart', [{ x: 130, y: 240 }]);
    await touch('touchMove', [{ x: 130, y: 156 }]);
    await expect.poll(() => guest.input.moveZ).toBeGreaterThan(0);
    const z = guest.z;
    for (let i = 0; i < 36; i++) sim.stepTick();
    await touch('touchEnd', []);
    expect(guest.z).toBeGreaterThan(z);
    await expect.poll(() => page.evaluate(() => {
      const app = window.__BOIL_APP__;
      return !app.eggSeq.group.visible && app.swarmRenderer.heroGroup.visible;
    })).toBe(true);
    await page.screenshot({ path: test.info().outputPath('guest.png') });
    expect(await page.evaluate(() => {
      const { head, flipL, flipR } = window.__BOIL_APP__.swarmRenderer.heroGroup.userData;
      return !!(head && flipL && flipR);
    })).toBe(true);
  } finally {
    host.close();
    await page.close();
    await server.close();
  }
});
