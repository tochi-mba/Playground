import * as THREE from 'three';
import { WORLD, BIOMES, TURTLE_STATE } from '@shared/constants.js';
import { getBeachHeight, getBeachNormal, getWaveState } from '@shared/terrain.js';

/**
 * Builds the 1:1 heightfield beach terrain using a real shadow-receiving MeshPhysicalMaterial
 * patched with dual-scale Blender-baked PBR sand maps (albedo/normal/roughness), dynamic wet-sand
 * clearcoat sky reflections synced to the live swash wave, normal-mapped 1024^2 flipper tracks,
 * 4-component Gerstner ocean surf with zero-seam swash blending & cellular Voronoi foam lace,
 * sculpted Blender .glb coastal props, and GPU-wind-animated instanced sea oats.
 */
export class BeachWorld {
  constructor(scene, assets = null) {
    this.scene = scene;
    this.assets = assets;
    this.group = new THREE.Group();
    this.scene.add(this.group);

    this.layout = null;
    this.biome = BIOMES.florida_moonlight;
    this.sandMat = null;
    this.sandShader = null;
    this.waterMat = null;
    this.seaOatShader = null;
    this.seaweedMeshes = [];
    this.lanternLights = [];
    this.lanternBulbs = [];
    this.lanternCones = [];
    this.sargassumItems = [];

    // High-res 1024x1024 dynamic sand track canvas stamped by player & nearby swarm flippers!
    this.trackCanvas = document.createElement('canvas');
    this.trackCanvas.width = 1024;
    this.trackCanvas.height = 1024;
    this.trackCtx = this.trackCanvas.getContext('2d');
    this.trackCtx.fillStyle = '#808080';
    this.trackCtx.fillRect(0, 0, 1024, 1024);
    this.trackTex = new THREE.CanvasTexture(this.trackCanvas);
    this.trackTex.wrapS = THREE.ClampToEdgeWrapping;
    this.trackTex.wrapT = THREE.ClampToEdgeWrapping;
    this.trackTex.colorSpace = THREE.NoColorSpace;
    this._trackWashAccum = 0;
    this._swarmTrackCursor = 0;
  }

  setAssets(assets) {
    this.assets = assets;
    if (this.layout) {
      this.build(this.layout, this.biome.id);
    }
  }

  build(layout, biomeId = 'florida_moonlight') {
    while (this.group.children.length > 0) {
      const child = this.group.children.pop();
      this.group.remove(child);
    }
    this.seaweedMeshes = [];
    this.lanternLights = [];
    this.lanternBulbs = [];
    this.lanternCones = [];
    this.sargassumItems = [];
    this.sandShader = null;
    this.seaOatShader = null;

    this.layout = layout;
    this.biome = BIOMES[biomeId] || BIOMES.florida_moonlight;

    this.trackCtx.fillStyle = '#808080';
    this.trackCtx.fillRect(0, 0, 1024, 1024);
    this.trackTex.needsUpdate = true;

    this._buildTerrainMesh();
    this._buildOceanSurf();
    this._buildNestMarkers();
    this._buildDriftwood();
    this._buildSeaweed();
    this._buildSeaOatsInstanced();
    this._buildBurrows();
    this._buildLanterns();
    this._buildRocks();
    this._buildSargassumGoal();
  }

  _buildTerrainMesh() {
    const segX = 156;
    const segZ = 144;
    const w = WORLD.MAX_X - WORLD.MIN_X + 240;
    const d = WORLD.MAX_Z - WORLD.MIN_Z + 180;
    const geo = new THREE.PlaneGeometry(w, d, segX, segZ);
    geo.rotateX(-Math.PI / 2);

    const pos = geo.attributes.position;
    const aoArr = new Float32Array(pos.count);
    for (let i = 0; i < pos.count; i++) {
      const wx = pos.getX(i);
      const wz = pos.getZ(i) + 30;
      pos.setZ(i, wz);
      const y = getBeachHeight(wx, wz, this.layout);
      pos.setY(i, y);

      // Bake gentle geometric cavity AO inside footprint craters, nests & burrows!
      const hAvg =
        (getBeachHeight(wx + 8, wz, this.layout) +
          getBeachHeight(wx - 8, wz, this.layout) +
          getBeachHeight(wx, wz + 8, this.layout) +
          getBeachHeight(wx, wz - 8, this.layout)) *
        0.25;
      const cavity = Math.max(0, Math.min(1, (hAvg - y) * 0.14));
      aoArr[i] = 1.0 - cavity * 0.42;
    }
    geo.setAttribute('aCavity', new THREE.BufferAttribute(aoArr, 1));
    geo.computeVertexNormals();

    const tex = this.assets?.textures || {};
    const sandAlbedo = tex.sandAlbedo || null;
    const sandNormal = tex.sandNormal || null;
    const sandRough = tex.sandRoughness || null;

    // REAL shadow-receiving MeshPhysicalMaterial with Blender-baked PBR sand maps + live swash sheen!
    this.sandMat = new THREE.MeshPhysicalMaterial({
      color: 0xffffff,
      roughness: 0.90,
      metalness: 0.0,
      clearcoat: 0.01, // non-zero enables USE_CLEARCOAT so wet sand gets dynamic sky reflection!
      clearcoatRoughness: 0.12,
      map: sandAlbedo,
      normalMap: sandNormal,
      normalScale: new THREE.Vector2(1.15, 1.15),
      roughnessMap: sandRough,
    });

    const uniforms = {
      uTime: { value: 0 },
      uSwashZ: { value: 210 },
      uSunlineZ: { value: -540 },
      uDryColor: { value: new THREE.Color(this.biome.sandDry) },
      uWetColor: { value: new THREE.Color(this.biome.sandWet) },
      uMoonColor: { value: new THREE.Color(this.biome.moonColor) },
      uTracks: { value: this.trackTex },
      uHasSandMaps: { value: sandAlbedo ? 1.0 : 0.0 },
    };

    this.sandMat.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, uniforms);
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          /* glsl */ `
          #include <common>
          attribute float aCavity;
          varying vec3 vSandWorldPos;
          varying float vCavity;
          varying vec2 vTrackUv;
          `
        )
        .replace(
          '#include <begin_vertex>',
          /* glsl */ `
          #include <begin_vertex>
          vec4 sandWp = modelMatrix * vec4(transformed, 1.0);
          vSandWorldPos = sandWp.xyz;
          vCavity = aCavity;
          vTrackUv = vec2(
            (sandWp.x - (-700.0)) / 1400.0,
            (sandWp.z - (-500.0)) / 1060.0
          );
          `
        );

      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          /* glsl */ `
          #include <common>
          uniform float uTime;
          uniform float uSwashZ;
          uniform float uSunlineZ;
          uniform vec3 uDryColor;
          uniform vec3 uWetColor;
          uniform vec3 uMoonColor;
          uniform sampler2D uTracks;
          uniform float uHasSandMaps;
          varying vec3 vSandWorldPos;
          varying float vCavity;
          varying vec2 vTrackUv;

          float sandHash(vec2 p) {
            return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
          }

          float sandNoise(vec2 p) {
            vec2 i = floor(p);
            vec2 f = fract(p);
            vec2 u = f * f * (3.0 - 2.0 * f);
            return mix(
              mix(sandHash(i), sandHash(i + vec2(1.0, 0.0)), u.x),
              mix(sandHash(i + vec2(0.0, 1.0)), sandHash(i + vec2(1.0, 1.0)), u.x),
              u.y
            );
          }
          `
        )
        // Replace default planar map sampling with dual non-harmonic world-space sand tiling (ZERO repetition!)
        .replace(
          '#include <map_fragment>',
          /* glsl */ `
          vec2 uvNear = vSandWorldPos.xz * 0.022;
          mat2 rotSand = mat2(0.84, -0.54, 0.54, 0.84);
          vec2 uvFar = (rotSand * vSandWorldPos.xz) * 0.0053;

          vec3 sandTex = vec3(0.82);
          #ifdef USE_MAP
            vec3 t1 = texture2D(map, uvNear).rgb;
            vec3 t2 = texture2D(map, uvFar).rgb;
            sandTex = mix(t1, t2, 0.38) * 1.18;
          #endif

          // Dynamic wet-sand zone driven by exact live wave swash + slight irregular shoreline wiggle
          float wetWave = sin(vSandWorldPos.x * 0.014 + 0.6) * 12.0 + (sandNoise(vSandWorldPos.xz * 0.025) - 0.5) * 14.0;
          float wetEdge = uSwashZ - 28.0 + wetWave;
          float wetness = smoothstep(wetEdge - 32.0, wetEdge + 26.0, vSandWorldPos.z);

          // Sample crisp 1024x1024 flipper track indentation + subtle raised rim darkening
          vec2 tUv = clamp(vTrackUv, 0.001, 0.999);
          float trackC = texture2D(uTracks, tUv).r;
          float trackIndent = (trackC - 0.5) * 1.8;

          // Rich coastal sand albedo: powdery warm dry sand -> deep damp mirror-wet sand
          vec3 biomeTint = mix(uDryColor, uWetColor, wetness);
          // Macro dune mineral patches (organic subtle tone shifts across beach)
          float macroVar = 0.91 + 0.18 * sandNoise(vSandWorldPos.xz * 0.0085);
          vec3 sandAlbedo = biomeTint * sandTex * macroVar * vCavity;
          sandAlbedo *= (1.0 - abs(trackIndent) * 0.24);

          // Underwater caustic dappling past the swash line
          if (vSandWorldPos.z > uSwashZ + 12.0) {
            float c1 = sin(vSandWorldPos.x * 0.14 + uTime * 1.8) * cos(vSandWorldPos.z * 0.16 - uTime * 1.5);
            float c2 = sin((vSandWorldPos.x - vSandWorldPos.z) * 0.11 + uTime * 2.1);
            float caust = max(0.0, (c1 + c2) * 0.5);
            float subDepth = smoothstep(uSwashZ + 12.0, uSwashZ + 70.0, vSandWorldPos.z);
            sandAlbedo += uMoonColor * caust * subDepth * 0.09;
          }

          // Dawn Scorch Sunline warm heat band creeping seaward from dunes
          if (uSunlineZ > -480.0) {
            float heat = smoothstep(uSunlineZ + 38.0, uSunlineZ - 25.0, vSandWorldPos.z) * (1.0 - wetness);
            sandAlbedo = mix(sandAlbedo, sandAlbedo * vec3(1.24, 0.88, 0.60) + vec3(0.05, 0.02, 0.0), heat * 0.52);
          }

          diffuseColor.rgb *= sandAlbedo;
          `
        )
        .replace(
          '#include <roughnessmap_fragment>',
          /* glsl */ `
          float roughnessFactor = roughness;
          #ifdef USE_ROUGHNESSMAP
            float rNear = texture2D(roughnessMap, vSandWorldPos.xz * 0.022).g;
            float rFar = texture2D(roughnessMap, (mat2(0.84, -0.54, 0.54, 0.84) * vSandWorldPos.xz) * 0.0053).g;
            roughnessFactor *= mix(rNear, rFar, 0.35);
          #endif
          // Dry sand stays genuinely matte powdery (0.82..0.96); wet swash drops cleanly to mirror-wet (0.12)
          roughnessFactor = mix(clamp(roughnessFactor, 0.78, 0.96), 0.13, wetness);
          `
        )
        .replace(
          '#include <lights_physical_fragment>',
          /* glsl */ `
          #include <lights_physical_fragment>
          #ifdef USE_CLEARCOAT
            float wetFilm = smoothstep(0.32, 0.95, wetness);
            material.clearcoat = wetFilm * 0.92;
            material.clearcoatRoughness = mix(0.65, 0.08, wetFilm);
          #endif
          `
        )
        .replace(
          '#include <normal_fragment_maps>',
          /* glsl */ `
          #ifdef USE_NORMALMAP
            vec2 uvN1 = vSandWorldPos.xz * 0.022;
            vec2 uvN2 = (mat2(0.84, -0.54, 0.54, 0.84) * vSandWorldPos.xz) * 0.0053;
            vec3 n1 = texture2D(normalMap, uvN1).xyz * 2.0 - 1.0;
            vec3 n2 = texture2D(normalMap, uvN2).xyz * 2.0 - 1.0;
            // Smooth out micro-grains slightly under wet capillary water film
            float grainScale = mix(1.05, 0.28, wetness);
            vec2 nComb = (n1.xy * 0.72 + n2.xy * 0.42) * grainScale;
            // Add flipper track Sobel normal gradient!
            float tL = texture2D(uTracks, clamp(vTrackUv + vec2(-0.0014, 0.0), 0.001, 0.999)).r;
            float tR = texture2D(uTracks, clamp(vTrackUv + vec2(0.0014, 0.0), 0.001, 0.999)).r;
            float tD = texture2D(uTracks, clamp(vTrackUv + vec2(0.0, -0.0014), 0.001, 0.999)).r;
            float tU = texture2D(uTracks, clamp(vTrackUv + vec2(0.0, 0.0014), 0.001, 0.999)).r;
            nComb += vec2(tL - tR, tD - tU) * 3.8;
            // Perturb view-space normal cleanly along world XZ tangent basis
            vec3 wTanX = normalize((viewMatrix * vec4(1.0, 0.0, 0.0, 0.0)).xyz);
            vec3 wTanZ = normalize((viewMatrix * vec4(0.0, 0.0, 1.0, 0.0)).xyz);
            normal = normalize(normal + wTanX * nComb.x + wTanZ * nComb.y);
          #endif
          `
        );

      this.sandShader = shader;
    };

    this.terrainMesh = new THREE.Mesh(geo, this.sandMat);
    this.terrainMesh.receiveShadow = true;
    this.group.add(this.terrainMesh);
  }

  _buildOceanSurf() {
    const geo = new THREE.PlaneGeometry(1800, 620, 180, 100);
    geo.rotateX(-Math.PI / 2);
    this.waterGeo = geo;

    const foamTex = this.assets?.textures?.foamLace || null;

    this.waterMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: {
        uTime: { value: 0 },
        uSwashZ: { value: 210 },
        uBreakZ: { value: 300 },
        uBreakH: { value: 8.0 },
        uDeepColor: { value: new THREE.Color(this.biome.waterDeep) },
        uShallowColor: { value: new THREE.Color(this.biome.waterShallow) },
        uFoamColor: { value: new THREE.Color(this.biome.foamColor) },
        uMoonDir: { value: new THREE.Vector3(...this.biome.moonDir).normalize() },
        uMoonColor: { value: new THREE.Color(this.biome.moonColor) },
        uSkyHorizon: { value: new THREE.Color(this.biome.skyHorizon) },
        uFogColor: { value: new THREE.Color(this.biome.fogColor) },
        uFogDensity: { value: this.biome.fogDensity },
        uFoamMap: { value: foamTex },
        uHasFoamMap: { value: foamTex ? 1.0 : 0.0 },
      },
      vertexShader: /* glsl */ `
        uniform float uTime;
        uniform float uSwashZ;
        uniform float uBreakZ;
        uniform float uBreakH;
        varying vec3 vWorldPos;
        varying vec3 vNormal;
        varying float vCrest;
        varying float vLocalSwash;

        // Compute beach slope inline so thin swash hugs the sand cleanly with ZERO vertical slab cliff!
        float beachSlope(float x, float z) {
          float h = 0.0;
          if (z < 220.0) {
            float t = clamp((220.0 - z) / 680.0, 0.0, 1.2);
            h = pow(t, 1.32) * 56.0 - 6.0;
          } else {
            h = -6.0 - ((z - 220.0) / 340.0) * 34.0;
          }
          h += sin(x * 0.013 + z * 0.007) * 2.1;
          h += smoothstep(320.0, 720.0, abs(x)) * 18.0;
          return h;
        }

        void main() {
          vec3 p = position;
          float wz = p.z + 410.0;
          float wx = p.x;
          float swashOff = sin(wx * 0.011 + uTime * 0.31) * 10.0;
          float localSwash = uSwashZ + swashOff;
          vLocalSwash = localSwash;

          // 4-component directional Gerstner-style coastal swell + shorebreak curl!
          float openMask = smoothstep(localSwash + 4.0, localSwash + 95.0, wz);
          float ph1 = wz * 0.030 - uTime * 2.05 + wx * 0.007;
          float ph2 = wz * 0.064 - uTime * 3.15 - wx * 0.014;
          float ph3 = wz * 0.115 - uTime * 4.20 + wx * 0.028;
          float ph4 = wx * 0.052 + wz * 0.042 - uTime * 2.40;

          float w1 = sin(ph1) * 3.1;
          float w2 = sin(ph2) * 1.25;
          float w3 = sin(ph3) * 0.48;
          float w4 = sin(ph4) * 0.55;

          float distBreak = wz - uBreakZ;
          float breaker = exp(-(distBreak * distBreak) / 1350.0) * uBreakH;
          float swell = (w1 + w2 + w3 + w4) * openMask + breaker * smoothstep(localSwash, localSwash + 45.0, wz);

          // Analytical surface derivatives for realistic wave normals
          float dHz = (
            cos(ph1) * 3.1 * 0.030 +
            cos(ph2) * 1.25 * 0.064 +
            cos(ph3) * 0.48 * 0.115 +
            cos(ph4) * 0.55 * 0.042
          ) * openMask + (-2.0 * distBreak / 1350.0) * breaker;

          float dHx = (
            cos(ph1) * 3.1 * 0.007 -
            cos(ph2) * 1.25 * 0.014 +
            cos(ph3) * 0.48 * 0.028 +
            cos(ph4) * 0.55 * 0.052
          ) * openMask;

          float beachH = beachSlope(wx, wz);
          float oceanH = -6.0 + swell;
          // Seamless thin-sheet blend onto wet sand (ZERO floating vertical slab!)
          float sheetBlend = smoothstep(localSwash - 4.0, localSwash + 40.0, wz);
          p.y = mix(beachH + 0.25, max(oceanH, beachH + 0.35), sheetBlend);

          vec4 wp = modelMatrix * vec4(wx, p.y, wz, 1.0);
          vWorldPos = wp.xyz;
          vCrest = clamp(breaker / 9.5 + max(0.0, w1) * 0.10, 0.0, 1.0);
          vNormal = normalize(vec3(-dHx, 1.0, -dHz));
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
        uniform vec3 uSkyHorizon;
        uniform vec3 uFogColor;
        uniform float uFogDensity;
        uniform sampler2D uFoamMap;
        uniform float uHasFoamMap;

        varying vec3 vWorldPos;
        varying vec3 vNormal;
        varying float vCrest;
        varying float vLocalSwash;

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
          float edgeDist = vWorldPos.z - vLocalSwash;
          // Smooth edge perturbation so shoreline is organic & scalloped (NEVER a ruler line!)
          float scallop = (noise(vWorldPos.xz * 0.035 + vec2(0.0, -uTime * 0.12)) - 0.5) * 14.0;
          float dEdge = edgeDist + scallop;
          if (dEdge < -2.0) discard;

          float depthT = clamp(dEdge / 210.0, 0.0, 1.0);

          // Fine animated capillary wave micro-normals for crisp Moon Road water glitter
          vec2 capUv1 = vWorldPos.xz * 0.085 + vec2(uTime * 0.16, -uTime * 0.28);
          vec2 capUv2 = vWorldPos.xz * 0.175 + vec2(-uTime * 0.22, -uTime * 0.18);
          float cnx = (noise(capUv1) - 0.5) * 0.20 + (noise(capUv2) - 0.5) * 0.13;
          float cnz = (noise(capUv1 + 17.3) - 0.5) * 0.22 + (noise(capUv2 + 9.1) - 0.5) * 0.14;
          vec3 N = normalize(vNormal + vec3(cnx, 0.0, cnz));

          vec3 V = normalize(cameraPosition - vWorldPos);
          vec3 L = normalize(uMoonDir);
          vec3 H = normalize(L + V);

          // Beer-Lambert coastal depth absorption: translucent turquoise shallows -> deep oceanic indigo
          vec3 waterCol = mix(uShallowColor, uDeepColor, pow(depthT, 0.65));

          // Backlit teal subsurface scatter glowing inside curling shorebreak crests!
          float backScatter = pow(max(dot(V, -L), 0.0), 3.0) * 0.55 + 0.45;
          waterCol += vec3(0.07, 0.34, 0.34) * vCrest * backScatter * 0.85;

          // Schlick Fresnel sky reflection + crisp anisotropic Moonlight Road glitter!
          float ndv = max(dot(N, V), 0.0);
          float fresnel = 0.02 + 0.98 * pow(1.0 - ndv, 4.2);
          vec3 skyRefl = mix(uSkyHorizon * 1.15, uMoonColor * 0.55, fresnel);
          waterCol = mix(waterCol, skyRefl, clamp(fresnel * 0.72, 0.0, 0.82));

          float moonSpecTight = pow(max(dot(N, H), 0.0), 140.0) * 2.8;
          float moonSpecBroad = pow(max(dot(N, H), 0.0), 22.0) * 0.32;
          waterCol += uMoonColor * (moonSpecTight + moonSpecBroad);

          // Cellular Voronoi coastal foam lace webbing (Blender-baked foam_lace.png!)
          float foamWeb = 0.0;
          if (uHasFoamMap > 0.5) {
            vec2 fUv1 = vWorldPos.xz * 0.016 + vec2(0.02 * uTime, -0.055 * uTime);
            vec2 fUv2 = vWorldPos.xz * 0.032 + vec2(-0.025 * uTime, -0.035 * uTime);
            vec3 fm1 = texture2D(uFoamMap, fUv1).rgb;
            vec3 fm2 = texture2D(uFoamMap, fUv2).rgb;
            foamWeb = clamp(fm1.r * 0.65 + fm2.g * 0.55, 0.0, 1.0);
          } else {
            foamWeb = smoothstep(0.45, 0.76, noise(vWorldPos.xz * 0.09 - vec2(0.0, uTime * 0.4)));
          }

          // Thin sparkling foam meniscus bead right at the leading edge of swash
          float meniscus = exp(-pow((dEdge - 2.5) / 5.5, 2.0)) * (0.58 + foamWeb * 0.42);
          // Trailing lacy foam behind the swash & heavy churning whitewater on the breaking crest
          float swashTrail = smoothstep(42.0, 3.0, dEdge) * smoothstep(-1.0, 4.0, dEdge) * foamWeb * 0.62;
          float breakFoam = exp(-pow((vWorldPos.z - uBreakZ) / 20.0, 2.0)) * (0.38 + foamWeb * 0.72);
          float totalFoam = clamp(meniscus + swashTrail + breakFoam, 0.0, 1.0);

          vec3 foamLit = uFoamColor * (0.68 + 0.35 * max(dot(N, L), 0.0));
          vec3 col = mix(waterCol, foamLit, totalFoam);

          // ZERO-SEAM feathered alpha: smoothly fades from 0.0 right at shoreline to opaque deep sea!
          float edgeFade = smoothstep(-2.0, 18.0, dEdge);
          float depthAlpha = mix(0.0, 0.96, edgeFade * clamp(0.45 + depthT * 0.85, 0.0, 1.0));
          float alpha = clamp(max(depthAlpha, totalFoam * smoothstep(-2.0, 3.0, dEdge) * 0.92), 0.0, 0.98);

          float dist = length(cameraPosition - vWorldPos);
          float fogFactor = 1.0 - exp(-uFogDensity * uFogDensity * dist * dist);
          col = mix(col, uFogColor, clamp(fogFactor, 0.0, 1.0));

          gl_FragColor = vec4(col, alpha);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `,
    });

    this.waterMesh = new THREE.Mesh(geo, this.waterMat);
    this.group.add(this.waterMesh);
  }

  _buildNestMarkers() {
    const tex = this.assets?.textures || {};
    const eggModel = this.assets?.models?.eggshellHalf || null;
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

    for (const nest of this.layout.nests) {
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
          m = new THREE.Mesh(new THREE.SphereGeometry(1.3, 10, 8, 0, Math.PI * 1.5, 0, Math.PI * 0.65), shellMat);
        }
        m.position.set(sx, getBeachHeight(sx, sz, this.layout) - 0.1, sz);
        m.rotation.set(0.35 + (k % 3) * 0.4, a, (k % 2) * 0.7);
        this.group.add(m);
      }
    }
  }

  _buildDriftwood() {
    const tex = this.assets?.textures || {};
    const model = this.assets?.models?.driftwood || null;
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

    for (const d of this.layout.driftwoods) {
      let mesh;
      if (model) {
        mesh = model.clone(true);
        mesh.traverse((c) => {
          if (c.isMesh) {
            c.material = mat;
            c.castShadow = true;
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
      const y = getBeachHeight(d.x, d.z, this.layout) + d.radius * 0.34;
      mesh.position.set(d.x, y, d.z);
      mesh.rotation.y = -d.rot;
      mesh.rotation.z = ((d.id % 3) - 1) * 0.04;
      this.group.add(mesh);
    }
  }

  _buildSeaweed() {
    const model = this.assets?.models?.seaweedClump || null;
    const tex = this.assets?.textures || {};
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

    for (const sw of this.layout.seaweeds) {
      const grp = new THREE.Group();
      const baseH = getBeachHeight(sw.x, sw.z, this.layout);
      const norm = getBeachNormal(sw.x, sw.z, this.layout);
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
            c.castShadow = true;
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
      this.group.add(grp);
      this.seaweedMeshes.push({ data: sw, mesh: grp });
    }
  }

  _buildSeaOatsInstanced() {
    // Single InstancedMesh of ~1,400 slender arching coastal dune grass blades with GPU wind-gust shader!
    const segs = 5;
    const bladeGeo = new THREE.PlaneGeometry(1.1, 28, 1, segs);
    bladeGeo.translate(0, 14, 0);
    const bp = bladeGeo.attributes.position;
    for (let i = 0; i < bp.count; i++) {
      const y = bp.getY(i);
      const t = y / 28;
      // Taper cleanly to a pointed feathery grass tip and arch naturally outward!
      const taper = Math.pow(Math.max(0.05, 1.0 - t * 0.92), 0.72);
      bp.setX(i, bp.getX(i) * taper);
      bp.setZ(i, Math.pow(t, 1.85) * 9.5);
    }
    bladeGeo.computeVertexNormals();

    const bladeMat = new THREE.MeshStandardMaterial({
      color: this.biome.id === 'costa_rica_dawn' ? 0x6f6848 : 0x867b56,
      roughness: 0.86,
      metalness: 0.0,
      side: THREE.DoubleSide,
    });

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
      this.seaOatShader = shader;
    };

    const bladesPerClump = 30;
    const total = this.layout.seaOats.length * bladesPerClump;
    const inst = new THREE.InstancedMesh(bladeGeo, bladeMat, total);
    inst.castShadow = true;
    inst.receiveShadow = true;

    const dummy = new THREE.Object3D();
    const color = new THREE.Color();
    let idx = 0;
    for (let oi = 0; oi < this.layout.seaOats.length; oi++) {
      const o = this.layout.seaOats[oi];
      for (let k = 0; k < bladesPerClump; k++) {
        const a = (k / bladesPerClump) * Math.PI * 2 + o.rot + (k % 5) * 0.31;
        const r = Math.sqrt((k + 0.5) / bladesPerClump) * 11 * o.scale;
        const bx = o.x + Math.cos(a) * r;
        const bz = o.z + Math.sin(a) * r;
        const by = getBeachHeight(bx, bz, this.layout) - 0.6;
        dummy.position.set(bx, by, bz);
        dummy.rotation.set(0.10 + (k % 4) * 0.06, a, ((k % 3) - 1) * 0.08);
        const sc = o.scale * (0.68 + ((k * 17) % 10) * 0.065);
        dummy.scale.set(sc, sc * (0.85 + (k % 5) * 0.08), sc);
        dummy.updateMatrix();
        inst.setMatrixAt(idx, dummy.matrix);

        // Subtle straw-gold to dry-sage variation across individual dune blades
        color.setHSL(0.12 + ((k % 5) * 0.012), 0.24, 0.34 + ((k % 7) * 0.025));
        inst.setColorAt(idx, color);
        idx++;
      }
    }
    inst.instanceMatrix.needsUpdate = true;
    if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
    this.group.add(inst);
  }

  _buildBurrows() {
    // Recessed dark subterranean sand-throat crater (sits INSIDE terrain crater — zero floating sticker!)
    const throatMat = new THREE.MeshStandardMaterial({ color: 0x17120d, roughness: 1.0 });
    const throatGeo = new THREE.CylinderGeometry(4.2, 2.2, 5.5, 14, 1, true);
    for (const b of this.layout.burrows) {
      const m = new THREE.Mesh(throatGeo, throatMat);
      m.position.set(b.x, getBeachHeight(b.x, b.z, this.layout) - 1.8, b.z);
      this.group.add(m);
    }
  }

  _buildLanterns() {
    const model = this.assets?.models?.lanternPost || null;
    const tex = this.assets?.textures || {};
    const woodMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: tex.driftwoodAlbedo || null,
      normalMap: tex.driftwoodNormal || null,
      roughness: 0.90,
      vertexColors: Boolean(model),
    });

    for (const L of this.layout.lanterns) {
      const baseH = getBeachHeight(L.x, L.z, this.layout);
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
        this.group.add(post);
      } else {
        const pole = new THREE.Mesh(new THREE.CylinderGeometry(2.6, 3.6, 95, 8), woodMat);
        pole.position.set(L.x, baseH + 46, L.z);
        pole.castShadow = true;
        this.group.add(pole);
      }

      const bulbMat = new THREE.MeshBasicMaterial({ color: 0x3a2e22 });
      const bulb = new THREE.Mesh(new THREE.SphereGeometry(5.2, 12, 10), bulbMat);
      bulb.position.set(L.x, baseH + 80, L.z + 14);
      this.group.add(bulb);
      this.lanternBulbs.push(bulbMat);

      const light = new THREE.PointLight(this.biome.lanternColor, 0, 440, 1.45);
      light.position.set(L.x, baseH + 78, L.z + 14);
      this.group.add(light);
      this.lanternLights.push(light);

      // Soft Fresnel-faded volumetric coastal haze cone (no hard geometric cone edges!)
      const coneMat = new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
        uniforms: {
          uColor: { value: new THREE.Color(this.biome.lanternColor) },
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
      this.group.add(cone);
      this.lanternCones.push(coneMat);
    }
  }

  _buildRocks() {
    const tex = this.assets?.textures || {};
    const model = this.assets?.models?.rock || null;
    const rockTint = this.biome.id === 'galapagos_dusk' ? 0x625e66 : this.biome.id === 'costa_rica_dawn' ? 0x726962 : 0x928a7f;
    const rockMat = new THREE.MeshStandardMaterial({
      color: rockTint,
      map: tex.rockAlbedo || null,
      normalMap: tex.rockNormal || null,
      normalScale: new THREE.Vector2(1.4, 1.4),
      roughnessMap: tex.rockRoughness || null,
      roughness: 0.90,
      metalness: 0.02,
      envMapIntensity: 0.38,
      vertexColors: Boolean(model),
    });

    for (const rk of this.layout.rocks) {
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
      m.position.set(rk.x, getBeachHeight(rk.x, rk.z, this.layout) + rk.height * 0.18, rk.z);
      m.scale.set(rk.radius, rk.height, rk.radius * 0.88);
      m.rotation.set(rk.id * 0.3, rk.rot, rk.id * 0.15);
      this.group.add(m);
    }
  }

  _buildSargassumGoal() {
    // Natural drifting golden-olive pelagic Sargassum kelp line (NOT glowing green oval loaves!)
    const model = this.assets?.models?.seaweedClump || null;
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
      this.group.add(m);
      this.sargassumItems.push({ mesh: m, baseX: wx, baseZ: wz });
    }
  }

  stampTurtleTrack(x, z, yaw, sprint = false, flush = true) {
    const u = ((x - WORLD.MIN_X) / (WORLD.MAX_X - WORLD.MIN_X)) * 1024;
    const v = ((z - WORLD.MIN_Z) / (WORLD.MAX_Z - WORLD.MIN_Z)) * 1024;
    if (u < 2 || u > 1022 || v < 2 || v > 1022) return;
    const ctx = this.trackCtx;
    ctx.save();
    ctx.translate(u, v);
    ctx.rotate(-yaw);
    // Authentic V-shaped hatchling chevron flipper marks + subtle central tail drag!
    ctx.fillStyle = sprint ? 'rgba(52,52,52,0.58)' : 'rgba(78,78,78,0.42)';
    ctx.fillRect(-3.6, -0.9, 2.6, 1.3);
    ctx.fillRect(1.0, -0.9, 2.6, 1.3);
    ctx.fillStyle = 'rgba(105,105,105,0.28)';
    ctx.fillRect(-0.4, -1.6, 0.8, 2.6);
    ctx.restore();
    if (flush) this.trackTex.needsUpdate = true;
  }

  /**
   * Stamp subtle tracks for a rolling handful of nearby crawling swarm turtles each frame!
   */
  stampSwarmTracks(swarm, focusX, focusZ, budget = 14) {
    if (!swarm || swarm.count === 0) return;
    let stamped = 0;
    for (let k = 0; k < Math.min(swarm.count, 90) && stamped < budget; k++) {
      const i = (this._swarmTrackCursor + k) % swarm.count;
      const st = swarm.state[i];
      if (st !== TURTLE_STATE.CRAWL && st !== TURTLE_STATE.SPRINT && st !== TURTLE_STATE.PANIC) continue;
      const dx = swarm.x[i] - focusX;
      const dz = swarm.z[i] - focusZ;
      if (dx * dx + dz * dz < 220 * 220) {
        this.stampTurtleTrack(swarm.x[i], swarm.z[i], swarm.yaw[i], st === TURTLE_STATE.SPRINT, false);
        stamped++;
      }
    }
    if (stamped > 0) this.trackTex.needsUpdate = true;
    this._swarmTrackCursor = (this._swarmTrackCursor + 90) % swarm.count;
  }

  update(time, dt, sunlineZ = -540, activeLanterns = [false, false, false]) {
    const wave = getWaveState(time, 0);

    if (this.sandShader) {
      this.sandShader.uniforms.uTime.value = time;
      this.sandShader.uniforms.uSwashZ.value = wave.swashZ;
      this.sandShader.uniforms.uSunlineZ.value = sunlineZ;
    }

    for (let i = 0; i < 3; i++) {
      const active = activeLanterns[i] ? 1.0 : 0.0;
      const flicker = active > 0.5 ? 0.94 + 0.06 * Math.sin(time * 13.7 + i * 2.1) : 0.0;
      if (this.lanternLights[i]) {
        const targetInt = active * 15000 * flicker;
        this.lanternLights[i].intensity += (targetInt - this.lanternLights[i].intensity) * Math.min(1, dt * 3.5);
      }
      if (this.lanternBulbs[i]) {
        this.lanternBulbs[i].color.setHex(active > 0.5 ? 0xffd78c : 0x3a2e22);
      }
      if (this.lanternCones[i]) {
        const targetOp = active * 0.22 * flicker;
        this.lanternCones[i].uniforms.uOpacity.value +=
          (targetOp - this.lanternCones[i].uniforms.uOpacity.value) * Math.min(1, dt * 3.5);
      }
    }

    if (this.waterMat) {
      this.waterMat.uniforms.uTime.value = time;
      this.waterMat.uniforms.uSwashZ.value = wave.swashZ;
      this.waterMat.uniforms.uBreakZ.value = wave.breakCrestZ;
      this.waterMat.uniforms.uBreakH.value = wave.breakerHeight;
    }

    if (this.seaOatShader) {
      this.seaOatShader.uniforms.uTime.value = time;
    }

    for (const item of this.seaweedMeshes) {
      const scattered = item.data.scatteredTimer > 0;
      item.mesh.scale.setScalar(scattered ? 0.35 : 1.0);
    }

    // Bob each floating Sargassum kelp cluster individually on the ocean swell
    for (const item of this.sargassumItems) {
      const swell = Math.sin(item.baseZ * 0.030 - time * 2.05 + item.baseX * 0.007) * 2.2;
      item.mesh.position.y = -5.6 + swell;
      item.mesh.rotation.z = Math.cos(time * 1.6 + item.baseX * 0.02) * 0.08;
    }

    // Periodically wash wet-zone turtle tracks smooth as swash sweeps up the sand!
    this._trackWashAccum += dt;
    if (this._trackWashAccum > 0.5) {
      this._trackWashAccum = 0;
      const swashV = ((wave.swashZ - WORLD.MIN_Z) / (WORLD.MAX_Z - WORLD.MIN_Z)) * 1024;
      if (swashV < 1024) {
        this.trackCtx.fillStyle = 'rgba(128,128,128,0.22)';
        this.trackCtx.fillRect(0, Math.max(0, swashV), 1024, 1024 - Math.max(0, swashV));
        this.trackTex.needsUpdate = true;
      }
    }
  }
}
