import * as THREE from 'three';

/**
 * Cinematic subterranean hatching sequence:
 * Wraps the camera inside a dimpled, creased translucent leathery sea-turtle eggshell with
 * backlit moonlight subsurface scattering, jagged tearing seam flaps, moist nest-chamber rim,
 * gravity-driven tumbling soft sand grains, and a smooth 0.9s burst-out peel-away after hatching!
 */
export class EggHatchSequence {
  constructor(scene, assets = null) {
    this.scene = scene;
    this.assets = assets;
    this.group = new THREE.Group();
    this.group.visible = false;
    this.scene.add(this.group);

    this._lastTime = 0;
    this._lastProgress = 0;
    this._burstOut = 0; // 0 during egg, animates 0 -> 1 over 0.9s right after breaking free!
    this._wasActive = false;
    this._anchorPos = new THREE.Vector3();

    this._buildMembraneFlaps();
    this._buildSiblingClutch();
    this._buildTumblingSand();
  }

  _buildSiblingClutch() {
    // Cozy ring of packed sibling sea-turtle eggs nestled right around the bottom of the dark sand chamber!
    const geo = new THREE.SphereGeometry(2.1, 14, 10);
    const pos = geo.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const vx = pos.getX(i), vy = pos.getY(i), vz = pos.getZ(i);
      const d = 1.0 + 0.04 * Math.sin(vx * 1.4 + vy * 1.3);
      pos.setXYZ(i, vx * d, vy * d * 0.92, vz * d);
    }
    geo.computeVertexNormals();
    this.siblingMat = new THREE.MeshStandardMaterial({
      color: 0xdccdb0,
      emissive: 0x2e2112,
      emissiveIntensity: 0.35,
      roughness: 0.82,
      transparent: true,
      opacity: 0.95,
    });
    this.siblingGroup = new THREE.Group();
    const offsets = [
      [-6.8, -3.2, 5.4],
      [6.6, -3.1, 5.8],
      [-4.2, -3.8, 8.8],
      [4.5, -3.6, 8.6],
      [0.4, -4.1, 9.6],
      [-8.5, -2.5, 1.8],
      [8.2, -2.6, 2.2],
    ];
    for (let i = 0; i < offsets.length; i++) {
      const m = new THREE.Mesh(geo, this.siblingMat);
      m.position.set(offsets[i][0], offsets[i][1], offsets[i][2]);
      m.rotation.set(i * 0.6, i * 1.1, i * 0.4);
      this.siblingGroup.add(m);
    }
    this.group.add(this.siblingGroup);
  }

  setAssets(assets) {
    this.assets = assets;
    const tex = assets?.textures || {};
    if (this.shellMat) {
      if (tex.eggshellAlbedo) this.shellMat.uniforms.uAlbedo.value = tex.eggshellAlbedo;
      if (tex.eggshellNormal) this.shellMat.uniforms.uNormal.value = tex.eggshellNormal;
      if (tex.eggshellTransmittance) this.shellMat.uniforms.uTrans.value = tex.eggshellTransmittance;
      this.shellMat.uniforms.uHasTex.value = tex.eggshellAlbedo ? 1.0 : 0.0;
    }
    if (this.grainMat && tex.particleSand) {
      this.grainMat.map = tex.particleSand;
      this.grainMat.needsUpdate = true;
    }
  }

  _makeJaggedShellHalf(isLeft) {
    const phiStart = isLeft ? Math.PI * 0.50 : -Math.PI * 0.50;
    const geo = new THREE.SphereGeometry(5.6, 28, 22, phiStart, Math.PI, 0, Math.PI);
    const pos = geo.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      let x = pos.getX(i);
      let y = pos.getY(i);
      let z = pos.getZ(i);
      const r = Math.hypot(x, y, z) || 1;
      const nx = x / r;
      const ny = y / r;
      const nz = z / r;

      // Soft organic dimples & creases in leathery sea-turtle eggshell
      const dimple = Math.sin(ny * 10.0 + nz * 7.0) * Math.cos(nx * 9.0) * 0.22;
      // Jagged organic tear line along the front vertical seam (z > 0, x near 0)!
      const seamFactor = Math.max(0, 1.0 - Math.abs(nx) * 4.5) * Math.max(0, nz);
      const tearZig = (Math.sin(ny * 22.0) * 0.34 + Math.cos(ny * 39.0) * 0.18) * seamFactor;
      const curlOut = seamFactor * 0.24;

      x += nx * dimple + (isLeft ? -1 : 1) * (tearZig + curlOut);
      y += ny * dimple;
      z += nz * dimple;
      pos.setXYZ(i, x, y, z);
    }
    geo.computeVertexNormals();
    return geo;
  }

  _buildMembraneFlaps() {
    const tex = this.assets?.textures || {};
    this.shellMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      uniforms: {
        uTime: { value: 0 },
        uProgress: { value: 0 },
        uOpacity: { value: 0.96 },
        uAlbedo: { value: tex.eggshellAlbedo || null },
        uNormal: { value: tex.eggshellNormal || null },
        uTrans: { value: tex.eggshellTransmittance || null },
        uHasTex: { value: tex.eggshellAlbedo ? 1.0 : 0.0 },
      },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        varying vec3 vNormal;
        varying vec3 vLocalPos;
        void main() {
          vUv = uv;
          vLocalPos = position;
          vNormal = normalize(normalMatrix * normal);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        uniform float uProgress;
        uniform float uOpacity;
        uniform sampler2D uAlbedo;
        uniform sampler2D uNormal;
        uniform sampler2D uTrans;
        uniform float uHasTex;

        varying vec2 vUv;
        varying vec3 vNormal;
        varying vec3 vLocalPos;

        void main() {
          vec2 uv = vUv * vec2(2.2, 1.8);
          vec3 base = vec3(0.84, 0.77, 0.65);
          float trans = 0.68;
          vec3 nPert = vec3(0.0, 0.0, 1.0);

          if (uHasTex > 0.5) {
            base = texture2D(uAlbedo, uv).rgb;
            trans = texture2D(uTrans, uv).r;
            nPert = texture2D(uNormal, uv).xyz * 2.0 - 1.0;
          }

          // Top moonlight filtering softly downward + forward through thin parchment membrane!
          float topMask = smoothstep(-2.5, 4.5, vLocalPos.y);
          float frontSlit = smoothstep(-1.0, 5.2, vLocalPos.z);

          // Warm amber subterranean nest glow shifting toward silvery coastal moonlight as cracks widen!
          vec3 warmSSS = vec3(0.76, 0.48, 0.24) * (0.45 + trans * 0.65);
          vec3 moonSSS = vec3(0.70, 0.84, 1.00) * (0.35 + trans * 0.85);
          vec3 lightTint = mix(warmSSS, moonSSS, clamp(uProgress * 0.85 + topMask * 0.35, 0.0, 1.0));

          // Organic backlit vein luminance + darkened sand-crusted bottom chamber wall
          float sandBottom = smoothstep(-4.8, -0.8, vLocalPos.y);
          vec3 col = base * lightTint * (0.36 + 0.64 * sandBottom) * (0.68 + 0.42 * frontSlit);
          // Bright crisp rim catchlight along tearing parchment edges!
          float edgeRim = smoothstep(1.6, 0.0, abs(vLocalPos.x)) * smoothstep(1.0, 5.0, vLocalPos.z);
          col += vec3(0.95, 0.90, 0.80) * edgeRim * (0.28 + uProgress * 0.65);
          // Subtle dimple shading from normal map
          col *= (0.86 + nPert.y * 0.16 + nPert.x * 0.10);

          gl_FragColor = vec4(col, uOpacity);
        }
      `,
    });

    this.leftHalf = new THREE.Mesh(this._makeJaggedShellHalf(true), this.shellMat);
    this.rightHalf = new THREE.Mesh(this._makeJaggedShellHalf(false), this.shellMat);
    this.group.add(this.leftHalf, this.rightHalf);

    // Subtle warm subterranean chamber glow fading into cool moonlight
    this.eggLight = new THREE.PointLight(0xffbe7a, 45, 32);
    this.eggLight.position.set(0, 3.5, 4.0);
    this.group.add(this.eggLight);
  }

  _buildTumblingSand() {
    this._grainCount = 96;
    this._gPos = new Float32Array(this._grainCount * 3);
    this._gVel = new Float32Array(this._grainCount * 3);
    for (let i = 0; i < this._grainCount; i++) {
      this._resetGrain(i, true);
    }
    this._grainGeo = new THREE.BufferGeometry();
    this._grainGeo.setAttribute('position', new THREE.BufferAttribute(this._gPos, 3));
    this.grainMat = new THREE.PointsMaterial({
      color: 0xe6d3b3,
      map: this.assets?.textures?.particleSand || null,
      size: 0.72,
      transparent: true,
      opacity: 0.85,
      depthWrite: false,
    });
    this.grains = new THREE.Points(this._grainGeo, this.grainMat);
    this.group.add(this.grains);
  }

  _resetGrain(i, spreadY = false) {
    const k = i * 3;
    this._gPos[k] = (Math.random() - 0.5) * 9.5;
    this._gPos[k + 1] = spreadY ? (Math.random() - 0.2) * 14 : 6.5 + Math.random() * 3.5;
    this._gPos[k + 2] = 3.2 + Math.random() * 7.2;
    this._gVel[k] = (Math.random() - 0.5) * 3.5;
    this._gVel[k + 1] = -4.5 - Math.random() * 8.0;
    this._gVel[k + 2] = (Math.random() - 0.5) * 2.5;
  }

  update(actor, progress, time, frameDt = null) {
    const dt =
      Number.isFinite(frameDt) && frameDt > 0
        ? Math.min(0.08, frameDt)
        : this._lastTime > 0
          ? Math.min(0.08, Math.max(0.001, time - this._lastTime))
          : 1 / 60;
    this._lastTime = time;

    const inEgg = Boolean(actor && actor.role === 'turtle' && actor.state === 0 && progress < 1);
    if (inEgg) {
      this._wasActive = true;
      this._burstOut = 0;
      this._anchorPos.set(actor.x, actor.y + 3.8, actor.z - 0.8);
    } else if (this._wasActive) {
      // Smooth 0.9s burst-open & dissolve instead of jarring 1-frame disappearance!
      this._burstOut = Math.min(1, this._burstOut + dt / 0.9);
      if (this._burstOut >= 1) this._wasActive = false;
    }

    const visible = inEgg || this._wasActive;
    this.group.visible = visible;
    if (!visible) return;

    const effProg = inEgg ? progress : 1.0 + this._burstOut * 1.15;
    const tapImpulse = inEgg && progress > this._lastProgress + 0.05 ? 1.0 : 0.0;
    this._lastProgress = progress;

    this.group.position.copy(this._anchorPos);
    const wobble = Math.sin(time * 10.5) * (0.03 + Math.min(1, effProg) * 0.11);
    const openAngle = Math.pow(Math.min(1.8, effProg), 1.25) * 1.28;

    this.leftHalf.rotation.set(0.08 * effProg, -openAngle - wobble * 0.4, wobble + effProg * 0.22);
    this.rightHalf.rotation.set(0.08 * effProg, openAngle + wobble * 0.4, -wobble - effProg * 0.22);
    this.leftHalf.position.x = -effProg * 1.4;
    this.rightHalf.position.x = effProg * 1.4;

    const fade = inEgg ? Math.max(0.45, 0.96 - progress * 0.35) : Math.max(0, (1 - this._burstOut) * 0.65);
    this.shellMat.uniforms.uTime.value = time;
    this.shellMat.uniforms.uProgress.value = Math.min(1, effProg);
    this.shellMat.uniforms.uOpacity.value = fade;
    this.eggLight.intensity = 45 * fade;
    if (this.siblingMat) {
      this.siblingMat.opacity = fade;
      this.siblingGroup.visible = fade > 0.04;
    }

    // Update cascading sand grains pouring through widening upper shell crack
    const rainBoost = 1.0 + effProg * 1.6 + tapImpulse * 3.0;
    for (let i = 0; i < this._grainCount; i++) {
      const k = i * 3;
      this._gVel[k + 1] -= 22.0 * dt;
      this._gPos[k] += this._gVel[k] * dt;
      this._gPos[k + 1] += this._gVel[k + 1] * dt * rainBoost;
      this._gPos[k + 2] += this._gVel[k + 2] * dt;
      if (this._gPos[k + 1] < -8.0 && inEgg) {
        this._resetGrain(i, false);
      }
    }
    this._grainGeo.attributes.position.needsUpdate = true;
    this.grainMat.opacity = fade * 0.88;
  }
}
