import * as THREE from 'three';
import { getBeachHeight, getBeachNormal } from '@shared/terrain.js';

const UP = new THREE.Vector3(0, 1, 0);
const MAX_PARTICLES = 1200;

/**
 * Zero-allocation pooled GPU particle system (soft sand grains, shorebreak spray mist,
 * water splashes, flipper kicks) + terrain-aligned Gaussian vibration & telegraph rings.
 */
export class VisualEffects {
  constructor(scene, assets = null) {
    this.scene = scene;
    this.assets = assets;
    this.ripples = [];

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
      size: 2.6,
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
      color: 0xd8e6f5,
      size: 46.0,
      map: assets?.textures?.particleMist || null,
      transparent: true,
      opacity: 0.045,
      depthWrite: false,
      sizeAttenuation: true,
    });
    this._mistPoints = new THREE.Points(this._mistGeo, this._mistMat);
    this._mistPoints.frustumCulled = false;
    this.scene.add(this._mistPoints);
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

  spawnRipple(x, z, maxRadius, color = 0xffb35c, layout = null, dur = 1.45) {
    const col = new THREE.Color(color);
    const mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uColor: { value: col },
        uAlpha: { value: 0.75 },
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
    const y = (layout ? getBeachHeight(x, z, layout) : 0) + 0.9;
    mesh.position.set(x, y, z);
    if (layout) {
      const n = getBeachNormal(x, z, layout, this._tmpNorm);
      this._tmpVec.set(n.x, n.y, n.z);
      mesh.quaternion.setFromUnitVectors(UP, this._tmpVec);
    }
    mesh.scale.setScalar(5);
    this.scene.add(mesh);
    this.ripples.push({ mesh, mat, age: 0, dur, maxRadius });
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
      this._emitParticle(
        x + sideX * side * 1.4,
        y + 0.3,
        z + sideZ * side * 1.4,
        backX * spd + sideX * side * (4 + Math.random() * 5) + spread * 0.3,
        (sprint ? 12 : 7) + Math.random() * 8,
        backZ * spd + sideZ * side * (4 + Math.random() * 5) + spread * 0.3,
        inWater ? 0.85 : 0.78,
        inWater ? 0.92 : 0.72,
        inWater ? 0.98 : 0.58,
        0.38 + Math.random() * 0.25,
        inWater ? 70 : 105
      );
    }
  }

  spawnSplash(x, y, z, count = 16) {
    this.spawnSandPuff(x, y, z, 0xdcebf7, count);
  }

  updateAmbient(time, dt, focusPos, wave) {
    if (!focusPos || !wave) return;
    const fx = focusPos.x;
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

    let anyAlive = false;
    for (let i = 0; i < MAX_PARTICLES; i++) {
      if (this._pAge[i] >= this._pDur[i]) continue;
      this._pAge[i] += safeDt;
      const k = i * 3;
      if (this._pAge[i] >= this._pDur[i]) {
        this._pPos[k + 1] = -9999;
      } else {
        anyAlive = true;
        this._pVel[k + 1] -= this._pGrav[i] * safeDt;
        this._pPos[k] += this._pVel[k] * safeDt;
        this._pPos[k + 1] += this._pVel[k + 1] * safeDt;
        this._pPos[k + 2] += this._pVel[k + 2] * safeDt;
      }
    }

    if (anyAlive || this._pCursor > 0) {
      this._sandGeo.attributes.position.needsUpdate = true;
      this._sandGeo.attributes.color.needsUpdate = true;
    }
  }
}
