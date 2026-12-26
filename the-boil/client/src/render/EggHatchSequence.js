import * as THREE from 'three';

/**
 * Opening translucent leathery eggshell dome wrapping the player camera at 0:00.
 * Moonlight filters through amber parchment SSS; wiggling cracks open flaps revealing the beach!
 */
export class EggHatchSequence {
  constructor(scene) {
    this.scene = scene;
    this.group = new THREE.Group();
    this.group.visible = false;
    this.scene.add(this.group);

    this.shellMat = new THREE.MeshStandardMaterial({
      color: 0xe6d3af,
      emissive: 0x614424,
      emissiveIntensity: 0.55,
      roughness: 0.78,
      metalness: 0.0,
      transparent: true,
      opacity: 0.94,
      side: THREE.DoubleSide,
    });

    // Two hinged halves that peel apart smoothly (no rigidbody shard camera explosions!)
    const leftGeo = new THREE.SphereGeometry(12, 16, 12, Math.PI * 0.52, Math.PI * 0.96, 0, Math.PI);
    const rightGeo = new THREE.SphereGeometry(12, 16, 12, -Math.PI * 0.48, Math.PI * 0.96, 0, Math.PI);
    this.leftHalf = new THREE.Mesh(leftGeo, this.shellMat);
    this.rightHalf = new THREE.Mesh(rightGeo, this.shellMat);
    this.group.add(this.leftHalf, this.rightHalf);

    // Subtle warm egg-membrane rim light
    this.eggLight = new THREE.PointLight(0xffb970, 80, 40);
    this.group.add(this.eggLight);

    // Tiny tumbling sand grain sparkles as the shell tears open
    const grainGeo = new THREE.BufferGeometry();
    const count = 48;
    const positions = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      positions[i * 3] = (Math.random() - 0.5) * 18;
      positions[i * 3 + 1] = (Math.random() - 0.5) * 14;
      positions[i * 3 + 2] = 4 + Math.random() * 8;
    }
    grainGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    this.grains = new THREE.Points(
      grainGeo,
      new THREE.PointsMaterial({ color: 0xe2cfa9, size: 0.35, transparent: true, opacity: 0.85 })
    );
    this.group.add(this.grains);
  }

  update(actor, progress, time) {
    const active = actor && actor.role === 'turtle' && actor.state === 0 && progress < 1;
    this.group.visible = active;
    if (!active) return;

    this.group.position.set(actor.x, actor.y + 3.0, actor.z);
    const wobble = Math.sin(time * 9.0) * (0.04 + progress * 0.14);
    this.leftHalf.rotation.set(0, -progress * 1.15 - wobble * 0.5, wobble);
    this.rightHalf.rotation.set(0, progress * 1.15 + wobble * 0.5, -wobble);
    this.shellMat.opacity = Math.max(0.08, 0.94 - progress * 0.72);
    this.eggLight.intensity = 75 * (1 - progress * 0.5);
    this.grains.position.y = -progress * 5.0;
  }
}
