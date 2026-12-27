import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { TURTLE_STATE, WORLD } from '../../shared/constants.js';
import { generateBeachLayout, getBeachHeight, getWaterHeight } from '../../shared/terrain.js';
import { SwarmEngine } from '../../shared/swarmMath.js';

describe('shared/swarmMath.js — 1,500-turtle spatial hash, biomechanics & phototaxis', () => {
  it('maintains aliveMask bitset and never revives human slots on spawnLateBoil', () => {
    const layout = generateBeachLayout(77, 'florida_moonlight');
    const swarm = new SwarmEngine(40);
    swarm.init(40, 77, layout, [0, 15]);

    assert.equal(swarm.isAlive(0), true);
    swarm.markDead(0); // human slot
    swarm.markDead(1); // AI slot
    swarm.markEscaped(2); // AI slot
    assert.equal(swarm.isAlive(0), false);
    assert.equal((swarm.aliveMask[0] & 1), 0);

    const spawned = swarm.spawnLateBoil(5, 999, layout);
    assert.equal(spawned, 2, 'Only dead/escaped AI slots should revive');
    assert.equal(swarm.state[0], TURTLE_STATE.DEAD, 'Human slot must NEVER be revived as AI');
    assert.equal(swarm.state[1], TURTLE_STATE.CRAWL);
    assert.equal(swarm.state[2], TURTLE_STATE.CRAWL);
  });

  it('redirects AI hatchlings toward active dune lanterns (controlled A/B test)', () => {
    const layOff = generateBeachLayout(42, 'florida_moonlight');
    const layOn = generateBeachLayout(42, 'florida_moonlight');
    layOn.lanterns[1].active = true; // central lantern at (0, -365)

    const sOff = new SwarmEngine(20);
    const sOn = new SwarmEngine(20);
    sOff.init(20, 42, layOff);
    sOn.init(20, 42, layOn);
    // Place turtle #1 (i % 4 !== 0 so phototaxis applies) seaward of the central lantern
    const lanternZ = layOn.lanterns[1].z;
    sOff.x[1] = layOn.lanterns[1].x; sOff.z[1] = lanternZ + 95; sOff.state[1] = TURTLE_STATE.CRAWL; sOff.timer[1] = 10;
    sOn.x[1] = layOn.lanterns[1].x; sOn.z[1] = lanternZ + 95; sOn.state[1] = TURTLE_STATE.CRAWL; sOn.timer[1] = 10;

    for (let k = 0; k < 90; k++) {
      sOff.step(1 / 30, k / 30, layOff);
      sOn.step(1 / 30, k / 30, layOn);
    }
    assert.ok(sOff.z[1] > sOn.z[1] + 15, `Active lantern should pull turtle landward (off=${sOff.z[1].toFixed(1)} vs on=${sOn.z[1].toFixed(1)})`);
  });

  it('keeps paused turtles facing steady without spinning in place', () => {
    const layout = generateBeachLayout(123, 'florida_moonlight');
    const swarm = new SwarmEngine(10);
    swarm.init(10, 123, layout);
    swarm.state[0] = TURTLE_STATE.PAUSE;
    swarm.timer[0] = 5.0;
    swarm.yaw[0] = 0.75;
    swarm.step(1 / 30, 1.0, layout);
    assert.equal(swarm.yaw[0], 0.75, 'Paused turtle must not spin in place');
  });

  it('floats swimming AI turtles near water surface instead of seafloor', () => {
    const layout = generateBeachLayout(123, 'florida_moonlight');
    const swarm = new SwarmEngine(10);
    swarm.init(10, 123, layout);
    swarm.x[0] = 0;
    swarm.z[0] = 415;
    swarm.y[0] = getWaterHeight(0, 415, 2.0, layout) - 0.5;
    swarm.state[0] = TURTLE_STATE.SWIM;

    for (let k = 0; k < 30; k++) {
      swarm.step(1 / 30, 2.0 + k / 30, layout);
    }
    const seafloor = getBeachHeight(swarm.x[0], swarm.z[0], layout);
    assert.ok(swarm.y[0] > seafloor + 8, `Swimming turtle (y=${swarm.y[0].toFixed(1)}) must float above seafloor (${seafloor.toFixed(1)})`);
  });

  it('applies scatter impulses to AI only and encodes stride-7 packEntry cleanly', () => {
    const layout = generateBeachLayout(55, 'florida_moonlight');
    const swarm = new SwarmEngine(10);
    swarm.init(10, 55, layout, [0]);
    swarm.x[0] = 0; swarm.z[0] = -300;
    swarm.x[1] = 10; swarm.z[1] = -300;
    swarm.yaw[1] = -0.5;

    swarm.applyScatterImpulse(0, -300, 80, 50);
    assert.equal(swarm.panicVx[0], 0, 'Human slot must not receive AI panic velocity');
    assert.ok(swarm.panicVx[1] > 0 && swarm.state[1] === TURTLE_STATE.PANIC);

    const buf = new Array(7);
    swarm.packEntry(1, buf, 0);
    assert.equal(buf[0], 1);
    assert.ok(buf[3] >= 0 && buf[3] <= 630, 'Packed yaw*100 must wrap cleanly into [0..2pi*100]');
    assert.ok(Number.isFinite(buf[6]), 'Packed y*10 must be finite');
  });

  it('meets performance budget (<25ms/tick) and zero floor tunneling for 1,500 turtles', () => {
    const layout = generateBeachLayout(4242, 'florida_moonlight');
    const swarm = new SwarmEngine(1500);
    swarm.init(1500, 4242, layout, [10, 500]);
    // Warm up JIT
    for (let w = 0; w < 5; w++) swarm.step(1 / 30, w / 30, layout);

    const t0 = performance.now();
    for (let step = 0; step < 30; step++) {
      swarm.step(1 / 30, (step + 5) / 30, layout);
    }
    const avgMs = (performance.now() - t0) / 30;
    assert.ok(avgMs < 25, `1,500-turtle tick too slow: ${avgMs.toFixed(2)}ms`);

    for (let i = 0; i < 1500; i += 15) {
      if (!swarm.isAlive(i) || swarm.isHuman[i]) continue;
      const floor = getBeachHeight(swarm.x[i], swarm.z[i], layout);
      assert.ok(swarm.y[i] >= floor, `Turtle ${i} tunneled beneath beach floor`);
      assert.ok(swarm.x[i] >= WORLD.MIN_X && swarm.x[i] <= WORLD.MAX_X);
    }
  });
});
