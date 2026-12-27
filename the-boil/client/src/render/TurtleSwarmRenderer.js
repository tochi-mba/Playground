import * as THREE from 'three';
import { TURTLE_STATE } from '@shared/constants.js';
import { getBeachHeight, getBeachNormal, getWaterHeight, getWaveState } from '@shared/terrain.js';

const UP = new THREE.Vector3(0, 1, 0);

/**
 * Helper to create a vertex-colored & UVAnim-tagged primitive part for the procedural
 * fallback sea turtle (used in headless Node tests or while GLB assets download on slow Wi-Fi).
 */
function makeFallbackPartGeo(baseGeo, regionId, colorRGB, pivot = null) {
  const geo = baseGeo.index ? baseGeo.toNonIndexed() : baseGeo;
  const pos = geo.attributes.position;
  const count = pos.count;
  const uv1 = new Float32Array(count * 2);
  const col = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    let dist = 0;
    if (pivot) {
      dist = Math.min(1, Math.hypot(x - pivot[0], y - pivot[1], z - pivot[2]) / 1.8);
    }
    uv1[i * 2] = regionId / 6.0;
    uv1[i * 2 + 1] = dist;
    const isBelly = regionId === 0 && y < 0.35;
    col[i * 3] = isBelly ? 0.56 : colorRGB[0];
    col[i * 3 + 1] = isBelly ? 0.50 : colorRGB[1];
    col[i * 3 + 2] = isBelly ? 0.36 : colorRGB[2];
  }
  geo.setAttribute('uv1', new THREE.BufferAttribute(uv1, 2));
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  geo.computeVertexNormals();
  return geo;
}

function mergeFallbackGeos(geos) {
  let totalVerts = 0;
  for (const g of geos) totalVerts += g.attributes.position.count;
  const pos = new Float32Array(totalVerts * 3);
  const norm = new Float32Array(totalVerts * 3);
  const uv = new Float32Array(totalVerts * 2);
  const uv1 = new Float32Array(totalVerts * 2);
  const col = new Float32Array(totalVerts * 3);
  let offset = 0;
  for (const g of geos) {
    const c = g.attributes.position.count;
    pos.set(g.attributes.position.array, offset * 3);
    norm.set(g.attributes.normal.array, offset * 3);
    if (g.attributes.uv) uv.set(g.attributes.uv.array, offset * 2);
    uv1.set(g.attributes.uv1.array, offset * 2);
    col.set(g.attributes.color.array, offset * 3);
    offset += c;
    g.dispose();
  }
  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  merged.setAttribute('normal', new THREE.BufferAttribute(norm, 3));
  merged.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  merged.setAttribute('uv1', new THREE.BufferAttribute(uv1, 2));
  merged.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return merged;
}

/**
 * Recognizable procedural sea turtle fallback geometry (domed carapace + head + 4 flippers + tail)
 * with UVAnim joint weights so turtles NEVER look like plain moving oval eggs even if GLBs fail!
 */
function buildFallbackHatchlingGeometry() {
  const shellGeo = new THREE.SphereGeometry(1.38, 14, 10);
  shellGeo.scale(0.96, 0.44, 1.24);
  shellGeo.translate(0, 0.66, -0.06);

  const headGeo = new THREE.SphereGeometry(0.54, 10, 8);
  headGeo.scale(0.95, 0.80, 1.28);
  headGeo.translate(0, 0.78, 1.98);

  const flGeo = new THREE.SphereGeometry(0.46, 10, 8);
  flGeo.scale(2.15, 0.30, 0.72);
  flGeo.rotateY(0.32);
  flGeo.translate(-1.68, 0.46, 0.72);

  const frGeo = new THREE.SphereGeometry(0.46, 10, 8);
  frGeo.scale(2.15, 0.30, 0.72);
  frGeo.rotateY(-0.32);
  frGeo.translate(1.68, 0.46, 0.72);

  const rlGeo = new THREE.SphereGeometry(0.36, 8, 6);
  rlGeo.scale(1.15, 0.28, 1.55);
  rlGeo.rotateY(-0.28);
  rlGeo.translate(-0.98, 0.38, -1.62);

  const rrGeo = new THREE.SphereGeometry(0.36, 8, 6);
  rrGeo.scale(1.15, 0.28, 1.55);
  rrGeo.rotateY(0.28);
  rrGeo.translate(0.98, 0.38, -1.62);

  const tailGeo = new THREE.ConeGeometry(0.18, 0.55, 6);
  tailGeo.rotateX(-Math.PI / 2);
  tailGeo.translate(0, 0.42, -1.85);

  return mergeFallbackGeos([
    makeFallbackPartGeo(shellGeo, 0, [0.24, 0.27, 0.20]),
    makeFallbackPartGeo(headGeo, 1, [0.30, 0.32, 0.24], [0, 0.72, 1.38]),
    makeFallbackPartGeo(flGeo, 2, [0.22, 0.25, 0.19], [-1.0, 0.54, 0.86]),
    makeFallbackPartGeo(frGeo, 3, [0.22, 0.25, 0.19], [1.0, 0.54, 0.86]),
    makeFallbackPartGeo(rlGeo, 4, [0.23, 0.26, 0.20], [-0.68, 0.44, -1.24]),
    makeFallbackPartGeo(rrGeo, 5, [0.23, 0.26, 0.20], [0.68, 0.44, -1.24]),
    makeFallbackPartGeo(tailGeo, 0, [0.25, 0.26, 0.20]),
  ]);
}

function patchSwarmTurtleShader(shader, isDepth = false) {
  shader.uniforms.uTime = { value: 0 };
  shader.uniforms.uSpiderVerse = { value: 1.0 };
  shader.uniforms.uRimColor = { value: new THREE.Color(0x68d8ff) };
  const commonDecls = /* glsl */ `
      #include <common>
      uniform float uSpiderVerse;
      attribute vec4 aAnim;   // x=phase, y=state, z=wetness, w=tint
      attribute vec2 uv1;     // x=regionId/6.0 (0=shell,1=head,2=FL,3=FR,4=RL,5=RR), y=jointDist(0..1)
      ${isDepth ? '' : 'varying float vWetness;\n      varying float vTint;\n      varying float vRegion;'}

      mat2 rot2d(float a) {
        float c = cos(a);
        float s = sin(a);
        return mat2(c, -s, s, c);
      }
      `;

  const stateSetup = /* glsl */ `
      // Spider-Verse "on twos" expressive limb cadence while world translation stays smooth 60-144 FPS!
      float tPhRaw = aAnim.x;
      float tPh = uSpiderVerse > 0.5 ? mix(tPhRaw, floor(tPhRaw * 3.2) / 3.2, 0.65) : tPhRaw;
      float tSt = aAnim.y;
      float tReg = floor(uv1.x * 6.0 + 0.5);
      float tDist = uv1.y;
      bool tMoving = (tSt == 1.0 || tSt == 3.0 || tSt == 6.0 || tSt == 12.0);
      bool tSwim = (tSt == 7.0 || tSt == 8.0);
      bool tFlip = (tSt == 5.0);
      bool tTuck = (tSt == 4.0);
      float bodyRoll = tMoving ? sin(tPh) * 0.085 : (tSwim ? sin(tPh) * 0.04 : 0.0);
      float bodyPitch = tSwim ? cos(tPh) * 0.075 : (tMoving ? abs(sin(tPh)) * 0.045 : 0.0);
      `;

  shader.vertexShader = shader.vertexShader.replace('#include <common>', commonDecls);

  if (!isDepth) {
    shader.vertexShader = shader.vertexShader.replace(
      '#include <beginnormal_vertex>',
      /* glsl */ `
      #include <beginnormal_vertex>
      ${stateSetup}

      objectNormal.xy = rot2d(bodyRoll) * objectNormal.xy;
      objectNormal.yz = rot2d(bodyPitch) * objectNormal.yz;

      if (tReg >= 2.0 && tReg <= 5.0) {
        float side = (tReg == 2.0 || tReg == 4.0) ? -1.0 : 1.0;
        bool isFront = (tReg == 2.0 || tReg == 3.0);
        float limbOff = tSwim ? 0.0 : (isFront ? (side > 0.0 ? 0.0 : 3.14159) : (side > 0.0 ? 3.14159 : 0.0));
        float lagPh = tPh + limbOff - tDist * 0.75;
        float sweep = 0.0;
        float lift = 0.0;
        if (tTuck) {
          sweep = -side * (isFront ? 0.65 : 0.35);
          lift = 0.06;
        } else if (tSwim) {
          sweep = isFront ? cos(lagPh) * 0.42 * side : sin(lagPh * 0.5) * 0.14 * side;
          lift = isFront ? sin(lagPh) * 0.58 * side : cos(lagPh * 0.5) * 0.16 * side;
        } else if (tFlip) {
          sweep = sin(tPh * 1.6 + side * 2.1 + (isFront ? 0.0 : 1.3)) * 0.55;
          lift = cos(tPh * 1.6 + side * 1.7) * 0.48;
        } else if (tMoving) {
          float fWave = sin(lagPh) + 0.28 * sin(2.0 * lagPh - 0.6);
          sweep = fWave * (isFront ? 0.52 : 0.36) * side;
          lift = max(0.0, cos(lagPh)) * (isFront ? 0.28 : 0.16) * side;
        }
        objectNormal.xz = rot2d(sweep * (0.35 + 0.65 * tDist)) * objectNormal.xz;
        objectNormal.xy = rot2d(lift * (0.35 + 0.65 * tDist)) * objectNormal.xy;
      }
      `
    );
  }

  shader.vertexShader = shader.vertexShader.replace(
    '#include <begin_vertex>',
    /* glsl */ `
      #include <begin_vertex>
      ${isDepth ? stateSetup : 'vWetness = aAnim.z;\n      vTint = aAnim.w;\n      vRegion = tReg;'}

      if (tReg == 1.0) {
        // Head pivot at neck socket (0, 0.72, 1.38)
        vec3 piv = vec3(0.0, 0.72, 1.38);
        vec3 rel = transformed - piv;
        if (tTuck) {
          rel.z -= 0.58 * tDist;
          rel.y -= 0.12 * tDist;
        } else {
          float nod = tMoving ? sin(tPh * 2.0) * 0.09 : (tSwim ? cos(tPh) * 0.08 : sin(tPh * 0.6) * 0.03);
          float look = tMoving ? sin(tPh) * 0.09 : 0.0;
          rel.yz = rot2d(nod * tDist) * rel.yz;
          rel.xz = rot2d(look * tDist) * rel.xz;
        }
        transformed = piv + rel;
      } else if (tReg >= 2.0 && tReg <= 5.0) {
        float side = (tReg == 2.0 || tReg == 4.0) ? -1.0 : 1.0;
        bool isFront = (tReg == 2.0 || tReg == 3.0);
        vec3 piv = isFront ? vec3(side * 1.00, 0.54, 0.86) : vec3(side * 0.68, 0.44, -1.24);
        vec3 rel = transformed - piv;

        float limbOff = tSwim ? 0.0 : (isFront ? (side > 0.0 ? 0.0 : 3.14159) : (side > 0.0 ? 3.14159 : 0.0));
        float lagPh = tPh + limbOff - tDist * 0.75;
        float sweep = 0.0;
        float lift = 0.0;
        float twist = 0.0;

        if (tTuck) {
          sweep = -side * (isFront ? 0.65 : 0.35);
          lift = 0.06 * side;
        } else if (tSwim) {
          sweep = isFront ? cos(lagPh) * 0.44 * side : sin(lagPh * 0.5) * 0.14 * side;
          lift = isFront ? sin(lagPh) * 0.60 * side : cos(lagPh * 0.5) * 0.16 * side;
          twist = isFront ? cos(lagPh) * 0.35 : 0.0;
        } else if (tFlip) {
          sweep = sin(tPh * 1.6 + side * 2.1 + (isFront ? 0.0 : 1.3)) * 0.55;
          lift = cos(tPh * 1.6 + side * 1.7) * 0.48;
        } else if (tMoving) {
          float fWave = sin(lagPh) + 0.28 * sin(2.0 * lagPh - 0.6);
          sweep = fWave * (isFront ? 0.54 : 0.36) * side;
          lift = (max(0.0, cos(lagPh)) * 0.32 - 0.06) * (isFront ? 1.0 : 0.65) * side;
          twist = isFront ? cos(lagPh) * 0.18 : 0.0;
        } else {
          lift = sin(tPh * 0.5) * 0.025 * side;
        }

        float w = 0.25 + 0.75 * tDist;
        rel.yz = rot2d(twist * w) * rel.yz;
        rel.xy = rot2d(lift * w) * rel.xy;
        rel.xz = rot2d(sweep * w) * rel.xz;
        transformed = piv + rel;
      }

      // Couple subtle biological body heave, pitch & roll to crawl/swim cycle
      vec3 bodyPiv = vec3(0.0, 0.55, 0.0);
      vec3 bRel = transformed - bodyPiv;
      bRel.xy = rot2d(bodyRoll) * bRel.xy;
      bRel.yz = rot2d(bodyPitch) * bRel.yz;
      float heave = tMoving ? abs(sin(tPh)) * 0.10 : (tSwim ? sin(tPh - 0.5) * 0.18 : sin(tPh * 0.5) * 0.02);
      transformed = bodyPiv + bRel + vec3(0.0, heave, 0.0);
      `
  );

  if (!isDepth) {
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        /* glsl */ `
        #include <common>
        uniform float uSpiderVerse;
        uniform vec3 uRimColor;
        varying float vWetness;
        varying float vTint;
        varying float vRegion;
        `
      )
      .replace(
        '#include <color_fragment>',
        /* glsl */ `
        #include <color_fragment>
        // Preserve Blender anatomical vertex colors (scutes, pale cream plastron, glossy eyes, pale flipper trim)
        // while applying subtle biological melanin tint variation & realistic wet darkening!
        vec3 oliveShift = vec3(0.92, 1.02, 0.90);
        vec3 umberShift = vec3(1.10, 0.98, 0.88);
        vec3 melanin = mix(oliveShift, umberShift, vTint);
        diffuseColor.rgb *= melanin;
        diffuseColor.rgb *= mix(1.08, 0.72, vWetness);
        `
      )
      .replace(
        '#include <roughnessmap_fragment>',
        /* glsl */ `
        #include <roughnessmap_fragment>
        roughnessFactor = mix(clamp(roughnessFactor, 0.58, 0.88), 0.36, vWetness);
        `
      )
      .replace(
        '#include <lights_physical_fragment>',
        /* glsl */ `
        #include <lights_physical_fragment>
        #ifdef USE_CLEARCOAT
          material.clearcoat = mix(0.08, 0.48, vWetness);
          material.clearcoatRoughness = mix(0.48, 0.18, vWetness);
        #endif
        float rimDot = 1.0 - max(dot(normalize(normal), normalize(vViewPosition)), 0.0);
        float shellRim = pow(rimDot, 3.2);
        vec3 baseRim = mix(vec3(0.14, 0.20, 0.24), uRimColor * 0.42, step(0.5, uSpiderVerse));
        totalEmissiveRadiance += baseRim * shellRim * (0.35 + 0.65 * vWetness);
        // Subtle crisp graphic ink-contour silhouette edge when Spider-Verse style is active!
        if (uSpiderVerse > 0.5) {
          float ink = smoothstep(0.76, 0.95, rimDot);
          diffuseColor.rgb *= (1.0 - ink * 0.34);
        }
        `
      );
  }
}

/**
 * Renders up to 1,500 sculpted Blender sea-turtle hatchlings in 1 GPU InstancedMesh draw call
 * with true anatomical joint-pivot animation, matching-silhouette Hero turtle, quaternion terrain
 * slope alignment, buoyant surface swimming, and dimpled parchment lobby nest eggs.
 */
export class TurtleSwarmRenderer {
  constructor(scene, maxCount = 1500, assets = null) {
    this.scene = scene;
    this.maxCount = maxCount;
    this.assets = assets;
    this.count = 0;
    this._layout = null;
    this._lastHeroTime = 0;
    this._heroPhase = 0;
    this._heroTuckBlend = 0;
    this._heroFlipBlend = 0;
    this._heroSwimBlend = 0;
    this._heroDiveBlend = 0;
    this._heroVelY = 0;
    this._heroTurnRate = 0;
    this._heroWetness = 0.85;
    this._heroPos = new THREE.Vector3();
    this._heroYaw = 0;
    this._heroInit = false;
    this.spiderVerse = true;
    this._rimColorHex = 0x68d8ff;
    this._heroSquash = 0;
    this._heroSquashVel = 0;

    this.animAttr = new THREE.InstancedBufferAttribute(new Float32Array(maxCount * 4), 4);
    this._normCache = new Float32Array(maxCount * 3);
    for (let i = 0; i < maxCount; i++) this._normCache[i * 3 + 1] = 1;
    this._syncFrame = 0;

    this.baseGeo = null;
    this.instanced = null;
    this.shaderRef = null;
    this.depthShaderRef = null;

    this.heroGroup = new THREE.Group();
    this.heroGroup.visible = false;
    this.scene.add(this.heroGroup);

    this.lobbyEggsGroup = new THREE.Group();
    this.lobbyEggsGroup.visible = false;
    this.scene.add(this.lobbyEggsGroup);
    this._lobbyEggMeshes = [];

    this._dummy = new THREE.Object3D();
    this._tmpNorm = { x: 0, y: 1, z: 0 };
    this._tmpVec = new THREE.Vector3();
    this._qSlope = new THREE.Quaternion();
    this._qYaw = new THREE.Quaternion();
    this._qLocal = new THREE.Quaternion();
    this._eulerLocal = new THREE.Euler(0, 0, 0, 'YXZ');

    this._buildInstancedSwarm();
    this._buildHeroMesh();
  }

  setAssets(assets) {
    this.assets = assets;
    this._buildInstancedSwarm();
    this._buildHeroMesh();
  }

  setSpiderVerse(enabled) {
    this.spiderVerse = Boolean(enabled);
    if (this.shaderRef?.uniforms?.uSpiderVerse) {
      this.shaderRef.uniforms.uSpiderVerse.value = this.spiderVerse ? 1.0 : 0.0;
    }
    if (this.depthShaderRef?.uniforms?.uSpiderVerse) {
      this.depthShaderRef.uniforms.uSpiderVerse.value = this.spiderVerse ? 1.0 : 0.0;
    }
  }

  setBiome(biomeId) {
    this._rimColorHex =
      biomeId === 'costa_rica_dawn' ? 0xffbe66 : biomeId === 'galapagos_dusk' ? 0xff7a9e : 0x68d8ff;
    if (this.shaderRef?.uniforms?.uRimColor) {
      this.shaderRef.uniforms.uRimColor.value.setHex(this._rimColorHex);
    }
  }

  triggerHeroBounce(amount = 0.35) {
    this._heroSquashVel += amount * 9.0;
  }

  _extractSwarmGeometry() {
    const model = this.assets?.models?.hatchlingSwarm;
    if (model) {
      let found = null;
      model.traverse((c) => {
        if (c.isMesh && !found) found = c.geometry.clone();
      });
      if (found) {
        if (!found.attributes.uv1) {
          const uv1 = new Float32Array(found.attributes.position.count * 2);
          found.setAttribute('uv1', new THREE.BufferAttribute(uv1, 2));
        }
        return found;
      }
    }
    return buildFallbackHatchlingGeometry();
  }

  _buildInstancedSwarm() {
    if (this.instanced) {
      this.scene.remove(this.instanced);
      if (this.baseGeo) this.baseGeo.dispose();
    }

    const tex = this.assets?.textures || {};
    this.baseGeo = this._extractSwarmGeometry();
    this.baseGeo.setAttribute('aAnim', this.animAttr);

    this.mat = new THREE.MeshPhysicalMaterial({
      color: 0xffffff,
      vertexColors: true,
      normalMap: tex.turtleNormal || null,
      normalScale: new THREE.Vector2(0.95, 0.95),
      roughnessMap: tex.turtleRoughness || null,
      roughness: 0.68,
      metalness: 0.02,
      clearcoat: 0.12,
      clearcoatRoughness: 0.34,
      envMapIntensity: 0.45,
    });

    this.mat.onBeforeCompile = (shader) => {
      patchSwarmTurtleShader(shader, false);
      shader.uniforms.uSpiderVerse.value = this.spiderVerse ? 1.0 : 0.0;
      shader.uniforms.uRimColor.value.setHex(this._rimColorHex);
      this.shaderRef = shader;
    };

    const depthMat = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
    depthMat.onBeforeCompile = (shader) => {
      patchSwarmTurtleShader(shader, true);
      shader.uniforms.uSpiderVerse.value = this.spiderVerse ? 1.0 : 0.0;
      this.depthShaderRef = shader;
    };

    this.instanced = new THREE.InstancedMesh(this.baseGeo, this.mat, this.maxCount);
    this.instanced.customDepthMaterial = depthMat;
    this.instanced.castShadow = true;
    this.instanced.receiveShadow = true;
    this.instanced.frustumCulled = false;
    this.instanced.count = this.count;
    this.scene.add(this.instanced);
  }

  _buildHeroMesh() {
    while (this.heroGroup.children.length > 0) {
      this.heroGroup.remove(this.heroGroup.children.pop());
    }

    const tex = this.assets?.textures || {};
    this.heroMat = new THREE.MeshPhysicalMaterial({
      color: 0xffffff,
      vertexColors: true,
      normalMap: tex.turtleNormal || null,
      normalScale: new THREE.Vector2(1.05, 1.05),
      roughnessMap: tex.turtleRoughness || null,
      roughness: 0.66,
      metalness: 0.02,
      clearcoat: 0.12,
      clearcoatRoughness: 0.32,
      envMapIntensity: 0.42,
    });

    const rig = new THREE.Group();
    const heroModel = this.assets?.models?.hatchlingHero;
    const parts = { carapace: null, head: null, flipL: null, flipR: null, rearL: null, rearR: null, tail: null };

    if (heroModel) {
      const clone = heroModel.clone(true);
      clone.traverse((c) => {
        if (c.isMesh) {
          c.material = this.heroMat;
          c.castShadow = true;
          c.receiveShadow = true;
          if (c.name === 'Carapace') parts.carapace = c;
          else if (c.name === 'Head') parts.head = c;
          else if (c.name === 'FlipperFL') parts.flipL = c;
          else if (c.name === 'FlipperFR') parts.flipR = c;
          else if (c.name === 'FlipperRL') parts.rearL = c;
          else if (c.name === 'FlipperRR') parts.rearR = c;
          else if (c.name === 'Tail') parts.tail = c;
        }
      });
      rig.add(clone);
    } else {
      // Articulated procedural sea turtle fallback (Carapace + Head + 4 Flippers + Tail)
      // pivoted at exact anatomical joints so the player NEVER moves around as a plain oval egg!
      const makePart = (name, geo, colRGB, pos) => {
        const m = new THREE.Mesh(makeFallbackPartGeo(geo, 0, colRGB), this.heroMat);
        m.name = name;
        m.position.set(pos[0], pos[1], pos[2]);
        m.castShadow = true;
        m.receiveShadow = true;
        rig.add(m);
        return m;
      };

      const shellGeo = new THREE.SphereGeometry(1.38, 16, 12);
      shellGeo.scale(0.96, 0.44, 1.24);
      shellGeo.translate(0, 0.66, -0.06);
      parts.carapace = makePart('Carapace', shellGeo, [0.24, 0.27, 0.20], [0, 0, 0]);

      const headGeo = new THREE.SphereGeometry(0.54, 12, 10);
      headGeo.scale(0.95, 0.80, 1.28);
      headGeo.translate(0, 0.06, 0.60);
      parts.head = makePart('Head', headGeo, [0.30, 0.32, 0.24], [0, 0.72, 1.38]);

      const flGeo = new THREE.SphereGeometry(0.46, 12, 8);
      flGeo.scale(2.15, 0.30, 0.72);
      flGeo.rotateY(0.32);
      flGeo.translate(-0.74, -0.08, -0.14);
      parts.flipL = makePart('FlipperFL', flGeo, [0.22, 0.25, 0.19], [-1.00, 0.54, 0.86]);

      const frGeo = new THREE.SphereGeometry(0.46, 12, 8);
      frGeo.scale(2.15, 0.30, 0.72);
      frGeo.rotateY(-0.32);
      frGeo.translate(0.74, -0.08, -0.14);
      parts.flipR = makePart('FlipperFR', frGeo, [0.22, 0.25, 0.19], [1.00, 0.54, 0.86]);

      const rlGeo = new THREE.SphereGeometry(0.36, 10, 8);
      rlGeo.scale(1.15, 0.28, 1.55);
      rlGeo.rotateY(-0.28);
      rlGeo.translate(-0.30, -0.06, -0.38);
      parts.rearL = makePart('FlipperRL', rlGeo, [0.23, 0.26, 0.20], [-0.68, 0.44, -1.24]);

      const rrGeo = new THREE.SphereGeometry(0.36, 10, 8);
      rrGeo.scale(1.15, 0.28, 1.55);
      rrGeo.rotateY(0.28);
      rrGeo.translate(0.30, -0.06, -0.38);
      parts.rearR = makePart('FlipperRR', rrGeo, [0.23, 0.26, 0.20], [0.68, 0.44, -1.24]);

      const tailGeo = new THREE.ConeGeometry(0.18, 0.55, 6);
      tailGeo.rotateX(-Math.PI / 2);
      tailGeo.translate(0, -0.02, -0.26);
      parts.tail = makePart('Tail', tailGeo, [0.25, 0.26, 0.20], [0, 0.44, -1.58]);
    }

    // Store initial rest transforms so animations compose cleanly without drift
    for (const key of Object.keys(parts)) {
      const obj = parts[key];
      if (obj) {
        obj.userData.restPos = obj.position.clone();
        obj.userData.restRot = obj.rotation.clone();
      }
    }

    this.heroGroup.add(rig);
    this.heroGroup.userData = { rig, ...parts };
  }

  showLobbyEggs(players, nest, layout = null) {
    while (this.lobbyEggsGroup.children.length > 0) {
      this.lobbyEggsGroup.remove(this.lobbyEggsGroup.children.pop());
    }
    this._lobbyEggMeshes = [];
    this.lobbyEggsGroup.visible = true;
    this.instanced.visible = false;

    const nx = nest ? nest.x : -115;
    const nz = nest ? nest.z : -385;
    const tex = this.assets?.textures || {};
    const eggGeo = new THREE.SphereGeometry(5.0, 24, 18);
    // Subtle leathery organic dimple deformation
    const ep = eggGeo.attributes.position;
    for (let i = 0; i < ep.count; i++) {
      const vx = ep.getX(i);
      const vy = ep.getY(i);
      const vz = ep.getZ(i);
      const d = 1.0 + 0.035 * Math.sin(vx * 0.9 + vy * 1.1) * Math.cos(vz * 0.8);
      ep.setXYZ(i, vx * d, vy * d * 0.96, vz * d);
    }
    eggGeo.computeVertexNormals();

    const nestLight = new THREE.PointLight(0xffb86c, 4200, 140, 1.5);
    const centerY = layout ? getBeachHeight(nx, nz, layout) : 34;
    nestLight.position.set(nx, centerY + 18, nz - 8);
    this.lobbyEggsGroup.add(nestLight);

    const count = Math.max(1, players.length);
    players.forEach((p, i) => {
      const a = (i / count) * Math.PI * 2;
      const r = count === 1 ? 0 : 14;
      const ex = nx + Math.cos(a) * r;
      const ez = nz + Math.sin(a) * r;
      const ey = (layout ? getBeachHeight(ex, ez, layout) : centerY) + 3.2;
      const mat = new THREE.MeshStandardMaterial({
        color: p.ready ? 0xf7e9cc : 0xe2d2b7,
        map: tex.eggshellAlbedo || null,
        normalMap: tex.eggshellNormal || null,
        normalScale: new THREE.Vector2(0.85, 0.85),
        emissive: p.ready ? 0x6b471e : 0x261c12,
        emissiveIntensity: p.ready ? 0.55 : 0.22,
        roughness: 0.74,
      });
      const m = new THREE.Mesh(eggGeo, mat);
      m.position.set(ex, ey, ez);
      m.castShadow = true;
      m.receiveShadow = true;
      m.userData = { ready: p.ready, phase: i * 1.4 };
      this.lobbyEggsGroup.add(m);
      this._lobbyEggMeshes.push(m);
    });
  }

  hideLobbyEggs() {
    this.lobbyEggsGroup.visible = false;
    this.instanced.visible = true;
  }

  updateLobbyEggs(time) {
    if (!this.lobbyEggsGroup.visible) return;
    for (const m of this._lobbyEggMeshes) {
      const amp = m.userData.ready ? 0.20 : 0.05;
      m.rotation.z = Math.sin(time * (m.userData.ready ? 7.5 : 2.1) + m.userData.phase) * amp;
      m.rotation.x = Math.cos(time * (m.userData.ready ? 5.2 : 1.5) + m.userData.phase) * amp * 0.5;
    }
  }

  /**
   * Sync flat typed-array SwarmEngine buffers into the 1-draw-call GPU InstancedMesh
   * using proper Quaternion terrain-normal alignment & buoyant water elevation!
   */
  syncFromSwarm(swarm, time, layout, myTurtleId = -1) {
    this._layout = layout;
    this._syncFrame++;
    this.count = swarm.count;
    this.instanced.count = this.count;
    const dummy = this._dummy;
    const attrArr = this.animAttr.array;

    if (!this._hiddenMask || this._hiddenMask.length < this.count) {
      this._hiddenMask = new Uint8Array(Math.max(this.maxCount, this.count));
    }

    for (let i = 0; i < this.count; i++) {
      const s = swarm.state[i];
      if (i === myTurtleId || s === TURTLE_STATE.DEAD || s === TURTLE_STATE.ESCAPED || s === TURTLE_STATE.EGG) {
        if (!this._hiddenMask[i]) {
          dummy.scale.set(0, 0, 0);
          dummy.position.set(0, -200, 0);
          dummy.updateMatrix();
          this.instanced.setMatrixAt(i, dummy.matrix);
          this._hiddenMask[i] = 1;
        }
        continue;
      }
      this._hiddenMask[i] = 0;

      const px = swarm.x[i];
      const pz = swarm.z[i];
      const isSwim = s === TURTLE_STATE.SWIM || s === TURTLE_STATE.DIVE;
      const isFlip = s === TURTLE_STATE.FLIPPED;
      let py = swarm.y[i];
      if (!Number.isFinite(py) || py === 0) {
        py = getBeachHeight(px, pz, layout) + 0.32 + swarm.stackY[i];
      }
      if (isFlip) py += 1.28; // Pivot flipped shell ABOVE sand so carapace rests on sand & cream plastron faces up!

      const yaw = swarm.yaw[i];

      // Update terrain normal cache staggered every 8 frames (ultra-fast O(1) while hugging slopes!)
      if (!isSwim && ((i + this._syncFrame) & 7) === 0) {
        const n = getBeachNormal(px, pz, layout, this._tmpNorm);
        this._normCache[i * 3] = n.x;
        this._normCache[i * 3 + 1] = n.y;
        this._normCache[i * 3 + 2] = n.z;
      }

      if (isSwim) {
        this._tmpVec.set(0, 1, 0);
      } else {
        this._tmpVec.set(this._normCache[i * 3], this._normCache[i * 3 + 1], this._normCache[i * 3 + 2]);
      }

      // Proper Quaternion composition: align Up -> TerrainNormal, then Yaw around surface normal, then local Pitch/Roll!
      this._qSlope.setFromUnitVectors(UP, this._tmpVec);
      this._qYaw.setFromAxisAngle(UP, yaw);
      const localPitch = s === TURTLE_STATE.DIVE ? 0.34 : 0;
      const localRoll = isFlip ? Math.PI + Math.sin(time * 9 + i) * 0.24 : 0;
      this._eulerLocal.set(localPitch, 0, localRoll, 'YXZ');
      this._qLocal.setFromEuler(this._eulerLocal);

      dummy.position.set(px, py, pz);
      dummy.quaternion.copy(this._qSlope).multiply(this._qYaw).multiply(this._qLocal);
      const sc = 0.90 + (swarm.tint[i] / 255) * 0.22;
      dummy.scale.setScalar(sc);
      dummy.updateMatrix();
      this.instanced.setMatrixAt(i, dummy.matrix);

      const base = i * 4;
      attrArr[base] = swarm.phase[i];
      attrArr[base + 1] = s;
      attrArr[base + 2] = swarm.wetness[i];
      attrArr[base + 3] = swarm.tint[i] / 255;
    }

    this.instanced.instanceMatrix.needsUpdate = true;
    this.animAttr.needsUpdate = true;
    if (this.shaderRef) this.shaderRef.uniforms.uTime.value = time;
    if (this.depthShaderRef) this.depthShaderRef.uniforms.uTime.value = time;
  }

  /**
   * Update sculpted articulated local Hero turtle with continuous gait phase, alternating land crawl
   * vs synchronized bird-flight underwater swimming, smooth Tuck/Flip blends, and terrain-normal alignment!
   */
  updateHeroTurtle(actor, time, layout = null) {
    // Hide hero mesh while CARRIED so we NEVER double-render on top of the predator's beak/claws/jaws carryMesh!
    const show =
      actor &&
      actor.role === 'turtle' &&
      !actor.dead &&
      !actor.survived &&
      actor.state !== TURTLE_STATE.EGG &&
      actor.state !== TURTLE_STATE.CARRIED;
    this.heroGroup.visible = show;
    if (!show) {
      this._heroInit = false;
      return;
    }

    const activeLayout = layout || this._layout;
    const dt = this._lastHeroTime > 0 ? Math.min(0.08, Math.max(0.001, time - this._lastHeroTime)) : 1 / 60;
    this._lastHeroTime = time;

    // Smooth visual pose tracking (eliminates any micro-step jitter from network snapshots!)
    const prevPosY = this._heroPos.y;
    const prevYaw = this._heroYaw;
    if (!this._heroInit) {
      this._heroPos.set(actor.x, actor.y, actor.z);
      this._heroYaw = actor.yaw;
      this._heroVelY = 0;
      this._heroTurnRate = 0;
      this._heroInit = true;
    } else {
      const aPos = 1 - Math.exp(-20 * dt);
      this._heroPos.x += (actor.x - this._heroPos.x) * aPos;
      this._heroPos.y += (actor.y - this._heroPos.y) * aPos;
      this._heroPos.z += (actor.z - this._heroPos.z) * aPos;
      let dy = actor.yaw - this._heroYaw;
      while (dy > Math.PI) dy -= Math.PI * 2;
      while (dy < -Math.PI) dy += Math.PI * 2;
      this._heroYaw += dy * (1 - Math.exp(-16 * dt));

      const instVy = Number.isFinite(actor.vy) && Math.abs(actor.vy) > 0.1 ? actor.vy : (this._heroPos.y - prevPosY) / dt;
      this._heroVelY += (instVy - this._heroVelY) * (1 - Math.exp(-10 * dt));
      let dTurn = this._heroYaw - prevYaw;
      while (dTurn > Math.PI) dTurn -= Math.PI * 2;
      while (dTurn < -Math.PI) dTurn += Math.PI * 2;
      this._heroTurnRate += ((dTurn / dt) - this._heroTurnRate) * (1 - Math.exp(-9 * dt));
    }

    const st = actor.state;
    const isSwim = st === TURTLE_STATE.SWIM || st === TURTLE_STATE.DIVE;
    const isDive = st === TURTLE_STATE.DIVE;
    const isFlip = st === TURTLE_STATE.FLIPPED;
    const isTuck = st === TURTLE_STATE.TUCK;
    const isMoving =
      st === TURTLE_STATE.CRAWL ||
      st === TURTLE_STATE.SPRINT ||
      st === TURTLE_STATE.CLIMB ||
      st === TURTLE_STATE.SWIM ||
      st === TURTLE_STATE.DIVE;

    // Smooth continuous state blends (zero 1-frame snaps!)
    const blendFast = 1 - Math.exp(-10 * dt);
    this._heroTuckBlend += ((isTuck ? 1 : 0) - this._heroTuckBlend) * blendFast;
    this._heroFlipBlend += ((isFlip ? 1 : 0) - this._heroFlipBlend) * (1 - Math.exp(-8 * dt));
    this._heroSwimBlend += ((isSwim ? 1 : 0) - this._heroSwimBlend) * (1 - Math.exp(-6 * dt));
    this._heroDiveBlend += ((isDive ? 1 : 0) - this._heroDiveBlend) * (1 - Math.exp(-6 * dt));

    // Dynamic wetness clearcoat & roughness sheen (glossy wet coming out of nest or surf!)
    const wave = getWaveState(time, this._heroPos.x);
    const inSwash = this._heroPos.z >= wave.swashZ - 10;
    if (inSwash) this._heroWetness = Math.min(1, this._heroWetness + dt * 3.5);
    else this._heroWetness = Math.max(0.12, this._heroWetness - dt * 0.04);

    if (this.heroMat) {
      this.heroMat.roughness = 0.72 - this._heroWetness * 0.32;
      this.heroMat.clearcoat = 0.04 + this._heroWetness * 0.28;
      this.heroMat.clearcoatRoughness = 0.52 - this._heroWetness * 0.24;
    }

    // Continuous accumulated gait phase: brisk crawl on sand, majestic powerful figure-8 strokes underwater!
    const speedMag = Math.hypot(actor.vx || 0, actor.vz || 0);
    const phaseRate = isFlip
      ? 13.0
      : isSwim
        ? Math.max(3.6, Math.min(7.2, 3.2 + speedMag * 0.14))
        : isMoving
          ? Math.max(4.5, speedMag * 0.56)
          : 1.2;
    this._heroPhase += dt * phaseRate;
    const ph = this._heroPhase;

    // Terrain normal alignment + dynamic velocity-coupled dive/ascend pitch + fluid underwater banking!
    if (isSwim || !activeLayout) {
      this._tmpVec.set(0, 1, 0);
    } else {
      const n = getBeachNormal(this._heroPos.x, this._heroPos.z, activeLayout, this._tmpNorm);
      this._tmpVec.set(n.x, n.y, n.z);
    }
    this._qSlope.setFromUnitVectors(UP, this._tmpVec);
    this._qYaw.setFromAxisAngle(UP, this._heroYaw);

    const crawlRoll = isMoving && !isSwim ? Math.sin(ph) * 0.095 : 0;
    const crawlYawSway = isMoving && !isSwim ? Math.cos(ph) * 0.055 : 0;
    const swimBank = Math.max(-0.52, Math.min(0.52, -this._heroTurnRate * 0.42)) * this._heroSwimBlend;
    // Nose pitches gracefully downward when plunging (vy < 0), glides sleekly at depth, noses up on ascent (vy > 0)!
    const velPitch = Math.max(-0.46, Math.min(0.62, -this._heroVelY * 0.042));
    const swimHeavePitch = (Math.cos(ph) * 0.11 + velPitch + this._heroDiveBlend * 0.12) * this._heroSwimBlend;
    const flipRoll = this._heroFlipBlend * (Math.PI + Math.sin(time * 11) * 0.25);

    this._eulerLocal.set(swimHeavePitch, crawlYawSway, crawlRoll + swimBank + flipRoll, 'YXZ');
    this._qLocal.setFromEuler(this._eulerLocal);

    const heaveY = isMoving
      ? isSwim
        ? Math.sin(ph - 0.55) * 0.34
        : Math.abs(Math.sin(ph)) * 0.12
      : Math.sin(ph) * 0.02;

    this.heroGroup.position.set(
      this._heroPos.x,
      this._heroPos.y + heaveY + this._heroFlipBlend * 1.28,
      this._heroPos.z
    );
    this.heroGroup.quaternion.copy(this._qSlope).multiply(this._qYaw).multiply(this._qLocal);

    // Expressive Spider-Verse squash-and-stretch spring bounce on egg pops, dives & rescues!
    const kSpring = 180;
    const damp = 13;
    this._heroSquashVel += (-kSpring * this._heroSquash - damp * this._heroSquashVel) * dt;
    this._heroSquash = Math.max(-0.28, Math.min(0.32, this._heroSquash + this._heroSquashVel * dt));
    const sy = 1.0 + this._heroSquash;
    const sxz = 1.0 / Math.sqrt(Math.max(0.5, sy));
    this.heroGroup.scale.set(sxz, sy, sxz);

    // Articulate Blender sub-parts around their exact anatomical joint pivots!
    const { head, flipL, flipR, rearL, rearR, tail } = this.heroGroup.userData;
    const tuck = this._heroTuckBlend;
    const swim = this._heroSwimBlend;
    const dive = this._heroDiveBlend;
    const animPh = this.spiderVerse ? ph * 0.45 + (Math.floor(ph * 3.2) / 3.2) * 0.55 : ph;

    if (flipL && flipR) {
      // Land: alternating diagonal reach-plant-pull;
      // Underwater: sweeping synchronous figure-8 sea-turtle bird-flight with hydrofoil twist!
      const phL = animPh + (1 - swim) * Math.PI;
      const phR = animPh;
      const landL = Math.sin(phL) + 0.28 * Math.sin(2 * phL - 0.6);
      const landR = Math.sin(phR) + 0.28 * Math.sin(2 * phR - 0.6);

      const active = isMoving ? 1.0 : 0.0;
      const flipKickL = this._heroFlipBlend * Math.sin(ph * 1.4) * 0.65;
      const flipKickR = this._heroFlipBlend * Math.sin(ph * 1.4 + 2.3) * 0.65;

      const wingAmp = 1.0 + dive * 0.24;
      const sweepL = (landL * 0.58 * (1 - swim) + Math.cos(ph) * 0.62 * wingAmp * swim) * active + flipKickL;
      const sweepR = (landR * 0.58 * (1 - swim) + Math.cos(ph) * 0.62 * wingAmp * swim) * active + flipKickR;

      const liftL = (Math.max(0, Math.cos(phL)) * 0.34 * (1 - swim) + Math.sin(ph) * 0.86 * wingAmp * swim) * active + flipKickL * 0.6;
      const liftR = (Math.max(0, Math.cos(phR)) * 0.34 * (1 - swim) + Math.sin(ph) * 0.86 * wingAmp * swim) * active + flipKickR * 0.6;

      const twistL = (Math.cos(phL) * 0.22 * (1 - swim) + Math.cos(ph + 0.35) * 0.56 * swim) * active;
      const twistR = (Math.cos(phR) * 0.22 * (1 - swim) + Math.cos(ph + 0.35) * 0.56 * swim) * active;

      flipL.rotation.set(twistL * (1 - tuck), (-sweepL) * (1 - tuck) + tuck * 0.72, (-liftL) * (1 - tuck));
      flipR.rotation.set(twistR * (1 - tuck), (sweepR) * (1 - tuck) - tuck * 0.72, (liftR) * (1 - tuck));
    }

    if (rearL && rearR) {
      // Rear paddles alternate on land, tuck smoothly backward as twin steering rudders while diving!
      const active = isMoving ? 1.0 : 0.0;
      const rudderYaw = Math.max(-0.35, Math.min(0.35, this._heroTurnRate * 0.25)) * swim;
      const rSweepL = (Math.sin(ph) * 0.38 * (1 - swim) + (-0.28 + Math.sin(ph * 0.5) * 0.08 + rudderYaw) * swim) * active;
      const rSweepR = (Math.sin(ph + Math.PI) * 0.38 * (1 - swim) + (-0.28 - Math.sin(ph * 0.5) * 0.08 - rudderYaw) * swim) * active;
      rearL.rotation.set(swim * 0.14, -rSweepL * (1 - tuck) + tuck * 0.35, -Math.max(0, Math.cos(ph)) * 0.18 * (1 - swim) * active);
      rearR.rotation.set(swim * 0.14, rSweepR * (1 - tuck) - tuck * 0.35, Math.max(0, Math.cos(ph + Math.PI)) * 0.18 * (1 - swim) * active);
    }

    if (head && head.userData.restPos) {
      head.position.copy(head.userData.restPos);
      head.position.z -= tuck * 0.62;
      head.position.y -= tuck * 0.12;
      const nod = isMoving ? Math.sin(ph * 2.0) * 0.10 : Math.sin(ph) * 0.03;
      const turnLook = Math.max(-0.35, Math.min(0.35, (actor.yaw - this._heroYaw) * 1.4));
      head.rotation.set(nod * (1 - tuck), turnLook * (1 - tuck), 0);
    }

    if (tail) {
      tail.rotation.y = Math.sin(ph) * 0.18 * (isMoving ? 1 : 0.2);
    }
  }
}
