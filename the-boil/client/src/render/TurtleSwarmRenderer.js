import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { TURTLE_STATE } from '@shared/constants.js';
import { getBeachHeight } from '@shared/terrain.js';

function buildHatchlingGeometry() {
  // Anatomically readable 20× scaled hatchling (~5 units long visually for crisp readability!)
  const parts = [];

  // Domed carapace
  const shell = new THREE.SphereGeometry(1.9, 10, 7);
  shell.scale(1.0, 0.56, 1.32);
  shell.translate(0, 0.8, 0);
  parts.push(shell);

  // Subtle central dorsal ridge
  const ridge = new THREE.BoxGeometry(0.42, 0.34, 3.6);
  ridge.translate(0, 1.68, 0.0);
  parts.push(ridge);

  // Head (+Z forward)
  const head = new THREE.SphereGeometry(0.82, 8, 6);
  head.scale(0.95, 0.78, 1.18);
  head.translate(0, 0.72, 2.72);
  parts.push(head);

  // Long paddle front flippers (signature sea turtle silhouette!)
  const leftFlip = new THREE.BoxGeometry(3.2, 0.24, 0.92);
  leftFlip.rotateY(-0.28);
  leftFlip.translate(-2.35, 0.42, 0.88);
  parts.push(leftFlip);

  const rightFlip = new THREE.BoxGeometry(3.2, 0.24, 0.92);
  rightFlip.rotateY(0.28);
  rightFlip.translate(2.35, 0.42, 0.88);
  parts.push(rightFlip);

  // Rear steering paddles
  const rearL = new THREE.BoxGeometry(1.45, 0.22, 0.85);
  rearL.rotateY(0.35);
  rearL.translate(-1.25, 0.35, -2.05);
  parts.push(rearL);

  const rearR = new THREE.BoxGeometry(1.45, 0.22, 0.85);
  rearR.rotateY(-0.35);
  rearR.translate(1.25, 0.35, -2.05);
  parts.push(rearR);

  // Ensure matching attributes for mergeGeometries
  const clean = parts.map((g) => {
    const nonIdx = g.toNonIndexed();
    nonIdx.deleteAttribute('uv');
    nonIdx.computeVertexNormals();
    return nonIdx;
  });

  const merged = mergeGeometries(clean, false);
  merged.computeVertexNormals();
  return merged;
}

/**
 * Renders up to 1,500 turtles in 1 single GPU InstancedMesh draw call using GPU vertex
 * animation (alternating front flipper crawl, panic scramble, upside-down kicking, swim),
 * plus detailed Hero turtle mesh for the local player & rocking lobby eggs!
 */
export class TurtleSwarmRenderer {
  constructor(scene, maxCount = 1500) {
    this.scene = scene;
    this.maxCount = maxCount;
    this.count = 0;

    this.baseGeo = buildHatchlingGeometry();
    this.animAttr = new THREE.InstancedBufferAttribute(new Float32Array(maxCount * 4), 4);
    this.baseGeo.setAttribute('aAnim', this.animAttr);

    this.mat = new THREE.MeshStandardMaterial({
      color: 0x3b493d,
      roughness: 0.38,
      metalness: 0.08,
    });

    this.mat.onBeforeCompile = (shader) => {
      shader.uniforms.uTime = { value: 0 };
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          /* glsl */ `
          #include <common>
          attribute vec4 aAnim; // x=phase, y=state, z=wetness, w=tint
          varying float vWetness;
          varying float vTint;
          `
        )
        .replace(
          '#include <begin_vertex>',
          /* glsl */ `
          #include <begin_vertex>
          float ph = aAnim.x;
          float st = aAnim.y;
          vWetness = aAnim.z;
          vTint = aAnim.w;

          // GPU Flipper rowing & swim animation!
          bool isFlipper = abs(transformed.x) > 1.35;
          if (isFlipper) {
            float side = sign(transformed.x);
            float amp = (st == 2.0 || st == 4.0) ? 0.06 : (st == 7.0 || st == 8.0) ? 0.55 : 0.36;
            float stroke = sin(ph + (st == 7.0 ? 0.0 : side * 1.4));
            transformed.y += stroke * amp * (abs(transformed.x) - 1.0);
            transformed.z += cos(ph + side * 1.4) * amp * 0.65;
          }
          // Subtle tuck when playing dead
          if (st == 4.0 && transformed.z > 1.8) {
            transformed.z -= 0.75;
          }
          `
        );

      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          /* glsl */ `
          #include <common>
          varying float vWetness;
          varying float vTint;
          `
        )
        .replace(
          '#include <color_fragment>',
          /* glsl */ `
          #include <color_fragment>
          // Subtle carapace melanin tint variation shared identically across AI & Humans!
          vec3 darkOlive = vec3(0.19, 0.24, 0.19);
          vec3 warmSlate = vec3(0.28, 0.26, 0.22);
          vec3 seaTint = mix(darkOlive, warmSlate, vTint);
          diffuseColor.rgb = mix(seaTint * 1.15, seaTint * 0.62, vWetness);
          `
        )
        .replace(
          '#include <roughnessmap_fragment>',
          /* glsl */ `
          #include <roughnessmap_fragment>
          roughnessFactor = mix(0.78, 0.14, vWetness);
          `
        );
      this.shaderRef = shader;
    };

    this.instanced = new THREE.InstancedMesh(this.baseGeo, this.mat, maxCount);
    this.instanced.castShadow = true;
    this.instanced.receiveShadow = true;
    this.instanced.frustumCulled = false;
    this.scene.add(this.instanced);

    // Local Player Hero articulated turtle mesh (visible scutes + glossy eyes + crisp flipper swing)
    this.heroGroup = this._buildHeroMesh();
    this.heroGroup.visible = false;
    this.scene.add(this.heroGroup);

    // Cozy Nest Lobby rocking eggs
    this.lobbyEggsGroup = new THREE.Group();
    this.lobbyEggsGroup.visible = false;
    this.scene.add(this.lobbyEggsGroup);
    this._lobbyEggMeshes = [];

    this._dummy = new THREE.Object3D();
    this._tmpColor = new THREE.Color();
  }

  _buildHeroMesh() {
    const grp = new THREE.Group();
    const shellMat = new THREE.MeshStandardMaterial({ color: 0x354738, roughness: 0.22, metalness: 0.08 });
    const skinMat = new THREE.MeshStandardMaterial({ color: 0x4b5c49, roughness: 0.35 });
    const eyeMat = new THREE.MeshStandardMaterial({ color: 0x090b0d, roughness: 0.06, metalness: 0.2 });

    const shell = new THREE.Mesh(new THREE.SphereGeometry(2.05, 14, 10), shellMat);
    shell.scale.set(1.0, 0.56, 1.34);
    shell.position.y = 0.9;
    shell.castShadow = true;
    grp.add(shell);

    const rim = new THREE.Mesh(new THREE.TorusGeometry(1.9, 0.22, 6, 16), shellMat);
    rim.rotation.x = Math.PI / 2;
    rim.scale.set(1.0, 1.28, 0.7);
    rim.position.y = 0.55;
    grp.add(rim);

    const head = new THREE.Mesh(new THREE.SphereGeometry(0.88, 12, 10), skinMat);
    head.scale.set(0.95, 0.78, 1.2);
    head.position.set(0, 0.85, 2.85);
    head.castShadow = true;
    grp.add(head);

    const eyeL = new THREE.Mesh(new THREE.SphereGeometry(0.2, 8, 6), eyeMat);
    eyeL.position.set(-0.56, 1.08, 3.45);
    const eyeR = eyeL.clone();
    eyeR.position.x = 0.56;
    grp.add(eyeL, eyeR);

    const flipGeo = new THREE.BoxGeometry(3.4, 0.24, 1.0);
    flipGeo.translate(1.5, 0, 0);
    const flipR = new THREE.Mesh(flipGeo, skinMat);
    flipR.position.set(1.1, 0.5, 0.9);
    flipR.castShadow = true;
    const flipL = new THREE.Mesh(flipGeo, skinMat);
    flipL.scale.x = -1;
    flipL.position.set(-1.1, 0.5, 0.9);
    flipL.castShadow = true;
    grp.add(flipL, flipR);

    const rearGeo = new THREE.BoxGeometry(1.5, 0.2, 0.85);
    const rearL = new THREE.Mesh(rearGeo, skinMat);
    rearL.position.set(-1.25, 0.4, -2.1);
    const rearR = new THREE.Mesh(rearGeo, skinMat);
    rearR.position.set(1.25, 0.4, -2.1);
    grp.add(rearL, rearR);

    grp.userData = { head, flipL, flipR, rearL, rearR, shell };
    return grp;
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
    const eggGeo = new THREE.SphereGeometry(5.6, 16, 12);

    const nestLight = new THREE.PointLight(0xffb86c, 4500, 140, 1.5);
    const centerY = layout ? getBeachHeight(nx, nz, layout) : 34;
    nestLight.position.set(nx, centerY + 18, nz - 8);
    this.lobbyEggsGroup.add(nestLight);

    const count = Math.max(1, players.length);
    players.forEach((p, i) => {
      const a = (i / count) * Math.PI * 2;
      const r = count === 1 ? 0 : 14;
      const ex = nx + Math.cos(a) * r;
      const ez = nz + Math.sin(a) * r;
      const ey = (layout ? getBeachHeight(ex, ez, layout) : centerY) + 3.8;
      const mat = new THREE.MeshStandardMaterial({
        color: p.ready ? 0xf6e6c3 : 0xdccbb0,
        emissive: p.ready ? 0x6e4b1e : 0x2a1f14,
        emissiveIntensity: p.ready ? 0.6 : 0.28,
        roughness: 0.72,
      });
      const m = new THREE.Mesh(eggGeo, mat);
      m.position.set(ex, ey, ez);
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
      const amp = m.userData.ready ? 0.22 : 0.05;
      m.rotation.z = Math.sin(time * (m.userData.ready ? 8 : 2.1) + m.userData.phase) * amp;
    }
  }

  /**
   * Sync flat typed-array SwarmEngine buffers into the 1-draw-call GPU InstancedMesh.
   */
  syncFromSwarm(swarm, time, layout, myTurtleId = -1) {
    this.count = swarm.count;
    this.instanced.count = this.count;
    const dummy = this._dummy;
    const attrArr = this.animAttr.array;

    for (let i = 0; i < this.count; i++) {
      const s = swarm.state[i];
      if (i === myTurtleId || s === TURTLE_STATE.DEAD || s === TURTLE_STATE.ESCAPED || s === TURTLE_STATE.EGG) {
        dummy.scale.set(0, 0, 0);
        dummy.position.set(0, -200, 0);
        dummy.updateMatrix();
        this.instanced.setMatrixAt(i, dummy.matrix);
        continue;
      }

      const px = swarm.x[i];
      const pz = swarm.z[i];
      const py = swarm.y[i] || (getBeachHeight(px, pz, layout) + 0.5 + swarm.stackY[i]);
      const yaw = swarm.yaw[i];

      dummy.position.set(px, py, pz);
      dummy.rotation.set(
        s === TURTLE_STATE.DIVE ? 0.3 : 0,
        yaw,
        s === TURTLE_STATE.FLIPPED ? Math.PI + Math.sin(time * 8 + i) * 0.28 : 0
      );
      const sc = 0.88 + (swarm.tint[i] / 255) * 0.24;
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
  }

  /**
   * Update local Hero turtle mesh.
   */
  updateHeroTurtle(actor, time) {
    const show = actor && actor.role === 'turtle' && !actor.dead && !actor.survived && actor.state !== TURTLE_STATE.EGG;
    this.heroGroup.visible = show;
    if (!show) return;

    this.heroGroup.position.set(actor.x, actor.y, actor.z);
    const flipped = actor.state === TURTLE_STATE.FLIPPED;
    this.heroGroup.rotation.set(
      actor.state === TURTLE_STATE.DIVE ? 0.35 : 0,
      actor.yaw,
      flipped ? Math.PI + Math.sin(time * 12) * 0.32 : 0
    );

    const { head, flipL, flipR } = this.heroGroup.userData;
    const moving = actor.state === TURTLE_STATE.CRAWL || actor.state === TURTLE_STATE.SPRINT || actor.state === TURTLE_STATE.SWIM || actor.state === TURTLE_STATE.DIVE;
    const speedMult = actor.state === TURTLE_STATE.SPRINT ? 13 : actor.state === TURTLE_STATE.SWIM ? 10 : 7;
    const swing = moving ? Math.sin(time * speedMult) * 0.55 : flipped ? Math.sin(time * 14) * 0.7 : 0;

    flipL.rotation.y = 0.25 + swing;
    flipR.rotation.y = -0.25 - swing;
    flipL.rotation.z = moving ? Math.cos(time * speedMult) * 0.22 : 0;
    flipR.rotation.z = moving ? -Math.cos(time * speedMult) * 0.22 : 0;
    head.position.z = actor.state === TURTLE_STATE.TUCK ? 1.8 : 2.85;
  }
}
