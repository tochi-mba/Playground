import * as THREE from 'three';
import { getBeachHeight, getBeachNormal } from '@shared/terrain.js';

const UP = new THREE.Vector3(0, 1, 0);

function patchSharkSwimMaterial(mat) {
  const shaderRef = { ref: null };
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uSwimPhase = { value: 0 };
    shader.uniforms.uSwimAmp = { value: 1.0 };
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        /* glsl */ `
        #include <common>
        attribute vec2 uv1; // x = spine position [0=snout .. 1=tailTip]
        uniform float uSwimPhase;
        uniform float uSwimAmp;
        `
      )
      .replace(
        '#include <begin_vertex>',
        /* glsl */ `
        #include <begin_vertex>
        float s = clamp(uv1.x, 0.0, 1.0);
        // Realistic carangiform S-curve shark swimming wave ramping quadratically toward tail!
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
          }
        });
        // Reparent outer wing segments to inner wing tips so folding & wrist-lag articulate cleanly!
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

      // Soft feathered gull silhouette ground shadow decal (darkens & tightens on swoop dives!)
      const decalMat = new THREE.MeshBasicMaterial({
        color: 0x050912,
        map: tex.shadowGull || null,
        transparent: true,
        opacity: 0.42,
        depthWrite: false,
      });
      shadowDecal = new THREE.Mesh(new THREE.PlaneGeometry(42, 42).rotateX(-Math.PI / 2), decalMat);
      this.scene.add(shadowDecal);
    } else if (role === 'crab') {
      const model = this.softCrab ? this.assets?.models?.crabSoft : this.assets?.models?.crab;
      parts.legsL = [];
      parts.legsR = [];
      if (model) {
        const clone = model.clone(true);
        clone.traverse((c) => {
          if (c.isMesh) {
            c.castShadow = true;
            c.receiveShadow = true;
            if (c.name === 'ClawL') parts.clawL = c;
            else if (c.name === 'ClawR') parts.clawR = c;
            else if (c.name.startsWith('LegL')) parts.legsL.push(c);
            else if (c.name.startsWith('LegR')) parts.legsR.push(c);
          }
        });
        grp.add(clone);
      } else {
        grp.add(buildFallbackPredator('crab'));
      }
    } else if (role === 'raccoon') {
      const model = this.assets?.models?.raccoon;
      if (model) {
        const clone = model.clone(true);
        clone.traverse((c) => {
          if (c.isMesh) {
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
        sharkShaderRef = patchSharkSwimMaterial(sharkMat);
        clone.traverse((c) => {
          if (c.isMesh) {
            c.material = sharkMat;
            c.castShadow = true;
            c.receiveShadow = true;
          }
        });
        grp.add(clone);
      } else {
        grp.add(buildFallbackPredator('shark'));
      }
    }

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
      smoothYaw: 0,
      smoothRoll: 0,
      smoothPitch: 0,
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
        rebuilt.smoothYaw = entry.smoothYaw;
        rebuilt.initialized = entry.initialized;
        this.entities.set(id, rebuilt);
      }
    }
  }

  sync(list, time, layout, hideLocalId = null) {
    const dt = this._lastTime > 0 ? Math.min(0.08, Math.max(0.001, time - this._lastTime)) : 1 / 60;
    this._lastTime = time;
    const aliveIds = new Set();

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
      mesh.visible = item.id !== hideLocalId || item.role !== 'crab' || !item.burrowed;

      // Exponential snapshot smoothing (eliminates 30 Hz predator stutter!)
      if (!entry.initialized) {
        entry.smoothPos.set(item.x, item.y, item.z);
        entry.prevPos.set(item.x, item.y, item.z);
        entry.smoothYaw = item.yaw || 0;
        entry.initialized = true;
      } else {
        entry.prevPos.copy(entry.smoothPos);
        const aPos = 1 - Math.exp(-14 * dt);
        entry.smoothPos.x += (item.x - entry.smoothPos.x) * aPos;
        entry.smoothPos.y += (item.y - entry.smoothPos.y) * aPos;
        entry.smoothPos.z += (item.z - entry.smoothPos.z) * aPos;
      }

      let dyaw = (item.yaw || 0) - entry.smoothYaw;
      while (dyaw > Math.PI) dyaw -= Math.PI * 2;
      while (dyaw < -Math.PI) dyaw += Math.PI * 2;
      const yawStep = dyaw * (1 - Math.exp(-12 * dt));
      entry.smoothYaw += yawStep;
      const turnRate = yawStep / dt;

      const vx = Number.isFinite(item.vx) ? item.vx : (entry.smoothPos.x - entry.prevPos.x) / dt;
      const vz = Number.isFinite(item.vz) ? item.vz : (entry.smoothPos.z - entry.prevPos.z) / dt;
      const vy = (entry.smoothPos.y - entry.prevPos.y) / dt;
      const speed = Math.hypot(vx, vz);

      mesh.position.copy(entry.smoothPos);

      if (item.role === 'seagull') {
        const isDiving = Boolean(item.diving || item.state === 'dive' || item.state === 'telegraph' || vy < -22);
        const targetRoll = Math.max(-0.68, Math.min(0.68, -turnRate * 0.24));
        const targetPitch = Math.max(-0.55, Math.min(0.72, -vy * 0.012 + (isDiving ? 0.35 : 0)));
        entry.smoothRoll += (targetRoll - entry.smoothRoll) * (1 - Math.exp(-7 * dt));
        entry.smoothPitch += (targetPitch - entry.smoothPitch) * (1 - Math.exp(-7 * dt));

        mesh.rotation.order = 'YXZ';
        mesh.rotation.set(entry.smoothPitch, entry.smoothYaw, entry.smoothRoll);

        // Articulated 2-stage wings: steady glide/climb strokes -> tucked delta dart during dive!
        entry.gaitPhase += dt * (isDiving ? 2.2 : 6.2);
        const fold = isDiving ? 1.0 : 0.0;
        const flapIn = Math.sin(entry.gaitPhase) * 0.42 * (1 - fold * 0.85);
        const flapOut = Math.sin(entry.gaitPhase - 0.85) * 0.34 * (1 - fold * 0.85);
        if (parts.wingLIn && parts.wingRIn) {
          parts.wingLIn.rotation.set(0, -fold * 0.55, flapIn - fold * 0.25);
          parts.wingRIn.rotation.set(0, fold * 0.55, -flapIn + fold * 0.25);
        }
        if (parts.wingLOut && parts.wingROut) {
          parts.wingLOut.rotation.set(0, -fold * 0.65, flapOut - 0.12);
          parts.wingROut.rotation.set(0, fold * 0.65, -flapOut + 0.12);
        }

        if (shadowDecal) {
          const gy = getBeachHeight(entry.smoothPos.x, entry.smoothPos.z, layout);
          const alt = Math.max(0, entry.smoothPos.y - gy);
          shadowDecal.position.set(entry.smoothPos.x, gy + 0.55, entry.smoothPos.z);
          if (layout) {
            const n = getBeachNormal(entry.smoothPos.x, entry.smoothPos.z, layout, this._tmpNorm);
            this._tmpVec.set(n.x, n.y, n.z);
            this._qSlope.setFromUnitVectors(UP, this._tmpVec);
            this._qYaw.setFromAxisAngle(UP, entry.smoothYaw);
            shadowDecal.quaternion.copy(this._qSlope).multiply(this._qYaw);
          } else {
            shadowDecal.rotation.y = entry.smoothYaw;
          }
          const scale = Math.max(0.55, 1.85 - alt * 0.007);
          shadowDecal.scale.setScalar(scale);
          shadowDecal.material.opacity = Math.min(0.72, Math.max(0.18, 0.68 - alt * 0.0032));
        }
      } else if (item.role === 'crab') {
        // Terrain-slope alignment + velocity-gated tripod scuttle (stationary crabs STAY STILL!)
        if (layout) {
          const n = getBeachNormal(entry.smoothPos.x, entry.smoothPos.z, layout, this._tmpNorm);
          this._tmpVec.set(n.x, n.y, n.z);
          this._qSlope.setFromUnitVectors(UP, this._tmpVec);
        } else {
          this._qSlope.identity();
        }
        this._qYaw.setFromAxisAngle(UP, entry.smoothYaw);
        const activeMove = Math.min(1, speed / 22);
        entry.gaitPhase += dt * (2.0 + activeMove * 18.0);
        const bodyBob = activeMove * Math.sin(entry.gaitPhase * 2) * 0.22;
        mesh.position.y += bodyBob;
        mesh.quaternion.copy(this._qSlope).multiply(this._qYaw);

        const amp = activeMove * 0.34;
        parts.legsL?.forEach((leg, i) => {
          const ph = entry.gaitPhase + (i % 2 === 0 ? 0 : Math.PI);
          leg.rotation.y = Math.sin(ph) * amp;
          leg.rotation.z = Math.max(0, Math.cos(ph)) * amp * 0.7;
        });
        parts.legsR?.forEach((leg, i) => {
          const ph = entry.gaitPhase + (i % 2 === 0 ? Math.PI : 0);
          leg.rotation.y = Math.sin(ph) * amp;
          leg.rotation.z = -Math.max(0, Math.cos(ph)) * amp * 0.7;
        });
        if (parts.clawL && parts.clawR) {
          const menace = item.state === 'telegraph' || item.state === 'lunge' ? 0.32 : 0.05;
          parts.clawL.rotation.x = -menace - Math.sin(time * 3.2) * 0.05;
          parts.clawR.rotation.x = -menace - Math.cos(time * 3.0) * 0.05;
        }
      } else if (item.role === 'raccoon') {
        if (layout) {
          const n = getBeachNormal(entry.smoothPos.x, entry.smoothPos.z, layout, this._tmpNorm);
          this._tmpVec.set(n.x, n.y, n.z);
          this._qSlope.setFromUnitVectors(UP, this._tmpVec);
        } else {
          this._qSlope.identity();
        }
        this._qYaw.setFromAxisAngle(UP, entry.smoothYaw);
        const activeMove = Math.min(1, speed / 20);
        entry.gaitPhase += dt * (1.8 + activeMove * 9.5);
        const boundPitch = activeMove * Math.sin(entry.gaitPhase) * 0.08;
        this._eulerLocal.set(boundPitch, 0, 0, 'YXZ');
        this._qLocal.setFromEuler(this._eulerLocal);
        mesh.quaternion.copy(this._qSlope).multiply(this._qYaw).multiply(this._qLocal);

        const stride = activeMove * 0.58;
        if (parts.legFL) parts.legFL.rotation.x = Math.sin(entry.gaitPhase) * stride;
        if (parts.legRR) parts.legRR.rotation.x = Math.sin(entry.gaitPhase) * stride;
        if (parts.legFR) parts.legFR.rotation.x = Math.sin(entry.gaitPhase + Math.PI) * stride;
        if (parts.legRL) parts.legRL.rotation.x = Math.sin(entry.gaitPhase + Math.PI) * stride;
        if (parts.head) parts.head.rotation.y = Math.sin(time * 2.4 + item.x * 0.02) * 0.16;
        if (parts.tail) parts.tail.rotation.y = Math.sin(entry.gaitPhase * 0.65) * 0.24;
      } else if (item.role === 'shark') {
        const targetRoll = Math.max(-0.42, Math.min(0.42, -turnRate * 0.22));
        entry.smoothRoll += (targetRoll - entry.smoothRoll) * (1 - Math.exp(-6 * dt));
        mesh.rotation.order = 'YXZ';
        mesh.rotation.set(0, entry.smoothYaw, entry.smoothRoll);

        const speedFactor = Math.max(0.55, Math.min(2.1, speed / 52));
        entry.gaitPhase += dt * (5.2 * speedFactor);
        if (entry.sharkShaderRef?.ref) {
          entry.sharkShaderRef.ref.uniforms.uSwimPhase.value = entry.gaitPhase;
          entry.sharkShaderRef.ref.uniforms.uSwimAmp.value = 0.72 + speedFactor * 0.35;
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
