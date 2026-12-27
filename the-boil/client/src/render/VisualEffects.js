import * as THREE from 'three';
import { getBeachHeight, getBeachNormal, getWaterHeight } from '@shared/terrain.js';

const UP = new THREE.Vector3(0, 1, 0);
const MAX_PARTICLES = 1500;

/**
 * Zero-allocation pooled GPU particle system (soft sand grains, shorebreak spray mist,
 * water splashes, flipper kicks) + terrain-aligned Gaussian vibration & telegraph rings.
 */
export class VisualEffects {
  constructor(scene, assets = null) {
    this.scene = scene;
    this.assets = assets;
    this.ripples = [];
    this.bloodClouds = [];
    this.explosions = [];
    this.flares = [];
    this._fireballGeo = new THREE.SphereGeometry(1, 32, 22);
    this._flareGeo = new THREE.SphereGeometry(2.4, 10, 8);
    // Warm additive ground-light pool shader (lights up moonlit sand around fireballs & flares
    // with ZERO extra THREE.PointLight shader recompilation or per-pixel PBR overhead!)
    this._glowGeo = new THREE.PlaneGeometry(2, 2).rotateX(-Math.PI / 2);

    // Terrain-hugging Gaussian pulse quad (no hard flat geometric ring edges!)
    this.rippleGeo = new THREE.PlaneGeometry(2, 2).rotateX(-Math.PI / 2);
    this._tmpNorm = { x: 0, y: 1, z: 0 };
    this._tmpVec = new THREE.Vector3();

    // Pooled GPU sand/splash particles (zero per-burst BufferGeometry allocation!)
    this._pPos = new Float32Array(MAX_PARTICLES * 3);
    this._pVel = new Float32Array(MAX_PARTICLES * 3);
    this._pCol = new Float32Array(MAX_PARTICLES * 3);
    this._pAge = new Float32Array(MAX_PARTICLES);
    this._pDur = new Float32Array(MAX_PARTICLES);
    this._pGrav = new Float32Array(MAX_PARTICLES);
    this._pCursor = 0;

    for (let i = 0; i < MAX_PARTICLES; i++) {
      this._pPos[i * 3 + 1] = -9999;
      this._pAge[i] = 1;
      this._pDur[i] = 0.001;
    }

    this._sandGeo = new THREE.BufferGeometry();
    this._sandGeo.setAttribute('position', new THREE.BufferAttribute(this._pPos, 3));
    this._sandGeo.setAttribute('color', new THREE.BufferAttribute(this._pCol, 3));

    this._sandMat = new THREE.PointsMaterial({
      size: 1.68,
      map: assets?.textures?.particleSand || null,
      vertexColors: true,
      transparent: true,
      opacity: 0.86,
      depthWrite: false,
      sizeAttenuation: true,
    });
    this._sandPoints = new THREE.Points(this._sandGeo, this._sandMat);
    this._sandPoints.frustumCulled = false;
    this.scene.add(this._sandPoints);

    // Pooled ambient coastal sea-spray mist & lantern motes
    this._mistCount = 160;
    this._mPos = new Float32Array(this._mistCount * 3);
    this._mVel = new Float32Array(this._mistCount * 3);
    this._mLife = new Float32Array(this._mistCount);
    for (let i = 0; i < this._mistCount; i++) {
      this._mPos[i * 3 + 1] = -9999;
      this._mLife[i] = Math.random();
    }
    this._mistGeo = new THREE.BufferGeometry();
    this._mistGeo.setAttribute('position', new THREE.BufferAttribute(this._mPos, 3));
    this._mistMat = new THREE.PointsMaterial({
      color: 0xc2ddf5,
      size: 52.0,
      map: assets?.textures?.particleMist || null,
      transparent: true,
      opacity: 0.115,
      depthWrite: false,
      sizeAttenuation: true,
    });
    this._mistPoints = new THREE.Points(this._mistGeo, this._mistMat);
    this._mistPoints.frustumCulled = false;
    this.scene.add(this._mistPoints);

    // Dedicated crisp translucent underwater micro-bubble & marine-snow pool (NO lumpy sand-cluster sprites!)
    this._bCount = 420;
    this._bPos = new Float32Array(this._bCount * 3);
    this._bVel = new Float32Array(this._bCount * 3);
    this._bCol = new Float32Array(this._bCount * 3);
    this._bAge = new Float32Array(this._bCount);
    this._bDur = new Float32Array(this._bCount);
    this._bGrav = new Float32Array(this._bCount);
    this._bCursor = 0;
    for (let i = 0; i < this._bCount; i++) {
      this._bPos[i * 3 + 1] = -9999;
      this._bAge[i] = 1;
      this._bDur[i] = 0.001;
    }
    this._bubbleGeo = new THREE.BufferGeometry();
    this._bubbleGeo.setAttribute('position', new THREE.BufferAttribute(this._bPos, 3));
    this._bubbleGeo.setAttribute('color', new THREE.BufferAttribute(this._bCol, 3));
    this._bubbleTex = this._makeBubbleTexture();
    this._bubbleMat = new THREE.PointsMaterial({
      size: 0.62,
      map: this._bubbleTex,
      vertexColors: true,
      transparent: true,
      opacity: 0.68,
      depthWrite: false,
      sizeAttenuation: true,
    });
    this._bubblePoints = new THREE.Points(this._bubbleGeo, this._bubbleMat);
    this._bubblePoints.frustumCulled = false;
    this.scene.add(this._bubblePoints);
  }

  _makeBubbleTexture() {
    if (typeof document === 'undefined') return null;
    const c = document.createElement('canvas');
    c.width = 64;
    c.height = 64;
    const ctx = c.getContext('2d');
    ctx.clearRect(0, 0, 64, 64);
    // Translucent hollow glass bubble rim
    const g = ctx.createRadialGradient(32, 32, 8, 32, 32, 29);
    g.addColorStop(0.0, 'rgba(210, 248, 255, 0.06)');
    g.addColorStop(0.68, 'rgba(185, 242, 255, 0.28)');
    g.addColorStop(0.86, 'rgba(235, 252, 255, 0.88)');
    g.addColorStop(1.0, 'rgba(235, 252, 255, 0.0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(32, 32, 29, 0, Math.PI * 2);
    ctx.fill();
    // Tiny crisp upper-left specular highlight glint
    ctx.fillStyle = 'rgba(255, 255, 255, 0.95)';
    ctx.beginPath();
    ctx.arc(22, 21, 5.2, 0, Math.PI * 2);
    ctx.fill();
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  _emitBubble(x, y, z, vx, vy, vz, r, g, b, dur = 1.0, grav = -18) {
    const i = this._bCursor;
    this._bCursor = (this._bCursor + 1) % this._bCount;
    const k = i * 3;
    this._bPos[k] = x;
    this._bPos[k + 1] = y;
    this._bPos[k + 2] = z;
    this._bVel[k] = vx;
    this._bVel[k + 1] = vy;
    this._bVel[k + 2] = vz;
    this._bCol[k] = r;
    this._bCol[k + 1] = g;
    this._bCol[k + 2] = b;
    this._bAge[i] = 0;
    this._bDur[i] = dur;
    this._bGrav[i] = grav;
  }

  setBiome(biomeId) {
    if (!this._mistMat) return;
    if (biomeId === 'costa_rica_dawn') {
      this._mistMat.color.setHex(0xf7caa0);
      this._mistMat.opacity = 0.13;
      this.sandRGB = [0.24, 0.21, 0.19]; // Dark wet volcanic sand kicks!
    } else if (biomeId === 'galapagos_dusk') {
      this._mistMat.color.setHex(0xdca0b2);
      this._mistMat.opacity = 0.12;
      this.sandRGB = [0.50, 0.42, 0.35]; // Ochre volcanic sand kicks!
    } else {
      this._mistMat.color.setHex(0xc2ddf5);
      this._mistMat.opacity = 0.115;
      this.sandRGB = [0.78, 0.72, 0.58]; // Pale Atlantic quartz sand kicks!
    }
  }

  setAssets(assets) {
    this.assets = assets;
    if (assets?.textures?.particleSand) {
      this._sandMat.map = assets.textures.particleSand;
      this._sandMat.needsUpdate = true;
    }
    if (assets?.textures?.particleMist) {
      this._mistMat.map = assets.textures.particleMist;
      this._mistMat.needsUpdate = true;
    }
  }

  _emitParticle(x, y, z, vx, vy, vz, r, g, b, dur = 0.75, grav = 95) {
    const i = this._pCursor;
    this._pCursor = (this._pCursor + 1) % MAX_PARTICLES;
    const k = i * 3;
    this._pPos[k] = x;
    this._pPos[k + 1] = y;
    this._pPos[k + 2] = z;
    this._pVel[k] = vx;
    this._pVel[k + 1] = vy;
    this._pVel[k + 2] = vz;
    this._pCol[k] = r;
    this._pCol[k + 1] = g;
    this._pCol[k + 2] = b;
    this._pAge[i] = 0;
    this._pDur[i] = dur;
    this._pGrav[i] = grav;
  }

  spawnRipple(x, z, maxRadius, color = 0xffb35c, layout = null, dur = 1.45, matchTime = 0) {
    const col = new THREE.Color(color);
    const mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uColor: { value: col },
        uAlpha: { value: 0.78 },
      },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() {
          vUv = uv * 2.0 - 1.0;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 uColor;
        uniform float uAlpha;
        varying vec2 vUv;
        void main() {
          float r = length(vUv);
          if (r > 1.0) discard;
          float ring1 = exp(-pow((r - 0.86) / 0.085, 2.0));
          float ring2 = exp(-pow((r - 0.62) / 0.06, 2.0)) * 0.42;
          float a = (ring1 + ring2) * uAlpha;
          gl_FragColor = vec4(uColor, a);
        }
      `,
    });

    const mesh = new THREE.Mesh(this.rippleGeo, mat);
    const groundY = layout ? getBeachHeight(x, z, layout) : 0;
    const waterY = layout && z > 140 ? getWaterHeight(x, z, matchTime, layout) : -999;
    const onWater = waterY > groundY;
    const y = onWater ? waterY + 0.65 : groundY + 0.9;
    mesh.position.set(x, y, z);
    if (layout && !onWater) {
      const n = getBeachNormal(x, z, layout, this._tmpNorm);
      this._tmpVec.set(n.x, n.y, n.z);
      mesh.quaternion.setFromUnitVectors(UP, this._tmpVec);
    }
    mesh.scale.setScalar(5);
    this.scene.add(mesh);
    this.ripples.push({ mesh, mat, age: 0, dur, maxRadius });
  }

  /**
   * Classic fiery coastal explosion: expanding glowing plasma fireball + warm PointLight flash +
   * billowing smoke + blazing ember sparks + towering sand geyser + ground shockwave!
   */
  spawnExplosion(x, y, z, scale = 1.0, layout = null) {
    const baseY = (layout ? getBeachHeight(x, z, layout) : y) + 1.2;

    const fireMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.NormalBlending,
      uniforms: {
        uAge: { value: 0 },
      },
      vertexShader: /* glsl */ `
        uniform float uAge;
        varying vec3 vNorm;
        varying vec3 vPos;
        void main() {
          // Smooth billowing multi-harmonic fireball plumes (zero harsh spiky facets!)
          float n1 = sin(position.x * 3.2 + uAge * 9.0) * cos(position.y * 3.1 - uAge * 8.0) * sin(position.z * 3.3 + uAge * 7.0);
          float n2 = sin((position.x + position.z) * 5.6 - uAge * 13.0) * cos(position.y * 5.2 + uAge * 11.0);
          vec3 displaced = position * (1.0 + n1 * 0.16 + n2 * 0.07);
          vPos = displaced;
          vNorm = normalize(normalMatrix * normal);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(displaced, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uAge;
        varying vec3 vNorm;
        varying vec3 vPos;
        void main() {
          float f1 = 0.5 + 0.5 * sin(vPos.x * 6.5 + uAge * 10.0) * cos(vPos.y * 6.0 - uAge * 12.0 + vPos.z * 5.0);
          float f2 = 0.5 + 0.5 * sin((vPos.x - vPos.z) * 11.5 - uAge * 15.0) * cos(vPos.y * 10.5 + uAge * 13.0);
          float turb = f1 * 0.65 + f2 * 0.35;
          // Soft volumetric falloff toward silhouette edge (zero polygonal rim!)
          float core = clamp(abs(vNorm.z), 0.0, 1.0);
          float softEdge = smoothstep(0.08, 0.72, core + (turb - 0.5) * 0.32);
          float heat = clamp((1.0 - uAge * 1.08) * (0.55 + core * 0.62) + (turb - 0.45) * 0.45, 0.0, 1.0);
          // Classic fireball ramp: dark char smoke -> deep crimson -> bright fiery orange -> incandescent white-gold core!
          vec3 smoke = vec3(0.09, 0.06, 0.05);
          vec3 red = vec3(0.95, 0.16, 0.02);
          vec3 orange = vec3(1.55, 0.62, 0.06);
          vec3 whiteHot = vec3(2.2, 1.95, 1.25);
          vec3 col = mix(smoke, red, smoothstep(0.10, 0.36, heat));
          col = mix(col, orange, smoothstep(0.32, 0.68, heat));
          col = mix(col, whiteHot, smoothstep(0.66, 0.96, heat));
          float alpha = softEdge * smoothstep(1.0, 0.25, uAge) * 0.94;
          gl_FragColor = vec4(col, alpha);
        }
      `,
    });

    const fireGroup = new THREE.Group();
    fireGroup.position.set(x, baseY + 2.5, z);
    const mainCore = new THREE.Mesh(this._fireballGeo, fireMat);
    fireGroup.add(mainCore);
    // 3 billowing secondary flame lobes clustered around the core for an organic classic explosion silhouette!
    const lobes = [
      [0.48, 0.36, 0.22, 0.72],
      [-0.44, 0.28, -0.26, 0.68],
      [0.08, 0.68, -0.30, 0.64],
    ];
    for (const [lx, ly, lz, lsc] of lobes) {
      const lobe = new THREE.Mesh(this._fireballGeo, fireMat);
      lobe.position.set(lx, ly, lz);
      lobe.scale.setScalar(lsc);
      fireGroup.add(lobe);
    }
    fireGroup.scale.setScalar(2.2 * scale);
    this.scene.add(fireGroup);
    const fireMesh = fireGroup;

    const glowMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uColor: { value: new THREE.Color(0xff8a24) },
        uAlpha: { value: 0.72 },
      },
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv * 2.0 - 1.0; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader:
        'uniform vec3 uColor; uniform float uAlpha; varying vec2 vUv; void main(){ float r = length(vUv); float a = pow(max(0.0, 1.0 - r), 2.2) * uAlpha; gl_FragColor = vec4(uColor, a); }',
    });
    const glowMesh = new THREE.Mesh(this._glowGeo, glowMat);
    glowMesh.position.set(x, baseY + 0.45, z);
    glowMesh.scale.setScalar(65 * scale);
    this.scene.add(glowMesh);

    this.explosions.push({ mesh: fireMesh, mat: fireMat, glowMesh, glowMat, age: 0, dur: 0.92, maxScale: 16.5 * scale, baseY, x, z, scale });

    // Fiery expanding ground shockwave ring
    this.spawnRipple(x, z, 52 * scale, 0xff7b29, layout, 0.75);

    // Towering quartz sand geyser + glowing blazing embers + rising dark smoke puffs!
    for (let i = 0; i < 42; i++) {
      const a = Math.random() * Math.PI * 2;
      const spd = (14 + Math.random() * 44) * scale;
      const isEmber = i < 16;
      const isSmoke = i >= 30;
      this._emitParticle(
        x + (Math.random() - 0.5) * 5,
        baseY + Math.random() * 3,
        z + (Math.random() - 0.5) * 5,
        Math.cos(a) * spd * (isSmoke ? 0.45 : 1.0),
        (isSmoke ? 24 : isEmber ? 46 : 58) + Math.random() * 36 * scale,
        Math.sin(a) * spd * (isSmoke ? 0.45 : 1.0),
        isEmber ? 1.0 : isSmoke ? 0.16 : 0.85,
        isEmber ? 0.58 + Math.random() * 0.35 : isSmoke ? 0.15 : 0.77,
        isEmber ? 0.14 : isSmoke ? 0.14 : 0.62,
        isSmoke ? 1.35 + Math.random() * 0.6 : 0.75 + Math.random() * 0.55,
        isSmoke ? -8 : isEmber ? 58 : 115
      );
    }
  }

  /**
   * Drifting golden Normandy parachute flare descending gently over the moonlit beach!
   */
  spawnFlare(x, y, z) {
    const orbMat = new THREE.MeshBasicMaterial({ color: 0xffe49c, transparent: true, opacity: 0.98 });
    const orb = new THREE.Mesh(this._flareGeo, orbMat);
    orb.position.set(x, y, z);
    this.scene.add(orb);

    const haloMat = new THREE.SpriteMaterial({
      map: this.assets?.textures?.particleMist || null,
      color: 0xffc66e,
      transparent: true,
      opacity: 0.75,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const halo = new THREE.Sprite(haloMat);
    halo.position.set(x, y, z);
    halo.scale.set(34, 34, 1);
    this.scene.add(halo);

    this.flares.push({ orb, orbMat, halo, haloMat, age: 0, dur: 14.0, x, y, z, driftX: (Math.random() - 0.5) * 8 });
  }

  /**
   * V-shaped foaming wake & tail churning behind a prowling/lunging Blacktip Reef Shark!
   */
  spawnSharkWake(x, waterY, z, yaw, speed, lunging = false) {
    const backX = -Math.sin(yaw);
    const backZ = -Math.cos(yaw);
    const sideX = Math.cos(yaw);
    const sideZ = -Math.sin(yaw);
    const count = lunging ? 10 : 4;
    for (let i = 0; i < count; i++) {
      const side = (i % 2 === 0 ? 1 : -1) * (1.8 + Math.random() * 2.2);
      this._emitParticle(
        x + sideX * side + backX * (2 + Math.random() * 6),
        waterY + 0.4,
        z + sideZ * side + backZ * (2 + Math.random() * 6),
        sideX * side * (3.5 + (lunging ? 5 : 1)) + backX * 8,
        (lunging ? 16 : 6) + Math.random() * 9,
        sideZ * side * (3.5 + (lunging ? 5 : 1)) + backZ * 8,
        0.86,
        0.95,
        1.0,
        0.48 + Math.random() * 0.35,
        75
      );
    }
  }

  spawnBlood(x, y, z, inWater) {
    const count = inWater ? 12 : 28;
    for (let i = 0; i < count; i++) {
      const angle = Math.random() * Math.PI * 2;
      const speed = Math.random() * (inWater ? 5 : 18);
      this._emitParticle(x, y, z, Math.cos(angle) * speed, Math.random() * (inWater ? 4 : 21),
        Math.sin(angle) * speed, 0.25 + Math.random() * 0.28, 0.004, 0.002, inWater ? 1.1 : 0.42, inWater ? 2 : 100);
    }
    if (!inWater) return;
    for (let i = 0; i < 5; i++) {
      if (this.bloodClouds.length >= 40) this.removeBloodCloud(0);
      const material = new THREE.SpriteMaterial({
        map: this.assets?.textures?.particleSand, color: 0x780b11,
        transparent: true, depthWrite: false, rotation: Math.random() * Math.PI,
      });
      const sprite = new THREE.Sprite(material);
      sprite.position.set(x + Math.random() * 4 - 2, y, z + Math.random() * 4 - 2);
      this.scene.add(sprite);
      this.bloodClouds.push({ sprite, age: 0, drift: Math.random() * 4 - 2 });
    }
  }

  removeBloodCloud(index) {
    const [{ sprite }] = this.bloodClouds.splice(index, 1);
    this.scene.remove(sprite);
    sprite.material.dispose();
  }

  spawnSandPuff(x, y, z, color = 0xdccbb0, count = 14) {
    const c = new THREE.Color(color);
    for (let i = 0; i < count; i++) {
      const a = Math.random() * Math.PI * 2;
      const s = 10 + Math.random() * 26;
      const shade = 0.85 + Math.random() * 0.3;
      this._emitParticle(
        x + (Math.random() - 0.5) * 2.4,
        y + 0.5,
        z + (Math.random() - 0.5) * 2.4,
        Math.cos(a) * s,
        16 + Math.random() * 24,
        Math.sin(a) * s,
        c.r * shade,
        c.g * shade,
        c.b * shade,
        0.55 + Math.random() * 0.35,
        92
      );
    }
  }

  spawnFlipperKick(x, y, z, yaw, sprint = false, inWater = false) {
    const count = sprint ? 6 : 3;
    const backX = -Math.sin(yaw);
    const backZ = -Math.cos(yaw);
    const sideX = Math.cos(yaw);
    const sideZ = -Math.sin(yaw);
    for (let i = 0; i < count; i++) {
      const side = i % 2 === 0 ? 1 : -1;
      const spread = (Math.random() - 0.5) * 10;
      const spd = (sprint ? 16 : 9) + Math.random() * 8;
      const sRgb = this.sandRGB || [0.78, 0.72, 0.58];
      this._emitParticle(
        x + sideX * side * 1.4,
        y + 0.3,
        z + sideZ * side * 1.4,
        backX * spd + sideX * side * (4 + Math.random() * 5) + spread * 0.3,
        (sprint ? 12 : 7) + Math.random() * 8,
        backZ * spd + sideZ * side * (4 + Math.random() * 5) + spread * 0.3,
        inWater ? 0.85 : sRgb[0],
        inWater ? 0.92 : sRgb[1],
        inWater ? 0.98 : sRgb[2],
        0.38 + Math.random() * 0.25,
        inWater ? 70 : 105
      );
    }
  }

  spawnSplash(x, y, z, count = 16) {
    this.spawnSandPuff(x, y, z, 0xdcebf7, count);
  }

  /**
   * Shimmering buoyant underwater bubbles rising off the diving turtle's flippers & shell!
   */
  spawnDiveBubbles(x, y, z, yaw, count = 6) {
    const backX = -Math.sin(yaw);
    const backZ = -Math.cos(yaw);
    const sideX = Math.cos(yaw);
    const sideZ = -Math.sin(yaw);
    for (let i = 0; i < count; i++) {
      const side = (i % 2 === 0 ? 1 : -1) * (0.7 + Math.random() * 1.45);
      this._emitBubble(
        x + sideX * side + backX * (0.4 + Math.random() * 1.6),
        y + 0.2 + Math.random() * 0.7,
        z + sideZ * side + backZ * (0.4 + Math.random() * 1.6),
        backX * (1.5 + Math.random() * 3.0) + (Math.random() - 0.5) * 3.5,
        2.6 + Math.random() * 4.2,
        backZ * (1.5 + Math.random() * 3.0) + (Math.random() - 0.5) * 3.5,
        0.82 + Math.random() * 0.18,
        0.95 + Math.random() * 0.05,
        1.0,
        0.85 + Math.random() * 0.85,
        -16
      );
    }
  }

  /**
   * Dramatic dive-plunge / surface-breach foam burst + sparkling underwater micro-bubble plume!
   */
  spawnDivePlunge(x, y, z) {
    this.spawnSplash(x, y + 0.8, z, 14);
    for (let i = 0; i < 22; i++) {
      const a = Math.random() * Math.PI * 2;
      const r = 0.8 + Math.random() * 3.4;
      this._emitBubble(
        x + Math.cos(a) * r,
        y - 0.4 - Math.random() * 1.8,
        z + Math.sin(a) * r,
        Math.cos(a) * (3 + Math.random() * 5),
        -3 + Math.random() * 4,
        Math.sin(a) * (3 + Math.random() * 5),
        0.82,
        0.96,
        1.0,
        1.0 + Math.random() * 0.8,
        -20
      );
    }
  }

  updateAmbient(time, dt, focusPos, wave, underwater = 0) {
    if (!focusPos || !wave) return;
    const fx = focusPos.x;
    // Emit delicate sparkling drifting underwater marine snow around the camera when diving!
    if (underwater > 0.35 && Math.random() < 0.85) {
      for (let m = 0; m < 3; m++) {
        this._emitBubble(
          focusPos.x + (Math.random() - 0.5) * 65,
          focusPos.y + (Math.random() - 0.5) * 26,
          focusPos.z + (Math.random() - 0.5) * 65,
          (Math.random() - 0.5) * 2.0,
          -0.4 + Math.random() * 1.2,
          -2.0 + Math.random() * 2.5,
          0.68,
          0.92,
          0.96,
          1.6 + Math.random() * 1.1,
          -1.2
        );
      }
    }
    for (let i = 0; i < this._mistCount; i++) {
      this._mLife[i] -= dt * 0.24;
      const k = i * 3;
      if (this._mLife[i] <= 0) {
        this._mLife[i] = 0.6 + Math.random() * 0.8;
        // Spawn gentle salt-spray mist along the breaking wave crest around the player's X corridor!
        this._mPos[k] = fx + (Math.random() - 0.5) * 620;
        this._mPos[k + 1] = -3.0 + Math.random() * 4.0;
        this._mPos[k + 2] = wave.breakCrestZ + (Math.random() - 0.5) * 42;
        this._mVel[k] = (Math.random() - 0.5) * 10;
        this._mVel[k + 1] = 2.5 + Math.random() * 4.5;
        this._mVel[k + 2] = -14 - Math.random() * 14; // drifts landward with coastal sea breeze
      } else {
        this._mPos[k] += this._mVel[k] * dt;
        this._mPos[k + 1] += this._mVel[k + 1] * dt;
        this._mPos[k + 2] += this._mVel[k + 2] * dt;
      }
    }
    this._mistGeo.attributes.position.needsUpdate = true;
  }

  update(dt) {
    const safeDt = Math.min(0.08, Math.max(0.001, dt || 1 / 60));

    for (let i = this.bloodClouds.length - 1; i >= 0; i--) {
      const cloud = this.bloodClouds[i];
      cloud.age += safeDt;
      const t = cloud.age / 3.2;
      if (t >= 1) {
        this.removeBloodCloud(i);
        continue;
      }
      const { sprite, drift } = cloud;
      sprite.position.x += drift * safeDt;
      sprite.position.z += 2.5 * safeDt;
      sprite.scale.set(4 + 21 * t, 3 + 9 * t, 1);
      sprite.material.opacity = 0.52 * (1 - t) ** 2;
    }

    for (let i = this.ripples.length - 1; i >= 0; i--) {
      const r = this.ripples[i];
      r.age += safeDt;
      const t = r.age / r.dur;
      if (t >= 1) {
        this.scene.remove(r.mesh);
        r.mat.dispose();
        this.ripples.splice(i, 1);
      } else {
        const ease = 1 - Math.pow(1 - t, 2.2);
        r.mesh.scale.setScalar(5 + ease * r.maxRadius);
        r.mat.uniforms.uAlpha.value = (1 - t) * 0.78;
      }
    }

    for (let i = this.explosions.length - 1; i >= 0; i--) {
      const ex = this.explosions[i];
      ex.age += safeDt;
      const t = ex.age / ex.dur;
      if (t >= 1) {
        this.scene.remove(ex.mesh);
        this.scene.remove(ex.glowMesh);
        ex.mat.dispose();
        ex.glowMat.dispose();
        this.explosions.splice(i, 1);
      } else {
        const sc = 2.5 + Math.pow(t, 0.42) * ex.maxScale;
        ex.mesh.scale.set(sc, sc * (1.0 + t * 0.35), sc);
        ex.mesh.position.y = ex.baseY + 2.5 + t * 14.0;
        ex.mat.uniforms.uAge.value = t;
        ex.glowMat.uniforms.uAlpha.value = Math.max(0, 0.72 * Math.pow(1 - t, 1.8) * (0.88 + Math.sin(ex.age * 55) * 0.12));
        ex.glowMesh.scale.setScalar((48 + t * 44) * ex.scale);
      }
    }

    for (let i = this.flares.length - 1; i >= 0; i--) {
      const fl = this.flares[i];
      fl.age += safeDt;
      const t = fl.age / fl.dur;
      if (t >= 1) {
        this.scene.remove(fl.orb);
        this.scene.remove(fl.halo);
        fl.orbMat.dispose();
        fl.haloMat.dispose();
        this.flares.splice(i, 1);
      } else {
        fl.y -= 8.5 * safeDt;
        fl.x += fl.driftX * safeDt + Math.sin(fl.age * 1.4) * 2.5 * safeDt;
        fl.orb.position.set(fl.x, fl.y, fl.z);
        fl.halo.position.set(fl.x, fl.y, fl.z);
        const fade = t > 0.78 ? (1 - t) / 0.22 : 1.0;
        const flick = 0.88 + Math.sin(fl.age * 24) * 0.12;
        fl.haloMat.opacity = 0.75 * fade * flick;
        fl.halo.scale.setScalar(34 * (0.92 + flick * 0.14));
        fl.orbMat.opacity = fade;
        if (Math.random() < 0.35) {
          this._emitParticle(fl.x, fl.y + 1.5, fl.z, (Math.random() - 0.5) * 3, 2, (Math.random() - 0.5) * 3, 0.75, 0.68, 0.52, 0.9, -4);
        }
      }
    }

    let sandChanged = false;
    for (let i = 0; i < MAX_PARTICLES; i++) {
      if (this._pAge[i] >= this._pDur[i]) continue;
      sandChanged = true;
      this._pAge[i] += safeDt;
      const k = i * 3;
      if (this._pAge[i] >= this._pDur[i]) {
        this._pPos[k + 1] = -9999;
      } else {
        this._pVel[k + 1] -= this._pGrav[i] * safeDt;
        this._pPos[k] += this._pVel[k] * safeDt;
        this._pPos[k + 1] += this._pVel[k + 1] * safeDt;
        this._pPos[k + 2] += this._pVel[k + 2] * safeDt;
      }
    }

    if (sandChanged) {
      this._sandGeo.attributes.position.needsUpdate = true;
      this._sandGeo.attributes.color.needsUpdate = true;
    }

    let bubbleChanged = false;
    for (let i = 0; i < this._bCount; i++) {
      if (this._bAge[i] >= this._bDur[i]) continue;
      bubbleChanged = true;
      this._bAge[i] += safeDt;
      const k = i * 3;
      if (this._bAge[i] >= this._bDur[i] || this._bPos[k + 1] > -4.8) {
        this._bPos[k + 1] = -9999;
      } else {
        this._bVel[k + 1] = Math.min(11, this._bVel[k + 1] - this._bGrav[i] * safeDt);
        const wob = Math.sin(this._bAge[i] * 8.5 + i * 1.7) * 1.6;
        this._bPos[k] += (this._bVel[k] + wob) * safeDt;
        this._bPos[k + 1] += this._bVel[k + 1] * safeDt;
        this._bPos[k + 2] += this._bVel[k + 2] * safeDt;
      }
    }
    if (bubbleChanged) {
      this._bubbleGeo.attributes.position.needsUpdate = true;
      this._bubbleGeo.attributes.color.needsUpdate = true;
    }
  }
}
