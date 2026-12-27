import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { BIOMES, WORLD, TURTLE_STATE } from '@shared/constants.js';
import { getBeachHeight, getWaterHeight } from '@shared/terrain.js';

const CAM_PROBES = [0.35, 0.68];

const CINEMATIC_GRADE_SHADER = {
  uniforms: {
    tDiffuse: { value: null },
    uTime: { value: 0 },
    uUnderwater: { value: 0 },
    uWetLens: { value: 0 },
    uSpeedRush: { value: 0 },
    uNightSense: { value: 0 },
    uSenseColor: { value: new THREE.Vector3(0.45, 0.95, 0.82) },
    uVignette: { value: 0.24 },
    uTint: { value: new THREE.Vector3(1.0, 1.0, 1.0) },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float uTime;
    uniform float uUnderwater;
    uniform float uWetLens;
    uniform float uSpeedRush;
    uniform float uNightSense;
    uniform vec3 uSenseColor;
    uniform float uVignette;
    uniform vec3 uTint;
    varying vec2 vUv;

    float hash12(vec2 p) {
      vec3 p3 = fract(vec3(p.xyx) * 0.1031);
      p3 += dot(p3, p3.yzx + 33.33);
      return fract((p3.x + p3.y) * p3.z);
    }

    void main() {
      vec2 uv = vUv;
      // Silky liquid refraction warp + subtle peripheral chromatic aberration when submerged!
      vec3 col;
      if (uUnderwater > 0.01) {
        vec2 warp = vec2(
          sin(uv.y * 14.0 + uTime * 2.6 + uv.x * 6.0) * 0.0022,
          cos(uv.x * 12.0 - uTime * 2.2 + uv.y * 5.0) * 0.0018
        ) * uUnderwater;
        vec2 wUv = clamp(uv + warp, 0.001, 0.999);
        vec2 edgeOff = (wUv - 0.5) * 0.0045 * uUnderwater;
        float rC = texture2D(tDiffuse, clamp(wUv + edgeOff, 0.001, 0.999)).r;
        float gC = texture2D(tDiffuse, wUv).g;
        float bC = texture2D(tDiffuse, clamp(wUv - edgeOff, 0.001, 0.999)).b;
        col = vec3(rC, gC, bC) * uTint;

        // Volumetric crepuscular moonlight god-ray shafts streaming down from Snell's window!
        float rayCoord = uv.x * 9.5 + uv.y * 2.6;
        float ray1 = pow(0.5 + 0.5 * sin(rayCoord + uTime * 0.75), 5.0);
        float ray2 = pow(0.5 + 0.5 * sin(rayCoord * 1.7 - uTime * 1.1 + 1.4), 6.0);
        float topFade = smoothstep(0.18, 0.98, uv.y);
        float godRays = (ray1 * 0.65 + ray2 * 0.45) * topFade;

        // Crisp pelagic turquoise depth balance (preserves high visibility of sharks & seafloor!)
        vec3 uwCol = col * vec3(0.62, 0.96, 1.04) + vec3(0.012, 0.055, 0.075);
        uwCol += vec3(0.08, 0.20, 0.24) * godRays * 0.55;
        col = mix(col, uwCol, uUnderwater * 0.88);
      } else {
        vec2 sUv = uv;
        if (uWetLens > 0.01) {
          float rad = length(uv - 0.5);
          float drop = sin(uv.x * 26.0 + uTime * 2.0) * cos(uv.y * 22.0 - uTime * 3.8);
          sUv = clamp(uv + (uv - 0.5) * drop * 0.008 * uWetLens * smoothstep(0.2, 0.72, rad), 0.001, 0.999);
        }
        col = texture2D(tDiffuse, sUv).rgb * uTint;
        if (uWetLens > 0.01) {
          float rimSpec = smoothstep(0.32, 0.75, length(uv - 0.5)) * uWetLens * 0.10;
          col += vec3(0.45, 0.78, 0.95) * rimSpec;
        }
      }

      // Gentle cinematic contrast lift & warm-highlight / cool-shadow split tone
      float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
      col = mix(col, col * vec3(0.95, 0.99, 1.06), (1.0 - smoothstep(0.0, 0.45, luma)) * 0.18);
      col = mix(col, col * vec3(1.04, 1.01, 0.96), smoothstep(0.5, 1.2, luma) * 0.14);

      // Role sensory immersion: Raccoon Keen Ears / Shark Electro-Sense crisp shadow clarity!
      if (uNightSense > 0.01) {
        float lSense = dot(col, vec3(0.2126, 0.7152, 0.0722));
        vec3 lifted = col * 1.18 + uSenseColor * (0.045 + smoothstep(0.0, 0.35, lSense) * 0.055);
        col = mix(col, lifted, uNightSense * 0.52);
      }

      // Kinetic speed-rush radial peripheral blur & wind tunnel (Gull stoop-dive / Shark breach!)
      vec2 centered = vUv - 0.5;
      float radDist = length(centered);
      if (uSpeedRush > 0.01 && radDist > 0.24) {
        vec2 rDir = centered * (0.012 * uSpeedRush * smoothstep(0.24, 0.72, radDist));
        vec3 cBlur = (texture2D(tDiffuse, clamp(vUv - rDir, 0.001, 0.999)).rgb + texture2D(tDiffuse, clamp(vUv - rDir * 2.0, 0.001, 0.999)).rgb) * 0.5 * uTint;
        col = mix(col, cBlur, uSpeedRush * 0.48 * smoothstep(0.24, 0.72, radDist));
      }

      // Soft natural lens vignette (tightens slightly during high-speed dive!)
      float vig = 1.0 - dot(centered, centered) * (uVignette + uSpeedRush * 0.14) * 2.0;
      col *= clamp(vig, 0.62, 1.0);

      // Fine 8-bit anti-banding film dither (eliminates night sky gradient steps!)
      float dither = (hash12(gl_FragCoord.xy + fract(uTime) * 17.0) - 0.5) / 140.0;
      col += dither;

      gl_FragColor = vec4(max(col, 0.0), 1.0);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
    }
  `,
};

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
    this.renderer.toneMappingExposure = 1.15;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(62, window.innerWidth / window.innerHeight, 0.4, 4200);

    this.biome = BIOMES.florida_moonlight;
    this.quality = 'balanced'; // ultra | balanced | laptop
    this.fovBase = 62;
    this.currentFov = 62;
    this.cameraBob = 0.6;
    this.camPos = new THREE.Vector3(0, 28, -320);
    this.camLook = new THREE.Vector3(0, 8, 220);
    this.camYaw = 0;
    this.camPitch = 0.16;
    this.trauma = 0;
    this.underwaterBlend = 0;
    this._wetLens = 0;
    this._wasSubmerged = false;
    this._speedRush = 0;
    this._nightSense = 0;
    this._senseColor = new THREE.Vector3(0.45, 0.95, 0.82);
    this._airFogColor = new THREE.Color(0x0e1d30);
    this._uwFogColor = new THREE.Color(0x062938);
    this._fogBoostActive = false;
    this._fogMult = 1.0;
    this._hatchBlend = 1; // 0 = inside egg, smoothly ramps 0->1 over 1.15s on emergence!
    this._wasEggMode = false;
    this._shadowFrustum = 115;
    this._baseShadowFrustum = 115;
    this._moonDir = new THREE.Vector3(0.18, 0.34, 0.92).normalize();
    this._tmpPos = new THREE.Vector3();
    this._tmpLook = new THREE.Vector3();
    this._isTouch =
      typeof window !== 'undefined' &&
      ('ontouchstart' in window || (typeof navigator !== 'undefined' && navigator.maxTouchPoints > 0));
    this._maxDpr = 1.45;
    this._currentDpr = 1.0;
    this._adaptiveFrames = 0;
    this._adaptiveTime = 0;
    this._envRT = null;
    this._pmrem = new THREE.PMREMGenerator(this.renderer);
    this._pmrem.compileEquirectangularShader();

    this._buildSky();
    this._buildLights();
    this._buildComposer();
    this.setBiome('florida_moonlight');
    this.setQuality('balanced');
    this.resize();
  }

  _buildSky() {
    const geo = new THREE.SphereGeometry(2600, 40, 24);
    this.skyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      uniforms: {
        uTopColor: { value: new THREE.Color(0x030916) },
        uMidColor: { value: new THREE.Color(0x0a1c38) },
        uHorizonColor: { value: new THREE.Color(0x1a385c) },
        uMoonDir: { value: new THREE.Vector3(0.18, 0.34, 0.92).normalize() },
        uMoonColor: { value: new THREE.Color(0xcce2ff) },
        uTime: { value: 0 },
        uCloudTint: { value: new THREE.Color(0x284361) },
        uStarStrength: { value: 1.0 },
        uCelestialMode: { value: 0.0 },
        uUnderwater: { value: 0 },
        uUwColor: { value: new THREE.Color(0x062838) },
        uDirectOutput: { value: 0 },
      },
      vertexShader: /* glsl */ `
        varying vec3 vLocalDir;
        void main() {
          vLocalDir = normalize(position);
          vec4 wp = modelMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 uTopColor;
        uniform vec3 uMidColor;
        uniform vec3 uHorizonColor;
        uniform vec3 uMoonDir;
        uniform vec3 uMoonColor;
        uniform vec3 uCloudTint;
        uniform float uStarStrength;
        uniform float uCelestialMode;
        uniform float uTime;
        uniform float uUnderwater;
        uniform vec3 uUwColor;
        uniform float uDirectOutput;
        varying vec3 vLocalDir;

        float hash(vec2 p) {
          return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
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

        float fbm(vec2 p) {
          float v = 0.0;
          float a = 0.5;
          mat2 rot = mat2(0.8, 0.6, -0.6, 0.8);
          for (int i = 0; i < 4; i++) {
            v += a * noise(p);
            p = rot * p * 2.04;
            a *= 0.5;
          }
          return v;
        }

        void main() {
          vec3 d = normalize(vLocalDir);
          vec3 mDir = normalize(uMoonDir);
          float elev = max(0.0, d.y);
          float h = clamp(d.y * 1.15 + 0.06, 0.0, 1.0);

          // 3-stop Rayleigh/Mie atmospheric sky gradient (horizon -> vibrant mid-band -> zenith!)
          vec3 lowMid = mix(uHorizonColor, uMidColor, smoothstep(0.0, 0.34, h));
          vec3 col = mix(lowMid, uTopColor, smoothstep(0.24, 0.95, pow(h, 0.72)));
          float horizonBand = exp(-abs(d.y - 0.025) * 9.5);
          col += mix(uHorizonColor, uMoonColor, 0.38) * horizonBand * (uCelestialMode > 0.5 ? 0.62 : 0.42);

          // Wide Mie forward-scattering solar/lunar atmospheric glow around the celestial body
          float md = max(dot(d, mDir), 0.0);
          col += uMoonColor * pow(md, 4.5) * (uCelestialMode > 0.5 ? 0.34 : 0.14);

          // Subtle Milky Way faint nebula band high overhead (strongest on midnight Florida biome!)
          if (uStarStrength > 0.25) {
            float mwAxis = abs(d.x * 0.72 + d.z * 0.42 - d.y * 0.55);
            float mw = exp(-mwAxis * mwAxis * 9.0) * smoothstep(0.14, 0.52, elev);
            if (mw > 0.01) {
              float mwTex = fbm(d.xz / (elev + 0.35) * 3.5);
              col += vec3(0.09, 0.13, 0.22) * mw * mwTex * 0.58 * uStarStrength;
            }
          }

          // Anti-aliased crisp circular stars + periodic subtle shooting star on starry nights!
          if (elev > 0.05 && uStarStrength > 0.05) {
            vec2 sp = d.xz / (elev + 0.28) * 95.0;
            vec2 sid = floor(sp);
            vec2 sf = fract(sp) - 0.5;
            float sh = hash(sid);
            if (sh > 0.985) {
              vec2 off = vec2(hash(sid + 13.7), hash(sid + 41.3)) - 0.5;
              float distStar = length(sf - off * 0.55);
              float core = smoothstep(0.18, 0.02, distStar);
              float twinkle = 0.72 + 0.28 * sin(uTime * 1.9 + sh * 628.0);
              vec3 starTint = mix(vec3(0.78, 0.88, 1.0), vec3(1.0, 0.90, 0.76), fract(sh * 91.7));
              col += starTint * core * twinkle * smoothstep(0.05, 0.36, elev) * 1.15 * uStarStrength;
            }
            if (uStarStrength > 0.45 && elev > 0.28) {
              float cyc = mod(uTime, 19.0);
              if (cyc < 1.05) {
                float p = cyc / 1.05;
                vec2 mPos = vec2(-0.55 + p * 0.95, 0.62 - p * 0.24);
                vec2 sPos = vec2(d.x, d.y);
                vec2 dirM = normalize(vec2(0.95, -0.24));
                vec2 relM = sPos - mPos;
                float along = dot(relM, dirM);
                float perp = abs(dot(relM, vec2(-dirM.y, dirM.x)));
                float streak = smoothstep(0.0055, 0.0, perp) * smoothstep(-0.14, 0.0, along) * smoothstep(0.015, 0.0, along);
                col += vec3(0.95, 0.98, 1.0) * streak * sin(p * 3.14159) * 1.45 * uStarStrength;
              }
            }
          }

          // Drifting layered coastal clouds with golden/crimson sunrise-sunset or moonlit silver-lining Mie scattering!
          if (elev > 0.015) {
            vec2 cloudUv = d.xz / (elev + 0.22) * 1.35 + vec2(uTime * 0.008, -uTime * 0.004);
            float c1 = fbm(cloudUv);
            float c2 = fbm(cloudUv * 2.15 + vec2(3.1, -1.7));
            float cloudMask = smoothstep(0.44, 0.79, c1 * 0.72 + c2 * 0.35) * smoothstep(0.015, 0.22, elev) * (1.0 - smoothstep(0.68, 0.98, elev) * 0.45);
            float silverLining = pow(md, 5.0) * (uCelestialMode > 0.5 ? 1.45 : 0.95) + pow(md, 28.0) * 1.35;
            vec3 cloudCol = uCloudTint * (0.44 + 0.48 * c2) + uMoonColor * silverLining * (0.35 + 0.65 * (1.0 - c1));
            col = mix(col, cloudCol, cloudMask * 0.78);
          }

          // Celestial body: detailed cratered Full Moon (mode 0) vs Blazing Dawn/Sunset Solar Disc (mode 1/2)!
          col += uMoonColor * pow(md, 10.0) * (uCelestialMode > 0.5 ? 0.55 : 0.30);
          col += uMoonColor * pow(md, 80.0) * (uCelestialMode > 0.5 ? 1.15 : 0.68);
          float discEdge = uCelestialMode > 0.5 ? 0.9968 : 0.9983;
          float disc = smoothstep(discEdge, discEdge + 0.0009, md);
          if (disc > 0.001) {
            if (uCelestialMode > 0.5) {
              vec3 sunCore = mix(uMoonColor * 1.55, vec3(1.9, 1.65, 1.25), smoothstep(discEdge + 0.0004, discEdge + 0.0018, md));
              col = mix(col, sunCore, disc);
            } else {
              vec3 upRef = vec3(0.0, 1.0, 0.0);
              vec3 rightM = normalize(cross(upRef, mDir));
              vec3 upM = cross(mDir, rightM);
              vec2 mUv = vec2(dot(d - mDir, rightM), dot(d - mDir, upM)) * 42.0;
              float maria = fbm(mUv * 1.4 + 2.3);
              vec3 moonFace = mix(vec3(0.76, 0.80, 0.86), vec3(1.08, 1.05, 1.00), smoothstep(0.32, 0.68, maria));
              col = mix(col, moonFace * 1.65, disc);
            }
          }

          if (uUnderwater > 0.005) {
            // Deep pelagic ocean backdrop behind everything underwater (eliminates any horizon sky-gap!)
            vec3 uwDeep = uUwColor * 0.42;
            vec3 uwMid = uUwColor * 1.15;
            vec3 uwTop = mix(uUwColor * 1.45, uMoonColor * 0.32 + vec3(0.06, 0.24, 0.30), 0.45);
            vec3 uwSky = d.y >= 0.0
              ? mix(uwMid, uwTop, pow(clamp(d.y, 0.0, 1.0), 0.7))
              : mix(uwMid, uwDeep, pow(clamp(-d.y, 0.0, 1.0), 0.6));
            col = mix(col, uwSky, clamp(uUnderwater, 0.0, 1.0));
          }

          gl_FragColor = vec4(col, 1.0);
          if (uDirectOutput > 0.5) {
            #include <tonemapping_fragment>
            #include <colorspace_fragment>
          }
        }
      `,
    });
    this.skyMesh = new THREE.Mesh(geo, this.skyMat);
    this.scene.add(this.skyMesh);
  }

  _buildLights() {
    this.hemiLight = new THREE.HemisphereLight(0x48698f, 0x332b22, 1.05);
    this.scene.add(this.hemiLight);

    // Grazing low-angle directional moonlight with camera-following tight shadow frustum!
    this.moonLight = new THREE.DirectionalLight(0xc2d8fa, 2.35);
    this.moonLight.position.set(160, 310, 760);
    this.moonLight.castShadow = true;
    this.moonLight.shadow.mapSize.set(2048, 2048);
    this.moonLight.shadow.camera.near = 40;
    this.moonLight.shadow.camera.far = 1600;
    const d = this._shadowFrustum;
    this.moonLight.shadow.camera.left = -d;
    this.moonLight.shadow.camera.right = d;
    this.moonLight.shadow.camera.top = d;
    this.moonLight.shadow.camera.bottom = -d;
    this.moonLight.shadow.bias = -0.0003;
    this.moonLight.shadow.normalBias = 0.08;
    this.scene.add(this.moonLight);
    this.scene.add(this.moonLight.target);

    // Subtle cool oceanic rim fill from landward horizon so silhouettes never crush to pitch black
    this.rimLight = new THREE.DirectionalLight(0x487696, 0.58);
    this.rimLight.position.set(-200, 150, -600);
    this.scene.add(this.rimLight);
  }

  _buildComposer() {
    const w = Math.max(1, this.canvas.clientWidth || window.innerWidth);
    const h = Math.max(1, this.canvas.clientHeight || window.innerHeight);
    this.composer = new EffectComposer(this.renderer);
    this.renderPass = new RenderPass(this.scene, this.camera);
    // Half-resolution bloom gives identical velvety HDR moonlight glow at 4x fewer fragment invocations!
    this.bloomPass = new UnrealBloomPass(new THREE.Vector2(Math.max(1, w >> 1), Math.max(1, h >> 1)), 0.24, 0.52, 1.12);
    this.gradePass = new ShaderPass(CINEMATIC_GRADE_SHADER);

    this.composer.addPass(this.renderPass);
    this.composer.addPass(this.bloomPass);
    this.composer.addPass(this.gradePass);
  }

  _rebuildEnvironmentIBL() {
    // Bake a lightweight procedural coastal sky+sand dome into an HDR PMREM cubemap for realistic wet reflections!
    try {
      const envScene = new THREE.Scene();
      const skyGeo = new THREE.SphereGeometry(60, 24, 16);
      const b = this.biome;
      const envMat = new THREE.ShaderMaterial({
        side: THREE.BackSide,
        uniforms: {
          uTop: { value: new THREE.Color(b.skyTop) },
          uHorizon: { value: new THREE.Color(b.skyHorizon) },
          uGround: { value: new THREE.Color(b.hemiGround) },
          uMoonDir: { value: this._moonDir.clone() },
          uMoonCol: { value: new THREE.Color(b.moonColor) },
        },
        vertexShader: /* glsl */ `
          varying vec3 vDir;
          void main() {
            vDir = normalize(position);
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          }
        `,
        fragmentShader: /* glsl */ `
          uniform vec3 uTop;
          uniform vec3 uHorizon;
          uniform vec3 uGround;
          uniform vec3 uMoonDir;
          uniform vec3 uMoonCol;
          varying vec3 vDir;
          void main() {
            vec3 d = normalize(vDir);
            vec3 col = d.y >= 0.0
              ? mix(uHorizon * 1.2, uTop * 1.4, pow(d.y, 0.55))
              : mix(uHorizon * 0.55, uGround * 0.85, pow(-d.y, 0.5));
            float md = max(dot(d, normalize(uMoonDir)), 0.0);
            col += uMoonCol * (pow(md, 16.0) * 1.2 + pow(md, 120.0) * 4.5);
            gl_FragColor = vec4(col, 1.0);
          }
        `,
      });
      envScene.add(new THREE.Mesh(skyGeo, envMat));
      const nextRT = this._pmrem.fromScene(envScene, 0.035);
      if (this._envRT) this._envRT.dispose();
      this._envRT = nextRT;
      this.scene.environment = nextRT.texture;
      this.scene.environmentIntensity = 0.88;
      skyGeo.dispose();
      envMat.dispose();
    } catch {
      // Safe fallback in headless/limited WebGL contexts
    }
  }

  setBiome(biomeId) {
    const b = BIOMES[biomeId] || BIOMES.florida_moonlight;
    this.biome = b;
    this.scene.background = new THREE.Color(b.skyTop);
    this._airFogColor.setHex(b.fogColor);
    this._uwFogColor.setHex(b.id === 'costa_rica_dawn' ? 0x10363e : b.id === 'galapagos_dusk' ? 0x092c3a : 0x062838);
    if (this.skyMat?.uniforms?.uUwColor) {
      this.skyMat.uniforms.uUwColor.value.copy(this._uwFogColor);
    }
    this.scene.fog = new THREE.FogExp2(b.fogColor, b.fogDensity);
    this.baseFogDensity = b.fogDensity;

    this.skyMat.uniforms.uTopColor.value.setHex(b.skyTop);
    this.skyMat.uniforms.uMidColor.value.setHex(b.skyMid ?? b.skyHorizon);
    this.skyMat.uniforms.uHorizonColor.value.setHex(b.skyHorizon);
    this.skyMat.uniforms.uMoonColor.value.setHex(b.moonColor);
    this.skyMat.uniforms.uCloudTint.value.setHex(b.skyMid ?? b.skyHorizon).lerp(new THREE.Color(b.moonColor), 0.34);
    this.skyMat.uniforms.uStarStrength.value = b.starStrength ?? 1.0;
    this.skyMat.uniforms.uCelestialMode.value =
      b.celestialType === 'sunrise' ? 1.0 : b.celestialType === 'sunset' ? 2.0 : 0.0;

    this._moonDir.set(...b.moonDir).normalize();
    this.skyMat.uniforms.uMoonDir.value.copy(this._moonDir);

    this.moonLight.color.setHex(b.moonColor);
    this.moonLight.intensity = b.moonIntensity;
    this.moonLight.position.copy(this._moonDir).multiplyScalar(750);

    this.hemiLight.color.setHex(b.hemiSky);
    this.hemiLight.groundColor.setHex(b.hemiGround);
    this.hemiLight.intensity = b.hemiIntensity;

    if (this.gradePass) {
      if (b.id === 'costa_rica_dawn') this.gradePass.uniforms.uTint.value.set(1.05, 0.99, 0.93);
      else if (b.id === 'galapagos_dusk') this.gradePass.uniforms.uTint.value.set(1.02, 0.98, 1.02);
      else this.gradePass.uniforms.uTint.value.set(0.96, 1.0, 1.05);
    }

    this._rebuildEnvironmentIBL();
  }

  setQuality(mode) {
    this.quality = mode;
    const dpr = window.devicePixelRatio || 1;
    if (mode === 'ultra') {
      this._maxDpr = Math.min(dpr, 1.85);
      this._currentDpr = this._maxDpr;
      this.renderer.setPixelRatio(this._currentDpr);
      this.renderer.shadowMap.enabled = true;
      this._baseShadowFrustum = 125;
      this._shadowFrustum = 125;
      this.moonLight.shadow.mapSize.set(2048, 2048);
      if (this.bloomPass) this.bloomPass.enabled = !this._isTouch;
    } else if (mode === 'laptop') {
      this._maxDpr = Math.min(dpr, 1.0);
      this._currentDpr = this._maxDpr;
      this.renderer.setPixelRatio(this._currentDpr);
      this.renderer.shadowMap.enabled = false;
      if (this.bloomPass) this.bloomPass.enabled = false;
    } else {
      this._maxDpr = Math.min(dpr, this._isTouch ? 1.25 : 1.45);
      this._currentDpr = this._maxDpr;
      this.renderer.setPixelRatio(this._currentDpr);
      this.renderer.shadowMap.enabled = true;
      this._baseShadowFrustum = 110;
      this._shadowFrustum = 110;
      // Power-of-two shadow maps: 1024 on mobile, 2048 on desktop!
      const sSize = this._isTouch ? 1024 : 2048;
      this.moonLight.shadow.mapSize.set(sSize, sSize);
      if (this.bloomPass) this.bloomPass.enabled = !this._isTouch;
    }

    if (this.skyMat?.uniforms?.uDirectOutput) {
      this.skyMat.uniforms.uDirectOutput.value = mode === 'laptop' ? 1.0 : 0.0;
    }

    const d = this._shadowFrustum;
    this.moonLight.shadow.camera.left = -d;
    this.moonLight.shadow.camera.right = d;
    this.moonLight.shadow.camera.top = d;
    this.moonLight.shadow.camera.bottom = -d;
    this.moonLight.shadow.camera.updateProjectionMatrix();
    if (this.moonLight.shadow.map) {
      this.moonLight.shadow.map.dispose();
      this.moonLight.shadow.map = null;
    }
    this.resize();
  }

  setFov(fov) {
    this.fovBase = Math.max(52, Math.min(92, fov));
    this.currentFov = this.fovBase;
    this.camera.fov = this.fovBase;
    this.camera.updateProjectionMatrix();
  }

  setFogBoost(active, dt) {
    this._fogBoostActive = Boolean(active);
    const targetMult = active ? 2.1 : 1.0;
    this._fogMult += (targetMult - this._fogMult) * (1 - Math.exp(-1.5 * dt));
    if (this.scene.fog) {
      const uw = this.underwaterBlend;
      const airDensity = this.baseFogDensity * this._fogMult;
      const uwDensity = 0.0066;
      this.scene.fog.density = airDensity + (uwDensity - airDensity) * uw;
      this.scene.fog.color.copy(this._airFogColor).lerp(this._uwFogColor, uw);
    }
  }

  addShake(amount) {
    // Trauma accumulates cleanly [0..1] and decays quadratically for tactile camera punch
    this.trauma = Math.min(1.0, this.trauma + amount * 0.28);
  }

  triggerSensePulse(role) {
    this._nightSense = 1.0;
    if (role === 'shark') this._senseColor.set(0.32, 0.88, 1.0);
    else if (role === 'crab') this._senseColor.set(0.92, 0.72, 0.38);
    else this._senseColor.set(0.42, 0.92, 0.76);
  }

  resize() {
    const w = this.canvas.clientWidth || window.innerWidth;
    const h = this.canvas.clientHeight || window.innerHeight;
    if (w <= 0 || h <= 0) return;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h, false);
    if (this.composer) {
      this.composer.setSize(w, h);
      if (this.bloomPass) this.bloomPass.setSize(Math.max(1, w >> 1), Math.max(1, h >> 1));
    }
  }

  _updateShadowAnchor(focusX, focusY, focusZ, desiredFrustum = this._baseShadowFrustum) {
    if (!this.renderer.shadowMap.enabled) return;
    // Dynamically tighten shadow frustum for ground/surf roles (3-4x sharper contact shadows!) vs soaring Gull!
    if (Math.abs(desiredFrustum - this._shadowFrustum) > 8) {
      this._shadowFrustum = desiredFrustum;
      const d = this._shadowFrustum;
      this.moonLight.shadow.camera.left = -d;
      this.moonLight.shadow.camera.right = d;
      this.moonLight.shadow.camera.top = d;
      this.moonLight.shadow.camera.bottom = -d;
      this.moonLight.shadow.camera.updateProjectionMatrix();
    }
    // Texel-snap shadow frustum center using exact shadow mapSize.x (eliminates shadow swimming!)
    const mapRes = Math.max(512, this.moonLight.shadow.mapSize.x || 2048);
    const texelWorld = (this._shadowFrustum * 2) / mapRes;
    const sx = Math.round(focusX / texelWorld) * texelWorld;
    const sz = Math.round(focusZ / texelWorld) * texelWorld;
    this.moonLight.target.position.set(sx, focusY, sz);
    this.moonLight.target.updateMatrixWorld();
    this.moonLight.position.set(
      sx + this._moonDir.x * 650,
      focusY + this._moonDir.y * 650,
      sz + this._moonDir.z * 650
    );
  }

  /**
   * Live 3D Start Menu macro camera: low above moonlit sand watching the coastal boil.
   */
  updateMenuCamera(time, layout, dt = 1 / 60) {
    const alpha = 1 - Math.exp(-2.4 * dt);
    const tx = Math.sin(time * 0.14) * 95;
    const tz = -155 + Math.cos(time * 0.11) * 45;
    const ty = getBeachHeight(tx, tz, layout) + 17 + Math.sin(time * 0.25) * 2.5;
    this.camPos.lerp(this._tmpPos.set(tx, ty, tz), alpha);
    this.camLook.lerp(this._tmpLook.set(Math.sin(time * 0.08) * 50, -3, 340), alpha);
    this.camera.position.copy(this.camPos);
    this.camera.up.set(0, 1, 0);
    this.camera.lookAt(this.camLook);
    this.skyMesh.position.copy(this.camera.position);
    this.skyMat.uniforms.uTime.value = time;
    this.underwaterBlend = 0;
    this._updateShadowAnchor(tx, ty - 16, tz + 60);
  }

  /**
   * Cozy nest lobby camera resting above the upper dune nest peering at gently rocking eggs.
   */
  updateLobbyCamera(time, nest, layout, dt = 1 / 60) {
    const alpha = 1 - Math.exp(-3.5 * dt);
    const nx = nest ? nest.x : -115;
    const nz = nest ? nest.z : WORLD.NEST_Z;
    const ny = layout ? getBeachHeight(nx, nz, layout) : 34;
    const camX = nx + Math.sin(time * 0.22) * 32;
    const camZ = nz - 54;
    const groundAtCam = layout ? getBeachHeight(camX, camZ, layout) : ny;
    this._tmpPos.set(camX, Math.max(ny + 18, groundAtCam + 14), camZ);
    this._tmpLook.set(nx, ny + 3.5, nz + 14);
    this.camPos.lerp(this._tmpPos, alpha);
    this.camLook.lerp(this._tmpLook, alpha);
    this.camera.position.copy(this.camPos);
    this.camera.up.set(0, 1, 0);
    this.camera.lookAt(this.camLook);
    this.skyMesh.position.copy(this.camera.position);
    this.skyMat.uniforms.uTime.value = time;
    this.underwaterBlend = 0;
    this._updateShadowAnchor(nx, ny, nz);
  }

  /**
   * Horizon-locked critically damped follow camera with dynamic FOV, trauma² shake,
   * smooth 1.15s egg-emergence pull-out, and underwater dive support.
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
    const safeDt = Math.min(0.08, Math.max(0.001, dt || 1 / 60));
    this.skyMat.uniforms.uTime.value = time;

    // Smooth trauma² camera impulse shake
    this.trauma = Math.max(0, this.trauma - safeDt * 1.9);
    const shakeMag = this.trauma * this.trauma * 2.4;
    const jx = shakeMag > 0.005 ? Math.sin(time * 53.1) * shakeMag : 0;
    const jy = shakeMag > 0.005 ? Math.cos(time * 67.3) * shakeMag * 0.85 : 0;

    if (spectating && spectatorTarget) {
      const aPos = 1 - Math.exp(-4.5 * safeDt);
      const aLook = 1 - Math.exp(-7.0 * safeDt);
      this._tmpPos.set(
        spectatorTarget.x - Math.sin(yaw) * 65,
        spectatorTarget.y + 42,
        spectatorTarget.z - Math.cos(yaw) * 65
      );
      this.camPos.lerp(this._tmpPos, aPos);
      this.camLook.lerp(this._tmpLook.set(spectatorTarget.x, spectatorTarget.y + 4, spectatorTarget.z), aLook);
      this.camera.position.copy(this.camPos);
      this.camera.up.set(0, 1, 0);
      this.camera.lookAt(this.camLook);
      this.skyMesh.position.copy(this.camera.position);
      this.underwaterBlend += (0 - this.underwaterBlend) * (1 - Math.exp(-6 * safeDt));
      this._updateShadowAnchor(spectatorTarget.x, spectatorTarget.y, spectatorTarget.z);
      return;
    }

    // Track cinematic egg-to-gameplay emergence blend (0 = inside egg, 1 = third-person follow)
    if (eggMode) {
      this._hatchBlend = 0;
      this._wasEggMode = true;
    } else if (this._wasEggMode) {
      this._hatchBlend = Math.min(1, this._hatchBlend + safeDt / 1.15);
      if (this._hatchBlend >= 1) this._wasEggMode = false;
    }

    // First-person subterranean egg camera nestled at the bottom of the deep nest pit peering UP at the moonlit hole mouth!
    const eggPosX = actor.x;
    const eggPosZ = actor.z - 0.8;
    const eggGroundY = layout ? getBeachHeight(eggPosX, eggPosZ, layout) : actor.y;
    const eggPosY = Math.max(actor.y + 3.4, eggGroundY + 3.6);
    const eggLookX = actor.x + Math.sin(yaw) * 32;
    const eggLookY = eggPosY + 5.2 + Math.sin(time * 2.2) * 0.25;
    const eggLookZ = actor.z + Math.cos(yaw) * 32;

    if (eggMode) {
      const a = 1 - Math.exp(-10 * safeDt);
      this.camPos.lerp(this._tmpPos.set(eggPosX, eggPosY, eggPosZ), a);
      this.camLook.lerp(this._tmpLook.set(eggLookX, eggLookY, eggLookZ), a);
      this.camera.position.set(this.camPos.x + jx, this.camPos.y + jy, this.camPos.z);
      this.camera.up.set(0, 1, 0);
      this.camera.lookAt(this.camLook);
      this.skyMesh.position.copy(this.camera.position);
      this.underwaterBlend = 0;
      this._updateShadowAnchor(actor.x, actor.y, actor.z);
      return;
    }

    // Dynamic FOV kick for sprinting, swimming, seagull kinetic stoop-dive, crab/raccoon/shark lunges!
    const isSprinting = actor.role === 'turtle' && (actor.state === TURTLE_STATE.SPRINT || actor.state === TURTLE_STATE.SWIM);
    const isDivingTurtle = actor.role === 'turtle' && actor.state === TURTLE_STATE.DIVE;
    const isDivingGull = actor.role === 'seagull' && actor.diving;
    const isSubmergedShark = actor.role === 'shark' && Boolean(actor.submerged);
    const isLungingPred = actor.role !== 'turtle' && Boolean(actor.lunge);
    const gullSpeed = actor.role === 'seagull' ? Math.hypot(actor.vx || 0, actor.vz || 0) : 0;
    const targetFov =
      this.fovBase +
      (isDivingGull
        ? Math.min(16, 8 + Math.max(0, gullSpeed - 90) * 0.085)
        : isLungingPred
          ? (actor.role === 'shark' ? 12 : 7.5)
          : isSprinting
            ? 6.5
            : isDivingTurtle || isSubmergedShark
              ? 4.5
              : 0);
    if (Math.abs(targetFov - this.currentFov) > 0.04) {
      this.currentFov += (targetFov - this.currentFov) * (1 - Math.exp(-5.5 * safeDt));
      this.camera.fov = this.currentFov;
      this.camera.updateProjectionMatrix();
    }

    let dist = isDivingTurtle ? 17.5 : 21.5;
    let height = isDivingTurtle ? 3.2 : 9.2;
    let lookAhead = isDivingTurtle ? 38 : 34;
    if (actor.role === 'turtle' && !isDivingTurtle && this.camera.aspect > 1.8) {
      lookAhead = 20;
    }

    if (actor.role === 'seagull') {
      dist = actor.diving ? 40 : 48;
      height = actor.diving ? 14 : 20;
      lookAhead = 95;
    } else if (actor.role === 'crab') {
      dist = actor.burrowed ? 20 : 33;
      height = actor.burrowed ? 9.5 : 19;
      lookAhead = actor.burrowed ? 36 : 28;
    } else if (actor.role === 'raccoon') {
      dist = 54;
      height = 28;
      lookAhead = 30;
    } else if (actor.role === 'shark') {
      dist = isSubmergedShark ? 60 : 57;
      height = isSubmergedShark ? 9.5 : 16.5;
      lookAhead = 58;
    }

    const movingTurtle =
      actor.role === 'turtle' &&
      (actor.state === TURTLE_STATE.CRAWL || actor.state === TURTLE_STATE.SPRINT || actor.state === TURTLE_STATE.CLIMB);
    const gaitPh = actor.gaitPhase ?? time * 7.5;
    const bobAmp = movingTurtle ? (actor.state === TURTLE_STATE.SPRINT ? 0.42 : 0.26) : 0.04;
    const bob = actor.role === 'turtle' ? Math.sin(gaitPh * 2.0) * bobAmp * this.cameraBob : 0;

    // Consistent third-person vertical orbit: pitching DOWN (pitch > 0) orbits UP over your back to look cleanly down at prey!
    const isBurrowedCrab = actor.role === 'crab' && Boolean(actor.burrowed);
    const orbitPitchScale = actor.role === 'seagull' ? 0.72 : 0.52;
    const groundAtActor = getBeachHeight(actor.x, actor.z, layout);
    const baseActorY = isBurrowedCrab ? groundAtActor : actor.y;

    const horizDist = dist * Math.max(0.45, Math.cos(pitch * 0.55));
    const desiredX = actor.x - Math.sin(yaw) * horizDist;
    const desiredZ = actor.z - Math.cos(yaw) * horizDist;
    const rawY = baseActorY + height + Math.sin(pitch) * dist * orbitPitchScale + bob;

    // Terrain & dual-depth water clearance (burrowed crab skims sand; diving turtle/shark submerges cleanly below surface!)
    const groundAtCam = getBeachHeight(desiredX, desiredZ, layout);
    const waterAtDesired = getWaterHeight(desiredX, desiredZ, time, layout);
    const isSubmergedCam = isDivingTurtle || isSubmergedShark;
    const clearance = isBurrowedCrab ? 1.4 : isSubmergedCam ? 2.2 : actor.role === 'turtle' ? 5.2 : 5.8;
    let desiredY = Math.max(rawY, groundAtCam + clearance);

    if (isSubmergedCam && waterAtDesired > groundAtCam + 5.0) {
      desiredY = Math.min(desiredY, Math.max(groundAtCam + clearance, waterAtDesired - 2.6));
    } else if (actor.role === 'shark' && !isSubmergedShark) {
      // Keep surface-prowling shark camera cleanly above wave crests (zero waterline strobe!)
      desiredY = Math.max(desiredY, waterAtDesired + 3.2);
    }

    if (!isSubmergedCam && !isBurrowedCrab && actor.role !== 'seagull') {
      for (const frac of CAM_PROBES) {
        const mx = actor.x + (desiredX - actor.x) * frac;
        const mz = actor.z + (desiredZ - actor.z) * frac;
        const mGround = getBeachHeight(mx, mz, layout) + 3.6;
        const mCamY = baseActorY + 3.0 + (desiredY - (baseActorY + 3.0)) * frac;
        if (mCamY < mGround) {
          desiredY += (mGround - mCamY) * 1.45;
        }
      }
    }

    // Smooth cinematic ease-out from inside cracked eggshell into follow camera!
    const hatchEase = this._hatchBlend * this._hatchBlend * (3 - 2 * this._hatchBlend);
    const targetPosX = eggPosX + (desiredX - eggPosX) * hatchEase;
    const targetPosY = eggPosY + (desiredY - eggPosY) * hatchEase;
    const targetPosZ = eggPosZ + (desiredZ - eggPosZ) * hatchEase;

    const lx = actor.x + Math.sin(yaw) * lookAhead;
    const ly = baseActorY + (actor.role === 'seagull' ? -12 - pitch * 84 : isBurrowedCrab ? 3.2 - pitch * 18 : 2.6 - pitch * 22);
    const lz = actor.z + Math.cos(yaw) * lookAhead;
    const targetLookX = eggLookX + (lx - eggLookX) * hatchEase;
    const targetLookY = eggLookY + (ly - eggLookY) * hatchEase;
    const targetLookZ = eggLookZ + (lz - eggLookZ) * hatchEase;

    const aPos = 1 - Math.exp(-9.5 * safeDt);
    const aLook = 1 - Math.exp(-13.5 * safeDt);
    this.camPos.x += (targetPosX - this.camPos.x) * aPos;
    this.camPos.y += (targetPosY - this.camPos.y) * aPos;
    this.camPos.z += (targetPosZ - this.camPos.z) * aPos;

    this.camLook.x += (targetLookX - this.camLook.x) * aLook;
    this.camLook.y += (targetLookY - this.camLook.y) * aLook;
    this.camLook.z += (targetLookZ - this.camLook.z) * aLook;

    this.camera.position.set(this.camPos.x + jx, this.camPos.y + jy, this.camPos.z);

    // Subtle comfort-scaled bank roll for soaring/diving Laughing Gull; horizon-locked for ground/water!
    if (actor.role === 'seagull') {
      let yawErr = yaw - (actor.yaw || yaw);
      while (yawErr > Math.PI) yawErr -= Math.PI * 2;
      while (yawErr < -Math.PI) yawErr += Math.PI * 2;
      const bank = Math.max(-0.085, Math.min(0.085, yawErr * 0.22)) * this.cameraBob;
      this.camera.up.set(Math.sin(bank), Math.cos(bank), 0);
    } else {
      this.camera.up.set(0, 1, 0);
    }
    this.camera.lookAt(this.camLook);
    this.skyMesh.position.copy(this.camera.position);

    // Strict camera-submerged underwater transition (NEVER tints the sky above water!)
    const waterAtCam = getWaterHeight(this.camPos.x, this.camPos.z, time, layout);
    const camSubmerged = this.camPos.y < waterAtCam - 0.35;
    if (this._wasSubmerged && !camSubmerged) {
      this._wetLens = 1.0;
    }
    this._wasSubmerged = camSubmerged;
    this._wetLens = Math.max(0, this._wetLens - safeDt * 0.45);
    const targetRush =
      isDivingGull && gullSpeed > 105
        ? Math.min(1, (gullSpeed - 105) / 65)
        : isLungingPred && actor.role === 'shark'
          ? 0.75
          : isLungingPred
            ? 0.35
            : 0;
    this._speedRush += (targetRush - this._speedRush) * (1 - Math.exp(-8.0 * safeDt));
    this._nightSense = Math.max(isBurrowedCrab ? 0.35 : 0, this._nightSense - safeDt * 0.32);
    const targetUW = camSubmerged ? 1.0 : 0.0;
    this.underwaterBlend += (targetUW - this.underwaterBlend) * (1 - Math.exp(-10.0 * safeDt));
    if (this.scene.fog) {
      const uw = this.underwaterBlend;
      const airDensity = this.baseFogDensity * this._fogMult;
      this.scene.fog.density = airDensity + (0.0066 - airDensity) * uw;
      this.scene.fog.color.copy(this._airFogColor).lerp(this._uwFogColor, uw);
    }

    // For flying Gull, widen shadow frustum onto beach AHEAD; for ground/surf roles keep crisp tight contact shadows!
    if (actor.role === 'seagull') {
      const sx = actor.x + Math.sin(yaw) * 95;
      const sz = actor.z + Math.cos(yaw) * 95;
      this._updateShadowAnchor(sx, getBeachHeight(sx, sz, layout), sz, 165);
    } else {
      this._updateShadowAnchor(actor.x, actor.y, actor.z + (actor.role === 'turtle' ? 24 : 0), this._baseShadowFrustum);
    }
  }

  render(time = 0, dt = 0) {
    // Smooth adaptive DPR controller: keeps mobile & integrated GPUs locked near 60 FPS!
    if (dt > 0 && dt < 0.25 && this.quality !== 'laptop') {
      this._adaptiveFrames++;
      this._adaptiveTime += dt;
      if (this._adaptiveTime >= 1.6) {
        const avgFps = this._adaptiveFrames / this._adaptiveTime;
        this._adaptiveFrames = 0;
        this._adaptiveTime = 0;
        let nextDpr = this._currentDpr;
        if (avgFps < 48 && this._currentDpr > 0.78) {
          nextDpr = Math.max(0.75, Math.round((this._currentDpr - 0.1) * 100) / 100);
        } else if (avgFps > 57 && this._currentDpr < this._maxDpr - 0.02) {
          nextDpr = Math.min(this._maxDpr, Math.round((this._currentDpr + 0.08) * 100) / 100);
        }
        if (Math.abs(nextDpr - this._currentDpr) >= 0.05) {
          this._currentDpr = nextDpr;
          this.renderer.setPixelRatio(this._currentDpr);
          this.resize();
        }
      }
    }
    if (this.skyMat?.uniforms?.uUnderwater) {
      this.skyMat.uniforms.uUnderwater.value = this.underwaterBlend;
    }
    if (this.gradePass) {
      this.gradePass.uniforms.uTime.value = time;
      this.gradePass.uniforms.uUnderwater.value = this.underwaterBlend;
      this.gradePass.uniforms.uWetLens.value = this._wetLens;
      this.gradePass.uniforms.uSpeedRush.value = this._speedRush;
      this.gradePass.uniforms.uNightSense.value = this._nightSense;
      this.gradePass.uniforms.uSenseColor.value.copy(this._senseColor);
    }
    if (this.composer && this.quality !== 'laptop') {
      this.composer.render();
    } else {
      this.renderer.render(this.scene, this.camera);
    }
  }
}
