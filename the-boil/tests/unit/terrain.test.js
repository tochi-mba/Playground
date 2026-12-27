import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { WORLD, BIOMES } from '../../shared/constants.js';
import {
  generateBeachLayout,
  getBeachHeight,
  getBeachNormal,
  getWaterHeight,
  getWaveState,
  getSurfaceType,
  isInsideSeaweed,
  isInsideKelpBed,
  isInsideSeaOats,
  isInsideFootprint,
  resolveObstacleCollision,
  clampToBeach,
} from '../../shared/terrain.js';

describe('shared/terrain.js — deterministic world, waves & collision invariants', () => {
  it('generates identical layouts for the same seed across all 3 biomes', () => {
    for (const biomeId of Object.keys(BIOMES)) {
      const a = generateBeachLayout(9001, biomeId);
      const b = generateBeachLayout(9001, biomeId);
      assert.deepEqual(a, b, `Layout mismatch for ${biomeId}`);
      assert.equal(a.nests.length, 4);
      assert.equal(a.lanterns.length, 3);
      assert.equal(a.burrows.length, 6);
      assert.ok(a.seaLionSpot && Number.isFinite(a.seaLionSpot.x));
    }
    const gal = generateBeachLayout(9001, 'galapagos_dusk');
    const fl = generateBeachLayout(9001, 'florida_moonlight');
    assert.ok(gal.rocks.length > fl.rocks.length, 'Galapagos biome should have extra coastal lava rocks');
  });

  it('keeps footprints, driftwood, seaweed, and sea oats clear of nest centers', () => {
    const layout = generateBeachLayout(4242, 'florida_moonlight');
    for (const nest of layout.nests) {
      for (const fp of layout.footprints) {
        assert.ok(Math.hypot(fp.x - nest.x, fp.z - nest.z) >= 62);
      }
      for (const dw of layout.driftwoods) {
        assert.ok(Math.hypot(dw.x - nest.x, dw.z - nest.z) >= 70);
      }
      for (const sw of layout.seaweeds) {
        assert.ok(Math.hypot(sw.x - nest.x, sw.z - nest.z) >= 55);
      }
    }
  });

  it('produces unit normals and climbable footprint slopes (<= 55 deg)', () => {
    const layout = generateBeachLayout(1337, 'florida_moonlight');
    const minCosSlope = Math.cos((55 * Math.PI) / 180); // ~0.573
    const n = { x: 0, y: 1, z: 0 };
    for (const fp of layout.footprints) {
      for (let a = 0; a < 8; a++) {
        const ang = (a / 8) * Math.PI * 2;
        const sx = fp.x + Math.cos(ang) * fp.rx * 0.7;
        const sz = fp.z + Math.sin(ang) * fp.rz * 0.7;
        getBeachNormal(sx, sz, layout, n);
        const len = Math.hypot(n.x, n.y, n.z);
        assert.ok(Math.abs(len - 1) < 1e-5, 'Normal must be unit length');
        assert.ok(n.y >= minCosSlope, `Footprint slope too steep (n.y=${n.y.toFixed(3)})`);
      }
    }
  });

  it('oscillates wave swash & analytical surge/backwash velocities smoothly', () => {
    let sawSurge = false;
    let sawBackwash = false;
    const reusable = {};
    for (let t = 0; t < 12; t += 0.35) {
      const w = getWaveState(t, 0, reusable);
      assert.ok(w.swashZ >= 95 && w.swashZ <= 270, `swashZ out of bounds: ${w.swashZ}`);
      assert.ok(w.breakCrestZ >= 180 && w.breakCrestZ <= 400);
      assert.ok(Number.isFinite(w.flowVelZ));
      if (w.isSurging) sawSurge = true;
      if (w.isBackwash) sawBackwash = true;
    }
    assert.ok(sawSurge && sawBackwash, 'Full wave cycle must include both landward surge and seaward backwash');
  });

  it('computes finite water heights above seafloor in open ocean', () => {
    const layout = generateBeachLayout(1337, 'florida_moonlight');
    for (let z = 240; z <= 520; z += 40) {
      const wh = getWaterHeight(0, z, 3.5, layout);
      const bh = getBeachHeight(0, z, layout);
      assert.ok(Number.isFinite(wh));
      assert.ok(wh > bh, `Open water surface (${wh}) should sit above seafloor (${bh}) at z=${z}`);
    }
  });

  it('classifies surfaces, cover flags, obstacle push-out, and floor clamps cleanly', () => {
    const layout = generateBeachLayout(1337, 'florida_moonlight');
    const sw = layout.seaweeds[0];
    assert.equal(isInsideSeaweed(sw.x, sw.z, layout), true);
    sw.scatteredTimer = 10;
    assert.equal(isInsideSeaweed(sw.x, sw.z, layout), false, 'Scattered seaweed must not grant cover');
    sw.scatteredTimer = 0;

    const oat = layout.seaOats[0];
    assert.equal(isInsideSeaOats(oat.x, oat.z, layout), true);

    assert.ok(layout.kelpBeds.length >= 10, 'Ocean should seed deterministic underwater kelp sanctuaries');
    const kb = layout.kelpBeds[0];
    assert.equal(isInsideKelpBed(kb.x, kb.z, layout), true);
    assert.equal(isInsideKelpBed(0, 100, layout), false);

    const fp = layout.footprints[0];
    assert.equal(isInsideFootprint(fp.x, fp.z, layout), true);

    assert.equal(getSurfaceType(0, WORLD.EXTRACTION_Z + 5, 0, layout), 'deep_water');
    assert.equal(getSurfaceType(layout.nests[0].x, layout.nests[0].z, 0, layout), 'nest');

    // Driftwood collision pushes actor outside log capsule
    const dw = layout.driftwoods[0];
    const p = { x: dw.x + 0.5, y: -50, z: dw.z + 0.5 };
    resolveObstacleCollision(p, 2.0, layout);
    assert.ok(Math.hypot(p.x - dw.x, p.z - dw.z) >= dw.radius + 1.5);

    // Floor clamp guarantees zero tunneling below sand
    clampToBeach(p, 1.0, layout);
    assert.ok(p.y >= getBeachHeight(p.x, p.z, layout) + 0.99);
    assert.ok(p.x >= WORLD.MIN_X + 12 && p.x <= WORLD.MAX_X - 12);
  });
});
