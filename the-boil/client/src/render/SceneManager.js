import * as THREE from 'three';
import { BIOMES, WORLD } from '@shared/constants.js';
import { getBeachHeight } from '@shared/terrain.js';

export class SceneManager {
  constructor(canvas) {
    this.canvas = canvas;
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      powerPreference: 'high-performance',
      alpha: false,
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.18;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(62, window.innerWidth / window.innerHeight, 0.4, 4200);

    this.biome = BIOMES.florida_moonlight;
    this.quality = 'balanced'; // ultra | balanced | laptop
    this.fovBase = 62;
    this.cameraBob = 0.6;
    this.camPos = new THREE.Vector3(0, 28, -320);
    this.camLook = new THREE.Vector3(0, 8, 220);
    this.camYaw = 0;
    this.camPitch = 0.16;
    this.shake = 0;

    this._buildSky();
    this._buildLights();
    this.setBiome('florida_moonlight');
    this.setQuality('balanced');
    this.resize();
  }

  _buildSky() {
    const geo = new THREE.SphereGeometry(2600, 32, 20);
    this.skyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      uniforms: {
        uTopColor: { value: new THREE.Color(0x040b16) },
        uHorizonColor: { value: new THREE.Color(0x162942) },
        uMoonDir: { value: new THREE.Vector3(0.18, 0.36, 0.91).normalize() },
        uMoonColor: { value: new THREE.Color(0xcde0ff) },
        uTime: { value: 0 },
      },
      vertexShader: /* glsl */ `
        varying vec3 vWorldDir;
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldDir = normalize(wp.xyz);
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 uTopColor;
        uniform vec3 uHorizonColor;
        uniform vec3 uMoonDir;
        uniform vec3 uMoonColor;
        uniform float uTime;
        varying vec3 vWorldDir;

        float hash(vec2 p) {
          return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
        }

        void main() {
          vec3 d = normalize(vWorldDir);
          float h = clamp(d.y * 1.15 + 0.08, 0.0, 1.0);
          vec3 col = mix(uHorizonColor, uTopColor, pow(h, 0.65));

          // Soft atmospheric horizon band glow
          float band = exp(-abs(d.y - 0.03) * 9.0);
          col += uHorizonColor * band * 0.45;

          // Subtle twinkling stars high above
          if (d.y > 0.08) {
            vec2 starUv = floor(d.xz / (d.y + 0.25) * 140.0);
            float n = hash(starUv);
            if (n > 0.9965) {
              float tw = 0.65 + 0.35 * sin(uTime * 1.8 + n * 400.0);
              col += vec3(0.85, 0.91, 1.0) * tw * smoothstep(0.08, 0.45, d.y) * 0.85;
            }
          }

          // Crisp moon / dawn disc + atmospheric halo
          float md = max(dot(d, normalize(uMoonDir)), 0.0);
          col += uMoonColor * pow(md, 14.0) * 0.36;
          col += uMoonColor * pow(md, 140.0) * 0.75;
          col += vec3(1.0, 0.97, 0.92) * smoothstep(0.9985, 0.9994, md) * 1.9;

          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });
    this.skyMesh = new THREE.Mesh(geo, this.skyMat);
    this.scene.add(this.skyMesh);
  }

  _buildLights() {
    this.hemiLight = new THREE.HemisphereLight(0x3b587d, 0x26211b, 0.95);
    this.scene.add(this.hemiLight);

    // Grazing low-angle directional moonlight for long dramatic micro-shadows!
    this.moonLight = new THREE.DirectionalLight(0xaec8f0, 2.1);
    this.moonLight.position.set(160, 310, 760);
    this.moonLight.castShadow = true;
    this.moonLight.shadow.mapSize.set(1024, 1024);
    this.moonLight.shadow.camera.near = 60;
    this.moonLight.shadow.camera.far = 2000;
    const d = 560;
    this.moonLight.shadow.camera.left = -d;
    this.moonLight.shadow.camera.right = d;
    this.moonLight.shadow.camera.top = d;
    this.moonLight.shadow.camera.bottom = -d;
    this.moonLight.shadow.bias = -0.0005;
    this.moonLight.shadow.normalBias = 0.8;
    this.scene.add(this.moonLight);

    // Subtle cool rim fill from opposite horizon so silhouettes always read clearly (anti-gamma-cheese)
    this.rimLight = new THREE.DirectionalLight(0x39627e, 0.55);
    this.rimLight.position.set(-200, 140, -600);
    this.scene.add(this.rimLight);
  }

  setBiome(biomeId) {
    const b = BIOMES[biomeId] || BIOMES.florida_moonlight;
    this.biome = b;
    this.scene.background = new THREE.Color(b.skyTop);
    this.scene.fog = new THREE.FogExp2(b.fogColor, b.fogDensity);
    this.baseFogDensity = b.fogDensity;

    this.skyMat.uniforms.uTopColor.value.setHex(b.skyTop);
    this.skyMat.uniforms.uHorizonColor.value.setHex(b.skyHorizon);
    this.skyMat.uniforms.uMoonColor.value.setHex(b.moonColor);
    const md = new THREE.Vector3(...b.moonDir).normalize();
    this.skyMat.uniforms.uMoonDir.value.copy(md);

    this.moonLight.color.setHex(b.moonColor);
    this.moonLight.intensity = b.moonIntensity;
    this.moonLight.position.copy(md).multiplyScalar(900);

    this.hemiLight.color.setHex(b.hemiSky);
    this.hemiLight.groundColor.setHex(b.hemiGround);
    this.hemiLight.intensity = b.hemiIntensity;
  }

  setQuality(mode) {
    this.quality = mode;
    const dpr = window.devicePixelRatio || 1;
    if (mode === 'ultra') {
      this.renderer.setPixelRatio(Math.min(dpr, 1.8));
      this.renderer.shadowMap.enabled = true;
      this.moonLight.shadow.mapSize.set(2048, 2048);
    } else if (mode === 'laptop') {
      this.renderer.setPixelRatio(Math.min(dpr, 1.0));
      this.renderer.shadowMap.enabled = false;
    } else {
      this.renderer.setPixelRatio(Math.min(dpr, 1.5));
      this.renderer.shadowMap.enabled = true;
      this.moonLight.shadow.mapSize.set(1024, 1024);
    }
    this.resize();
  }

  setFov(fov) {
    this.fovBase = Math.max(52, Math.min(92, fov));
    this.camera.fov = this.fovBase;
    this.camera.updateProjectionMatrix();
  }

  setFogBoost(active, dt) {
    const target = active ? this.baseFogDensity * 2.15 : this.baseFogDensity;
    if (this.scene.fog) {
      this.scene.fog.density += (target - this.scene.fog.density) * Math.min(1, dt * 1.4);
    }
  }

  addShake(amount) {
    this.shake = Math.min(4.5, this.shake + amount);
  }

  resize() {
    const w = this.canvas.clientWidth || window.innerWidth;
    const h = this.canvas.clientHeight || window.innerHeight;
    if (w <= 0 || h <= 0) return;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h, false);
  }

  /**
   * Live 3D Start Menu macro camera: 3 inches above wet moonlit sand, drifting slowly.
   */
  updateMenuCamera(time, layout) {
    const tx = Math.sin(time * 0.14) * 95;
    const tz = -155 + Math.cos(time * 0.11) * 45;
    const ty = getBeachHeight(tx, tz, layout) + 18 + Math.sin(time * 0.25) * 3;
    this.camPos.lerp(new THREE.Vector3(tx, ty, tz), 0.04);
    this.camLook.lerp(new THREE.Vector3(Math.sin(time * 0.08) * 50, -4, 340), 0.04);
    this.camera.position.copy(this.camPos);
    this.camera.lookAt(this.camLook);
    this.skyMat.uniforms.uTime.value = time;
  }

  /**
   * Cozy nest lobby camera resting above the upper dune nest peering at gently rocking eggs.
   */
  updateLobbyCamera(time, nest, layout) {
    const nx = nest ? nest.x : -115;
    const nz = nest ? nest.z : WORLD.NEST_Z;
    const ny = layout ? getBeachHeight(nx, nz, layout) : 34;
    const camX = nx + Math.sin(time * 0.22) * 32;
    const camZ = nz - 58;
    const groundAtCam = layout ? getBeachHeight(camX, camZ, layout) : ny;
    const targetPos = new THREE.Vector3(camX, Math.max(ny + 20, groundAtCam + 16), camZ);
    const targetLook = new THREE.Vector3(nx, ny + 4.5, nz + 18);
    this.camPos.lerp(targetPos, 0.06);
    this.camLook.lerp(targetLook, 0.06);
    this.camera.position.copy(this.camPos);
    this.camera.lookAt(this.camLook);
    this.skyMat.uniforms.uTime.value = time;
  }

  /**
   * Horizon-locked critically damped follow camera (Z-roll = 0° ALWAYS — zero nausea!).
   */
  updateGameplayCamera({
    dt,
    time,
    actor,
    yaw,
    pitch,
    layout,
    eggMode,
    spectating,
    spectatorTarget,
  }) {
    this.skyMat.uniforms.uTime.value = time;
    this.shake = Math.max(0, this.shake - dt * 9.0);
    const jx = this.shake > 0.01 ? (Math.random() - 0.5) * this.shake : 0;
    const jy = this.shake > 0.01 ? (Math.random() - 0.5) * this.shake : 0;

    if (spectating && spectatorTarget) {
      const targetPos = new THREE.Vector3(
        spectatorTarget.x - Math.sin(yaw) * 65,
        spectatorTarget.y + 42,
        spectatorTarget.z - Math.cos(yaw) * 65
      );
      this.camPos.lerp(targetPos, Math.min(1, dt * 4));
      this.camLook.lerp(new THREE.Vector3(spectatorTarget.x, spectatorTarget.y + 4, spectatorTarget.z), Math.min(1, dt * 6));
      this.camera.position.copy(this.camPos);
      this.camera.lookAt(this.camLook);
      return;
    }

    if (eggMode) {
      // First-person inside translucent egg peering out through cracked shell slit toward moonlight!
      const pos = new THREE.Vector3(actor.x, actor.y + 2.6, actor.z - 1.5);
      const look = new THREE.Vector3(
        actor.x + Math.sin(yaw) * 28,
        actor.y + 7.5 + Math.sin(time * 2.1) * 0.4,
        actor.z + Math.cos(yaw) * 28
      );
      this.camPos.lerp(pos, Math.min(1, dt * 8));
      this.camLook.lerp(look, Math.min(1, dt * 8));
      this.camera.position.set(this.camPos.x + jx, this.camPos.y + jy, this.camPos.z);
      this.camera.lookAt(this.camLook);
      return;
    }

    let dist = 24;
    let height = 10.5;
    let lookAhead = 34;

    if (actor.role === 'seagull') {
      dist = 52;
      height = 24;
      lookAhead = 90;
    } else if (actor.role === 'crab') {
      dist = actor.burrowed ? 12 : 28;
      height = actor.burrowed ? 6.5 : 13;
      lookAhead = 46;
    } else if (actor.role === 'raccoon') {
      dist = 42;
      height = 20;
      lookAhead = 56;
    } else if (actor.role === 'shark') {
      dist = 56;
      height = 26;
      lookAhead = 76;
    }

    const bob =
      actor.role === 'turtle'
        ? Math.sin(time * 7.5) * 0.35 * this.cameraBob * (actor.state === 1 || actor.state === 3 ? 1 : 0.15)
        : 0;

    const desiredX = actor.x - Math.sin(yaw) * Math.cos(pitch * 0.5) * dist;
    const desiredZ = actor.z - Math.cos(yaw) * Math.cos(pitch * 0.5) * dist;
    const rawY = actor.y + height - Math.sin(pitch) * dist * 0.65 + bob;
    // Hard terrain clearance clamp so micro-ground camera NEVER slices under sand ripples!
    const minTerrainY = getBeachHeight(desiredX, desiredZ, layout) + (actor.role === 'turtle' ? 4.2 : 5.5);
    const desiredY = Math.max(rawY, minTerrainY);

    const smooth = Math.min(1, dt * 10);
    this.camPos.x += (desiredX - this.camPos.x) * smooth;
    this.camPos.y += (desiredY - this.camPos.y) * smooth;
    this.camPos.z += (desiredZ - this.camPos.z) * smooth;

    const lx = actor.x + Math.sin(yaw) * lookAhead;
    const ly = actor.y + (actor.role === 'seagull' ? -18 + pitch * 55 : 2.5 - pitch * 18);
    const lz = actor.z + Math.cos(yaw) * lookAhead;
    this.camLook.x += (lx - this.camLook.x) * smooth;
    this.camLook.y += (ly - this.camLook.y) * smooth;
    this.camLook.z += (lz - this.camLook.z) * smooth;

    this.camera.position.set(this.camPos.x + jx, this.camPos.y + jy, this.camPos.z);
    // Keep camera up-vector strictly world Y (horizon locked — zero barrel-roll nausea!)
    this.camera.up.set(0, 1, 0);
    this.camera.lookAt(this.camLook);
  }

  render() {
    this.renderer.render(this.scene, this.camera);
  }
}
