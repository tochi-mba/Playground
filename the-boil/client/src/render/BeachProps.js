import * as THREE from 'three';
import { WORLD } from '@shared/constants.js';
import { createRng, getBeachHeight, getBeachNormal } from '@shared/terrain.js';
import { buildBiomeLandmarks } from './BiomeLandmarks.js';

/**
 * Builds all sculpted Blender .glb coastal props, instanced dune sea oats,
 * swaying underwater reef kelp, crab burrow throats, beachfront lanterns,
 * half-buried coastal beach mines, biome horizon landmarks, and the pelagic Sargassum raft goal.
 */
export function buildBeachProps(world) {
  buildShingle(world);
  buildNestMarkers(world);
  buildDriftwood(world);
  buildSeaweed(world);
  buildSeaOatsInstanced(world);
  buildUnderwaterKelp(world);
  buildBurrows(world);
  buildLanterns(world);
  buildMines(world);
  buildRocks(world);
  buildSargassumGoal(world);
  buildBiomeLandmarks(world);
}

// Smooth water-worn shell grit and dark tide-polished stones along the high-water line.
function buildShingle(world) {
  const rng = createRng(48291);
  const stone = new THREE.InstancedMesh(
    new THREE.IcosahedronGeometry(1, 2),
    new THREE.MeshStandardMaterial({ roughness: 0.74, metalness: 0.04 }),
    1400
  );
  const palette = world.biome.id === 'galapagos_dusk'
    ? [0x232024, 0x3a322d, 0x524842, 0x6d6159]
    : world.biome.id === 'costa_rica_dawn'
      ? [0x262220, 0x3b3531, 0x4f4640, 0x6b6058]
      : [0x7c6a56, 0x9c866b, 0x5e544a, 0xc4b59e];
  const transform = new THREE.Object3D();
  const tint = new THREE.Color();
  for (let i = 0; i < stone.count; i++) {
    const x = (rng() - 0.5) * 1460;
    const z = i % 3 ? 102 + 20 * Math.sin(x * 0.023) + 46 * (rng() - rng()) : -430 + rng() * 530;
    const size = 0.18 + rng() ** 4 * 1.15;
    transform.position.set(x, getBeachHeight(x, z, world.layout) - size * 0.14, z);
    transform.scale.set(size * (0.85 + rng() * 0.4), size * (0.28 + rng() * 0.24), size * (0.65 + rng() * 0.45));
    transform.rotation.set(rng() * 0.25, rng() * Math.PI, rng() * 0.2);
    transform.updateMatrix();
    stone.setMatrixAt(i, transform.matrix);
    stone.setColorAt(i, tint.setHex(palette[Math.floor(rng() * palette.length)]));
  }
  stone.receiveShadow = true;
  world.group.add(stone);
}

function buildNestMarkers(world) {
  const tex = world.assets?.textures || {};
  const eggModel = world.assets?.models?.eggshellHalf || null;
  const shellMat = new THREE.MeshStandardMaterial({
    color: 0xf0e4ce,
    map: tex.eggshellAlbedo || null,
    normalMap: tex.eggshellNormal || null,
    normalScale: new THREE.Vector2(0.8, 0.8),
    roughness: 0.78,
    metalness: 0.0,
    side: THREE.DoubleSide,
    vertexColors: Boolean(eggModel),
  });

  for (const nest of world.layout.nests) {
    for (let k = 0; k < 7; k++) {
      const a = (k / 7) * Math.PI * 2 + nest.id * 1.1;
      const r = nest.radius * (0.48 + (k % 3) * 0.22);
      const sx = nest.x + Math.cos(a) * r;
      const sz = nest.z + Math.sin(a) * r;
      let m;
      if (eggModel) {
        m = eggModel.clone(true);
        m.traverse((c) => {
          if (c.isMesh) {
            c.material = shellMat;
            c.castShadow = true;
            c.receiveShadow = true;
          }
        });
        m.scale.setScalar(0.52 + (k % 3) * 0.08);
      } else {
        m = new THREE.Mesh(
          new THREE.SphereGeometry(1.3, 10, 8, 0, Math.PI * 1.5, 0, Math.PI * 0.65),
          shellMat
        );
      }
      m.position.set(sx, getBeachHeight(sx, sz, world.layout) - 0.1, sz);
      m.rotation.set(0.35 + (k % 3) * 0.4, a, (k % 2) * 0.7);
      world.group.add(m);
    }
  }
}

function buildDriftwood(world) {
  const tex = world.assets?.textures || {};
  const model = world.assets?.models?.driftwood || null;
  const mat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: tex.driftwoodAlbedo || null,
    normalMap: tex.driftwoodNormal || null,
    normalScale: new THREE.Vector2(1.4, 1.4),
    roughnessMap: tex.driftwoodRoughness || null,
    roughness: 0.94,
    metalness: 0.0,
    envMapIntensity: 0.35,
    vertexColors: Boolean(model),
  });

  for (const d of world.layout.driftwoods) {
    let mesh;
    if (model) {
      mesh = model.clone(true);
      mesh.traverse((c) => {
        if (c.isMesh) {
          c.material = mat;
          c.castShadow = false;
          c.receiveShadow = true;
        }
      });
      mesh.scale.set(d.len, d.radius, d.radius);
    } else {
      const geo = new THREE.CylinderGeometry(d.radius * 0.78, d.radius, d.len, 12, 1);
      geo.rotateZ(Math.PI / 2);
      mesh = new THREE.Mesh(geo, mat);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
    }
    const y = getBeachHeight(d.x, d.z, world.layout) + d.radius * 0.34;
    mesh.position.set(d.x, y, d.z);
    mesh.rotation.y = -d.rot;
    mesh.rotation.z = ((d.id % 3) - 1) * 0.04;
    world.group.add(mesh);
    world.driftwoodMeshes.push({ data: d, mesh, curFlip: 0 });
  }
}

function buildSeaweed(world) {
  const model = world.assets?.models?.seaweedClump || null;
  const tex = world.assets?.textures || {};
  const mat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    normalMap: tex.driftwoodNormal || null,
    normalScale: new THREE.Vector2(0.32, 0.32),
    roughness: 0.78,
    metalness: 0.0,
    envMapIntensity: 0.28,
    vertexColors: Boolean(model),
  });

  const up = new THREE.Vector3(0, 1, 0);
  const nVec = new THREE.Vector3();
  const qSlope = new THREE.Quaternion();
  const qYaw = new THREE.Quaternion();

  for (const sw of world.layout.seaweeds) {
    const grp = new THREE.Group();
    const baseH = getBeachHeight(sw.x, sw.z, world.layout);
    const norm = getBeachNormal(sw.x, sw.z, world.layout);
    nVec.set(norm.x, norm.y, norm.z).normalize();
    qSlope.setFromUnitVectors(up, nVec);
    qYaw.setFromAxisAngle(up, sw.rot);
    grp.position.set(sw.x, baseH - 0.18, sw.z);
    grp.quaternion.copy(qSlope).multiply(qYaw);

    if (model) {
      const inst = model.clone(true);
      inst.traverse((c) => {
        if (c.isMesh) {
          c.material = mat;
          c.castShadow = false;
          c.receiveShadow = true;
        }
      });
      inst.scale.set(sw.radius * 0.92, sw.radius * 0.34, sw.radius * 0.92);
      grp.add(inst);
    } else {
      const frondGeo = new THREE.SphereGeometry(sw.radius * 0.55, 8, 5);
      frondGeo.scale(1.4, 0.22, 0.9);
      const m = new THREE.Mesh(frondGeo, mat);
      m.receiveShadow = true;
      grp.add(m);
    }
    world.group.add(grp);
    world.seaweedMeshes.push({ data: sw, mesh: grp });
  }
}

function buildSeaOatsInstanced(world) {
  const segs = 6;
  const bladeGeo = new THREE.PlaneGeometry(1.65, 25, 1, segs);
  bladeGeo.translate(0, 12.5, 0);
  const bp = bladeGeo.attributes.position;
  for (let i = 0; i < bp.count; i++) {
    const y = bp.getY(i);
    const t = y / 25;
    const taper = Math.pow(Math.max(0.06, 1.0 - t * 0.88), 0.65);
    bp.setX(i, bp.getX(i) * taper);
    // Graceful arching coastal sea-oat blade curving outward in the breeze (no dead vertical sticks!)
    bp.setY(i, y * (1.0 - Math.pow(t, 2.6) * 0.30));
    bp.setZ(i, Math.pow(t, 1.55) * 18.5);
  }
  bladeGeo.computeVertexNormals();

  const bladeMat = new THREE.MeshStandardMaterial({
    color:
      world.biome.id === 'costa_rica_dawn'
        ? 0x4b8f4e
        : world.biome.id === 'galapagos_dusk'
          ? 0x8e7c58
          : 0xb5a67c,
    emissive:
      world.biome.id === 'costa_rica_dawn'
        ? 0x1a3818
        : world.biome.id === 'galapagos_dusk'
          ? 0x2a1c14
          : 0x162028,
    emissiveIntensity: 0.38,
    roughness: 0.72,
    metalness: 0.0,
    side: THREE.DoubleSide,
  });

  bladeMat.customProgramCacheKey = () => 'boil_seaoats_v1';
  bladeMat.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = { value: 0 };
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        /* glsl */ `
        #include <common>
        uniform float uTime;
        `
      )
      .replace(
        '#include <begin_vertex>',
        /* glsl */ `
        #include <begin_vertex>
        float hT = clamp(transformed.y / 28.0, 0.0, 1.0);
        vec4 instOrigin = instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
        float gust = sin(uTime * 1.65 + instOrigin.x * 0.018 + instOrigin.z * 0.015) * 3.4
                   + sin(uTime * 3.2 + instOrigin.x * 0.045) * 1.1;
        transformed.x += gust * hT * hT;
        transformed.z += gust * 0.45 * hT * hT;
        `
      );
    world.seaOatShader = shader;
  };

  const bladesPerClump = 30;
  const total = world.layout.seaOats.length * bladesPerClump;
  const inst = new THREE.InstancedMesh(bladeGeo, bladeMat, total);
  inst.castShadow = false;
  inst.receiveShadow = true;

  const dummy = new THREE.Object3D();
  const color = new THREE.Color();
  let idx = 0;
  for (let oi = 0; oi < world.layout.seaOats.length; oi++) {
    const o = world.layout.seaOats[oi];
    for (let k = 0; k < bladesPerClump; k++) {
      const a = (k / bladesPerClump) * Math.PI * 2 + o.rot + (k % 5) * 0.31;
      const r = Math.sqrt((k + 0.5) / bladesPerClump) * 11 * o.scale;
      const bx = o.x + Math.cos(a) * r;
      const bz = o.z + Math.sin(a) * r;
      const by = getBeachHeight(bx, bz, world.layout) - 0.6;
      dummy.position.set(bx, by, bz);
      dummy.rotation.set(0.10 + (k % 4) * 0.06, a, ((k % 3) - 1) * 0.08);
      const sc = o.scale * (0.68 + ((k * 17) % 10) * 0.065);
      dummy.scale.set(sc, sc * (0.85 + (k % 5) * 0.08), sc);
      dummy.updateMatrix();
      inst.setMatrixAt(idx, dummy.matrix);

      const baseHue =
        world.biome.id === 'costa_rica_dawn' ? 0.34 : world.biome.id === 'galapagos_dusk' ? 0.08 : 0.12;
      color.setHSL(baseHue + (k % 5) * 0.014, world.biome.id === 'costa_rica_dawn' ? 0.42 : 0.24, 0.34 + (k % 7) * 0.025);
      inst.setColorAt(idx, color);
      idx++;
    }
  }
  inst.instanceMatrix.needsUpdate = true;
  if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
  world.group.add(inst);
}

function buildUnderwaterKelp(world) {
  const segs = 6;
  const frondGeo = new THREE.PlaneGeometry(1.55, 13.5, 1, segs);
  frondGeo.translate(0, 6.75, 0);
  const fp = frondGeo.attributes.position;
  for (let i = 0; i < fp.count; i++) {
    const y = fp.getY(i);
    const t = Math.max(0, Math.min(1, y / 13.5));
    const wMod = Math.max(0.04, Math.pow(1.0 - t, 0.72) * (0.75 + 0.45 * Math.sin(t * Math.PI)));
    fp.setX(i, fp.getX(i) * wMod);
    fp.setZ(i, Math.sin(t * Math.PI * 1.4) * 1.15);
  }
  frondGeo.computeVertexNormals();

  const kelpMat = new THREE.MeshStandardMaterial({
    color: 0x3b6e55,
    emissive: 0x0b2622,
    emissiveIntensity: 0.35,
    roughness: 0.58,
    metalness: 0.0,
    side: THREE.DoubleSide,
  });

  kelpMat.customProgramCacheKey = () => 'boil_kelp_v1';
  kelpMat.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = { value: 0 };
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        /* glsl */ `
        #include <common>
        uniform float uTime;
        `
      )
      .replace(
        '#include <begin_vertex>',
        /* glsl */ `
        #include <begin_vertex>
        float kT = clamp(transformed.y / 13.5, 0.0, 1.0);
        vec4 kOrigin = instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
        float surge = sin(uTime * 1.85 - kOrigin.z * 0.032 + kOrigin.x * 0.022) * 3.6;
        float curl = cos(uTime * 2.6 + kOrigin.x * 0.045) * 1.2;
        transformed.z += surge * kT * kT;
        transformed.x += curl * kT * kT;
        `
      );
    world.kelpShader = shader;
  };

  const tufts = 56;
  const bladesPerTuft = 12;
  const total = tufts * bladesPerTuft;
  const inst = new THREE.InstancedMesh(frondGeo, kelpMat, total);
  const dummy = new THREE.Object3D();
  const color = new THREE.Color();
  let idx = 0;

  for (let t = 0; t < tufts; t++) {
    const u1 = (t * 0.6180339887) % 1;
    const u2 = ((t * 17 + 5) * 0.381966) % 1;
    const tx = -580 + u1 * 1160;
    const tz = 250 + u2 * 405;
    for (let k = 0; k < bladesPerTuft; k++) {
      const a = (k / bladesPerTuft) * Math.PI * 2 + t * 0.7;
      const r = Math.sqrt((k + 0.4) / bladesPerTuft) * 9.5;
      const bx = tx + Math.cos(a) * r;
      const bz = tz + Math.sin(a) * r;
      const by = getBeachHeight(bx, bz, world.layout) - 0.5;
      dummy.position.set(bx, by, bz);
      dummy.rotation.set(0.08, a, 0);
      const hSc = 0.65 + ((k * 13 + t) % 9) * 0.12;
      dummy.scale.set(0.8 + (k % 3) * 0.25, hSc, 1.0);
      dummy.updateMatrix();
      inst.setMatrixAt(idx, dummy.matrix);

      color.setHSL(0.38 + (k % 5) * 0.022, 0.36, 0.22 + (k % 4) * 0.045);
      inst.setColorAt(idx, color);
      idx++;
    }
  }
  inst.instanceMatrix.needsUpdate = true;
  if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
  world.group.add(inst);
}

function buildBurrows(world) {
  const throatMat = new THREE.MeshStandardMaterial({ color: 0x17120d, roughness: 1.0 });
  const throatGeo = new THREE.CylinderGeometry(4.2, 2.2, 5.5, 14, 1, true);
  for (const b of world.layout.burrows) {
    const m = new THREE.Mesh(throatGeo, throatMat);
    m.position.set(b.x, getBeachHeight(b.x, b.z, world.layout) - 1.8, b.z);
    world.group.add(m);
  }
}

function buildLanterns(world) {
  const model = world.assets?.models?.lanternPost || null;
  const tex = world.assets?.textures || {};
  const woodMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: tex.driftwoodAlbedo || null,
    normalMap: tex.driftwoodNormal || null,
    roughness: 0.90,
    vertexColors: Boolean(model),
  });

  for (const L of world.layout.lanterns) {
    const baseH = getBeachHeight(L.x, L.z, world.layout);
    if (model) {
      const post = model.clone(true);
      post.traverse((c) => {
        if (c.isMesh) {
          if (c.name.includes('Timber')) c.material = woodMat;
          c.castShadow = true;
          c.receiveShadow = true;
        }
      });
      post.position.set(L.x, baseH - 2, L.z);
      world.group.add(post);
    } else {
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(2.6, 3.6, 95, 8), woodMat);
      pole.position.set(L.x, baseH + 46, L.z);
      pole.castShadow = true;
      world.group.add(pole);
    }

    const bulbMat = new THREE.MeshBasicMaterial({ color: 0x3a2e22 });
    const bulb = new THREE.Mesh(new THREE.SphereGeometry(5.2, 12, 10), bulbMat);
    bulb.position.set(L.x, baseH + 80, L.z + 14);
    world.group.add(bulb);
    world.lanternBulbs.push(bulbMat);

    const light = new THREE.PointLight(world.biome.lanternColor, 0, 440, 1.45);
    light.position.set(L.x, baseH + 78, L.z + 14);
    world.group.add(light);
    world.lanternLights.push(light);

    const coneMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      uniforms: {
        uColor: { value: new THREE.Color(world.biome.lanternColor) },
        uOpacity: { value: 0 },
      },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        varying vec3 vNormalV;
        varying vec3 vViewPos;
        void main() {
          vUv = uv;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          vViewPos = -mv.xyz;
          vNormalV = normalize(normalMatrix * normal);
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 uColor;
        uniform float uOpacity;
        varying vec2 vUv;
        varying vec3 vNormalV;
        varying vec3 vViewPos;
        void main() {
          float edge = abs(dot(normalize(vNormalV), normalize(vViewPos)));
          float softEdge = pow(edge, 1.8);
          float vertFade = smoothstep(0.0, 0.35, vUv.y) * smoothstep(1.0, 0.55, vUv.y);
          gl_FragColor = vec4(uColor, softEdge * vertFade * uOpacity);
        }
      `,
    });
    const cone = new THREE.Mesh(new THREE.ConeGeometry(92, 124, 24, 1, true), coneMat);
    cone.position.set(L.x, baseH + 22, L.z + 14);
    world.group.add(cone);
    world.lanternCones.push(coneMat);
  }
}

function buildMines(world) {
  if (!world.layout.mines) return;
  const model = world.assets?.models?.beachMine || null;
  for (const m of world.layout.mines) {
    const grp = new THREE.Group();
    const baseH = getBeachHeight(m.x, m.z, world.layout);
    grp.position.set(m.x, baseH - 0.8, m.z);

    let mineMesh;
    if (model) {
      mineMesh = model.clone(true);
      mineMesh.traverse((c) => {
        if (c.isMesh) {
          c.castShadow = true;
          c.receiveShadow = true;
        }
      });
    } else {
      mineMesh = new THREE.Mesh(
        new THREE.SphereGeometry(4.0, 12, 8),
        new THREE.MeshStandardMaterial({ color: 0x3a322e, roughness: 0.6, metalness: 0.6 })
      );
    }
    grp.add(mineMesh);

    const ledMat = new THREE.MeshBasicMaterial({ color: 0xcc3318 });
    const led = new THREE.Mesh(new THREE.SphereGeometry(0.65, 8, 6), ledMat);
    led.position.set(0, 4.3, 0);
    grp.add(led);

    world.group.add(grp);
    world.mineMeshes.push({ data: m, grp, ledMat, state: 0 });
  }
}

function buildRocks(world) {
  const tex = world.assets?.textures || {};
  const model = world.assets?.models?.rock || null;
  const rockTint =
    world.biome.id === 'galapagos_dusk' ? 0x26232c : world.biome.id === 'costa_rica_dawn' ? 0x3f3936 : 0x9e9588;
  const rockMat = new THREE.MeshStandardMaterial({
    color: rockTint,
    map: tex.rockAlbedo || null,
    normalMap: tex.rockNormal || null,
    normalScale: new THREE.Vector2(1.4, 1.4),
    roughnessMap: tex.rockRoughness || null,
    roughness: world.biome.id === 'galapagos_dusk' ? 0.72 : 0.90,
    metalness: world.biome.id === 'galapagos_dusk' ? 0.08 : 0.02,
    envMapIntensity: world.biome.id === 'galapagos_dusk' ? 0.56 : 0.38,
    vertexColors: Boolean(model),
  });

  for (const rk of world.layout.rocks) {
    let m;
    if (model) {
      m = model.clone(true);
      m.traverse((c) => {
        if (c.isMesh) {
          c.material = rockMat;
          c.castShadow = true;
          c.receiveShadow = true;
        }
      });
    } else {
      m = new THREE.Mesh(new THREE.DodecahedronGeometry(1, 2), rockMat);
      m.castShadow = true;
      m.receiveShadow = true;
    }
    m.position.set(rk.x, getBeachHeight(rk.x, rk.z, world.layout) + rk.height * 0.18, rk.z);
    m.scale.set(rk.radius, rk.height, rk.radius * 0.88);
    m.rotation.set(rk.id * 0.3, rk.rot, rk.id * 0.15);
    world.group.add(m);
  }
}

function buildSargassumGoal(world) {
  const model = world.assets?.models?.seaweedClump || null;
  const raftMat = new THREE.MeshPhysicalMaterial({
    color: 0x8e863e,
    emissive: 0x1a382c,
    emissiveIntensity: 0.42,
    roughness: 0.32,
    clearcoat: 0.6,
    vertexColors: Boolean(model),
  });

  for (let x = -580; x <= 580; x += 38) {
    const wx = x + Math.sin(x * 0.07) * 14;
    const wz = WORLD.SARGASSUM_Z + Math.cos(x * 0.025) * 16;
    let m;
    if (model) {
      m = model.clone(true);
      m.traverse((c) => {
        if (c.isMesh) c.material = raftMat;
      });
      const sc = 15 + (Math.abs(x) % 9);
      m.scale.set(sc * 1.25, sc * 0.42, sc * 0.9);
    } else {
      const g = new THREE.SphereGeometry(1, 8, 5);
      g.scale(14, 2.2, 8);
      m = new THREE.Mesh(g, raftMat);
    }
    m.position.set(wx, -5.2, wz);
    m.rotation.y = (x * 0.17) % (Math.PI * 2);
    world.group.add(m);
    world.sargassumItems.push({ mesh: m, baseX: wx, baseZ: wz });
  }
}
