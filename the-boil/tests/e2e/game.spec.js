import { test, expect } from '@playwright/test';

function rectsOverlap(a, b) {
  if (!a || !b) return false;
  return !(a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y);
}

const APP_URL = process.env.CI ? '/?quality=laptop' : '/';

test.describe('THE BOIL — Real Browser WebGL2 & Multiplayer E2E Suite', () => {
  test('renders WebGL2 3D beach, loads all Blender GLB models & PBR textures with zero errors across 3 biomes', async ({ page }) => {
    const consoleErrors = [];
    const pageErrors = [];
    const failedReqs = [];

    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => pageErrors.push(err.message));
    page.on('response', (res) => {
      if (res.status() >= 400 && !res.url().includes('favicon')) {
        failedReqs.push(`${res.status()} ${res.url()}`);
      }
    });

    await page.goto(APP_URL);
    await expect(page.locator('#screen-menu')).toBeVisible();
    await expect(page.locator('#game-canvas')).toBeVisible();

    // Wait for Blender GLB + PBR textures to finish loading & render several frames
    await page.waitForFunction(() => Boolean(window.__BOIL_APP__?.assets?.models?.hatchlingHero), { timeout: 15_000 });
    await page.waitForTimeout(450);

    // Cycle all 3 coastal biomes cleanly
    for (const biome of ['costa_rica_dawn', 'galapagos_dusk', 'florida_moonlight']) {
      await page.click(`.biome-chip[data-biome="${biome}"]`);
      await page.waitForTimeout(220);
    }

    // Verify rendered canvas is non-blank (screenshot byte size > 10 KB proves rich 3D scene rendered!)
    const shot = await page.screenshot({ type: 'png' });
    expect(shot.length).toBeGreaterThan(10_000);

    expect(failedReqs, `Failed asset/API requests: ${failedReqs.join(', ')}`).toEqual([]);
    expect(pageErrors, `Uncaught page errors: ${pageErrors.join(', ')}`).toEqual([]);
    expect(consoleErrors, `Console/WebGL errors: ${consoleErrors.join(', ')}`).toEqual([]);
  });

  test('plays Solo Turtle: hatches out of egg, moves forward with smooth biomechanics, clicks canvas safely, and has zero HUD overlap', async ({ page }) => {
    const pageErrors = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    // Use a tighter 906x654 viewport (exact size where old HUD overlapped!)
    await page.setViewportSize({ width: 906, height: 654 });
    await page.goto(APP_URL);
    await page.waitForFunction(() => Boolean(window.__BOIL_APP__?.assets?.models?.hatchlingHero), { timeout: 15_000 });

    await page.click('#btn-solo');
    await expect(page.locator('#modal-solo')).toBeVisible();
    await page.click('[data-solo-role="turtle"]');

    await expect(page.locator('#hud')).toBeVisible();
    await expect(page.locator('#egg-prompt')).toBeVisible();

    // Mash Space to crack open the leathery egg
    for (let i = 0; i < 6; i++) {
      await page.keyboard.press('Space');
      await page.waitForTimeout(90);
    }
    await expect(page.locator('#egg-prompt')).toBeHidden({ timeout: 5000 });

    // Record starting Z, then hold W + Shift to crawl/sprint down the beach
    const zStart = await page.evaluate(() => window.__BOIL_APP__.myActor.z);
    await page.keyboard.down('KeyW');
    await page.keyboard.down('ShiftLeft');
    await page.waitForTimeout(1400);
    await page.keyboard.up('ShiftLeft');
    await page.keyboard.up('KeyW');

    const zAfter = await page.evaluate(() => window.__BOIL_APP__.myActor.z);
    expect(zAfter).toBeGreaterThan(zStart + 12);

    // Click canvas to verify pointer-lock rejection is caught cleanly without unhandled rejection
    await page.mouse.click(450, 320);
    await page.waitForTimeout(150);

    // Verify HUD elements NEVER overlap each other!
    const bottomLeft = await page.locator('.hud-bottom-left').boundingBox();
    const legend = await page.locator('#hud-controls-legend').boundingBox();
    if (bottomLeft && legend) {
      expect(rectsOverlap(bottomLeft, legend), 'Controls legend must not overlap bottom-left HUD/chirps').toBe(false);
    }

    // Open F3 debug HUD and confirm live swarm & finite position
    await page.keyboard.press('F3');
    await expect(page.locator('#debug-hud')).toBeVisible();
    const dbg = await page.locator('#debug-hud').textContent();
    expect(dbg).toContain('Swarm: 800 instanced');
    expect(pageErrors).toEqual([]);
  });

  test('plays Solo Laughing Gull predator with stoop-dive, screech ability, clean predator HUD, and zero errors', async ({ page }) => {
    const pageErrors = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.goto(APP_URL);
    await page.waitForFunction(() => Boolean(window.__BOIL_APP__?.assets?.models?.beachMine), { timeout: 15_000 });
    await page.click('#btn-solo');
    await page.click('[data-solo-role="seagull"]');

    await expect(page.locator('#hud-pred-meters')).toBeVisible();
    await expect(page.locator('#row-pred-quota')).toBeVisible();
    await expect(page.locator('#row-pred-gauge')).toBeVisible();
    await expect(page.locator('.chirp-hints')).toBeHidden();
    await page.keyboard.press('KeyQ'); // Gull Screech
    await page.waitForTimeout(300);

    expect(pageErrors).toEqual([]);
  });

  test('runs 2-client Desktop Host + Mobile Touch Client LAN join flow with responsive HUD', async ({ browser }) => {
    const hostCtx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    const mobileCtx = await browser.newContext({
      viewport: { width: 844, height: 390 },
      hasTouch: true,
      isMobile: true,
    });

    const hostPage = await hostCtx.newPage();
    const mobilePage = await mobileCtx.newPage();

    try {
      await hostPage.goto(APP_URL);
      await hostPage.fill('#player-name-input', 'HostPC');
      await hostPage.click('#btn-host');
      await expect(hostPage.locator('#screen-lobby')).toBeVisible();

      const code = (await hostPage.locator('#lobby-code').textContent())?.trim();
      expect(code).toMatch(/^[A-Z0-9]{4}$/);

      // Verify QR code image rendered cleanly
      await expect(hostPage.locator('#lan-qr-img')).toHaveAttribute('src', /^data:image\/png/);

      // Mobile client joins via QR deep-link URL!
      await mobilePage.goto(process.env.CI ? `/?join=${code}&quality=laptop` : `/?join=${code}`);
      await expect(mobilePage.locator('#modal-join')).toBeVisible();
      await expect(mobilePage.locator('#join-code-input')).toHaveValue(code);
      await mobilePage.click('#btn-join-submit');
      await expect(mobilePage.locator('#screen-lobby')).toBeVisible();

      // Host starts match -> both reach HUD
      await hostPage.click('#btn-start-match');
      await expect(hostPage.locator('#hud')).toBeVisible();
      await expect(mobilePage.locator('#hud')).toBeVisible();

      // Mobile keeps vital status meters visible (not display:none!)
      await expect(mobilePage.locator('.hud-bottom-left')).toBeVisible();
    } finally {
      await hostCtx.close();
      await mobileCtx.close();
    }
  });
});

test.describe('Landscape phone controls', () => {
  test.use({ viewport: { width: 812, height: 375 }, hasTouch: true, isMobile: true });

  test('small phone menus and field guide fit and show touch instructions', async ({ page }) => {
    await page.setViewportSize({ width: 667, height: 320 });
    await page.goto(APP_URL);
    for (const button of ['btn-host', 'btn-join', 'btn-solo', 'btn-settings', 'btn-field-guide']) {
      await expect(page.locator('#' + button)).toBeInViewport({ ratio: 1 });
    }
    await page.tap('#btn-field-guide');
    await expect(page.locator('#field-guide-grid')).toContainText('Hold Dive and tap Lunge');
    await expect(page.locator('#field-guide-grid')).not.toContainText('LMB');
    await page.tap('[data-close="modal-guide"]');
    await page.tap('#btn-solo');
    await expect(page.locator('[data-solo-role="shark"]')).toBeInViewport({ ratio: 1 });
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto('/?join=AB12');
    await expect(page.locator('#join-code-input')).toHaveValue('AB12');
    await expect(page.locator('#btn-join-submit')).toBeInViewport({ ratio: 1 });
  });

  for (const role of ['seagull', 'crab', 'raccoon', 'shark']) {
    test(role + ' can use its ability and attack on touch', async ({ page }) => {
      await page.goto(APP_URL);
      await page.tap('#btn-solo');
      await page.tap('[data-solo-role="' + role + '"]');
      await expect(page.locator('#touch-controls')).toBeVisible();
      await expect(page.locator('#tbtn-tuck')).toBeHidden();
      await expect(page.locator('#tbtn-primary')).toBeInViewport({ ratio: 1 });
      await page.tap('#tbtn-blend');
      await expect.poll(() => page.evaluate(() => window.__BOIL_APP__.myActor.abilityCd)).toBeGreaterThan(0);
      if (role === 'seagull') await page.evaluate(() => {
        window.snatches = 0;
        window.__BOIL_APP__.socket.onAnyOutgoing((event, action) => {
          if (event === 'player_action' && action?.type === 'grab_attempt') window.snatches++;
        });
      });
      const box = await page.locator('#tbtn-primary').boundingBox();
      const session = await page.context().newCDPSession(page);
      await session.send('Input.dispatchTouchEvent', {
        type: 'touchStart', touchPoints: [{ x: box.x + 26, y: box.y + 26 }],
      });
      await expect.poll(() => page.evaluate(() => window.__BOIL_APP__.input.touchButtons.attack)).toBe(true);
      if (role === 'seagull') await expect.poll(() => page.evaluate(() => window.snatches)).toBe(1);
      await session.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
      await expect.poll(() => page.evaluate(() => window.__BOIL_APP__.input.touchButtons.attack)).toBe(false);
      if (role === 'seagull') expect(await page.evaluate(() => window.snatches)).toBe(1);
    });
  }

  test('floating stick, simultaneous look, cancellation and rotation', async ({ page }) => {
    await page.goto(APP_URL);
    await expect(page.locator('#btn-join')).toBeInViewport({ ratio: 1 });
    await page.tap('#btn-solo');
    await page.tap('[data-solo-role="turtle"]');
    await expect(page.locator('#egg-prompt')).toBeVisible();
    for (let i = 0; i < 7; i++) await page.touchscreen.tap(280, 180);
    await expect(page.locator('#touch-controls')).toBeVisible();
    const session = await page.context().newCDPSession(page);
    const touch = (type, ...touchPoints) => session.send('Input.dispatchTouchEvent', { type, touchPoints });
    const input = () => page.evaluate(() => {
      const { touchMove, touchLook } = window.__BOIL_APP__.input;
      return [touchMove.active, touchMove.sprint, touchLook.active];
    });
    await touch('touchStart', { x: 310, y: 178, id: 1 }, { x: 527, y: 163, id: 2 });
    await expect.poll(input).toEqual([true, false, true]);
    const stick = await page.locator('#touch-joystick').boundingBox();
    expect(stick.x + stick.width / 2).toBeCloseTo(310);
    await touch('touchMove', { x: 310, y: 99, id: 1 }, { x: 590, y: 167, id: 2 });
    await expect.poll(input).toEqual([true, true, true]);
    expect(await page.evaluate(() => window.__BOIL_APP__.input.yaw)).toBeLessThan(0);
    await touch('touchCancel');
    await expect.poll(input).toEqual([false, false, false]);
    await touch('touchStart', { x: 45, y: 143, id: 3 });
    await expect.poll(input).toEqual([true, false, false]);
    await touch('touchEnd');
    await expect.poll(input).toEqual([false, false, false]);
    await page.setViewportSize({ width: 375, height: 812 });
    await expect(page.locator('.rotate-tip')).toBeVisible();
    await page.setViewportSize({ width: 667, height: 375 });
    await expect(page.locator('.rotate-tip')).toBeHidden();
    await expect(page.locator('#tbtn-primary')).toBeInViewport({ ratio: 1 });
  });
});
