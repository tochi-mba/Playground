import * as THREE from 'three';
import { createRng, getBeachHeight } from '@shared/terrain.js';

/**
 * Builds distinct, low-draw-call signature horizon & coastal landmarks for each biome
 * so Florida Moonlight, Costa Rica Arribada, and Galápagos Cove look unmistakably different!
 */
export function buildBiomeLandmarks(world) {
  world.lighthouseBeam = null;
  world.fireflyMat = null;
  world.palmShader = null;

  const id = world.biome.id;
  if (id === 'florida_moonlight') {
    buildFloridaCoastline(world);
  } else if (id === 'costa_rica_dawn') {
    buildCostaRicaRainforest(world);
  } else if (id === 'galapagos_dusk') {
    buildGalapagosVolcanicCove(world);
  }
}

function buildFloridaCoastline(world) {
  // 1. Distant eastern coastal headland + iconic Atlantic striped Lighthouse with rotating volumetric beam!
  const headlandMat = new THREE.MeshStandardMaterial({ color: 0x1d2530, roughness: 0.94, metalness: 0.0 });
  const headlandGeo = new THREE.DodecahedronGeometry(1, 2);
  const headland = new THREE.Mesh(headlandGeo, headlandMat);
  headland.position.set(1040, -14, 590);
  headland.scale.set(220, 62, 165);
  world.group.add(headland);

  const lhGroup = new THREE.Group();
  lhGroup.position.set(1020, 34, 565);

  const towerGeo = new THREE.CylinderGeometry(7.5, 13.5, 92, 12);
  const towerMat = new THREE.MeshStandardMaterial({ color: 0xd8d2c6, roughness: 0.72 });
  const tower = new THREE.Mesh(towerGeo, towerMat);
  tower.position.y = 46;
  lhGroup.add(tower);

  const bandGeo = new THREE.CylinderGeometry(9.6, 11.4, 24, 12);
  const bandMat = new THREE.MeshStandardMaterial({ color: 0x992c28, roughness: 0.78 });
  const band = new THREE.Mesh(bandGeo, bandMat);
  band.position.y = 52;
  lhGroup.add(band);

  const capGeo = new THREE.ConeGeometry(10.5, 16, 12);
  const capMat = new THREE.MeshStandardMaterial({ color: 0x1c2128, roughness: 0.6 });
  const cap = new THREE.Mesh(capGeo, capMat);
  cap.position.y = 104;
  lhGroup.add(cap);

  const lampMat = new THREE.MeshBasicMaterial({ color: 0xffe6a8 });
  const lamp = new THREE.Mesh(new THREE.SphereGeometry(6.2, 10, 8), lampMat);
  lamp.position.y = 95;
  lhGroup.add(lamp);

  // Soft additive dual-cone rotating volumetric lighthouse sweep beam (zero PointLight cost!)
  const beamPivot = new THREE.Group();
  beamPivot.position.y = 95;
  const beamMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    uniforms: { uColor: { value: new THREE.Color(0xffe1a0) } },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vN;
      varying vec3 vV;
      void main() {
        vUv = uv;
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vV = -mv.xyz;
        vN = normalize(normalMatrix * normal);
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      varying vec2 vUv;
      varying vec3 vN;
      varying vec3 vV;
      void main() {
        float rim = pow(abs(dot(normalize(vN), normalize(vV))), 1.7);
        float lenFade = smoothstep(0.0, 0.25, vUv.y) * smoothstep(1.0, 0.15, vUv.y);
        gl_FragColor = vec4(uColor, rim * lenFade * 0.24);
      }
    `,
  });
  const coneGeo = new THREE.ConeGeometry(88, 680, 16, 1, true);
  coneGeo.rotateZ(Math.PI / 2);
  coneGeo.translate(340, 0, 0);
  const beamA = new THREE.Mesh(coneGeo, beamMat);
  const beamB = new THREE.Mesh(coneGeo, beamMat);
  beamB.rotation.y = Math.PI;
  beamPivot.add(beamA, beamB);
  lhGroup.add(beamPivot);
  world.lighthouseBeam = beamPivot;
  world.group.add(lhGroup);

  // 2. Weathered wooden Atlantic dune walkover fence posts framing the high landward ridge (1 instanced draw call!)
  const postGeo = new THREE.BoxGeometry(2.6, 26, 2.2);
  postGeo.translate(0, 12, 0);
  const postMat = new THREE.MeshStandardMaterial({ color: 0x6a5e4e, roughness: 0.94 });
  const posts = new THREE.InstancedMesh(postGeo, postMat, 68);
  const dummy = new THREE.Object3D();
  for (let i = 0; i < 68; i++) {
    const px = -660 + i * 20;
    const pz = -465 + Math.sin(px * 0.012) * 14;
    const py = getBeachHeight(px, pz, world.layout) - 2.0;
    dummy.position.set(px, py, pz);
    dummy.rotation.set(((i % 5) - 2) * 0.04, 0, ((i % 7) - 3) * 0.035);
    dummy.scale.set(1, 0.85 + (i % 4) * 0.1, 1);
    dummy.updateMatrix();
    posts.setMatrixAt(i, dummy.matrix);
  }
  posts.receiveShadow = true;
  world.group.add(posts);

  // 3. Distant warm amber coastal resort lights with soft radial bokeh texture (no square pixels!)
  const glowPos = new Float32Array(26 * 3);
  const rng = createRng(90210);
  for (let i = 0; i < 26; i++) {
    glowPos[i * 3] = -920 + rng() * 1840;
    glowPos[i * 3 + 1] = 85 + rng() * 65;
    glowPos[i * 3 + 2] = -760 - rng() * 260;
  }
  const glowGeo = new THREE.BufferGeometry();
  glowGeo.setAttribute('position', new THREE.BufferAttribute(glowPos, 3));
  let bokehTex = world.assets?.textures?.particleMist || null;
  if (!bokehTex && typeof document !== 'undefined') {
    const bc = document.createElement('canvas');
    bc.width = 64;
    bc.height = 64;
    const bctx = bc.getContext('2d');
    const bg = bctx.createRadialGradient(32, 32, 2, 32, 32, 30);
    bg.addColorStop(0, 'rgba(255,244,210,1)');
    bg.addColorStop(0.35, 'rgba(255,190,105,0.65)');
    bg.addColorStop(1, 'rgba(255,150,60,0)');
    bctx.fillStyle = bg;
    bctx.fillRect(0, 0, 64, 64);
    bokehTex = new THREE.CanvasTexture(bc);
  }
  const glowMat = new THREE.PointsMaterial({
    color: 0xffb360,
    map: bokehTex,
    size: 24,
    transparent: true,
    opacity: 0.72,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  world.group.add(new THREE.Points(glowGeo, glowMat));
}

function buildCostaRicaRainforest(world) {
  const rng = createRng(51204);

  // 1. Distant misty Pacific volcanic jungle headlands framing the golden sunrise bay
  const ridgeMat = new THREE.MeshStandardMaterial({ color: 0x1c2b26, roughness: 0.96 });
  const ridgeGeo = new THREE.ConeGeometry(1, 1, 7);
  const headlands = [
    { x: 1080, y: 120, z: 720, sx: 420, sy: 290, sz: 310 },
    { x: 1320, y: 80, z: 960, sx: 360, sy: 210, sz: 280 },
    { x: -1160, y: 95, z: 840, sx: 390, sy: 240, sz: 300 },
  ];
  for (const h of headlands) {
    const m = new THREE.Mesh(ridgeGeo, ridgeMat);
    m.position.set(h.x, h.y - h.sy * 0.48, h.z);
    m.scale.set(h.sx, h.sy, h.sz);
    m.rotation.y = h.x * 0.01;
    world.group.add(m);
  }

  // 2. Lush wind-swept Tropical Coconut Palm Grove lining the upper rainforest dune ridge (2 InstancedMeshes!)
  const palmCount = 28;
  const trunkGeo = new THREE.CylinderGeometry(2.6, 5.2, 135, 7, 8);
  trunkGeo.translate(0, 67.5, 0);
  const tp = trunkGeo.attributes.position;
  for (let i = 0; i < tp.count; i++) {
    const t = tp.getY(i) / 135;
    tp.setZ(i, tp.getZ(i) + Math.pow(t, 1.85) * 38); // Graceful seaward lean!
  }
  trunkGeo.computeVertexNormals();
  const trunkMat = new THREE.MeshStandardMaterial({ color: 0x4b3c30, roughness: 0.92 });
  const trunks = new THREE.InstancedMesh(trunkGeo, trunkMat, palmCount);

  const frondGeo = new THREE.PlaneGeometry(14, 58, 2, 6);
  frondGeo.translate(0, 29, 0);
  const fp = frondGeo.attributes.position;
  for (let i = 0; i < fp.count; i++) {
    const t = fp.getY(i) / 58;
    const width = Math.sin(t * Math.PI) * (1.0 - t * 0.35);
    fp.setX(i, fp.getX(i) * Math.max(0.08, width));
    // Arch frond gracefully outward and downward like a real coconut palm!
    const zOut = t * 52;
    const yArch = Math.sin(t * Math.PI * 0.78) * 18 - t * t * 24;
    fp.setY(i, yArch);
    fp.setZ(i, zOut);
  }
  frondGeo.computeVertexNormals();
  const frondMat = new THREE.MeshStandardMaterial({
    color: 0x264e2e,
    roughness: 0.72,
    side: THREE.DoubleSide,
  });
  frondMat.customProgramCacheKey = () => 'boil_palm_frond_v1';
  frondMat.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = { value: 0 };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float uTime;')
      .replace(
        '#include <begin_vertex>',
        /* glsl */ `
        #include <begin_vertex>
        float tip = clamp(transformed.z / 52.0, 0.0, 1.0);
        vec4 pOrig = instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
        transformed.y += sin(uTime * 1.9 + pOrig.x * 0.015 + pOrig.z * 0.02) * 3.8 * tip * tip;
        transformed.x += cos(uTime * 1.4 + pOrig.x * 0.02) * 2.2 * tip * tip;
        `
      );
    world.palmShader = shader;
  };

  const frondsPerPalm = 8;
  const fronds = new THREE.InstancedMesh(frondGeo, frondMat, palmCount * frondsPerPalm);
  const dummy = new THREE.Object3D();
  const fDummy = new THREE.Object3D();
  let fIdx = 0;

  for (let i = 0; i < palmCount; i++) {
    const px = -680 + (i / (palmCount - 1)) * 1360 + (rng() - 0.5) * 42;
    const pz = -475 - rng() * 140;
    const py = getBeachHeight(px, pz, world.layout) - 4;
    const sc = 0.78 + rng() * 0.55;
    const yaw = (rng() - 0.5) * 0.9;
    dummy.position.set(px, py, pz);
    dummy.rotation.set(0, yaw, (rng() - 0.5) * 0.14);
    dummy.scale.setScalar(sc);
    dummy.updateMatrix();
    trunks.setMatrixAt(i, dummy.matrix);

    // Crown sits at top of leaning trunk (local 0, 135, 38)
    const crownX = px + Math.sin(yaw) * 38 * sc;
    const crownY = py + 133 * sc;
    const crownZ = pz + Math.cos(yaw) * 38 * sc;
    for (let k = 0; k < frondsPerPalm; k++) {
      fDummy.position.set(crownX, crownY, crownZ);
      fDummy.rotation.set(0.12 + (k % 2) * 0.22, yaw + (k / frondsPerPalm) * Math.PI * 2 + rng() * 0.25, 0);
      fDummy.scale.setScalar(sc * (0.85 + (k % 3) * 0.14));
      fDummy.updateMatrix();
      fronds.setMatrixAt(fIdx++, fDummy.matrix);
    }
  }
  trunks.instanceMatrix.needsUpdate = true;
  fronds.instanceMatrix.needsUpdate = true;
  world.group.add(trunks, fronds);

  // 3. Warm golden pulsing rainforest fireflies drifting gently above the upper dune jungle edge!
  const ffCount = 95;
  const ffPos = new Float32Array(ffCount * 3);
  const ffPhase = new Float32Array(ffCount);
  for (let i = 0; i < ffCount; i++) {
    const x = -640 + rng() * 1280;
    const z = -470 + rng() * 210;
    ffPos[i * 3] = x;
    ffPos[i * 3 + 1] = getBeachHeight(x, z, world.layout) + 12 + rng() * 48;
    ffPos[i * 3 + 2] = z;
    ffPhase[i] = rng() * Math.PI * 2;
  }
  const ffGeo = new THREE.BufferGeometry();
  ffGeo.setAttribute('position', new THREE.BufferAttribute(ffPos, 3));
  ffGeo.setAttribute('aPhase', new THREE.BufferAttribute(ffPhase, 1));
  const ffMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: { uTime: { value: 0 } },
    vertexShader: /* glsl */ `
      attribute float aPhase;
      uniform float uTime;
      varying float vPulse;
      void main() {
        vec3 p = position;
        p.x += sin(uTime * 0.55 + aPhase) * 9.0;
        p.y += cos(uTime * 0.85 + aPhase * 1.7) * 5.0;
        vPulse = pow(0.5 + 0.5 * sin(uTime * 2.4 + aPhase * 3.1), 2.4);
        vec4 mv = modelViewMatrix * vec4(p, 1.0);
        gl_PointSize = clamp((240.0 / max(20.0, -mv.z)) * (0.65 + 0.55 * vPulse), 2.5, 11.0);
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: /* glsl */ `
      varying float vPulse;
      void main() {
        float d = length(gl_PointCoord - 0.5);
        if (d > 0.5) discard;
        float glow = exp(-d * d * 18.0);
        gl_FragColor = vec4(1.0, 0.84, 0.36, glow * (0.25 + 0.75 * vPulse));
      }
    `,
  });
  world.fireflyMat = ffMat;
  world.group.add(new THREE.Points(ffGeo, ffMat));
}

function buildGalapagosVolcanicCove(world) {
  const tex = world.assets?.textures || {};
  const basaltMat = new THREE.MeshStandardMaterial({
    color: 0x221f26,
    normalMap: tex.rockNormal || null,
    normalScale: new THREE.Vector2(1.5, 1.5),
    roughness: 0.78,
    metalness: 0.08,
    envMapIntensity: 0.55,
  });

  // 1. Towering jagged Obsidian Basalt Sea-Stacks flanking BOTH sides of the sunset cove!
  const stackGeo = new THREE.CylinderGeometry(0.42, 1.15, 1, 6, 4);
  const sp = stackGeo.attributes.position;
  for (let i = 0; i < sp.count; i++) {
    const ang = Math.atan2(sp.getZ(i), sp.getX(i));
    const y = sp.getY(i);
    const crag = 0.82 + 0.28 * Math.sin(ang * 3.0 + y * 5.0);
    sp.setX(i, sp.getX(i) * crag);
    sp.setZ(i, sp.getZ(i) * crag);
  }
  stackGeo.computeVertexNormals();

  const stacks = [
    { x: -820, y: 72, z: 380, sx: 95, sy: 215, sz: 82, rot: 0.4 },
    { x: -940, y: 45, z: 540, sx: 135, sy: 155, sz: 115, rot: 1.2 },
    { x: 860, y: 88, z: 420, sx: 110, sy: 245, sz: 95, rot: 2.1 },
    { x: 740, y: 36, z: 290, sx: 68, sy: 110, sz: 58, rot: 0.8 },
    { x: 1020, y: 60, z: 650, sx: 145, sy: 190, sz: 120, rot: 1.8 },
  ];
  for (const s of stacks) {
    const m = new THREE.Mesh(stackGeo, basaltMat);
    m.position.set(s.x, s.y, s.z);
    m.scale.set(s.sx, s.sy, s.sz);
    m.rotation.y = s.rot;
    world.group.add(m);
  }

  // 2. Sculpted Craggy Volcanic Lava Arch (Darwin's Arch silhouette with eroded basalt strata!)
  const archGeo = new THREE.TorusGeometry(96, 28, 10, 28, Math.PI);
  const ap = archGeo.attributes.position;
  for (let i = 0; i < ap.count; i++) {
    const x = ap.getX(i);
    const y = ap.getY(i);
    const z = ap.getZ(i);
    // Flatten crown slightly like eroded volcanic basalt + add multi-harmonic crags & thick base legs!
    const archAng = Math.atan2(y, x);
    const crownFlat = Math.sin(archAng);
    const baseThick = 1.0 + Math.pow(Math.max(0, 1.0 - crownFlat), 2.0) * 0.55;
    const crag =
      Math.sin(x * 0.065 + z * 0.09) * 7.5 +
      Math.cos(y * 0.11 - x * 0.05) * 5.2 +
      Math.sin(z * 0.16 + y * 0.14) * 3.4;
    ap.setXYZ(
      i,
      x * baseThick + crag * 0.55,
      y * (1.0 - crownFlat * 0.12) + crag * 0.72,
      z * (0.9 + baseThick * 0.25) + crag * 0.65
    );
  }
  archGeo.computeVertexNormals();
  const arch = new THREE.Mesh(archGeo, basaltMat);
  arch.position.set(-540, -16, 690);
  arch.rotation.y = 0.42;
  arch.scale.set(1.18, 1.28, 0.92);
  world.group.add(arch);

  // 3. Sculpted hexagonal basalt cliff pillars & Opuntia lava cacti along the upper red-sand ridge!
  const pillarGeo = new THREE.CylinderGeometry(8, 12, 58, 6);
  const pillars = new THREE.InstancedMesh(pillarGeo, basaltMat, 34);
  const rng = createRng(74182);
  const dummy = new THREE.Object3D();
  for (let i = 0; i < 34; i++) {
    const side = i % 2 === 0 ? -1 : 1;
    const px = side * (360 + rng() * 440);
    const pz = -430 - rng() * 190;
    const py = getBeachHeight(px, pz, world.layout) + 12;
    dummy.position.set(px, py, pz);
    dummy.rotation.set((rng() - 0.5) * 0.22, rng() * Math.PI, (rng() - 0.5) * 0.22);
    dummy.scale.set(0.8 + rng() * 1.4, 0.7 + rng() * 1.5, 0.8 + rng() * 1.4);
    dummy.updateMatrix();
    pillars.setMatrixAt(i, dummy.matrix);
  }
  pillars.instanceMatrix.needsUpdate = true;
  world.group.add(pillars);
}
