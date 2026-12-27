import * as THREE from 'three';

/**
 * Post-processing grade shader blending photorealistic underwater optics,
 * wet-lens emergence, speed-rush, and predator senses with optional
 * Spider-Verse (Miles Morales) kinetic style:
 *  - Subtle filmic Ben-Day halftone dot stipple in deep shadows & impact edges
 *  - Crisp radial RGB chromatic impact split
 *  - Polar comic action speed-lines on Gull dives, Shark breaches & explosions
 */
export const CINEMATIC_GRADE_SHADER = {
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
    uSpiderVerse: { value: 1.0 },
    uImpact: { value: 0.0 },
    uImpactColor: { value: new THREE.Vector3(1.0, 0.72, 0.28) },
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
    uniform float uSpiderVerse;
    uniform float uImpact;
    uniform vec3 uImpactColor;
    varying vec2 vUv;

    float hash12(vec2 p) {
      vec3 p3 = fract(vec3(p.xyx) * 0.1031);
      p3 += dot(p3, p3.yzx + 33.33);
      return fract((p3.x + p3.y) * p3.z);
    }

    void main() {
      vec2 uv = vUv;
      vec2 centered = uv - 0.5;
      float radDist = length(centered);
      vec3 col;

      // Silky liquid refraction warp + subtle peripheral chromatic aberration when submerged!
      if (uUnderwater > 0.01) {
        vec2 warp = vec2(
          sin(uv.y * 14.0 + uTime * 2.6 + uv.x * 6.0) * 0.0022,
          cos(uv.x * 12.0 - uTime * 2.2 + uv.y * 5.0) * 0.0018
        ) * uUnderwater;
        vec2 wUv = clamp(uv + warp, 0.001, 0.999);
        vec2 edgeOff = (wUv - 0.5) * (0.0045 * uUnderwater + 0.012 * uImpact * uSpiderVerse);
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

        vec3 uwCol = col * vec3(0.62, 0.96, 1.04) + vec3(0.012, 0.055, 0.075);
        uwCol += vec3(0.08, 0.20, 0.24) * godRays * 0.55;
        col = mix(col, uwCol, uUnderwater * 0.88);
      } else {
        vec2 sUv = uv;
        if (uWetLens > 0.01) {
          float drop = sin(uv.x * 26.0 + uTime * 2.0) * cos(uv.y * 22.0 - uTime * 3.8);
          sUv = clamp(uv + centered * drop * 0.008 * uWetLens * smoothstep(0.2, 0.72, radDist), 0.001, 0.999);
        }
        // Spider-Verse radial RGB chromatic impact split (snaps on explosions, hatches & escapes!)
        if (uImpact > 0.01 && uSpiderVerse > 0.5) {
          vec2 off = centered * 0.014 * uImpact;
          float rC = texture2D(tDiffuse, clamp(sUv + off, 0.001, 0.999)).r;
          float gC = texture2D(tDiffuse, sUv).g;
          float bC = texture2D(tDiffuse, clamp(sUv - off, 0.001, 0.999)).b;
          col = vec3(rC, gC, bC) * uTint;
        } else {
          col = texture2D(tDiffuse, sUv).rgb * uTint;
        }
        if (uWetLens > 0.01) {
          float rimSpec = smoothstep(0.32, 0.75, radDist) * uWetLens * 0.10;
          col += vec3(0.45, 0.78, 0.95) * rimSpec;
        }
      }

      // Gentle cinematic contrast lift & warm-highlight / cool-shadow split tone
      float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
      col = mix(col, col * vec3(0.95, 0.99, 1.06), (1.0 - smoothstep(0.0, 0.45, luma)) * 0.18);
      col = mix(col, col * vec3(1.04, 1.01, 0.96), smoothstep(0.5, 1.2, luma) * 0.14);

      // Role sensory immersion: Raccoon Keen Ears / Shark Electro-Sense crisp shadow clarity!
      if (uNightSense > 0.01) {
        vec3 lifted = col * 1.18 + uSenseColor * (0.045 + smoothstep(0.0, 0.35, luma) * 0.055);
        col = mix(col, lifted, uNightSense * 0.52);
      }

      // Kinetic speed-rush radial peripheral blur & wind tunnel (Gull stoop-dive / Shark breach!)
      if (uSpeedRush > 0.01 && radDist > 0.24) {
        vec2 rDir = centered * (0.012 * uSpeedRush * smoothstep(0.24, 0.72, radDist));
        vec3 cBlur = (texture2D(tDiffuse, clamp(uv - rDir, 0.001, 0.999)).rgb
                    + texture2D(tDiffuse, clamp(uv - rDir * 2.0, 0.001, 0.999)).rgb) * 0.5 * uTint;
        col = mix(col, cBlur, uSpeedRush * 0.48 * smoothstep(0.24, 0.72, radDist));
      }

      // Spider-Verse x Realism: delicate rotated Ben-Day halftone dots in deep shadows + impact rim!
      if (uSpiderVerse > 0.5) {
        mat2 rot45 = mat2(0.7071, -0.7071, 0.7071, 0.7071);
        vec2 cell = fract(rot45 * gl_FragCoord.xy * 0.24) - 0.5;
        float dotMask = smoothstep(0.32, 0.14, length(cell));
        float shadowBand = smoothstep(0.28, 0.04, luma);
        float edgeImpact = smoothstep(0.26, 0.70, radDist) * clamp(uImpact * 1.1 + uSpeedRush * 0.65, 0.0, 1.0);
        float htStrength = shadowBand * 0.075 + edgeImpact * 0.22;
        col = mix(col, col * 0.72, dotMask * htStrength);

        // Kinetic radial comic action speed-lines on high-speed dives, breaches & explosions!
        float lineEnergy = max(uSpeedRush, uImpact * 0.95);
        if (lineEnergy > 0.08 && radDist > 0.30) {
          float ang = atan(centered.y, centered.x);
          float spoke = fract((ang + 3.14159265) / 6.2831853 * 52.0);
          float frameStep = floor(uTime * 16.0);
          float streakNoise = hash12(vec2(floor((ang + 3.14159265) * 8.27), frameStep));
          float isLine = smoothstep(0.78, 0.96, streakNoise) * smoothstep(0.28, 0.04, abs(spoke - 0.5));
          float radFade = smoothstep(0.30, 0.58, radDist);
          col = mix(col, mix(vec3(0.95, 0.98, 1.0), uImpactColor, clamp(uImpact, 0.0, 1.0)), isLine * radFade * lineEnergy * 0.42);
        }

        // Brief graphic rim tint flash on major impacts!
        if (uImpact > 0.01) {
          float rimFlash = smoothstep(0.28, 0.76, radDist) * uImpact * 0.24;
          col += uImpactColor * rimFlash;
        }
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
