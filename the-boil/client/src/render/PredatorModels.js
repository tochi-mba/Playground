import * as THREE from 'three';
import { getBeachHeight } from '@shared/terrain.js';

function createSeagullMesh() {
  const grp = new THREE.Group();
  const bodyMat = new THREE.MeshStandardMaterial({ color: 0xdfe4ea, roughness: 0.65 });
  const tipMat = new THREE.MeshStandardMaterial({ color: 0x1e242b, roughness: 0.55 });
  const beakMat = new THREE.MeshStandardMaterial({ color: 0xd98a3c, roughness: 0.45 });

  const body = new THREE.Mesh(new THREE.SphereGeometry(4.2, 10, 8), bodyMat);
  body.scale.set(0.75, 0.68, 1.85);
  body.castShadow = true;
  grp.add(body);

  const head = new THREE.Mesh(new THREE.SphereGeometry(2.6, 8, 6), tipMat);
  head.position.set(0, 1.6, 7.6);
  grp.add(head);

  const beak = new THREE.Mesh(new THREE.ConeGeometry(0.95, 4.4, 6), beakMat);
  beak.rotation.x = Math.PI / 2;
  beak.position.set(0, 1.2, 10.6);
  grp.add(beak);

  // Articulated flapping wings
  const wingGeo = new THREE.BoxGeometry(16, 0.7, 5.2);
  wingGeo.translate(8, 0, 0);
  const wingR = new THREE.Mesh(wingGeo, bodyMat);
  wingR.position.set(2.0, 1.2, 0.5);
  const tipR = new THREE.Mesh(new THREE.BoxGeometry(6.5, 0.6, 4.0), tipMat);
  tipR.position.set(14.5, 0, -0.8);
  wingR.add(tipR);

  const wingL = wingR.clone();
  wingL.scale.x = -1;
  wingL.position.x = -2.0;

  grp.add(wingL, wingR);

  // Ground shadow telegraph decal directly below gull so turtles see incoming dives!
  const shadowDecal = new THREE.Mesh(
    new THREE.CircleGeometry(18, 18).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ color: 0x050910, transparent: true, opacity: 0.34, depthWrite: false })
  );
  grp.userData = { wingL, wingR, shadowDecal, role: 'seagull' };
  return grp;
}

function createGhostCrabMesh(softMode = false) {
  const grp = new THREE.Group();
  const shellMat = new THREE.MeshStandardMaterial({
    color: softMode ? 0xcfb99a : 0xdccbb2,
    emissive: 0x241d15,
    emissiveIntensity: 0.25,
    roughness: softMode ? 0.65 : 0.24,
  });
  const eyeMat = new THREE.MeshStandardMaterial({ color: 0x0c0e11, roughness: 0.08 });

  const carapace = new THREE.Mesh(new THREE.SphereGeometry(5.5, 12, 8), shellMat);
  carapace.scale.set(1.35, softMode ? 0.85 : 0.62, 0.92);
  carapace.position.y = 2.6;
  carapace.castShadow = true;
  grp.add(carapace);

  // Glossy vertical eyestalks
  const stalkL = new THREE.Mesh(new THREE.CylinderGeometry(0.35, 0.35, softMode ? 1.8 : 4.2, 6), shellMat);
  stalkL.position.set(-2.4, softMode ? 5.2 : 6.0, 2.2);
  const eyeL = new THREE.Mesh(new THREE.SphereGeometry(0.68, 6, 6), eyeMat);
  eyeL.position.y = softMode ? 1.0 : 2.1;
  stalkL.add(eyeL);
  const stalkR = stalkL.clone();
  stalkR.position.x = 2.4;
  grp.add(stalkL, stalkR);

  // Claws
  const clawL = new THREE.Mesh(new THREE.SphereGeometry(softMode ? 2.2 : 2.4, 8, 6), shellMat);
  clawL.scale.set(1.2, 0.75, 1.45);
  clawL.position.set(-6.5, 2.4, 5.2);
  const clawR = clawL.clone();
  clawR.position.x = 6.5;
  clawR.scale.set(0.95, 0.7, 1.25);
  grp.add(clawL, clawR);

  const legs = [];
  if (!softMode) {
    const legGeo = new THREE.BoxGeometry(7.2, 0.5, 0.6);
    for (let side of [-1, 1]) {
      for (let i = 0; i < 4; i++) {
        const leg = new THREE.Mesh(legGeo, shellMat);
        leg.position.set(side * 8.2, 1.5, -2.5 + i * 1.9);
        leg.rotation.z = side * -0.32;
        grp.add(leg);
        legs.push(leg);
      }
    }
  }
  grp.userData = { legs, clawL, clawR, role: 'crab', softMode };
  return grp;
}

function createRaccoonMesh() {
  const grp = new THREE.Group();
  const furMat = new THREE.MeshStandardMaterial({ color: 0x5c5b59, roughness: 0.92 });
  const darkMat = new THREE.MeshStandardMaterial({ color: 0x1b1d20, roughness: 0.85 });

  const body = new THREE.Mesh(new THREE.SphereGeometry(7.5, 12, 8), furMat);
  body.scale.set(0.92, 0.76, 1.45);
  body.position.y = 5.6;
  body.castShadow = true;
  grp.add(body);

  const head = new THREE.Mesh(new THREE.SphereGeometry(4.4, 10, 8), furMat);
  head.position.set(0, 7.6, 10.6);
  grp.add(head);

  // Iconic bandit mask
  const mask = new THREE.Mesh(new THREE.BoxGeometry(7.6, 1.8, 3.2), darkMat);
  mask.position.set(0, 7.9, 13.0);
  grp.add(mask);

  const earL = new THREE.Mesh(new THREE.ConeGeometry(1.5, 3.2, 5), darkMat);
  earL.position.set(-2.6, 11.4, 10.2);
  const earR = earL.clone();
  earR.position.x = 2.6;
  grp.add(earL, earR);

  // Ringed tail
  const tail = new THREE.Mesh(new THREE.CylinderGeometry(1.8, 2.8, 12, 7), furMat);
  tail.rotation.x = Math.PI * 0.42;
  tail.position.set(0, 6.2, -14);
  grp.add(tail);

  grp.userData = { tail, role: 'raccoon' };
  return grp;
}

function createSharkMesh() {
  const grp = new THREE.Group();
  const bodyMat = new THREE.MeshStandardMaterial({ color: 0x3b4852, roughness: 0.25, metalness: 0.15 });
  const tipMat = new THREE.MeshStandardMaterial({ color: 0x111519, roughness: 0.35 });

  const body = new THREE.Mesh(new THREE.ConeGeometry(5.8, 34, 9), bodyMat);
  body.rotation.x = Math.PI / 2;
  body.position.y = 0;
  grp.add(body);

  // Iconic blacktip dorsal fin slicing above foam!
  const dorsal = new THREE.Mesh(new THREE.ConeGeometry(2.6, 13, 5), tipMat);
  dorsal.position.set(0, 7.4, 0.5);
  dorsal.rotation.x = -0.35;
  grp.add(dorsal);

  const tail = new THREE.Mesh(new THREE.BoxGeometry(1.1, 10, 7), tipMat);
  tail.position.set(0, 1.5, -16);
  grp.add(tail);

  grp.userData = { tail, role: 'shark' };
  return grp;
}

function createSeaLionMesh() {
  const grp = new THREE.Group();
  const mat = new THREE.MeshStandardMaterial({ color: 0x453b34, roughness: 0.28, metalness: 0.12 });

  const body = new THREE.Mesh(new THREE.SphereGeometry(14, 14, 10), mat);
  body.scale.set(0.95, 0.62, 1.85);
  body.position.y = 6;
  body.castShadow = true;
  grp.add(body);

  const head = new THREE.Mesh(new THREE.SphereGeometry(6.5, 10, 8), mat);
  head.position.set(0, 9.5, 21);
  grp.add(head);

  const flipL = new THREE.Mesh(new THREE.BoxGeometry(12, 1.6, 6), mat);
  flipL.position.set(-14, 2.5, 6);
  flipL.rotation.z = -0.3;
  const flipR = flipL.clone();
  flipR.position.x = 14;
  flipR.rotation.z = 0.3;
  grp.add(flipL, flipR);

  grp.userData = { head };
  return grp;
}

/**
 * Manages all human + AI predator meshes, seagull shadow decals, Soft Crab accessibility toggle,
 * and the snoozing Galápagos Sea Lion / Monk Seal giant!
 */
export class PredatorModels {
  constructor(scene) {
    this.scene = scene;
    this.entities = new Map(); // id -> { mesh, shadowDecal?, role, softMode }
    this.softCrab = false;
    this.seaLion = createSeaLionMesh();
    this.scene.add(this.seaLion);
  }

  setSoftCrab(enabled) {
    if (this.softCrab === enabled) return;
    this.softCrab = enabled;
    // Rebuild crab meshes seamlessly with exact same coordinates!
    for (const [id, entry] of this.entities.entries()) {
      if (entry.role === 'crab') {
        this.scene.remove(entry.mesh);
        const mesh = createGhostCrabMesh(enabled);
        this.scene.add(mesh);
        this.entities.set(id, { mesh, role: 'crab', softMode: enabled });
      }
    }
  }

  sync(list, time, layout, hideLocalId = null) {
    const aliveIds = new Set();

    for (const item of list) {
      aliveIds.add(item.id);
      let entry = this.entities.get(item.id);
      if (!entry || entry.role !== item.role) {
        if (entry) {
          this.scene.remove(entry.mesh);
          if (entry.shadowDecal) this.scene.remove(entry.shadowDecal);
        }
        let mesh;
        if (item.role === 'seagull') mesh = createSeagullMesh();
        else if (item.role === 'crab') mesh = createGhostCrabMesh(this.softCrab);
        else if (item.role === 'raccoon') mesh = createRaccoonMesh();
        else mesh = createSharkMesh();
        this.scene.add(mesh);
        let shadowDecal = null;
        if (mesh.userData.shadowDecal) {
          shadowDecal = mesh.userData.shadowDecal;
          this.scene.add(shadowDecal);
        }
        entry = { mesh, shadowDecal, role: item.role };
        this.entities.set(item.id, entry);
      }

      const { mesh, shadowDecal } = entry;
      mesh.visible = item.id !== hideLocalId || item.role !== 'crab' || !item.burrowed;
      mesh.position.set(item.x, item.y, item.z);
      mesh.rotation.y = item.yaw || 0;

      if (item.role === 'seagull') {
        const flap = Math.sin(time * 6.5 + item.x * 0.02) * 0.42;
        mesh.userData.wingL.rotation.z = flap;
        mesh.userData.wingR.rotation.z = -flap;
        if (shadowDecal) {
          const gy = getBeachHeight(item.x, item.z, layout) + 0.8;
          shadowDecal.position.set(item.x, gy, item.z);
          const s = Math.max(0.45, 1.8 - Math.max(0, item.y - gy) * 0.008);
          shadowDecal.scale.setScalar(s);
        }
      } else if (item.role === 'crab' && mesh.userData.legs) {
        mesh.userData.legs.forEach((leg, i) => {
          leg.rotation.y = Math.sin(time * 18 + i * 1.4) * 0.25;
        });
      } else if (item.role === 'shark' && mesh.userData.tail) {
        mesh.userData.tail.rotation.y = Math.sin(time * 9 + item.x * 0.04) * 0.35;
      } else if (item.role === 'raccoon' && mesh.userData.tail) {
        mesh.userData.tail.rotation.y = Math.sin(time * 4 + item.z * 0.02) * 0.25;
      }
    }

    // Prune stale entities
    for (const [id, entry] of this.entities.entries()) {
      if (!aliveIds.has(id)) {
        this.scene.remove(entry.mesh);
        if (entry.shadowDecal) this.scene.remove(entry.shadowDecal);
        this.entities.delete(id);
      }
    }
  }

  updateSeaLion(sl, time) {
    if (!sl) return;
    this.seaLion.position.set(sl.x, sl.y - 3.5, sl.z);
    this.seaLion.rotation.y = 0.45 + (sl.awake ? Math.sin(time * 2.5) * 0.18 : 0);
    this.seaLion.userData.head.position.y = sl.awake ? 16 + Math.abs(Math.sin(time * 7)) * 2.5 : 9.5 + Math.sin(time * 1.2) * 0.6;
  }
}
