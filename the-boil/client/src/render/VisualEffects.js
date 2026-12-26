import * as THREE from 'three';
import { getBeachHeight } from '@shared/terrain.js';

/**
 * Expanding sand-vibration voice/chirp rings (for predators & Deaf/HoH parity),
 * flipper sand-spray particle bursts, and sense sonar pings.
 */
export class VisualEffects {
  constructor(scene) {
    this.scene = scene;
    this.ripples = [];
    this.bursts = [];
    this.ringGeo = new THREE.RingGeometry(0.84, 1.0, 32).rotateX(-Math.PI / 2);
  }

  spawnRipple(x, z, maxRadius, color = 0xffb35c, layout = null) {
    const mat = new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity: 0.78,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(this.ringGeo, mat);
    mesh.position.set(x, (layout ? getBeachHeight(x, z, layout) : 0) + 1.6, z);
    mesh.scale.setScalar(4);
    this.scene.add(mesh);
    this.ripples.push({ mesh, mat, age: 0, dur: 1.5, maxRadius });
  }

  spawnSandPuff(x, y, z, color = 0xdccbb0, count = 12) {
    const geo = new THREE.BufferGeometry();
    const pos = new Float32Array(count * 3);
    const vel = [];
    for (let i = 0; i < count; i++) {
      pos[i * 3] = x;
      pos[i * 3 + 1] = y;
      pos[i * 3 + 2] = z;
      const a = Math.random() * Math.PI * 2;
      const s = 10 + Math.random() * 24;
      vel.push({ x: Math.cos(a) * s, y: 18 + Math.random() * 26, z: Math.sin(a) * s });
    }
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    const mat = new THREE.PointsMaterial({ color, size: 2.2, transparent: true, opacity: 0.85 });
    const pts = new THREE.Points(geo, mat);
    this.scene.add(pts);
    this.bursts.push({ pts, geo, mat, vel, age: 0, dur: 0.85 });
  }

  update(dt) {
    for (let i = this.ripples.length - 1; i >= 0; i--) {
      const r = this.ripples[i];
      r.age += dt;
      const t = r.age / r.dur;
      if (t >= 1) {
        this.scene.remove(r.mesh);
        r.mat.dispose();
        this.ripples.splice(i, 1);
      } else {
        r.mesh.scale.setScalar(4 + t * r.maxRadius);
        r.mat.opacity = (1 - t) * 0.72;
      }
    }

    for (let i = this.bursts.length - 1; i >= 0; i--) {
      const b = this.bursts[i];
      b.age += dt;
      const t = b.age / b.dur;
      if (t >= 1) {
        this.scene.remove(b.pts);
        b.geo.dispose();
        b.mat.dispose();
        this.bursts.splice(i, 1);
      } else {
        const arr = b.geo.attributes.position.array;
        for (let k = 0; k < b.vel.length; k++) {
          b.vel[k].y -= 85 * dt;
          arr[k * 3] += b.vel[k].x * dt;
          arr[k * 3 + 1] += b.vel[k].y * dt;
          arr[k * 3 + 2] += b.vel[k].z * dt;
        }
        b.geo.attributes.position.needsUpdate = true;
        b.mat.opacity = 1 - t;
      }
    }
  }
}
