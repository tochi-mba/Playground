import * as THREE from 'three';
import { WORLD, BIOMES, TURTLE_STATE } from '@shared/constants.js';
import { getBeachHeight, getWaveState } from '@shared/terrain.js';
import { buildBeachProps } from './BeachProps.js';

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
    this.kelpShader = null;
    this.seaweedMeshes = [];
    this.driftwoodMeshes = [];
    this.mineMeshes = [];
    this.lanternLights = [];
    this.lanternBulbs = [];
    this.lanternCones = [];
    this.sargassumItems = [];

    const isTouch =
      typeof window !== 'undefined' &&
      ('ontouchstart' in window || (typeof navigator !== 'undefined' && navigator.maxTouchPoints > 0));
    // Dynamic sand track canvas (512 on touch for 4x faster uploads, 1024 on desktop) with mipmaps disabled!
    this._trackSize = isTouch ? 512 : 1024;
    this.trackCanvas = document.createElement('canvas');
    this.trackCanvas.width = this._trackSize;
    this.trackCanvas.height = this._trackSize;
    this.trackCtx = this.trackCanvas.getContext('2d');
    this.trackCtx.fillStyle = '#808080';
    this.trackCtx.fillRect(0, 0, this._trackSize, this._trackSize);
    this.trackTex = new THREE.CanvasTexture(this.trackCanvas);
    this.trackTex.flipY = false;
    this.trackTex.generateMipmaps = false;
    this.trackTex.minFilter = THREE.LinearFilter;
    this.trackTex.magFilter = THREE.LinearFilter;
    this.trackTex.wrapS = THREE.ClampToEdgeWrapping;
    this.trackTex.wrapT = THREE.ClampToEdgeWrapping;
    this.trackTex.colorSpace = THREE.NoColorSpace;
    this.trailCtx = this.trackCanvas.cloneNode().getContext('2d');
    this.trailTex = new THREE.CanvasTexture(this.trailCtx.canvas);
    this.trailTex.flipY = false;
    this.trailTex.generateMipmaps = false;
    this.trailTex.minFilter = THREE.LinearFilter;
    this.trailTex.magFilter = THREE.LinearFilter;
    this.trailTex.colorSpace = THREE.SRGBColorSpace;
    this.trailOrigins = new Map();
    this.trailLife = 0;
    this._trackDirty = false;
    this._trailDirty = false;
    this._trackFlushAccum = 0;
    this._trackWashAccum = 0;
    this._swarmTrackCursor = 0;
    this._directOutput = false;
  }

  setDirectOutput(direct) {
    this._directOutput = Boolean(direct);
    if (this.waterMat?.uniforms?.uDirectOutput) {
      this.waterMat.uniforms.uDirectOutput.value = this._directOutput ? 1.0 : 0.0;
    }
  }

  setAssets(assets) {
    this.assets = assets;
    if (this.layout) {
      this.build(this.layout, this.biome.id);
    }
  }

  build(layout, biomeId = 'florida_moonlight') {
    if (this.terrainMesh?.geometry) this.terrainMesh.geometry.dispose();
    if (this.waterGeo) this.waterGeo.dispose();
    while (this.group.children.length > 0) {
      this.group.remove(this.group.children.pop());
    }
    this.seaweedMeshes = [];
    this.driftwoodMeshes = [];
    this.mineMeshes = [];
    this.lanternLights = [];
    this.lanternBulbs = [];
    this.lanternCones = [];
    this.sargassumItems = [];
    this.sandShader = null;
    this.seaOatShader = null;
    this.kelpShader = null;

    this.layout = layout;
    this.biome = BIOMES[biomeId] || BIOMES.florida_moonlight;

    this.trackCtx.fillStyle = '#808080';
    this.trackCtx.fillRect(0, 0, this._trackSize, this._trackSize);
    this.trackTex.needsUpdate = true;
    this._trackDirty = false;

    this.clearTrails();
    this._buildTerrainMesh();
    this._buildOceanSurf();
    buildBeachProps(this);
  }

  _buildTerrainMesh() {
    const segX = 192;
    const segZ = 216;
    const w = WORLD.MAX_X - WORLD.MIN_X + 560;
    const d = WORLD.MAX_Z - WORLD.MIN_Z + 740;
    const geo = new THREE.PlaneGeometry(w, d, segX, segZ);
    geo.rotateX(-Math.PI / 2);

    const pos = geo.attributes.position;
    const aoArr = new Float32Array(pos.count);
    for (let i = 0; i < pos.count; i++) {
      // Stretch only the outer rows into distant dunes, keeping the playfield dense.
      const x = pos.getX(i);
      const z = pos.getZ(i) + 460;
      const side = Math.max(0, (Math.abs(x) - 760) / 220);
      const inland = Math.max(0, (-z - 515) / 85);
      const wx = x + Math.sign(x) * side * side * 1300;
      const wz = z - inland * inland * 1350;
      pos.setX(i, wx);
      pos.setZ(i, wz);
      const y = getBeachHeight(wx, wz, this.layout);
      const ridge = Math.max(side, inland) * THREE.MathUtils.smoothstep(200 - wz, 0, 320);
      // Broad wind-carved coastal bluffs & natural low dunes (eliminates egg-carton sine humps!)
      const relief = this.biome.id === 'galapagos_dusk' ? 112 : this.biome.id === 'costa_rica_dawn' ? 88 : 56;
      const dunes =
        0.58 +
        0.24 * Math.sin(wx * 0.0042 + wz * 0.0031) +
        0.12 * Math.cos(wx * 0.0085 - wz * 0.0062) +
        0.06 * Math.sin(wx * 0.017 + wz * 0.011);
      pos.setY(i, y + ridge * relief * dunes);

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
      uMoonDir: { value: new THREE.Vector3(...this.biome.moonDir).normalize() },
      uSkyHorizon: { value: new THREE.Color(this.biome.skyHorizon) },
      uQuartzSparkle: { value: this.biome.id === 'florida_moonlight' ? 1.0 : this.biome.id === 'galapagos_dusk' ? 0.55 : 0.35 },
      uTracks: { value: this.trackTex },
      uTrails: { value: this.trailTex },
      uContact: { value: new THREE.Vector3(0, -1000, 0) },
      uHasSandMaps: { value: sandAlbedo ? 1.0 : 0.0 },
    };

    this.sandMat.customProgramCacheKey = () => 'boil_sand_v2';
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
            (sandWp.z - (-500.0)) / 1380.0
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
          uniform vec3 uMoonDir;
          uniform vec3 uSkyHorizon;
          uniform float uQuartzSparkle;
          uniform sampler2D uTracks;
          uniform sampler2D uTrails;
          uniform vec3 uContact;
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
          // Submerged seafloor is UNDER water (no air-water mirror film -> matte sandy ripples + bright caustics!)
          float submerged = smoothstep(uSwashZ + 6.0, uSwashZ + 38.0, vSandWorldPos.z);
          float airWetFilm = wetness * (1.0 - submerged);

          // Sample crisp 1024x1024 flipper track indentation + subtle raised rim darkening
          vec2 tUv = clamp(vTrackUv, 0.001, 0.999);
          vec3 marks = texture2D(uTracks, tUv).rgb;
          float trackC = marks.r;
          float trackIndent = (trackC - 0.5) * 1.8;

          // Rich coastal sand albedo: powdery warm dry sand -> deep damp mirror-wet sand + capillary wet meniscus!
          vec3 biomeTint = mix(uDryColor, uWetColor, wetness);
          float meniscusBand = exp(-pow((vSandWorldPos.z - wetEdge) / 9.5, 2.0)) * (1.0 - submerged);
          biomeTint *= (1.0 - meniscusBand * 0.22);
          // Macro dune mineral patches (organic subtle tone shifts across beach)
          float macroVar = 0.91 + 0.18 * sandNoise(vSandWorldPos.xz * 0.0085);
          vec3 sandAlbedo = biomeTint * sandTex * macroVar * vCavity;
          sandAlbedo *= (1.0 - abs(trackIndent) * 0.24);
          vec3 offset = vSandWorldPos - uContact;
          float contact = exp(-dot(offset, offset) * 0.48);
          sandAlbedo *= 1.0 - contact * 0.68;
          float nearFade = 1.0 - smoothstep(16.0, 65.0, distance(cameraPosition, vSandWorldPos));
          float grit = nearFade > 0.01 ? sandNoise(vSandWorldPos.xz * 6.5) : 0.5;
          sandAlbedo *= 1.0 + nearFade * (grit - 0.5) * 0.36;
          // Sparkling dry-sand quartz micro-crystals catching grazing moonlight/sunlight!
          if (nearFade > 0.02 && airWetFilm < 0.5) {
            float glint = smoothstep(0.955, 0.996, sandNoise(vSandWorldPos.xz * 15.5 + floor(cameraPosition.xz * 0.08) * 0.01));
            sandAlbedo += uMoonColor * glint * nearFade * (1.0 - airWetFilm) * uQuartzSparkle * 0.85;
          }
          // Mirror-wet swash sand reflects a shimmering grazing Moonlight/Sunrise Road + sky Fresnel!
          if (airWetFilm > 0.05) {
            vec3 Vw = normalize(cameraPosition - vSandWorldPos);
            vec3 Nw = normalize(vec3(0.0, 1.0, 0.06));
            vec3 Hw = normalize(normalize(uMoonDir) + Vw);
            float wetStreak = pow(max(dot(Nw, Hw), 0.0), 42.0) * 0.85 + pow(max(dot(Nw, Hw), 0.0), 12.0) * 0.16;
            float wetFresnel = pow(1.0 - max(dot(Nw, Vw), 0.0), 3.2);
            sandAlbedo += (uMoonColor * wetStreak + uSkyHorizon * wetFresnel * 0.38) * airWetFilm;
          }
          // Grayscale prints leave red and green equal. Blood uses the difference.
          float blood = smoothstep(0.015, 0.45, marks.r - marks.g);
          sandAlbedo = mix(sandAlbedo, vec3(0.20, 0.008, 0.004) * sandTex, blood * 0.96);

          // Vivid dual-layer refractive underwater caustic filaments dancing across submerged seafloor sand!
          if (vSandWorldPos.z > uSwashZ + 4.0) {
            vec2 p1 = vSandWorldPos.xz * 0.085 + vec2(uTime * 0.65, -uTime * 0.82);
            vec2 p2 = (mat2(0.76, -0.65, 0.65, 0.76) * vSandWorldPos.xz) * 0.115 + vec2(-uTime * 0.78, -uTime * 0.54);
            float wA = sin(p1.x + sin(p1.y * 1.15 + uTime * 0.9));
            float wB = sin(p1.y + cos(p1.x * 1.10 - uTime * 0.7));
            float wC = sin(p2.x + cos(p2.y * 1.25 - uTime * 1.1));
            float wD = sin(p2.y + sin(p2.x * 1.05 + uTime * 0.8));
            float ridge1 = pow(1.0 - abs(wA * 0.5 + wB * 0.5), 4.5);
            float ridge2 = pow(1.0 - abs(wC * 0.5 + wD * 0.5), 4.5);
            float caust = clamp((ridge1 + ridge2) * 0.72, 0.0, 1.4);
            float subFadeIn = smoothstep(uSwashZ + 4.0, uSwashZ + 46.0, vSandWorldPos.z);
            float deepFade = smoothstep(-46.0, -7.0, vSandWorldPos.y);
            vec3 caustTint = mix(vec3(0.32, 0.86, 0.92), uMoonColor, 0.45);
            sandAlbedo += caustTint * caust * subFadeIn * deepFade * 0.48;
          }

          // Dawn Scorch Sunline warm heat band creeping seaward from dunes
          if (uSunlineZ > -480.0) {
            float heat = smoothstep(uSunlineZ + 38.0, uSunlineZ - 25.0, vSandWorldPos.z) * (1.0 - wetness);
            sandAlbedo = mix(sandAlbedo, sandAlbedo * vec3(1.24, 0.88, 0.60) + vec3(0.05, 0.02, 0.0), heat * 0.52);
          }

          vec4 trail = texture2D(uTrails, tUv);
          sandAlbedo = mix(sandAlbedo, trail.rgb * (0.8 + grit * 0.4), trail.a * 0.88);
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
          // Dry sand & submerged seafloor stay genuinely matte (0.80..0.96); ONLY exposed wet swash in air is mirror-wet!
          roughnessFactor = mix(clamp(roughnessFactor, 0.78, 0.96), 0.14, airWetFilm);
          `
        )
        .replace(
          '#include <lights_physical_fragment>',
          /* glsl */ `
          #include <lights_physical_fragment>
          #ifdef USE_CLEARCOAT
            float wetFilm = smoothstep(0.28, 0.95, airWetFilm);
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
            // Add flipper track Sobel normal gradient ONLY where a track exists (skips 4 texture reads on ~95% of sand!)
            if (abs(trackC - 0.5) > 0.008) {
              float tL = texture2D(uTracks, clamp(vTrackUv + vec2(-0.0014, 0.0), 0.001, 0.999)).r;
              float tR = texture2D(uTracks, clamp(vTrackUv + vec2(0.0014, 0.0), 0.001, 0.999)).r;
              float tD = texture2D(uTracks, clamp(vTrackUv + vec2(0.0, -0.0014), 0.001, 0.999)).r;
              float tU = texture2D(uTracks, clamp(vTrackUv + vec2(0.0, 0.0014), 0.001, 0.999)).r;
              nComb += vec2(tL - tR, tD - tU) * 3.8;
            }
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
    // Huge deep-horizon ocean plane (z = +90 .. +2290) so the water ceiling NEVER ends in sight underwater!
    const geo = new THREE.PlaneGeometry(3400, 2200, 190, 140);
    geo.rotateX(-Math.PI / 2);
    this.waterGeo = geo;

    const foamTex = this.assets?.textures?.foamLace || null;

    this.waterMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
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
        uUwFogColor: {
          value: new THREE.Color(
            this.biome.id === 'costa_rica_dawn' ? 0x10363e : this.biome.id === 'galapagos_dusk' ? 0x092c3a : 0x062838
          ),
        },
        uFogDensity: { value: this.biome.fogDensity },
        uFoamMap: { value: foamTex },
        uHasFoamMap: { value: foamTex ? 1.0 : 0.0 },
        uBioStrength: { value: this.biome.bioStrength ?? 0.6 },
        uDirectOutput: { value: this._directOutput ? 1.0 : 0.0 },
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
          float wz = p.z + 1190.0;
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
        uniform vec3 uUwFogColor;
        uniform float uFogDensity;
        uniform sampler2D uFoamMap;
        uniform float uHasFoamMap;
        uniform float uBioStrength;
        uniform float uDirectOutput;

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
          // Crosswind ripples break up the specular reflection close to the camera (guarded beyond 250u!).
          float detail = 1.0 - smoothstep(40.0, 250.0, distance(cameraPosition, vWorldPos));
          vec2 ripple = vec2(0.0);
          if (detail > 0.01) {
            vec2 wind = vWorldPos.xz * vec2(0.44, 1.27) + vec2(-0.38, 0.92) * uTime;
            ripple = vec2(noise(wind), noise(wind.yx + 7.1)) - 0.5;
          }
          vec3 N = normalize(vNormal + vec3(cnx, 0.0, cnz) + ripple.xxy * vec3(0.12, 0.0, 0.18) * detail);

          vec3 V = normalize(cameraPosition - vWorldPos);
          vec3 L = normalize(uMoonDir);

          // UNDERWATER OCEAN CEILING (gl_FrontFacing == false):
          // Renders photorealistic Snell's Window moonlight portal, TIR wave ripples & glowing overhead surf foam!
          if (!gl_FrontFacing) {
            vec3 Nu = -N;
            float ndvU = max(dot(Nu, V), 0.0);
            // Snell's refraction window (~48.6° critical cone where sky & moonlight pierce the ceiling!)
            float snell = smoothstep(0.28, 0.84, ndvU);
            float rippleGlint = pow(max(dot(reflect(-V, Nu), L), 0.0), 18.0) * 1.35;
            vec3 tirDeep = mix(uDeepColor * 0.75, uShallowColor * 0.82, clamp(vCrest * 0.7 + 0.25, 0.0, 1.0));
            vec3 snellSky = mix(uShallowColor * 1.25, uMoonColor * 1.15 + vec3(0.18, 0.48, 0.55), 0.62);
            vec3 uwCol = mix(tirDeep, snellSky, snell);
            uwCol += uMoonColor * rippleGlint * (0.45 + 0.55 * snell);

            // Glowing translucent whitewater underside when waves break right above your shell!
            float uwFoam = 0.0;
            if (uHasFoamMap > 0.5) {
              vec2 fUv = vWorldPos.xz * 0.020 + vec2(0.02 * uTime, -0.05 * uTime);
              uwFoam = texture2D(uFoamMap, fUv).r;
            }
            float overheadBreak = exp(-pow((vWorldPos.z - uBreakZ) / 24.0, 2.0)) * (0.42 + uwFoam * 0.58);
            uwCol = mix(uwCol, uFoamColor * vec3(0.68, 0.92, 0.96), clamp(overheadBreak * 0.78, 0.0, 0.85));

            float distU = length(cameraPosition - vWorldPos);
            float uwFog = 1.0 - exp(-0.0066 * 0.0066 * distU * distU);
            uwCol = mix(uwCol, uUwFogColor, clamp(uwFog, 0.0, 1.0));
            float uwEdge = smoothstep(-2.0, 26.0, dEdge);
            gl_FragColor = vec4(uwCol, 0.94 * uwEdge);
            if (uDirectOutput > 0.5) {
              #include <tonemapping_fragment>
              #include <colorspace_fragment>
            }
            return;
          }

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

          float moonSpecPin = pow(max(dot(N, H), 0.0), 320.0) * 4.8;
          float moonSpecTight = pow(max(dot(N, H), 0.0), 120.0) * 2.4;
          float moonSpecBroad = pow(max(dot(N, H), 0.0), 22.0) * 0.36;
          waterCol += uMoonColor * (moonSpecPin + moonSpecTight + moonSpecBroad);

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
          float swashTrail = (1.0 - smoothstep(3.0, 42.0, dEdge)) * smoothstep(-1.0, 4.0, dEdge) * foamWeb * 0.62;
          float breakFoam = exp(-pow((vWorldPos.z - uBreakZ) / 20.0, 2.0)) * (0.38 + foamWeb * 0.72);
          float spindrift = smoothstep(0.54, 0.94, vCrest) * smoothstep(0.42, 0.78, foamWeb);
          float totalFoam = clamp(meniscus + swashTrail + breakFoam + spindrift * 0.6, 0.0, 1.0);

          vec3 foamLit = uFoamColor * (0.68 + 0.35 * max(dot(N, L), 0.0));
          // Natural subtle bioluminescent dinoflagellate cyan shimmer along turbulent night surf foam!
          if (uBioStrength > 0.05) {
            float bioNoise = smoothstep(0.48, 0.86, noise(vWorldPos.xz * 0.14 + vec2(uTime * 0.35, -uTime * 0.55)));
            float bioZone = clamp(meniscus * 1.15 + breakFoam * 0.85, 0.0, 1.0);
            foamLit += vec3(0.08, 0.78, 0.98) * bioNoise * bioZone * uBioStrength * 0.52;
          }
          vec3 col = mix(waterCol, foamLit, totalFoam);

          // ZERO-SEAM Fresnel-balanced transparency: look steeply down into clear reef water to see Shark & swimmers,
          // while grazing angles reflect rich moonlit ocean!
          float edgeFade = smoothstep(-2.0, 18.0, dEdge);
          float viewAlpha = mix(0.56, 0.94, clamp(fresnel * 1.1 + depthT * 0.25, 0.0, 1.0));
          float depthAlpha = mix(0.0, viewAlpha, edgeFade * clamp(0.45 + depthT * 0.85, 0.0, 1.0));
          float alpha = clamp(max(depthAlpha, totalFoam * smoothstep(-2.0, 3.0, dEdge) * 0.92), 0.0, 0.96);

          float dist = length(cameraPosition - vWorldPos);
          float fogFactor = 1.0 - exp(-uFogDensity * uFogDensity * dist * dist);
          col = mix(col, uFogColor, clamp(fogFactor, 0.0, 1.0));

          gl_FragColor = vec4(col, alpha);
          if (uDirectOutput > 0.5) {
            #include <tonemapping_fragment>
            #include <colorspace_fragment>
          }
        }
      `,
    });

    this.waterMesh = new THREE.Mesh(geo, this.waterMat);
    this.group.add(this.waterMesh);
  }

  clearTrails() {
    this.trailOrigins.clear();
    this.trailLife = 0;
    this.trailCtx.clearRect(0, 0, this._trackSize, this._trackSize);
    this.trailTex.needsUpdate = true;
    this._trailDirty = false;
  }

  stampFriendTrails(friends) {
    const ctx = this.trailCtx;
    for (const id of this.trailOrigins.keys()) {
      if (!friends.some(f => f.id === id)) this.trailOrigins.delete(id);
    }
    for (const f of friends) {
      const previous = this.trailOrigins.get(f.id);
      if (![TURTLE_STATE.CRAWL, TURTLE_STATE.SPRINT, TURTLE_STATE.CLIMB].includes(f.state)) {
        this.trailOrigins.delete(f.id);
        continue;
      }
      const distance = previous ? Math.hypot(f.x - previous.x, f.z - previous.z) : Infinity;
      if (distance < 2.8) continue;
      this.trailOrigins.set(f.id, f);
      if (distance > 24) continue;
      const S = this._trackSize;
      const sc = S / 1024;
      const steps = Math.floor(distance / 2.8);
      ctx.save();
      ctx.fillStyle = 'hsl(' + f.trailHue + ', 94%, 61%)';
      for (let i = 1; i <= steps; i++) {
        const x = previous.x + (f.x - previous.x) * i / steps;
        const z = previous.z + (f.z - previous.z) * i / steps;
        ctx.save();
        ctx.translate(((x - WORLD.MIN_X) * S) / (WORLD.MAX_X - WORLD.MIN_X),
          ((z - WORLD.MIN_Z) * S) / (WORLD.MAX_Z - WORLD.MIN_Z));
        ctx.rotate(-f.yaw);
        for (const side of [-1, 1]) {
          ctx.beginPath();
          ctx.ellipse(1.6 * side * sc, 0, 1.45 * sc, 0.75 * sc, side * 0.53, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      }
      ctx.restore();
      this.trailLife = 14;
      this._trailDirty = true;
    }
  }

  stampBlood(x, z) {
    const S = this._trackSize;
    const sc = S / 1024;
    const ctx = this.trackCtx;
    const u = ((x - WORLD.MIN_X) / (WORLD.MAX_X - WORLD.MIN_X)) * S;
    const v = ((z - WORLD.MIN_Z) / (WORLD.MAX_Z - WORLD.MIN_Z)) * S;
    ctx.save();
    ctx.translate(u, v);
    ctx.rotate(Math.random() * Math.PI * 2);
    ctx.fillStyle = 'rgba(128, 0, 0, .86)';
    for (let i = 0; i < 24; i++) {
      const distance = Math.random() ** 2 * 9 * sc;
      const angle = Math.random() * Math.PI * 2;
      const r = (0.4 + 1.6 * Math.exp(-distance * 0.6 / sc)) * sc;
      ctx.beginPath();
      ctx.ellipse(Math.cos(angle) * distance, Math.sin(angle) * distance * 0.65, r * 1.35, r, angle, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
    this._trackDirty = true;
  }

  stampTurtleTrack(x, z, yaw, sprint = false, flush = true) {
    const S = this._trackSize;
    const sc = S / 1024;
    const u = ((x - WORLD.MIN_X) / (WORLD.MAX_X - WORLD.MIN_X)) * S;
    const v = ((z - WORLD.MIN_Z) / (WORLD.MAX_Z - WORLD.MIN_Z)) * S;
    if (u < 2 || u > S - 2 || v < 2 || v > S - 2) return;
    const ctx = this.trackCtx;
    ctx.save();
    ctx.translate(u, v);
    ctx.rotate(-yaw);
    // Authentic V-shaped hatchling chevron flipper marks + subtle central tail drag!
    ctx.fillStyle = sprint ? 'rgba(52,52,52,0.58)' : 'rgba(78,78,78,0.42)';
    ctx.fillRect(-3.6 * sc, -0.9 * sc, 2.6 * sc, 1.3 * sc);
    ctx.fillRect(1.0 * sc, -0.9 * sc, 2.6 * sc, 1.3 * sc);
    ctx.fillStyle = 'rgba(105,105,105,0.28)';
    ctx.fillRect(-0.4 * sc, -1.6 * sc, 0.8 * sc, 2.6 * sc);
    ctx.restore();
    if (flush) this._trackDirty = true;
  }

  stampPredatorTrack(x, z, yaw, role) {
    const S = this._trackSize;
    const sc = S / 1024;
    const u = ((x - WORLD.MIN_X) / (WORLD.MAX_X - WORLD.MIN_X)) * S;
    const v = ((z - WORLD.MIN_Z) / (WORLD.MAX_Z - WORLD.MIN_Z)) * S;
    if (u < 4 || u > S - 4 || v < 4 || v > S - 4) return;
    const ctx = this.trackCtx;
    ctx.save();
    ctx.translate(u, v);
    ctx.rotate(-yaw);
    if (role === 'crab') {
      ctx.fillStyle = 'rgba(62,62,62,0.48)';
      for (let k = -1; k <= 1; k++) {
        ctx.fillRect(-5.2 * sc, k * 1.4 * sc, 1.3 * sc, 1.0 * sc);
        ctx.fillRect(3.9 * sc, k * 1.4 * sc, 1.3 * sc, 1.0 * sc);
      }
    } else if (role === 'raccoon') {
      ctx.fillStyle = 'rgba(54,54,54,0.52)';
      ctx.beginPath();
      ctx.arc(-2.6 * sc, 0, 1.5 * sc, 0, Math.PI * 2);
      ctx.arc(2.6 * sc, 1.4 * sc, 1.5 * sc, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
    this._trackDirty = true;
  }

  stampBlastCrater(x, z, radius = 26) {
    const S = this._trackSize;
    const u = ((x - WORLD.MIN_X) / (WORLD.MAX_X - WORLD.MIN_X)) * S;
    const v = ((z - WORLD.MIN_Z) / (WORLD.MAX_Z - WORLD.MIN_Z)) * S;
    if (u < 6 || u > S - 6 || v < 6 || v > S - 6) return;
    const rPx = Math.max(4, (radius / (WORLD.MAX_X - WORLD.MIN_X)) * S);
    const ctx = this.trackCtx;
    const g = ctx.createRadialGradient(u, v, rPx * 0.1, u, v, rPx);
    g.addColorStop(0.0, 'rgba(12,12,12,0.92)');
    g.addColorStop(0.65, 'rgba(34,34,34,0.68)');
    g.addColorStop(1.0, 'rgba(128,128,128,0.0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(u, v, rPx, 0, Math.PI * 2);
    ctx.fill();
    this._trackDirty = true;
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
    if (stamped > 0) this._trackDirty = true;
    this._swarmTrackCursor = (this._swarmTrackCursor + 90) % swarm.count;
  }

  update(time, dt, sunlineZ = -540, activeLanterns = [false, false, false], envSync = null) {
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
    if (this.kelpShader) {
      this.kelpShader.uniforms.uTime.value = time;
    }
    if (this.palmShader) {
      this.palmShader.uniforms.uTime.value = time;
    }
    if (this.fireflyMat) {
      this.fireflyMat.uniforms.uTime.value = time;
    }
    if (this.lighthouseBeam) {
      this.lighthouseBeam.rotation.y = time * 0.34;
    }

    for (let i = 0; i < this.seaweedMeshes.length; i++) {
      const item = this.seaweedMeshes[i];
      const scattered = envSync?.scatteredSeaweeds ? Boolean(envSync.scatteredSeaweeds[i]) : item.data.scatteredTimer > 0;
      const targetSc = scattered ? 0.28 : 1.0;
      const cur = item.mesh.scale.x + (targetSc - item.mesh.scale.x) * Math.min(1, dt * 8.0);
      item.mesh.scale.setScalar(cur);
    }

    for (let i = 0; i < this.driftwoodMeshes.length; i++) {
      const item = this.driftwoodMeshes[i];
      const flipped = envSync?.flippedDriftwoods ? Boolean(envSync.flippedDriftwoods[i]) : Boolean(item.data.flipped);
      const targetFlip = flipped ? Math.PI : 0;
      item.curFlip += (targetFlip - item.curFlip) * Math.min(1, dt * 9.0);
      item.mesh.rotation.x = item.curFlip;
    }

    const mineStates = envSync?.mines || null;
    for (let i = 0; i < this.mineMeshes.length; i++) {
      const item = this.mineMeshes[i];
      const st = mineStates ? mineStates[i] : 0;
      item.state = st;
      // Hide exploded mines (or if chaosMode is off -> mineStates is null in match)
      const show = mineStates === null ? false : st < 2;
      item.grp.visible = show;
      if (show) {
        if (st === 1) {
          // Rapid armed red-white warning strobe!
          const pulse = Math.sin(time * 42) > 0;
          item.ledMat.color.setHex(pulse ? 0xffef7a : 0xff2200);
          item.grp.scale.setScalar(1.0 + (pulse ? 0.08 : 0.0));
        } else {
          const blink = Math.sin(time * 2.5 + i * 1.3) > 0.78;
          item.ledMat.color.setHex(blink ? 0xff4c24 : 0x55180c);
          item.grp.scale.setScalar(1.0);
        }
      }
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
      const S = this._trackSize;
      const swashV = ((wave.swashZ - WORLD.MIN_Z) / (WORLD.MAX_Z - WORLD.MIN_Z)) * S;
      if (this.trailLife > 0) {
        this.trailLife -= 0.5;
        const ctx = this.trailCtx;
        ctx.save();
        ctx.globalCompositeOperation = 'destination-out';
        ctx.fillStyle = 'rgba(0,0,0,0.09)';
        ctx.fillRect(0, 0, S, S);
        ctx.clearRect(0, swashV, S, S);
        ctx.restore();
        this._trailDirty = true;
        if (this.trailLife <= 0) this.clearTrails();
      }
      if (swashV < S) {
        this.trackCtx.fillStyle = 'rgba(128,128,128,0.22)';
        this.trackCtx.fillRect(0, Math.max(0, swashV), S, S - Math.max(0, swashV));
        this._trackDirty = true;
      }
    }

    // Coalesce dynamic canvas texture uploads to at most ~7 Hz (eliminates mobile GPU stalls!)
    this._trackFlushAccum += dt;
    if (this._trackFlushAccum >= 0.14) {
      this._trackFlushAccum = 0;
      if (this._trackDirty) {
        this.trackTex.needsUpdate = true;
        this._trackDirty = false;
      }
      if (this._trailDirty) {
        this.trailTex.needsUpdate = true;
        this._trailDirty = false;
      }
    }
  }
}
