import * as THREE from 'three';
import { WORLD, BIOMES } from '@shared/constants.js';
import { getBeachHeight, getWaveState } from '@shared/terrain.js';

/**
 * Builds the 1:1 heightfield beach terrain with custom wet/dry sand PBR shader,
 * dynamic CanvasTexture flipper tracks, 3-part ocean surf with moon-road reflection & foam lace,
 * driftwood logs, seaweed cover, swaying sea oats, beachfront phototaxis lanterns,
 * coastal rocks, and floating Sargassum raft extraction line.
 */
export class BeachWorld {
  constructor(scene) {
    this.scene = scene;
    this.group = new THREE.Group();
    this.scene.add(this.group);

    this.layout = null;
    this.biome = BIOMES.florida_moonlight;
    this.sandMat = null;
    this.waterMat = null;
    this.seaweedMeshes = [];
    this.lanternLights = [];
    this.lanternBulbs = [];
    this.lanternCones = [];
    this.seaOatGroups = [];
    this.sargassumGroup = null;
    this.nestSandRing = null;

    // Dynamic sand track canvas stamped by player flippers & washed clean by ocean waves!
    this.trackCanvas = document.createElement('canvas');
    this.trackCanvas.width = 512;
    this.trackCanvas.height = 512;
    this.trackCtx = this.trackCanvas.getContext('2d');
    this.trackCtx.fillStyle = '#808080';
    this.trackCtx.fillRect(0, 0, 512, 512);
    this.trackTex = new THREE.CanvasTexture(this.trackCanvas);
    this.trackTex.wrapS = THREE.ClampToEdgeWrapping;
    this.trackTex.wrapT = THREE.ClampToEdgeWrapping;
    this._trackStampAccum = 0;
  }

  build(layout, biomeId = 'florida_moonlight') {
    // Clear previous beach props cleanly
    while (this.group.children.length > 0) {
      const child = this.group.children.pop();
      if (child.geometry) child.geometry.dispose();
    }
    this.seaweedMeshes = [];
    this.lanternLights = [];
    this.lanternBulbs = [];
    this.lanternCones = [];
    this.seaOatGroups = [];

    this.layout = layout;
    this.biome = BIOMES[biomeId] || BIOMES.florida_moonlight;

    // Reset tracks
    this.trackCtx.fillStyle = '#808080';
    this.trackCtx.fillRect(0, 0, 512, 512);
    this.trackTex.needsUpdate = true;

    this._buildTerrainMesh();
    this._buildOceanSurf();
    this._buildNestMarkers();
    this._buildDriftwood();
    this._buildSeaweed();
    this._buildSeaOats();
    this._buildBurrows();
    this._buildLanterns();
    this._buildRocks();
    this._buildSargassumGoal();
  }

  _buildTerrainMesh() {
    const segX = 128;
    const segZ = 120;
    const w = WORLD.MAX_X - WORLD.MIN_X + 240;
    const d = WORLD.MAX_Z - WORLD.MIN_Z + 180;
    const geo = new THREE.PlaneGeometry(w, d, segX, segZ);
    geo.rotateX(-Math.PI / 2);

    const pos = geo.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const wx = pos.getX(i);
      const wz = pos.getZ(i) + 30; // center offset toward surf
      pos.setZ(i, wz);
      pos.setY(i, getBeachHeight(wx, wz, this.layout));
    }
    geo.computeVertexNormals();

    this.sandMat = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uSwashZ: { value: 210 },
        uSunlineZ: { value: -540 },
        uDryColor: { value: new THREE.Color(this.biome.sandDry) },
        uWetColor: { value: new THREE.Color(this.biome.sandWet) },
        uMoonDir: { value: new THREE.Vector3(...this.biome.moonDir).normalize() },
        uMoonColor: { value: new THREE.Color(this.biome.moonColor) },
        uFogColor: { value: new THREE.Color(this.biome.fogColor) },
        uFogDensity: { value: this.biome.fogDensity },
        uTracks: { value: this.trackTex },
        uLantern0: { value: new THREE.Vector4(-390, 0, -425, 0) },
        uLantern1: { value: new THREE.Vector4(0, 0, -445, 0) },
        uLantern2: { value: new THREE.Vector4(390, 0, -425, 0) },
        uLanternColor: { value: new THREE.Color(this.biome.lanternColor) },
      },
      vertexShader: /* glsl */ `
        varying vec3 vWorldPos;
        varying vec3 vNormal;
        varying vec2 vTrackUv;
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldPos = wp.xyz;
          vNormal = normalize(mat3(modelMatrix) * normal);
          vTrackUv = vec2(
            (wp.x - (-700.0)) / 1400.0,
            (wp.z - (-500.0)) / 1060.0
          );
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        uniform float uSwashZ;
        uniform float uSunlineZ;
        uniform vec3 uDryColor;
        uniform vec3 uWetColor;
        uniform vec3 uMoonDir;
        uniform vec3 uMoonColor;
        uniform vec3 uFogColor;
        uniform float uFogDensity;
        uniform sampler2D uTracks;
        uniform vec4 uLantern0;
        uniform vec4 uLantern1;
        uniform vec4 uLantern2;
        uniform vec3 uLanternColor;

        varying vec3 vWorldPos;
        varying vec3 vNormal;
        varying vec2 vTrackUv;

        float hash(vec2 p) {
          return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
        }

        float noise(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          vec2 u = f * f * (3.0 - 2.0 * f);
          return mix(
            mix(hash(i + vec2(0.0, 0.0)), hash(i + vec2(1.0, 0.0)), u.x),
            mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x),
            u.y
          );
        }

        void main() {
          vec3 N = normalize(vNormal);
          vec3 V = normalize(cameraPosition - vWorldPos);
          vec3 L = normalize(uMoonDir);

          // Micro-scale sand ripple normal perturbation
          float rip1 = sin(vWorldPos.z * 0.42 + noise(vWorldPos.xz * 0.05) * 3.0);
          float grain = noise(vWorldPos.xz * 1.9) * 0.5 + noise(vWorldPos.xz * 6.5) * 0.5;
          vec2 grad = vec2(
            noise(vWorldPos.xz * 1.9 + vec2(0.3, 0.0)) - grain,
            rip1 * 0.16 + noise(vWorldPos.xz * 1.9 + vec2(0.0, 0.3)) - grain
          );

          // Dynamic wetness band driven by exact live swash runup line!
          float wetEdge = uSwashZ - 26.0 + sin(vWorldPos.x * 0.015) * 14.0;
          float wetness = smoothstep(wetEdge - 36.0, wetEdge + 34.0, vWorldPos.z);

          // Sample dynamic turtle flipper tracks
          float trackVal = texture2D(uTracks, clamp(vTrackUv, 0.0, 1.0)).r;
          float trackIndent = (trackVal - 0.5) * 1.6;

          N = normalize(N + vec3(grad.x * (0.42 - wetness * 0.28), 0.0, grad.y * (0.48 - wetness * 0.32)));
          N = normalize(N + vec3(trackIndent * 0.45, 0.0, trackIndent * 0.35));

          // Albedo: dry matte sand -> dark mirror-wet sand + subtle grain texture
          vec3 baseCol = mix(uDryColor, uWetColor, wetness);
          baseCol *= (0.86 + grain * 0.26);
          baseCol *= (1.0 - abs(trackIndent) * 0.22);

          // Scorch Sunline warm heat warning band creeping seaward from dunes
          if (uSunlineZ > -480.0) {
            float heat = smoothstep(uSunlineZ + 38.0, uSunlineZ - 25.0, vWorldPos.z) * (1.0 - wetness);
            baseCol = mix(baseCol, baseCol * vec3(1.22, 0.88, 0.62) + vec3(0.08, 0.03, 0.0), heat * 0.55);
          }

          // Grazing moonlight diffuse + lifted indigo hemisphere fill (anti-gamma-cheese!)
          float ndl = max(dot(N, L), 0.0);
          vec3 hemi = mix(vec3(0.09, 0.11, 0.15), vec3(0.18, 0.26, 0.36), N.y * 0.5 + 0.5);
          vec3 color = baseCol * (hemi + uMoonColor * ndl * 1.08);

          // Wet sand mirror moonlight specular sheen!
          vec3 H = normalize(L + V);
          float specPow = mix(10.0, 72.0, wetness);
          float specStr = mix(0.04, 0.92, wetness);
          float spec = pow(max(dot(N, H), 0.0), specPow) * specStr;
          color += uMoonColor * spec;

          // Dry quartz grain micro-sparkle under moonlight!
          float sparkleHash = hash(floor(vWorldPos.xz * 3.8));
          float sparkle = smoothstep(0.965, 1.0, sparkleHash) * pow(max(dot(N, H), 0.0), 18.0);
          color += uMoonColor * sparkle * (1.0 - wetness) * 0.72;

          // Warm amber beachfront lantern light pools (Phototaxis traps!)
          vec4 lanterns[3];
          lanterns[0] = uLantern0;
          lanterns[1] = uLantern1;
          lanterns[2] = uLantern2;
          for (int i = 0; i < 3; i++) {
            if (lanterns[i].w > 0.01) {
              float d = length(vWorldPos.xz - lanterns[i].xz);
              float att = clamp(1.0 - d / 340.0, 0.0, 1.0);
              color += uLanternColor * (att * att) * 1.05 * lanterns[i].w;
            }
          }

          // Exponential moonlit coastal fog
          float dist = length(cameraPosition - vWorldPos);
          float fogFactor = 1.0 - exp(-uFogDensity * uFogDensity * dist * dist);
          color = mix(color, uFogColor, clamp(fogFactor, 0.0, 1.0));

          gl_FragColor = vec4(color, 1.0);
        }
      `,
    });

    this.terrainMesh = new THREE.Mesh(geo, this.sandMat);
    this.terrainMesh.receiveShadow = true;
    this.group.add(this.terrainMesh);
  }

  _buildOceanSurf() {
    const geo = new THREE.PlaneGeometry(1800, 620, 120, 72);
    geo.rotateX(-Math.PI / 2);
    this.waterGeo = geo;

    this.waterMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: {
        uTime: { value: 0 },
        uSwashZ: { value: 210 },
        uBreakZ: { value: 300 },
        uDeepColor: { value: new THREE.Color(this.biome.waterDeep) },
        uShallowColor: { value: new THREE.Color(this.biome.waterShallow) },
        uFoamColor: { value: new THREE.Color(this.biome.foamColor) },
        uMoonDir: { value: new THREE.Vector3(...this.biome.moonDir).normalize() },
        uMoonColor: { value: new THREE.Color(this.biome.moonColor) },
        uFogColor: { value: new THREE.Color(this.biome.fogColor) },
        uFogDensity: { value: this.biome.fogDensity },
      },
      vertexShader: /* glsl */ `
        uniform float uTime;
        uniform float uSwashZ;
        uniform float uBreakZ;
        varying vec3 vWorldPos;
        varying vec3 vNormal;
        varying float vCrest;

        void main() {
          vec3 p = position;
          float wz = p.z + 410.0;
          float wx = p.x;
          float wave1 = sin(wz * 0.032 - uTime * 2.1 + wx * 0.008) * 3.6;
          float wave2 = sin(wz * 0.072 - uTime * 3.3 - wx * 0.015) * 1.4;
          float distBreak = wz - uBreakZ;
          float breaker = exp(-(distBreak * distBreak) / 1500.0) * 9.5;
          float swell = (wave1 + wave2) * smoothstep(uSwashZ, uSwashZ + 90.0, wz) + breaker;
          p.y = -6.0 + swell;
          // Follow swash slope smoothly up wet sand
          if (wz < uSwashZ + 40.0) {
            float up = smoothstep(uSwashZ + 40.0, uSwashZ - 6.0, wz);
            p.y += up * 12.5;
          }
          vec4 wp = modelMatrix * vec4(p.x, p.y, wz, 1.0);
          vWorldPos = wp.xyz;
          vCrest = clamp(breaker / 9.0 + max(0.0, wave1) * 0.12, 0.0, 1.0);
          vNormal = normalize(vec3(-cos(wx * 0.008) * 0.08, 1.0, -cos(wz * 0.032 - uTime * 2.1) * 0.25 - breaker * 0.06));
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        uniform float uSwashZ;
        uniform float uBreakZ;
        uniform vec3 uDeepColor;
        uniform vec3 uShallowColor;
        uniform vec3 uFoamColor;
        uniform vec3 uMoonDir;
        uniform vec3 uMoonColor;
        uniform vec3 uFogColor;
        uniform float uFogDensity;

        varying vec3 vWorldPos;
        varying vec3 vNormal;
        varying float vCrest;

        float hash(vec2 p) {
          return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
        }

        float noise(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          vec2 u = f * f * (3.0 - 2.0 * f);
          return mix(
            mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x),
            mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x),
            u.y
          );
        }

        void main() {
          float swashOffset = sin(vWorldPos.x * 0.011 + uTime * 0.31) * 10.0;
          float localSwash = uSwashZ + swashOffset;
          if (vWorldPos.z < localSwash - 10.0) discard;

          float depthT = clamp((vWorldPos.z - localSwash) / 220.0, 0.0, 1.0);
          vec3 N = normalize(vNormal + vec3(
            (noise(vWorldPos.xz * 0.09 + uTime * 0.25) - 0.5) * 0.22,
            0.0,
            (noise(vWorldPos.xz * 0.08 - uTime * 0.32) - 0.5) * 0.25
          ));
          vec3 V = normalize(cameraPosition - vWorldPos);
          vec3 L = normalize(uMoonDir);
          vec3 H = normalize(L + V);

          // Water color + moonlit teal SSS inside breaking crest!
          vec3 col = mix(uShallowColor, uDeepColor, pow(depthT, 0.72));
          col += vec3(0.06, 0.28, 0.28) * vCrest * 0.75;

          // Shimmering Moonlight Road reflection pointing seaward (natural turtle compass!)
          float fresnel = pow(1.0 - max(dot(N, V), 0.0), 3.2);
          float moonRoad = pow(max(dot(N, H), 0.0), 58.0) * 2.2 + pow(max(dot(N, H), 0.0), 12.0) * 0.28;
          col += uMoonColor * (moonRoad + fresnel * 0.38);

          // Dual-scrolling lacy surf foam at swash leading edge & breaking crest
          float lace1 = noise(vWorldPos.xz * 0.075 + vec2(0.0, -uTime * 0.45));
          float lace2 = noise(vWorldPos.xz * 0.16 + vec2(uTime * 0.2, -uTime * 0.65));
          float foamPattern = smoothstep(0.45, 0.76, lace1 * 0.6 + lace2 * 0.55);

          float leadingEdge = 1.0 - smoothstep(-2.0, 22.0, vWorldPos.z - localSwash);
          float breakFoam = exp(-pow((vWorldPos.z - uBreakZ) / 22.0, 2.0)) * 0.92;
          float totalFoam = clamp(leadingEdge * 0.95 + breakFoam * (0.45 + foamPattern * 0.65) + foamPattern * (1.0 - depthT) * 0.38, 0.0, 1.0);
          col = mix(col, uFoamColor * (0.85 + 0.15 * max(dot(N, L), 0.0)), totalFoam);

          // Smooth depth fade where thin swash meets wet sand
          float alpha = smoothstep(localSwash - 10.0, localSwash + 14.0, vWorldPos.z);
          alpha = mix(0.62, 0.96, alpha * clamp(depthT * 1.4, 0.0, 1.0));
          alpha = max(alpha, totalFoam * 0.9);

          float dist = length(cameraPosition - vWorldPos);
          float fogFactor = 1.0 - exp(-uFogDensity * uFogDensity * dist * dist);
          col = mix(col, uFogColor, clamp(fogFactor, 0.0, 1.0));

          gl_FragColor = vec4(col, alpha);
        }
      `,
    });

    this.waterMesh = new THREE.Mesh(geo, this.waterMat);
    this.group.add(this.waterMesh);
  }

  _buildNestMarkers() {
    // Subtle dark sand eggshell scatter bits around the 4 nest boils
    const shellMat = new THREE.MeshStandardMaterial({
      color: 0xe6dcc8,
      roughness: 0.72,
      metalness: 0.0,
    });
    const shellGeo = new THREE.SphereGeometry(2.2, 8, 6, 0, Math.PI * 1.5, 0, Math.PI * 0.65);

    for (const nest of this.layout.nests) {
      for (let k = 0; k < 6; k++) {
        const a = (k / 6) * Math.PI * 2 + nest.id;
        const r = nest.radius * (0.45 + (k % 2) * 0.32);
        const sx = nest.x + Math.cos(a) * r;
        const sz = nest.z + Math.sin(a) * r;
        const m = new THREE.Mesh(shellGeo, shellMat);
        m.position.set(sx, getBeachHeight(sx, sz, this.layout) + 0.6, sz);
        m.rotation.set(k * 0.5, a, k * 0.8);
        this.group.add(m);
      }
    }
  }

  _buildDriftwood() {
    const mat = new THREE.MeshStandardMaterial({
      color: 0x52483c,
      roughness: 0.92,
      metalness: 0.02,
    });
    for (const d of this.layout.driftwoods) {
      const geo = new THREE.CylinderGeometry(d.radius * 0.78, d.radius, d.len, 9, 1);
      geo.rotateZ(Math.PI / 2);
      const mesh = new THREE.Mesh(geo, mat);
      const y = getBeachHeight(d.x, d.z, this.layout) + d.radius * 0.52;
      mesh.position.set(d.x, y, d.z);
      mesh.rotation.y = -d.rot;
      mesh.rotation.z = (d.id % 3 - 1) * 0.04;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      this.group.add(mesh);
    }
  }

  _buildSeaweed() {
    const mat = new THREE.MeshStandardMaterial({
      color: 0x263f2a,
      roughness: 0.35, // glossy wet kelp
      metalness: 0.04,
    });
    const frondGeo = new THREE.SphereGeometry(1, 8, 5);
    frondGeo.scale(1.4, 0.32, 0.85);

    for (const sw of this.layout.seaweeds) {
      const grp = new THREE.Group();
      const baseH = getBeachHeight(sw.x, sw.z, this.layout);
      grp.position.set(sw.x, baseH + 0.8, sw.z);
      for (let i = 0; i < 6; i++) {
        const m = new THREE.Mesh(frondGeo, mat);
        const a = (i / 6) * Math.PI * 2 + sw.rot;
        const r = sw.radius * 0.36;
        m.position.set(Math.cos(a) * r, (i % 2) * 0.9, Math.sin(a) * r);
        m.scale.setScalar(sw.radius * (0.28 + (i % 3) * 0.08));
        m.rotation.y = a;
        m.receiveShadow = true;
        grp.add(m);
      }
      this.group.add(grp);
      this.seaweedMeshes.push({ data: sw, mesh: grp });
    }
  }

  _buildSeaOats() {
    const bladeMat = new THREE.MeshStandardMaterial({
      color: 0x676042,
      roughness: 0.88,
      side: THREE.DoubleSide,
    });
    const bladeGeo = new THREE.ConeGeometry(1.6, 26, 4);
    bladeGeo.translate(0, 13, 0);

    for (const o of this.layout.seaOats) {
      const grp = new THREE.Group();
      grp.position.set(o.x, getBeachHeight(o.x, o.z, this.layout) - 1, o.z);
      grp.scale.setScalar(o.scale);
      for (let k = 0; k < 5; k++) {
        const blade = new THREE.Mesh(bladeGeo, bladeMat);
        blade.rotation.y = (k / 5) * Math.PI * 2 + o.rot;
        blade.rotation.z = 0.25 + (k % 2) * 0.18;
        grp.add(blade);
      }
      this.group.add(grp);
      this.seaOatGroups.push(grp);
    }
  }

  _buildBurrows() {
    const holeMat = new THREE.MeshStandardMaterial({ color: 0x16120e, roughness: 1.0 });
    const geo = new THREE.CircleGeometry(7.2, 12);
    geo.rotateX(-Math.PI / 2);
    for (const b of this.layout.burrows) {
      const m = new THREE.Mesh(geo, holeMat);
      m.position.set(b.x, getBeachHeight(b.x, b.z, this.layout) + 0.5, b.z);
      this.group.add(m);
    }
  }

  _buildLanterns() {
    const poleMat = new THREE.MeshStandardMaterial({ color: 0x3b3129, roughness: 0.9 });
    for (const L of this.layout.lanterns) {
      const baseH = getBeachHeight(L.x, L.z, this.layout);
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(2.6, 3.6, 95, 7), poleMat);
      pole.position.set(L.x, baseH + 46, L.z);
      pole.castShadow = true;
      this.group.add(pole);

      const bulbMat = new THREE.MeshBasicMaterial({ color: 0x3a2e22 });
      const bulb = new THREE.Mesh(new THREE.SphereGeometry(7.5, 10, 8), bulbMat);
      bulb.position.set(L.x, baseH + 92, L.z);
      this.group.add(bulb);
      this.lanternBulbs.push(bulbMat);

      const light = new THREE.PointLight(this.biome.lanternColor, 0, 420, 1.4);
      light.position.set(L.x, baseH + 88, L.z);
      this.group.add(light);
      this.lanternLights.push(light);

      // Soft volumetric light cone when active
      const coneMat = new THREE.MeshBasicMaterial({
        color: this.biome.lanternColor,
        transparent: true,
        opacity: 0,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
      });
      const cone = new THREE.Mesh(new THREE.ConeGeometry(85, 130, 16, 1, true), coneMat);
      cone.position.set(L.x, baseH + 34, L.z);
      this.group.add(cone);
      this.lanternCones.push(coneMat);
    }
  }

  _buildRocks() {
    const rockMat = new THREE.MeshStandardMaterial({
      color: this.biome.id === 'galapagos_dusk' ? 0x2a282b : 0x4b4844,
      roughness: 0.85,
      metalness: 0.05,
    });
    const geo = new THREE.DodecahedronGeometry(1, 1);
    for (const rk of this.layout.rocks) {
      const m = new THREE.Mesh(geo, rockMat);
      m.position.set(rk.x, getBeachHeight(rk.x, rk.z, this.layout) + rk.height * 0.25, rk.z);
      m.scale.set(rk.radius, rk.height, rk.radius * 0.88);
      m.rotation.set(rk.id * 0.4, rk.rot, rk.id * 0.2);
      m.castShadow = true;
      m.receiveShadow = true;
      this.group.add(m);
    }
  }

  _buildSargassumGoal() {
    // Glowing moonlit floating kelp raft at WORLD.EXTRACTION_Z so players immediately see the goal!
    const grp = new THREE.Group();
    const raftMat = new THREE.MeshStandardMaterial({
      color: 0x3f6e49,
      emissive: 0x1a483c,
      emissiveIntensity: 0.65,
      roughness: 0.4,
    });
    const pieceGeo = new THREE.SphereGeometry(1, 8, 5);
    pieceGeo.scale(2.8, 0.38, 1.3);
    for (let x = -560; x <= 560; x += 48) {
      const m = new THREE.Mesh(pieceGeo, raftMat);
      m.position.set(x + Math.sin(x) * 14, -4.5, WORLD.SARGASSUM_Z + Math.cos(x * 0.03) * 10);
      m.scale.setScalar(8.5 + (Math.abs(x) % 5));
      m.rotation.y = (x * 0.1) % Math.PI;
      grp.add(m);
    }
    this.group.add(grp);
    this.sargassumGroup = grp;
  }

  stampTurtleTrack(x, z, yaw, sprint = false) {
    const u = ((x - WORLD.MIN_X) / (WORLD.MAX_X - WORLD.MIN_X)) * 512;
    const v = ((z - WORLD.MIN_Z) / (WORLD.MAX_Z - WORLD.MIN_Z)) * 512;
    if (u < 0 || u > 512 || v < 0 || v > 512) return;
    const ctx = this.trackCtx;
    ctx.save();
    ctx.translate(u, v);
    ctx.rotate(-yaw);
    ctx.fillStyle = sprint ? 'rgba(65,65,65,0.55)' : 'rgba(90,90,90,0.42)';
    ctx.fillRect(-3.0, -1.0, 2.2, 1.4);
    ctx.fillRect(0.8, -1.0, 2.2, 1.4);
    ctx.restore();
    this.trackTex.needsUpdate = true;
  }

  update(time, dt, sunlineZ = -540, activeLanterns = [false, false, false]) {
    const wave = getWaveState(time, 0);

    if (this.sandMat) {
      this.sandMat.uniforms.uTime.value = time;
      this.sandMat.uniforms.uSwashZ.value = wave.swashZ;
      this.sandMat.uniforms.uSunlineZ.value = sunlineZ;
      for (let i = 0; i < 3; i++) {
        const active = activeLanterns[i] ? 1.0 : 0.0;
        const u = this.sandMat.uniforms[`uLantern${i}`];
        if (u) u.value.w += (active - u.value.w) * Math.min(1, dt * 3.0);
        if (this.lanternLights[i]) {
          this.lanternLights[i].intensity += (active * 12000 - this.lanternLights[i].intensity) * Math.min(1, dt * 3.0);
        }
        if (this.lanternBulbs[i]) {
          this.lanternBulbs[i].color.setHex(active > 0.5 ? 0xffcf7e : 0x3a2e22);
        }
        if (this.lanternCones[i]) {
          this.lanternCones[i].opacity = active * 0.14;
        }
      }
    }

    if (this.waterMat) {
      this.waterMat.uniforms.uTime.value = time;
      this.waterMat.uniforms.uSwashZ.value = wave.swashZ;
      this.waterMat.uniforms.uBreakZ.value = wave.breakCrestZ;
    }

    // Gently sway dune sea oats in night breeze
    for (let i = 0; i < this.seaOatGroups.length; i++) {
      this.seaOatGroups[i].rotation.z = Math.sin(time * 1.4 + i * 0.7) * 0.08;
    }

    // Update seaweed flush visuals
    for (const item of this.seaweedMeshes) {
      const scattered = item.data.scatteredTimer > 0;
      item.mesh.scale.setScalar(scattered ? 0.35 : 1.0);
    }

    // Bob floating Sargassum goal raft on ocean swell
    if (this.sargassumGroup) {
      this.sargassumGroup.position.y = Math.sin(time * 1.9) * 1.6;
    }

    // Periodically wash wet-zone turtle tracks smooth as swash sweeps up beach
    this._trackStampAccum += dt;
    if (this._trackStampAccum > 0.6) {
      this._trackStampAccum = 0;
      const swashV = ((wave.swashZ - WORLD.MIN_Z) / (WORLD.MAX_Z - WORLD.MIN_Z)) * 512;
      if (swashV < 512) {
        this.trackCtx.fillStyle = 'rgba(128,128,128,0.22)';
        this.trackCtx.fillRect(0, Math.max(0, swashV), 512, 512 - Math.max(0, swashV));
        this.trackTex.needsUpdate = true;
      }
    }
  }
}
