import * as THREE from 'three';
import { getBeachHeight, getBeachNormal, getWaterHeight } from '@shared/terrain.js';

const UP = new THREE.Vector3(0, 1, 0);

function patchSharkSwimMaterial(mat, isDepth = false) {
  const shaderRef = { ref: null };
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uSwimPhase = { value: 0 };
    shader.uniforms.uSwimAmp = { value: 1.0 };
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        /* glsl */ `
        #include <common>
        attribute vec2 uv1; // x = continuous spine position [0=snout .. 1=tailTip]
        uniform float uSwimPhase;
        uniform float uSwimAmp;
        `
      );
    if (!isDepth) {
      shader.vertexShader = shader.vertexShader.replace(
        '#include <beginnormal_vertex>',
        /* glsl */ `
        #include <beginnormal_vertex>
        float sN = clamp(uv1.x, 0.0, 1.0);
        // Analytical derivative normal rotation so wet clearcoat reflections whip naturally with the shark tail!
        float dWaveDs = (2.0 * sN * sin(uSwimPhase - sN * 4.2) - 4.2 * sN * sN * cos(uSwimPhase - sN * 4.2)) * 3.8 * uSwimAmp;
        float slopeAng = clamp(dWaveDs * 0.032, -0.55, 0.55);
        float cS = cos(slopeAng);
        float sS = sin(slopeAng);
        objectNormal = normalize(vec3(
          objectNormal.x * cS + objectNormal.z * sS,
          objectNormal.y,
          -objectNormal.x * sS + objectNormal.z * cS
        ));
        `
      );
    }
    shader.vertexShader = shader.vertexShader.replace(
      '#include <begin_vertex>',
      /* glsl */ `
      #include <begin_vertex>
      float s = clamp(uv1.x, 0.0, 1.0);
      float wave = sin(uSwimPhase - s * 4.2) * (s * s) * 3.8 * uSwimAmp;
      transformed.x += wave;
      `
    );
    shaderRef.ref = shader;
  };
  return shaderRef;
}

function buildFallbackPredator(role) {
  const grp = new THREE.Group();
  const mat = new THREE.MeshStandardMaterial({ color: 0x6a7076, roughness: 0.6 });
  const body = new THREE.Mesh(new THREE.SphereGeometry(5, 10, 8), mat);
  body.castShadow = true;
  grp.add(body);
  grp.userData = { role };
  return grp;
}

/**
 * Manages all sculpted Blender .glb human & AI predators, feathered gull shadow decals,
 * Soft Crab accessibility toggle, smooth snapshot interpolation, velocity-coupled animation,
 * and the Galápagos Sea Lion / Monk Seal giant.
 */
export class PredatorModels {
  constructor(scene, assets = null) {
    this.scene = scene;
    this.assets = assets;
    this.entities = new Map(); // id -> { mesh, shadowDecal?, role, softMode, smooth state... }
    this.softCrab = false;
    this.spiderVerse = true;
    this._lastTime = 0;

    this._tmpNorm = { x: 0, y: 1, z: 0 };
    this._tmpVec = new THREE.Vector3();
    this._qSlope = new THREE.Quaternion();
    this._qYaw = new THREE.Quaternion();
    this._qLocal = new THREE.Quaternion();
    this._eulerLocal = new THREE.Euler(0, 0, 0, 'YXZ');

    this.seaLion = this._createSeaLionMesh();
    this.seaLion.visible = false;
    this.scene.add(this.seaLion);

    // Subtle diegetic local-predator strike aim ring (Gull dive intercept, Crab/Raccoon pounce, Shark bite)
    this.aimRingMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uColor: { value: new THREE.Color(0xc2d8fa) },
        uAlpha: { value: 0.45 },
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
          float ring = exp(-pow((r - 0.86) / 0.085, 2.0));
          float softFill = exp(-pow(r / 0.26, 2.0)) * 0.22;
          gl_FragColor = vec4(uColor, (ring + softFill) * uAlpha);
        }
      `,
    });
    this.aimRing = new THREE.Mesh(new THREE.PlaneGeometry(2, 2).rotateX(-Math.PI / 2), this.aimRingMat);
    this.aimRing.visible = false;
    this.scene.add(this.aimRing);
  }

  setAssets(assets) {
    this.assets = assets;
    // Rebuild Sea Lion & any active predator meshes with loaded Blender models (preserve visibility!)
    const prevPos = this.seaLion.position.clone();
    const prevRot = this.seaLion.rotation.clone();
    const prevVis = this.seaLion.visible;
    this.scene.remove(this.seaLion);
    this.seaLion = this._createSeaLionMesh();
    this.seaLion.position.copy(prevPos);
    this.seaLion.rotation.copy(prevRot);
    this.seaLion.visible = prevVis;
    this.scene.add(this.seaLion);

    for (const [id, entry] of this.entities.entries()) {
      this.scene.remove(entry.mesh);
      if (entry.shadowDecal) this.scene.remove(entry.shadowDecal);
      const rebuilt = this._createPredatorEntry(entry.role);
      rebuilt.smoothPos.copy(entry.smoothPos);
      rebuilt.smoothYaw = entry.smoothYaw;
      this.entities.set(id, rebuilt);
    }
  }

  _createSeaLionMesh() {
    const grp = new THREE.Group();
    const model = this.assets?.models?.sealion;
    const parts = { neckHead: null, flipL: null, flipR: null, body: null };

    if (model) {
      const clone = model.clone(true);
      clone.traverse((c) => {
        if (c.isMesh) {
          c.castShadow = true;
          c.receiveShadow = true;
          if (c.name === 'NeckHead') parts.neckHead = c;
          else if (c.name === 'FlipperL') parts.flipL = c;
          else if (c.name === 'FlipperR') parts.flipR = c;
          else if (c.name === 'Body') parts.body = c;
        }
      });
      grp.add(clone);
    } else {
      const mat = new THREE.MeshStandardMaterial({ color: 0x453b34, roughness: 0.3 });
      const body = new THREE.Mesh(new THREE.SphereGeometry(12, 12, 8), mat);
      body.scale.set(0.95, 0.62, 1.85);
      body.position.y = 6;
      grp.add(body);
      parts.body = body;
    }

    grp.userData = parts;
    return grp;
  }

  _createPredatorEntry(role) {
    const grp = new THREE.Group();
    const tex = this.assets?.textures || {};
    let shadowDecal = null;
    let sharkShaderRef = null;
    const parts = {};

    if (role === 'seagull') {
      const model = this.assets?.models?.gull;
      if (model) {
        const clone = model.clone(true);
        clone.traverse((c) => {
          if (c.isMesh) {
            c.castShadow = true;
            c.receiveShadow = true;
            if (c.name === 'WingL_Inner') parts.wingLIn = c;
            else if (c.name === 'WingL_Outer') parts.wingLOut = c;
            else if (c.name === 'WingR_Inner') parts.wingRIn = c;
            else if (c.name === 'WingR_Outer') parts.wingROut = c;
            else if (c.name === 'Tail') parts.tail = c;
            else if (c.name === 'Legs') parts.legs = c;
          }
        });
        if (parts.wingLIn && parts.wingLOut) {
          const relPos = parts.wingLOut.position.clone().sub(parts.wingLIn.position);
          parts.wingLOut.position.copy(relPos);
          parts.wingLIn.add(parts.wingLOut);
        }
        if (parts.wingRIn && parts.wingROut) {
          const relPos = parts.wingROut.position.clone().sub(parts.wingRIn.position);
          parts.wingROut.position.copy(relPos);
          parts.wingRIn.add(parts.wingROut);
        }
        grp.add(clone);
      } else {
        grp.add(buildFallbackPredator('seagull'));
      }

      // Soft feathered gull silhouette ground/water shadow decal (HEAD-FIRST + accurate penumbra!)
      const decalMat = new THREE.MeshBasicMaterial({
        color: 0x050912,
        map: tex.shadowGull || null,
        transparent: true,
        opacity: 0.42,
        depthWrite: false,
      });
      shadowDecal = new THREE.Mesh(new THREE.PlaneGeometry(44, 44).rotateX(-Math.PI / 2), decalMat);
      this.scene.add(shadowDecal);
    } else if (role === 'crab') {
      const model = this.softCrab ? this.assets?.models?.crabSoft : this.assets?.models?.crab;
      parts.legsL = [];
      parts.legsR = [];
      if (model) {
        const clone = model.clone(true);
        // Translucent wet chitin material (removed wrong reptile turtleNormal map!)
        const chitinMat = new THREE.MeshPhysicalMaterial({
          color: 0xffffff,
          vertexColors: true,
          roughness: 0.38,
          metalness: 0.02,
          clearcoat: 0.42,
          clearcoatRoughness: 0.22,
        });
        clone.traverse((c) => {
          if (c.isMesh) {
            c.material = chitinMat;
            c.castShadow = true;
            c.receiveShadow = true;
            if (c.name === 'ClawL') parts.clawL = c;
            else if (c.name === 'ClawR') parts.clawR = c;
            else if (c.name.startsWith('LegL')) parts.legsL.push(c);
            else if (c.name.startsWith('LegR')) parts.legsR.push(c);
          }
        });
        // Guarantee front-to-back leg order [0, 1, 2, 3] for alternating tripod scuttle!
        parts.legsL.sort((a, b) => a.name.localeCompare(b.name));
        parts.legsR.sort((a, b) => a.name.localeCompare(b.name));
        grp.add(clone);
      } else {
        grp.add(buildFallbackPredator('crab'));
      }

      // Raised sandy camouflage mound around burrowed crab so periscope eyes peek cleanly from real sand!
      const moundGeo = new THREE.SphereGeometry(9.0, 14, 8, 0, Math.PI * 2, 0, Math.PI * 0.5);
      moundGeo.scale(1.15, 0.34, 1.05);
      const moundMat = new THREE.MeshStandardMaterial({ color: 0xb7a485, roughness: 0.94, metalness: 0.0 });
      const mound = new THREE.Mesh(moundGeo, moundMat);
      mound.position.set(0, 5.2, 0);
      mound.visible = false;
      mound.receiveShadow = true;
      grp.add(mound);
      parts.burrowMound = mound;
    } else if (role === 'raccoon') {
      const model = this.assets?.models?.raccoon;
      if (model) {
        const clone = model.clone(true);
        // Soft furry matte mammal shader (removed wrong tree-bark driftwoodNormal map!)
        const furMat = new THREE.MeshPhysicalMaterial({
          color: 0xffffff,
          vertexColors: true,
          roughness: 0.92,
          metalness: 0.0,
          sheen: 0.48,
          sheenRoughness: 0.65,
          sheenColor: new THREE.Color(0xcbc0ad),
        });
        clone.traverse((c) => {
          if (c.isMesh) {
            c.material = furMat;
            c.castShadow = true;
            c.receiveShadow = true;
            if (c.name === 'Head') parts.head = c;
            else if (c.name === 'Tail') parts.tail = c;
            else if (c.name === 'LegFL') parts.legFL = c;
            else if (c.name === 'LegFR') parts.legFR = c;
            else if (c.name === 'LegRL') parts.legRL = c;
            else if (c.name === 'LegRR') parts.legRR = c;
          }
        });
        grp.add(clone);
      } else {
        grp.add(buildFallbackPredator('raccoon'));
      }
    } else {
      const model = this.assets?.models?.shark;
      if (model) {
        const clone = model.clone(true);
        const sharkMat = new THREE.MeshPhysicalMaterial({
          color: 0xffffff,
          vertexColors: true,
          roughness: 0.22,
          metalness: 0.08,
          clearcoat: 0.72,
          clearcoatRoughness: 0.14,
        });
        const sharkDepthMat = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
        sharkShaderRef = patchSharkSwimMaterial(sharkMat, false);
        parts.sharkDepthRef = patchSharkSwimMaterial(sharkDepthMat, true);
        clone.traverse((c) => {
          if (c.isMesh) {
            c.material = sharkMat;
            c.customDepthMaterial = sharkDepthMat;
            c.castShadow = true;
            c.receiveShadow = true;
          }
        });
        grp.add(clone);
      } else {
        grp.add(buildFallbackPredator('shark'));
      }
    }

    // Dedicated wriggling carried-hatchling socket visible in beak/claws/jaws when carrying a turtle!
    const carryMesh = this.assets?.models?.hatchlingSwarm
      ? this.assets.models.hatchlingSwarm.clone(true)
      : new THREE.Mesh(new THREE.SphereGeometry(1.4, 8, 6), new THREE.MeshStandardMaterial({ color: 0x3b4234 }));
    carryMesh.visible = false;
    if (role === 'seagull') carryMesh.position.set(0, -3.2, 2.2);
    else if (role === 'crab') carryMesh.position.set(-4.5, 3.6, 7.6);
    else if (role === 'raccoon') carryMesh.position.set(0, 6.2, 14.5);
    else carryMesh.position.set(0, -0.8, 17.5);
    grp.add(carryMesh);
    parts.carryMesh = carryMesh;

    this.scene.add(grp);
    return {
      mesh: grp,
      shadowDecal,
      role,
      softMode: this.softCrab,
      parts,
      sharkShaderRef,
      smoothPos: new THREE.Vector3(),
      prevPos: new THREE.Vector3(),
      smoothSlope: new THREE.Quaternion(),
      smoothYaw: 0,
      smoothRoll: 0,
      smoothPitch: 0,
      smoothFold: 0,
      smoothCant: 0,
      seed: Math.random() * 100,
      gaitPhase: Math.random() * Math.PI * 2,
      initialized: false,
    };
  }

  setSoftCrab(enabled) {
    if (this.softCrab === enabled) return;
    this.softCrab = enabled;
    for (const [id, entry] of this.entities.entries()) {
      if (entry.role === 'crab') {
        this.scene.remove(entry.mesh);
        const rebuilt = this._createPredatorEntry('crab');
        rebuilt.smoothPos.copy(entry.smoothPos);
        rebuilt.prevPos.copy(entry.prevPos);
        rebuilt.smoothYaw = entry.smoothYaw;
        rebuilt.initialized = entry.initialized;
        this.entities.set(id, rebuilt);
      }
    }
  }

  setSpiderVerse(enabled) {
    this.spiderVerse = Boolean(enabled);
  }

  updateAimRing(actor, yaw, time, layout) {
    if (!actor || actor.role === 'turtle' || actor.dead || actor.isSpectating) {
      this.aimRing.visible = false;
      return;
    }
    this.aimRing.visible = true;
    let tx = actor.x + Math.sin(yaw) * 28;
    let tz = actor.z + Math.cos(yaw) * 28;
    let ty = getBeachHeight(tx, tz, layout) + 0.85;
    let radius = 16;
    let color = 0xc2d8fa;
    let alpha = 0.34;

    if (actor.role === 'seagull') {
      const groundH = getBeachHeight(actor.x, actor.z, layout);
      const waterH = getWaterHeight(actor.x, actor.z, time, layout);
      const surfH = Math.max(groundH, waterH);
      const agl = Math.max(0, actor.y - surfH);
      const inStrike = agl <= 54;
      const lead = inStrike ? Math.max(14, agl * 0.45) : Math.max(24, Math.min(120, agl * 0.85));
      tx = actor.x + Math.sin(yaw) * lead;
      tz = actor.z + Math.cos(yaw) * lead;
      ty = Math.max(getBeachHeight(tx, tz, layout), getWaterHeight(tx, tz, time, layout)) + 0.85;
      radius = inStrike ? 24 : 26;
      color = inStrike ? 0xffae4c : 0x9ec0e8;
      alpha = inStrike ? 0.44 + Math.sin(time * 14) * 0.08 : 0.16;
    } else if (actor.role === 'shark') {
      tx = actor.x + Math.sin(yaw) * 32;
      tz = actor.z + Math.cos(yaw) * 32;
      ty = Math.max(getBeachHeight(tx, tz, layout) + 0.9, getWaterHeight(tx, tz, time, layout) + 0.55);
      radius = 19;
      color = actor.lunge ? 0xff6e4a : 0x6ce5c4;
      alpha = actor.lunge ? 0.36 : 0.16;
    } else if (actor.role === 'crab') {
      tx = actor.x + Math.sin(yaw) * (actor.burrowed ? 30 : 24);
      tz = actor.z + Math.cos(yaw) * (actor.burrowed ? 30 : 24);
      ty = getBeachHeight(tx, tz, layout) + 0.65;
      radius = actor.burrowed ? 21 : 15;
      color = actor.burrowed ? 0xffb35c : 0xc4b299;
      alpha = actor.burrowed ? 0.34 : 0.13;
    } else if (actor.role === 'raccoon') {
      tx = actor.x + Math.sin(yaw) * 26;
      tz = actor.z + Math.cos(yaw) * 26;
      ty = getBeachHeight(tx, tz, layout) + 0.65;
      radius = 17;
      color = 0xd8b888;
      alpha = 0.14;
    }

    this.aimRing.position.set(tx, ty, tz);
    // Align diegetic reticle cleanly with beach terrain normal so it NEVER clips diagonally into sloped sand!
    if (layout && actor.role !== 'shark') {
      const n = getBeachNormal(tx, tz, layout, this._tmpNorm);
      this._tmpVec.set(n.x, n.y, n.z);
      this._qSlope.setFromUnitVectors(UP, this._tmpVec);
      this.aimRing.quaternion.copy(this._qSlope);
    } else {
      this.aimRing.quaternion.identity();
    }
    this.aimRing.scale.setScalar(radius);
    this.aimRingMat.uniforms.uColor.value.setHex(color);
    this.aimRingMat.uniforms.uAlpha.value = alpha;
  }

  sync(list, time, layout, localId = null) {
    const dt = this._lastTime > 0 ? Math.min(0.08, Math.max(0.001, time - this._lastTime)) : 1 / 60;
    this._lastTime = time;
    const aliveIds = this._aliveIds || (this._aliveIds = new Set());
    aliveIds.clear();

    for (const item of list) {
      aliveIds.add(item.id);
      let entry = this.entities.get(item.id);
      if (!entry || entry.role !== item.role) {
        if (entry) {
          this.scene.remove(entry.mesh);
          if (entry.shadowDecal) this.scene.remove(entry.shadowDecal);
        }
        entry = this._createPredatorEntry(item.role);
        this.entities.set(item.id, entry);
      }

      const { mesh, shadowDecal, parts } = entry;
      mesh.visible = true; // Keep burrowed local crab visible too (mound + peeking periscope eyes!)

      const isLocal = item.id === localId;
      if (!entry.initialized) {
        entry.smoothPos.set(item.x, item.y, item.z);
        entry.prevPos.set(item.x, item.y, item.z);
        entry.smoothYaw = item.yaw || 0;
        entry.smoothSlope.identity();
        entry.initialized = true;
      } else if (isLocal) {
        // Local player already extrapolated cleanly in _renderActor -> ZERO camera/mesh rubber-band lag!
        entry.prevPos.copy(entry.smoothPos);
        entry.smoothPos.set(item.x, item.y, item.z);
      } else {
        entry.prevPos.copy(entry.smoothPos);
        const aPos = 1 - Math.exp(-15 * dt);
        entry.smoothPos.x += (item.x - entry.smoothPos.x) * aPos;
        entry.smoothPos.y += (item.y - entry.smoothPos.y) * aPos;
        entry.smoothPos.z += (item.z - entry.smoothPos.z) * aPos;
      }

      let dyaw = (item.yaw || 0) - entry.smoothYaw;
      while (dyaw > Math.PI) dyaw -= Math.PI * 2;
      while (dyaw < -Math.PI) dyaw += Math.PI * 2;
      const yawStep = isLocal ? dyaw : dyaw * (1 - Math.exp(-13 * dt));
      entry.smoothYaw += yawStep;
      const turnRate = yawStep / dt;

      const vx = Number.isFinite(item.vx) ? item.vx : (entry.smoothPos.x - entry.prevPos.x) / dt;
      const vz = Number.isFinite(item.vz) ? item.vz : (entry.smoothPos.z - entry.prevPos.z) / dt;
      const vy = Number.isFinite(item.vy) ? item.vy : (entry.smoothPos.y - entry.prevPos.y) / dt;
      const speed = Math.hypot(vx, vz);

      mesh.position.copy(entry.smoothPos);

      // Expressive Spider-Verse squash-and-stretch impulse on lunges/snaps!
      const lungePulse = item.lunge || item.snap || item.state === 'lunge' ? 0.16 : 0;
      entry.squash = (entry.squash || 0) + (lungePulse - (entry.squash || 0)) * Math.min(1, dt * 12);
      const pStretch = 1.0 + entry.squash;
      const pSq = 1.0 / Math.sqrt(Math.max(0.6, pStretch));
      mesh.scale.set(pSq, pSq, pStretch);

      // Show frantic wriggling hatchling in beak/claws/jaws whenever carrying!
      if (parts.carryMesh) {
        parts.carryMesh.visible = Boolean(item.carrying);
        if (item.carrying) {
          parts.carryMesh.rotation.set(Math.sin(time * 22) * 0.3, Math.cos(time * 18) * 0.4, Math.sin(time * 25) * 0.5);
        }
      }

      if (item.role === 'seagull') {
        const isDiving = Boolean(item.diving || item.state === 'dive' || item.state === 'telegraph' || vy < -22);
        const isClimbing = vy > 12;
        const targetRoll = Math.max(-0.75, Math.min(0.75, -turnRate * 0.25));
        const targetPitch = Math.max(-0.62, Math.min(0.98, -vy * 0.015 + (isDiving ? 0.36 : 0)));
        entry.smoothRoll += (targetRoll - entry.smoothRoll) * (1 - Math.exp(-7 * dt));
        entry.smoothPitch += (targetPitch - entry.smoothPitch) * (1 - Math.exp(-8 * dt));
        entry.smoothFold += ((isDiving ? 1.0 : 0.0) - entry.smoothFold) * (1 - Math.exp(-(isDiving ? 11 : 7) * dt));

        mesh.rotation.order = 'YXZ';
        mesh.rotation.set(entry.smoothPitch, entry.smoothYaw, entry.smoothRoll);

        // State-driven avian wing kinematics: power-flap on climb, graceful soar/beat cycle on cruise, tight delta + air-buffet on stoop!
        const fold = entry.smoothFold;
        const flapRate = isDiving ? 18.0 : isClimbing ? 9.5 : 5.4;
        entry.gaitPhase += dt * flapRate;
        const soarPulse = isClimbing ? 1.0 : 0.42 + 0.58 * Math.max(0, Math.sin(time * 0.85 + entry.seed));
        const amp = (1 - fold * 0.92) * soarPulse;
        const buffet = fold * Math.sin(entry.gaitPhase) * 0.03;
        const flapIn = Math.sin(entry.gaitPhase) * 0.48 * amp + buffet;
        const flapOut = Math.sin(entry.gaitPhase - 0.85) * 0.38 * amp;

        if (parts.wingLIn && parts.wingRIn) {
          parts.wingLIn.rotation.set(0, -fold * 0.58, flapIn - fold * 0.26 + 0.14 * (1 - fold));
          parts.wingRIn.rotation.set(0, fold * 0.58, -flapIn + fold * 0.26 - 0.14 * (1 - fold));
        }
        if (parts.wingLOut && parts.wingROut) {
          // Natural arched gull M-profile (outer tips angle gently downward instead of rigid V!)
          parts.wingLOut.rotation.set(0, -fold * 0.68, flapOut - 0.20 * (1 - fold));
          parts.wingROut.rotation.set(0, fold * 0.68, -flapOut + 0.20 * (1 - fold));
        }
        if (parts.tail) {
          // Airbrake pitch down when slowing/flaring, sleek flat on stoop!
          const brake = speed < 62 ? 0.38 : 0.0;
          parts.tail.rotation.set(brake - fold * 0.12, -entry.smoothRoll * 0.22, 0);
        }
        if (parts.legs) {
          const gy = Math.max(getBeachHeight(entry.smoothPos.x, entry.smoothPos.z, layout), getWaterHeight(entry.smoothPos.x, entry.smoothPos.z, time, layout));
          const reach = entry.smoothPos.y - gy < 36 ? 0.95 : 0.0;
          parts.legs.rotation.x += (reach - parts.legs.rotation.x) * Math.min(1, dt * 10);
        }

        if (shadowDecal) {
          const groundH = getBeachHeight(entry.smoothPos.x, entry.smoothPos.z, layout);
          const waterH = getWaterHeight(entry.smoothPos.x, entry.smoothPos.z, time, layout);
          const surfH = Math.max(groundH, waterH);
          const alt = Math.max(0, entry.smoothPos.y - surfH);
          shadowDecal.position.set(entry.smoothPos.x, surfH + 0.55, entry.smoothPos.z);
          if (layout && groundH >= waterH) {
            const n = getBeachNormal(entry.smoothPos.x, entry.smoothPos.z, layout, this._tmpNorm);
            this._tmpVec.set(n.x, n.y, n.z);
            this._qSlope.setFromUnitVectors(UP, this._tmpVec);
            this._qYaw.setFromAxisAngle(UP, entry.smoothYaw);
            shadowDecal.quaternion.copy(this._qSlope).multiply(this._qYaw);
          } else {
            shadowDecal.quaternion.setFromAxisAngle(UP, entry.smoothYaw);
          }
          // Physically accurate penumbra: crisp tight dark shadow low near sand -> wider softer shadow high in sky!
          const baseScale = Math.min(1.85, 0.92 + alt * 0.0042);
          shadowDecal.scale.set(baseScale * (1 - fold * 0.42), 1, baseScale);
          shadowDecal.material.opacity = Math.min(0.76, Math.max(0.16, 0.72 - alt * 0.0034));
        }
      } else if (item.role === 'crab') {
        if (layout) {
          const n = getBeachNormal(entry.smoothPos.x, entry.smoothPos.z, layout, this._tmpNorm);
          this._tmpVec.set(n.x, n.y, n.z);
          this._qSlope.setFromUnitVectors(UP, this._tmpVec);
          entry.smoothSlope.slerp(this._qSlope, Math.min(1, dt * 12));
        } else {
          entry.smoothSlope.identity();
        }
        // Authentic 90-degree sideways crab scuttle! Crabs ALWAYS move perpendicular to their carapace/eyes,
        // whipping claws-first ONLY when stopped, telegraphing, or snapping/biting!
        const activeMove = item.burrowed ? 0 : Math.min(1, speed / 20);
        if (entry.crabBodyYaw === undefined) entry.crabBodyYaw = entry.smoothYaw;
        let desiredBodyYaw = entry.smoothYaw;
        const attacking = Boolean(item.snap || item.state === 'telegraph');
        if (!item.burrowed && !attacking && speed > 4.5) {
          const moveAngle = Math.atan2(vx, vz);
          const candA = moveAngle + Math.PI / 2;
          const candB = moveAngle - Math.PI / 2;
          let diffA = candA - entry.smoothYaw;
          while (diffA > Math.PI) diffA -= Math.PI * 2;
          while (diffA < -Math.PI) diffA += Math.PI * 2;
          let diffB = candB - entry.smoothYaw;
          while (diffB > Math.PI) diffB -= Math.PI * 2;
          while (diffB < -Math.PI) diffB += Math.PI * 2;
          // Prefer whichever sideways orientation keeps eyes/claws angled closest to aim yaw!
          desiredBodyYaw = Math.abs(diffA) <= Math.abs(diffB) ? candA : candB;
        }
        let dBody = desiredBodyYaw - entry.crabBodyYaw;
        while (dBody > Math.PI) dBody -= Math.PI * 2;
        while (dBody < -Math.PI) dBody += Math.PI * 2;
        entry.crabBodyYaw += dBody * Math.min(1, dt * 14);

        this._qYaw.setFromAxisAngle(UP, entry.crabBodyYaw);
        entry.gaitPhase += dt * (activeMove * 28.0);
        const bodyBob = activeMove * Math.sin(entry.gaitPhase * 2) * 0.22;
        mesh.position.y += bodyBob;
        mesh.quaternion.copy(entry.smoothSlope).multiply(this._qYaw);

        if (parts.burrowMound) {
          parts.burrowMound.visible = Boolean(item.burrowed);
        }

        // Authentic lateral metachronal 8-leg sideways scuttling wave (stepped on-twos when Spider-Verse is ON!)
        const crabPh = this.spiderVerse
          ? entry.gaitPhase * 0.45 + (Math.floor(entry.gaitPhase * 3.5) / 3.5) * 0.55
          : entry.gaitPhase;
        const amp = activeMove * 0.42;
        parts.legsL?.forEach((leg, i) => {
          const ph = crabPh + i * 1.45;
          leg.rotation.y = Math.sin(ph) * amp * 0.42;
          leg.rotation.z = -Math.max(0, Math.cos(ph)) * amp * 0.96;
        });
        parts.legsR?.forEach((leg, i) => {
          const ph = crabPh + i * 1.45 + Math.PI;
          leg.rotation.y = Math.sin(ph) * amp * 0.42;
          leg.rotation.z = Math.max(0, Math.cos(ph)) * amp * 0.96;
        });
        if (parts.clawL && parts.clawR) {
          const snapping = Boolean(item.snap || item.lunge || item.state === 'telegraph' || item.state === 'lunge');
          const menace = snapping ? 0.42 : 0.08;
          const snapPulse = snapping ? Math.sin(time * 28) * 0.18 : Math.sin(time * 3.0) * 0.04;
          parts.clawL.rotation.set(-menace, snapPulse, 0);
          parts.clawR.rotation.set(-menace, -snapPulse, 0);
        }
      } else if (item.role === 'raccoon') {
        if (layout) {
          const n = getBeachNormal(entry.smoothPos.x, entry.smoothPos.z, layout, this._tmpNorm);
          this._tmpVec.set(n.x, n.y, n.z);
          this._qSlope.setFromUnitVectors(UP, this._tmpVec);
          entry.smoothSlope.slerp(this._qSlope, Math.min(1, dt * 10));
        } else {
          entry.smoothSlope.identity();
        }
        this._qYaw.setFromAxisAngle(UP, entry.smoothYaw);
        const activeMove = Math.min(1, speed / 22);
        const gallopBlend = Math.max(0, Math.min(1, (speed - 56) / 24));
        entry.gaitPhase += dt * (activeMove > 0.05 ? 3.5 + activeMove * 8.5 + gallopBlend * 3.5 : 0);

        const pounceHop = item.lunge ? 1.8 : 0;
        const boundPitch = activeMove * Math.sin(entry.gaitPhase) * (0.07 + gallopBlend * 0.10) + (item.lunge ? -0.18 : 0);
        const bankRoll = Math.max(-0.22, Math.min(0.22, -turnRate * 0.08 * activeMove));
        this._eulerLocal.set(boundPitch, 0, bankRoll, 'YXZ');
        this._qLocal.setFromEuler(this._eulerLocal);
        mesh.position.y += pounceHop + activeMove * Math.abs(Math.sin(entry.gaitPhase)) * (0.28 + gallopBlend * 0.45);
        mesh.quaternion.copy(entry.smoothSlope).multiply(this._qYaw).multiply(this._qLocal);

        const stride = activeMove * (0.56 + gallopBlend * 0.24);
        const swipe = item.interact ? Math.sin(time * 22) * 0.75 : 0;
        // Blend diagonal trot -> bounding rotary gallop when sprinting!
        const frontPhaseDiff = Math.PI * (1 - gallopBlend * 0.78);
        if (parts.legFL) parts.legFL.rotation.x = Math.sin(entry.gaitPhase) * stride - (item.lunge ? 0.65 : 0) + swipe;
        if (parts.legFR) parts.legFR.rotation.x = Math.sin(entry.gaitPhase + frontPhaseDiff) * stride - (item.lunge ? 0.65 : 0);
        if (parts.legRR) parts.legRR.rotation.x = Math.sin(entry.gaitPhase + Math.PI * 0.15) * stride;
        if (parts.legRL) parts.legRL.rotation.x = Math.sin(entry.gaitPhase + Math.PI * 0.15 + frontPhaseDiff) * stride;
        // Fixed static entity seed (ZERO 30Hz item.x head jitter!)
        if (parts.head) {
          const sniffPitch = item.sense ? -0.25 : activeMove < 0.08 ? 0.14 + Math.sin(time * 3.2 + entry.seed) * 0.05 : 0;
          parts.head.rotation.set(sniffPitch, Math.sin(time * 2.1 + entry.seed) * (activeMove > 0.1 ? 0.12 : 0.20), 0);
        }
        if (parts.tail) {
          parts.tail.rotation.set(gallopBlend * 0.22, activeMove > 0.05 ? Math.sin(entry.gaitPhase * 0.7) * 0.26 : Math.sin(time * 1.1 + entry.seed) * 0.05, 0);
        }
      } else if (item.role === 'shark') {
        const targetRoll = Math.max(-0.50, Math.min(0.50, -turnRate * 0.25));
        const targetPitch = Math.max(-0.48, Math.min(0.45, -vy * 0.025 + (item.lunge ? -0.18 : 0)));
        entry.smoothRoll += (targetRoll - entry.smoothRoll) * (1 - Math.exp(-6 * dt));
        entry.smoothPitch += (targetPitch - entry.smoothPitch) * (1 - Math.exp(-7 * dt));
        mesh.rotation.order = 'YXZ';
        mesh.rotation.set(entry.smoothPitch, entry.smoothYaw, entry.smoothRoll);

        const lungeMult = item.lunge ? 2.2 : 1.0;
        const speedFactor = Math.max(0.55, Math.min(2.2, speed / 52));
        entry.gaitPhase += dt * (5.5 * speedFactor * lungeMult);
        const swimAmp = (0.72 + speedFactor * 0.35) * (item.lunge ? 1.45 : 1.0);
        if (entry.sharkShaderRef?.ref) {
          entry.sharkShaderRef.ref.uniforms.uSwimPhase.value = entry.gaitPhase;
          entry.sharkShaderRef.ref.uniforms.uSwimAmp.value = swimAmp;
        }
        if (parts.sharkDepthRef?.ref) {
          parts.sharkDepthRef.ref.uniforms.uSwimPhase.value = entry.gaitPhase;
          parts.sharkDepthRef.ref.uniforms.uSwimAmp.value = swimAmp;
        }
      }
    }

    for (const [id, entry] of this.entities.entries()) {
      if (!aliveIds.has(id)) {
        this.scene.remove(entry.mesh);
        if (entry.shadowDecal) this.scene.remove(entry.shadowDecal);
        this.entities.delete(id);
      }
    }
  }

  updateSeaLion(sl, time) {
    if (!sl) {
      this.seaLion.visible = false;
      return;
    }
    this.seaLion.visible = true;
    this.seaLion.position.set(sl.x, sl.y - 3.6, sl.z);
    this.seaLion.rotation.y = 0.45 + (sl.awake ? Math.sin(time * 2.5) * 0.18 : 0);

    // Connected neck pivots smoothly inside chest — NEVER detaches from body!
    const { neckHead, flipL, flipR, body } = this.seaLion.userData;
    if (neckHead) {
      const targetPitch = sl.awake ? -0.45 - Math.abs(Math.sin(time * 7.0)) * 0.22 : 0.05 + Math.sin(time * 1.1) * 0.04;
      neckHead.rotation.x += (targetPitch - neckHead.rotation.x) * 0.14;
      neckHead.rotation.y = sl.awake ? Math.sin(time * 3.8) * 0.22 : 0;
    }
    if (flipL && flipR) {
      const slap = sl.awake ? Math.sin(time * 9.0) * 0.24 : 0;
      flipL.rotation.z = slap;
      flipR.rotation.z = -slap;
    }
    if (body) {
      const breath = 1.0 + Math.sin(time * 1.3) * 0.025;
      body.scale.set(1, breath, 1);
    }
  }
}
