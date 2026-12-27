import { WORLD, BIOMES } from './constants.js';

// Fast deterministic SplitMix32 PRNG (identical across Node, Chrome, Safari, Android)
export function createRng(seed) {
  let a = (seed >>> 0) || 0x9e3779b9;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

export function lerp(a, b, t) {
  return a + (b - a) * t;
}

export function smoothstep(edge0, edge1, x) {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * Deterministic seeded beach layout shared 1:1 between server simulation and client renderer.
 */
export function generateBeachLayout(seed = 1337, biomeId = 'florida_moonlight') {
  const rng = createRng(seed);
  const biome = BIOMES[biomeId] || BIOMES.florida_moonlight;

  // 4 simultaneous Nest Boils across the upper dune ridge
  const nests = [
    { id: 0, x: -340 + (rng() - 0.5) * 60, z: WORLD.NEST_Z + (rng() - 0.5) * 35, radius: 34 },
    { id: 1, x: -115 + (rng() - 0.5) * 50, z: WORLD.NEST_Z + (rng() - 0.5) * 30, radius: 38 },
    { id: 2, x: 115 + (rng() - 0.5) * 50, z: WORLD.NEST_Z + (rng() - 0.5) * 30, radius: 38 },
    { id: 3, x: 340 + (rng() - 0.5) * 60, z: WORLD.NEST_Z + (rng() - 0.5) * 35, radius: 34 },
  ];

  // 26 beveled human footprints (canyons ~30 cm long -> 6–12 units wide at 20×, max slope <= 55 deg)
  const footprints = [];
  for (let i = 0; i < 26; i++) {
    const x = -520 + rng() * 1040;
    const z = -310 + rng() * 440;
    // Keep directly inside nest center clear
    if (nests.some((n) => Math.hypot(n.x - x, n.z - z) < 62)) continue;
    const rx = 15 + rng() * 10;
    const rz = 24 + rng() * 14;
    const rot = (rng() - 0.5) * 1.4;
    footprints.push({
      id: footprints.length,
      x,
      z,
      rx,
      rz,
      invRx: 1 / rx,
      invRz: 1 / rz,
      depth: 6.2 + rng() * 3.6,
      rot,
      cosR: Math.cos(-rot),
      sinR: Math.sin(-rot),
    });
  }

  // 14 weathered driftwood logs (thick convex capsules so turtles can't wedge underneath)
  const driftwoods = [];
  for (let i = 0; i < 14; i++) {
    const x = -540 + rng() * 1080;
    const z = -300 + rng() * 390;
    if (nests.some((n) => Math.hypot(n.x - x, n.z - z) < 70)) continue;
    if (driftwoods.some((d) => Math.hypot(d.x - x, d.z - z) < 75)) continue;
    driftwoods.push({
      id: driftwoods.length,
      x,
      z,
      len: 52 + rng() * 54,
      radius: 7 + rng() * 5,
      rot: (rng() - 0.5) * 1.6,
      flipped: false,
    });
  }

  // 22 seaweed / sargassum hiding mounds across dry & wet beach
  const seaweeds = [];
  for (let i = 0; i < 22; i++) {
    const x = -560 + rng() * 1120;
    const z = -290 + rng() * 510;
    if (nests.some((n) => Math.hypot(n.x - x, n.z - z) < 55)) continue;
    seaweeds.push({
      id: seaweeds.length,
      x,
      z,
      radius: 22 + rng() * 18,
      rot: rng() * Math.PI * 2,
      scatteredTimer: 0,
    });
  }

  // 6 Ghost Crab burrow mounds along mid-beach & upper swash
  const burrows = [];
  for (let i = 0; i < 6; i++) {
    const x = -460 + (i / 5) * 920 + (rng() - 0.5) * 80;
    const z = -120 + rng() * 250;
    burrows.push({
      id: i,
      x,
      z,
      radius: 14,
    });
  }

  // 3 Beachfront Lantern Posts (1 upper flank + 2 mid-beach phototaxis traps for active Act II sabotage!)
  const lanterns = [
    { id: 0, x: -300, z: -260, active: false, radius: 380 },
    { id: 1, x: 0, z: -210, active: false, radius: 400 },
    { id: 2, x: 300, z: -260, active: false, radius: 380 },
  ];

  // 14 Half-Buried Coastal Beach Mines across the mid-beach gauntlet (Normandy Chaos!)
  const mines = [];
  for (let i = 0; i < 14; i++) {
    const x = -460 + rng() * 920;
    const z = -265 + rng() * 395;
    if (nests.some((n) => Math.hypot(n.x - x, n.z - z) < 72)) continue;
    if (mines.some((m) => Math.hypot(m.x - x, m.z - z) < 58)) continue;
    mines.push({
      id: mines.length,
      x,
      z,
      radius: 4.8,
      state: 'intact', // intact | armed | exploded
      fuse: 0,
      respawnTimer: 0,
    });
  }

  // Decorative coastal rocks / lava outcrops (extra rocky in Galápagos biome)
  const rockCount = biome.id === 'galapagos_dusk' ? 18 : 8;
  const rocks = [];
  for (let i = 0; i < rockCount; i++) {
    const side = i % 2 === 0 ? -1 : 1;
    const x = side * (360 + rng() * 280);
    const z = -340 + rng() * 520;
    rocks.push({
      id: i,
      x,
      z,
      radius: 18 + rng() * 26,
      height: 12 + rng() * 18,
      rot: rng() * Math.PI * 2,
    });
  }

  // Snoozing Sea Lion / Monk Seal resting spot near wet shoreline
  const seaLionSpot = {
    x: biome.hasSeaLion ? -140 + (rng() - 0.5) * 140 : 280,
    z: 138,
    radius: 26,
    present: true, // Visitor Monk Seal on Florida/CR, resident Galápagos Sea Lion on Galápagos
    species: biome.seaLionSpecies,
  };

  // Sea oats dune clumps along the upper ridge (blocks gull diving sightlines!)
  const seaOats = [];
  for (let i = 0; i < 42; i++) {
    const x = -640 + (i / 41) * 1280 + (rng() - 0.5) * 24;
    const z = -475 + rng() * 90;
    if (nests.some((n) => Math.hypot(n.x - x, n.z - z) < 42)) continue;
    seaOats.push({
      x,
      z,
      scale: 0.8 + rng() * 0.65,
      rot: rng() * Math.PI * 2,
    });
  }

  // 22 Underwater Reef Kelp Sanctuaries across the expanded ocean (stealth cover from Sharks!)
  const kelpBeds = [];
  for (let i = 0; i < 22; i++) {
    const x = -540 + rng() * 1080;
    const z = 265 + rng() * 375;
    if (kelpBeds.some((k) => Math.hypot(k.x - x, k.z - z) < 54)) continue;
    kelpBeds.push({
      id: kelpBeds.length,
      x,
      z,
      radius: 19 + rng() * 9,
      rot: rng() * Math.PI * 2,
    });
  }

  return {
    seed,
    biomeId: biome.id,
    nests,
    footprints,
    driftwoods,
    seaweeds,
    kelpBeds,
    burrows,
    lanterns,
    mines,
    rocks,
    seaLionSpot,
    seaOats,
  };
}

/**
 * Synchronized ocean wave & swash runup line.
 * Shared verbatim by server physics, client water shader, wet sand shader, and Web Audio surf stems!
 */
export function getWaveState(matchTime, x = 0, out = null) {
  const t = matchTime;
  // ~10.5s primary breaking wave cycle + subtle shoreline curve along X
  const phase = t * 0.598 + Math.sin(x * 0.0042 + t * 0.14) * 0.65;
  const waveSin = Math.sin(phase);
  const waveCos = Math.cos(phase);
  // Asymmetrical real beach swash: fast surge up-beach (-Z), gentler long backwash seaward (+Z)
  const base01 = (waveSin + 1) * 0.5;
  const skewed01 = Math.pow(base01, 1.35);
  // swashZ = landward edge of water sheet; smaller Z = further up beach
  const swashZ = lerp(248, 108, skewed01) + Math.sin(x * 0.011 + t * 0.31) * 10;
  // Analytical time derivative of swashZ: negative = rapid surge landward (-Z), positive = seaward backwash (+Z)
  const dSkewDt = 1.35 * Math.pow(Math.max(0.001, base01), 0.35) * 0.5 * waveCos * 0.598;
  const flowVelZ = clamp(-140 * dSkewDt, -54, 42);
  // Break crest Z moves toward shore slightly ahead of runup peak
  const cycle01 = ((phase / (Math.PI * 2)) % 1 + 1) % 1;
  const breakCrestZ = lerp(390, 185, cycle01);
  const breakerHeight = Math.sin(cycle01 * Math.PI) * 12;
  const intensity = clamp(Math.pow(Math.max(0, Math.sin(cycle01 * Math.PI)), 1.6), 0, 1);

  if (out) {
    out.phase = phase;
    out.cycle01 = cycle01;
    out.swashZ = swashZ;
    out.flowVelZ = flowVelZ;
    out.breakCrestZ = breakCrestZ;
    out.breakerHeight = breakerHeight;
    out.intensity = intensity;
    out.isSurging = flowVelZ < -8;
    out.isBackwash = flowVelZ > 8;
    return out;
  }

  return {
    phase,
    cycle01,
    swashZ,
    flowVelZ,
    breakCrestZ,
    breakerHeight,
    intensity,
    isSurging: flowVelZ < -8,
    isBackwash: flowVelZ > 8,
  };
}

/**
 * Water surface elevation at (x, z, matchTime)
 */
export function getWaterHeight(x, z, matchTime, layout) {
  const wave = getWaveState(matchTime, x);
  const baseLevel = -6.0;
  const swell =
    Math.sin(z * 0.032 - matchTime * 2.1 + x * 0.008) * 3.6 +
    Math.sin(z * 0.07 - matchTime * 3.4 - x * 0.015) * 1.4;
  // Breaking crest bump
  const distCrest = z - wave.breakCrestZ;
  const crest = Math.exp(-(distCrest * distCrest) / 1400) * wave.breakerHeight;
  // Gentle sheet sloping onto wet beach when z >= swashZ
  const beachH = getBeachHeightBase(x, z);
  if (z < wave.swashZ - 14) return baseLevel - 20;
  const sheetBlend = smoothstep(wave.swashZ - 4, wave.swashZ + 32, z);
  const openOceanH = baseLevel + swell + crest;
  return lerp(beachH + 0.55, Math.max(openOceanH, beachH + 0.45), sheetBlend);
}

/**
 * Smooth base coastal slope without footprint craters (fast for shaders & waves).
 */
export function getBeachHeightBase(x, z) {
  // Smooth dune ridge dropping toward sea level around z=220 and ocean drop-off beyond z=340
  let h = 0;
  if (z < 220) {
    const t = clamp((220 - z) / 680, 0, 1.2);
    h = Math.pow(t, 1.32) * 56 - 6.0;
  } else {
    const t = (z - 220) / 340;
    h = -6.0 - Math.min(44, t * 28);
  }

  // Upper dune rolling hummocks
  const duneMask = smoothstep(-20, -290, z);
  h += (Math.sin(x * 0.009) * 9.5 + Math.cos(x * 0.021 + z * 0.016) * 4.2) * duneMask;

  // Natural gentle beach sand ripples (micro-scale terrain drama!)
  const rippleMask = smoothstep(230, -180, z);
  h += Math.sin(z * 0.085 + Math.sin(x * 0.025) * 1.4) * 1.05 * rippleMask;
  h += Math.sin(x * 0.013 + z * 0.007) * 2.1;

  // Subtle cove curvature pushing side flanks slightly higher
  const flank = smoothstep(320, 720, Math.abs(x));
  h += flank * 18;

  return h;
}

/**
 * Full deterministic beach height including beveled human footprint craters, nests & crab burrows.
 */
export function getBeachHeight(x, z, layout) {
  let h = getBeachHeightBase(x, z);
  if (!layout) return h;

  // Deep subterranean Nest Boil craters with raised excavated sand rims (smooth C1 climbable ~29° walls!)
  if (z < -280) {
    for (let i = 0; i < layout.nests.length; i++) {
      const n = layout.nests[i];
      const dx = x - n.x;
      const dz = z - n.z;
      const d2 = dx * dx + dz * dz;
      const r = n.radius * 1.48;
      if (d2 < r * r) {
        const dist = Math.sqrt(d2) / n.radius;
        if (dist < 1.0) {
          // Smooth C1 flask-bowl pit (13.0 units deep + 4.4 raised rim = 17.4 units of towering sand wall!)
          const bowl = 1 - dist * dist * (3 - 2 * dist);
          h -= bowl * 13.0;
        } else {
          const rimT = (dist - 1.0) / 0.48;
          if (rimT < 1.0) {
            const rim = Math.sin(rimT * Math.PI);
            h += rim * 4.4;
          }
        }
      }
    }
  }

  // Beveled human footprint canyons (all footprints lie in z in [-365, 190])
  if (z > -365 && z < 190) {
    for (let i = 0; i < layout.footprints.length; i++) {
      const fp = layout.footprints[i];
      const dx = x - fp.x;
      const dz = z - fp.z;
      if (dx < -48 || dx > 48 || dz < -48 || dz > 48) continue;
      const c = fp.cosR !== undefined ? fp.cosR : Math.cos(-fp.rot);
      const s = fp.sinR !== undefined ? fp.sinR : Math.sin(-fp.rot);
      const lx = (dx * c - dz * s) * (fp.invRx !== undefined ? fp.invRx : 1 / fp.rx);
      const lz = (dx * s + dz * c) * (fp.invRz !== undefined ? fp.invRz : 1 / fp.rz);
      const q = lx * lx + lz * lz;
      if (q < 1.85) {
        const r = Math.sqrt(q);
        if (r < 1.0) {
          // Smooth C1 beveled bowl (zero vertical cliff singularity at r -> 1!)
          const bowl = 1 - r * r * (3 - 2 * r);
          h -= bowl * fp.depth;
        } else {
          const rimT = (r - 1.0) / 0.36;
          if (rimT < 1.0) {
            h += Math.sin(rimT * Math.PI) * fp.depth * 0.24;
          }
        }
      }
    }
  }

  // Crab burrow crater mounds (all burrows lie in z in [-160, 175])
  if (z > -160 && z < 175) {
    for (let i = 0; i < layout.burrows.length; i++) {
      const b = layout.burrows[i];
      const dx = x - b.x;
      const dz = z - b.z;
      const d2 = dx * dx + dz * dz;
      if (d2 < 900) {
        const r = Math.sqrt(d2) / b.radius;
        if (r < 0.7) {
          h -= (1 - r / 0.7) * 5.0;
        } else if (r < 1.8) {
          h += Math.sin(((r - 0.7) / 1.1) * Math.PI) * 3.1;
        }
      }
    }
  }

  return h;
}

export function getBeachNormal(x, z, layout, out = { x: 0, y: 1, z: 0 }) {
  const eps = 2.0;
  const hL = getBeachHeight(x - eps, z, layout);
  const hR = getBeachHeight(x + eps, z, layout);
  const hD = getBeachHeight(x, z - eps, layout);
  const hU = getBeachHeight(x, z + eps, layout);
  const nx = hL - hR;
  const ny = 2 * eps;
  const nz = hD - hU;
  const inv = 1 / Math.hypot(nx, ny, nz);
  out.x = nx * inv;
  out.y = ny * inv;
  out.z = nz * inv;
  return out;
}

/**
 * Check whether (x, z) sits inside seaweed hiding cover.
 */
export function isInsideSeaweed(x, z, layout) {
  if (!layout) return false;
  for (let i = 0; i < layout.seaweeds.length; i++) {
    const s = layout.seaweeds[i];
    if (s.scatteredTimer > 0) continue;
    const dx = x - s.x;
    const dz = z - s.z;
    if (dx * dx + dz * dz <= s.radius * s.radius * 0.92) return true;
  }
  return false;
}

/**
 * Check whether (x, z) sits inside tall upper-dune sea oats canopy.
 */
export function isInsideSeaOats(x, z, layout) {
  if (!layout) return false;
  for (let i = 0; i < layout.seaOats.length; i++) {
    const o = layout.seaOats[i];
    const r = 18 * o.scale;
    const dx = x - o.x;
    const dz = z - o.z;
    if (dx * dx + dz * dz <= r * r) return true;
  }
  return false;
}

export function isInsideKelpBed(x, z, layout) {
  if (!layout || !layout.kelpBeds || z < 230) return false;
  for (let i = 0; i < layout.kelpBeds.length; i++) {
    const k = layout.kelpBeds[i];
    const dx = x - k.x;
    const dz = z - k.z;
    if (dx * dx + dz * dz <= k.radius * k.radius) return true;
  }
  return false;
}

/**
 * Surface classification shared by physics, sand audio, and UI zone state.
 */
export function getSurfaceType(x, z, matchTime, layout) {
  if (z >= WORLD.EXTRACTION_Z) return 'deep_water';
  const wave = getWaveState(matchTime, x);
  if (z >= wave.swashZ + 32) return 'surf';
  if (z >= wave.swashZ - 10) return 'wet_sand';
  if (isInsideSeaweed(x, z, layout)) return 'seaweed';
  if (layout && layout.nests.some((n) => Math.hypot(n.x - x, n.z - z) < n.radius)) return 'nest';
  return 'dry_sand';
}

/**
 * Distance to nearest footprint center (for crater-time stats & stumble detection).
 */
export function isInsideFootprint(x, z, layout) {
  if (!layout) return false;
  for (let i = 0; i < layout.footprints.length; i++) {
    const fp = layout.footprints[i];
    const dx = x - fp.x;
    const dz = z - fp.z;
    if (Math.abs(dx) > 40 || Math.abs(dz) > 40) continue;
    const c = Math.cos(-fp.rot);
    const s = Math.sin(-fp.rot);
    const lx = (dx * c - dz * s) / fp.rx;
    const lz = (dx * s + dz * c) / fp.rz;
    if (lx * lx + lz * lz < 0.85) return true;
  }
  return false;
}

/**
 * Simple horizontal push-out against driftwood capsule segments & rocks.
 */
export function resolveObstacleCollision(pos, radius, layout) {
  if (!layout) return;
  // Driftwood segments
  for (let i = 0; i < layout.driftwoods.length; i++) {
    const d = layout.driftwoods[i];
    const dx = Math.cos(d.rot) * d.len * 0.5;
    const dz = Math.sin(d.rot) * d.len * 0.5;
    const ax = d.x - dx;
    const az = d.z - dz;
    const bx = d.x + dx;
    const bz = d.z + dz;
    const abx = bx - ax;
    const abz = bz - az;
    const t = clamp(((pos.x - ax) * abx + (pos.z - az) * abz) / (abx * abx + abz * abz), 0, 1);
    const cx = ax + abx * t;
    const cz = az + abz * t;
    const px = pos.x - cx;
    const pz = pos.z - cz;
    const dist = Math.hypot(px, pz);
    const minD = d.radius + radius;
    if (dist > 0.001 && dist < minD) {
      const push = minD - dist;
      pos.x += (px / dist) * push;
      pos.z += (pz / dist) * push;
    }
  }
  // Coastal rocks
  for (let i = 0; i < layout.rocks.length; i++) {
    const rk = layout.rocks[i];
    const px = pos.x - rk.x;
    const pz = pos.z - rk.z;
    const dist = Math.hypot(px, pz);
    const minD = rk.radius * 0.85 + radius;
    if (dist > 0.001 && dist < minD) {
      const push = minD - dist;
      pos.x += (px / dist) * push;
      pos.z += (pz / dist) * push;
    }
  }
  // Lantern posts (solid timber collision)
  if (layout.lanterns) {
    for (let i = 0; i < layout.lanterns.length; i++) {
      const L = layout.lanterns[i];
      const px = pos.x - L.x;
      const pz = pos.z - L.z;
      const dist = Math.hypot(px, pz);
      const minD = 3.8 + radius;
      if (dist > 0.001 && dist < minD) {
        const push = minD - dist;
        pos.x += (px / dist) * push;
        pos.z += (pz / dist) * push;
      }
    }
  }
}

/**
 * Clamp actor safely inside world bounds and strictly above beach heightfield floor (zero tunneling!).
 */
export function clampToBeach(pos, radius, layout) {
  pos.x = clamp(pos.x, WORLD.MIN_X + 12, WORLD.MAX_X - 12);
  pos.z = clamp(pos.z, WORLD.MIN_Z + 12, WORLD.MAX_Z - 12);
  const floorY = getBeachHeight(pos.x, pos.z, layout) + radius;
  if (pos.y < floorY) pos.y = floorY;
}
