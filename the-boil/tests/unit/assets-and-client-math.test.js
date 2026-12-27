import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { TURTLE_STATE } from '../../shared/constants.js';
import { generateBeachLayout } from '../../shared/terrain.js';
import { SwarmEngine } from '../../shared/swarmMath.js';
import { TurtleSwarmRenderer } from '../../client/src/render/TurtleSwarmRenderer.js';
import { PredatorModels } from '../../client/src/render/PredatorModels.js';
import {
  InputManager,
  applyRadialDeadzone,
  detectGamepadType,
  readGamepadAxes,
  selectActiveGamepad,
} from '../../client/src/input/InputManager.js';
import { VoiceManager } from '../../client/src/audio/VoiceManager.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, '../../client/public');

function parseGlbJson(filepath) {
  const buf = fs.readFileSync(filepath);
  assert.equal(buf.subarray(0, 4).toString('ascii'), 'glTF', `${path.basename(filepath)} invalid GLB magic`);
  assert.equal(buf.readUInt32LE(4), 2, `${path.basename(filepath)} must be glTF v2`);
  const jsonLen = buf.readUInt32LE(12);
  const jsonType = buf.readUInt32LE(16);
  assert.equal(jsonType, 0x4e4f534a, 'First GLB chunk must be JSON');
  return JSON.parse(buf.subarray(20, 20 + jsonLen).toString('utf8'));
}

function readPngHeader(filepath) {
  const buf = fs.readFileSync(filepath);
  assert.equal(buf.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', `${path.basename(filepath)} invalid PNG signature`);
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

describe('Blender 5.3 sculpted GLB models, PBR textures & headless Three.js renderer math', () => {
  it('renders the outer faces of each hatchling body part', async () => {
    const bytes = fs.readFileSync(path.join(PUBLIC_DIR, 'models/hatchling_hero.glb'));
    const { scene } = await new GLTFLoader().parseAsync(
      bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), ''
    );
    // Reversed triangle winding gives negative signed volume and a hollow shell.
    scene.traverse(mesh => {
      if (!mesh.isMesh) return;
      const { index, attributes } = mesh.geometry;
      const a = new THREE.Vector3();
      const b = new THREE.Vector3();
      const c = new THREE.Vector3();
      let volume = 0;
      for (let i = 0; i < index.count; i += 3) {
        a.fromBufferAttribute(attributes.position, index.getX(i));
        b.fromBufferAttribute(attributes.position, index.getX(i + 1));
        c.fromBufferAttribute(attributes.position, index.getX(i + 2));
        volume += a.dot(b.cross(c)) / 6;
      }
      assert.ok(volume > 0, mesh.name + ' has inward-facing triangles');
    });
  });

  it('validates all 14 Blender .glb assets have expected anatomical nodes, normals, UVs, and vertex colors', () => {
    const expectations = {
      'hatchling_hero.glb': ['Carapace', 'Head', 'FlipperFL', 'FlipperFR', 'FlipperRL', 'FlipperRR', 'Tail'],
      'hatchling_swarm.glb': ['HatchlingSwarm'],
      'predator_gull.glb': ['Body', 'Legs', 'Tail', 'WingL_Inner', 'WingL_Outer', 'WingR_Inner', 'WingR_Outer'],
      'predator_crab.glb': ['Carapace', 'ClawL', 'ClawR', 'LegL0', 'LegR3'],
      'predator_crab_soft.glb': ['Carapace', 'ClawL', 'ClawR', 'LegL0', 'LegR2'],
      'predator_raccoon.glb': ['Body', 'Head', 'Tail', 'LegFL', 'LegFR', 'LegRL', 'LegRR'],
      'predator_shark.glb': ['Shark'],
      'sealion.glb': ['Body', 'NeckHead', 'FlipperL', 'FlipperR'],
      'driftwood.glb': ['Driftwood'],
      'rock_coastal.glb': ['CoastalRock'],
      'eggshell_half.glb': ['EggshellHalf'],
      'lantern_post.glb': ['TimberPost', 'LanternFixture'],
      'seaweed_clump.glb': ['SeaweedClump'],
      'beach_mine.glb': ['BeachMine'],
    };

    for (const [file, requiredNodes] of Object.entries(expectations)) {
      const fullPath = path.join(PUBLIC_DIR, 'models', file);
      assert.ok(fs.existsSync(fullPath), `Missing Blender GLB: ${file}`);
      const gltf = parseGlbJson(fullPath);
      const nodeNames = new Set((gltf.nodes || []).map((n) => n.name));
      for (const req of requiredNodes) {
        assert.ok(nodeNames.has(req), `${file} missing expected anatomical node "${req}"`);
      }
      // Verify every mesh primitive has POSITION and NORMAL
      for (const mesh of gltf.meshes || []) {
        for (const prim of mesh.primitives || []) {
          assert.ok(prim.attributes.POSITION !== undefined, `${file} missing POSITION`);
          assert.ok(prim.attributes.NORMAL !== undefined, `${file} missing NORMAL`);
        }
      }
    }

    // Verify GPU-animated swarm turtle & shark carry TEXCOORD_1 (UVAnim weights) and COLOR_0!
    for (const animatedFile of ['hatchling_swarm.glb', 'predator_shark.glb']) {
      const gltf = parseGlbJson(path.join(PUBLIC_DIR, 'models', animatedFile));
      const attrs = gltf.meshes[0].primitives[0].attributes;
      assert.ok(attrs.TEXCOORD_1 !== undefined, `${animatedFile} missing TEXCOORD_1 animation weights`);
      assert.ok(attrs.COLOR_0 !== undefined, `${animatedFile} missing COLOR_0 anatomical vertex colors`);
    }
  });

  it('validates all 18 seamless PBR PNG textures exist with expected resolutions', () => {
    const expectedDims = {
      'sand_albedo.png': [1024, 1024],
      'sand_normal.png': [1024, 1024],
      'sand_roughness.png': [1024, 1024],
      'turtle_normal.png': [512, 512],
      'turtle_roughness.png': [512, 512],
      'foam_lace.png': [512, 512],
      'driftwood_albedo.png': [512, 512],
      'driftwood_normal.png': [512, 512],
      'driftwood_roughness.png': [512, 512],
      'rock_albedo.png': [512, 512],
      'rock_normal.png': [512, 512],
      'rock_roughness.png': [512, 512],
      'eggshell_albedo.png': [512, 512],
      'eggshell_normal.png': [512, 512],
      'eggshell_transmittance.png': [512, 512],
      'particle_sand.png': [128, 128],
      'particle_mist.png': [128, 128],
      'shadow_gull.png': [256, 256],
    };
    for (const [file, [w, h]] of Object.entries(expectedDims)) {
      const fullPath = path.join(PUBLIC_DIR, 'textures', file);
      assert.ok(fs.existsSync(fullPath), `Missing PBR texture: ${file}`);
      const dims = readPngHeader(fullPath);
      assert.equal(dims.width, w, `${file} width mismatch`);
      assert.equal(dims.height, h, `${file} height mismatch`);
    }
  });

  it('runs headless Three.js TurtleSwarmRenderer & PredatorModels without NaN matrices or scene leaks', () => {
    const scene = new THREE.Scene();
    const layout = generateBeachLayout(1337, 'florida_moonlight');
    const swarm = new SwarmEngine(30);
    swarm.init(30, 1337, layout, [0]);
    swarm.state[2] = TURTLE_STATE.FLIPPED;
    swarm.state[3] = TURTLE_STATE.DEAD;

    const renderer = new TurtleSwarmRenderer(scene, 30);
    renderer.syncFromSwarm(swarm, 1.5, layout, 0);

    const m = new THREE.Matrix4();
    const pos = new THREE.Vector3();
    const quat = new THREE.Quaternion();
    const scl = new THREE.Vector3();

    // Local human turtle (id 0) and dead turtle (id 3) hidden cleanly (zeroed basis & y=-200)
    renderer.instanced.getMatrixAt(0, m);
    m.decompose(pos, quat, scl);
    assert.equal(m.elements[0], 0);
    assert.equal(pos.y, -200);

    // Flipped turtle (id 2) sits cleanly elevated above sand with valid finite quaternion
    renderer.instanced.getMatrixAt(2, m);
    m.decompose(pos, quat, scl);
    assert.ok(Number.isFinite(pos.y) && Number.isFinite(quat.w));
    assert.ok(pos.y > swarm.y[2] + 1.0, 'Flipped turtle must elevate carapace pivot above sand');

    // Hero turtle updates cleanly without NaN
    renderer.updateHeroTurtle({ role: 'turtle', x: 0, y: 12, z: -200, vx: 12, vz: 8, yaw: 0.4, state: TURTLE_STATE.CRAWL }, 2.0, layout);
    assert.equal(renderer.heroGroup.visible, true);
    assert.ok(Number.isFinite(renderer.heroGroup.quaternion.w));

    // PredatorModels sync, Soft Crab toggle, and stale pruning leave zero leaked children
    const preds = new PredatorModels(scene);
    const baseChildren = scene.children.length;
    preds.sync(
      [
        { id: 'g1', role: 'seagull', x: 0, y: 80, z: 0, vx: 20, vz: 20, yaw: 0.2, state: 'dive' },
        { id: 'c1', role: 'crab', x: 20, y: 5, z: 10, vx: 0, vz: 0, yaw: 1.0 },
      ],
      1.0,
      layout
    );
    assert.equal(preds.entities.size, 2);
    preds.setSoftCrab(true);
    assert.equal(preds.entities.get('c1').softMode, true);
    preds.sync([], 1.1, layout);
    assert.equal(preds.entities.size, 0);
    assert.equal(scene.children.length, baseChildren, 'Pruning stale predators must remove meshes & shadow decals cleanly');
  });

  it('validates InputManager radial deadzone and VoiceManager smoothstep proximity attenuation', () => {
    assert.deepEqual(applyRadialDeadzone(0.05, 0.05, 0.13), [0, 0]);
    const [ox, oy] = applyRadialDeadzone(1.0, 0.0, 0.13);
    assert.ok(Math.abs(ox - 1.0) < 1e-6 && oy === 0);

    assert.equal(VoiceManager.computeProximityGain(0, false), 1);
    assert.equal(VoiceManager.computeProximityGain(340, false), 0);
    assert.equal(VoiceManager.computeProximityGain(500, false), 0);
    assert.ok(VoiceManager.computeProximityGain(500, true) > 0.2, 'Carried screams must propagate up to 750u');
    assert.equal(VoiceManager.computeProximityGain(750, true), 0);
  });

  it('handles DS4Windows dual-device gamepads, DirectInput axes, role-aware triggers, and egg wiggle', () => {
    const mkButtons = (pressedIdx = [], triggerVal = 0) =>
      Array.from({ length: 16 }, (_, i) => ({
        pressed: pressedIdx.includes(i),
        value: i === 7 ? triggerVal : pressedIdx.includes(i) ? 1 : 0,
      }));

    // 1. DS4Windows dual-device: slot 0 raw DirectInput DualShock 4 (resting -1 triggers!) + slot 1 virtual Xbox 360
    const ds4Raw = {
      index: 0,
      id: 'Wireless Controller (STANDARD? No - VID 054C PID 09CC)',
      mapping: '',
      connected: true,
      axes: [0, 0, 0, -1, -1, 0],
      buttons: mkButtons(),
    };
    const xboxVirt = {
      index: 1,
      id: 'Xbox 360 Controller (XInput STANDARD GAMEPAD)',
      mapping: 'standard',
      connected: true,
      axes: [0.8, -0.9, 0.5, 0],
      buttons: mkButtons(),
    };

    assert.equal(detectGamepadType(ds4Raw.id), 'playstation');
    assert.equal(detectGamepadType(xboxVirt.id), 'xbox');
    assert.deepEqual(readGamepadAxes(ds4Raw), { lx: 0, ly: 0, rx: 0, ry: 0 });
    assert.equal(selectActiveGamepad([ds4Raw, xboxVirt])?.index, 1);

    const origNav = globalThis.navigator;
    let mockPads = [ds4Raw, xboxVirt];
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: { getGamepads: () => mockPads },
    });

    try {
      let attacks = 0;
      let hatches = 0;
      let isPred = false;
      let isEgg = false;
      const mgr = new InputManager(null, {
        isPredator: () => isPred,
        isEggMode: () => isEgg,
        onAttack: () => attacks++,
        onHatchTap: () => hatches++,
      });

      const s1 = mgr.sample(0.016);
      assert.ok(s1.moveX > 0.5, 'Expected positive moveX from DS4Windows virtual Xbox 360 slot');
      assert.ok(s1.moveZ > 0.5, 'Expected positive moveZ from DS4Windows virtual Xbox 360 slot');
      assert.ok(s1.yaw !== 0, 'Expected right-stick yaw change');
      assert.equal(s1.pitch, 0.08, 'Resting -1 DirectInput triggers on slot 0 must not drift pitch');

      // 2. Simultaneous dual-input (HidHide off): both slots moving & pressing R1/RB -> single onAttack
      mockPads = [
        { ...ds4Raw, axes: [0.7, -0.7, 0, -1, -1, 0], buttons: mkButtons([5]) },
        { ...xboxVirt, axes: [0.7, -0.7, 0, 0], buttons: mkButtons([5]) },
      ];
      isPred = true;
      mgr.sample(0.016);
      assert.equal(attacks, 1, 'Dual-device active input must NOT double-fire onAttack');

      // Release, then test role-aware R2/RT trigger
      mockPads = [ds4Raw, { ...xboxVirt, axes: [0, 0, 0, 0], buttons: mkButtons([], 0) }];
      mgr.sample(0.016);

      // Predator R2 -> attack + onAttack
      mockPads = [ds4Raw, { ...xboxVirt, axes: [0, 0, 0, 0], buttons: mkButtons([], 0.9) }];
      const sPred = mgr.sample(0.016);
      assert.equal(sPred.attack, true);
      assert.equal(attacks, 2);

      // Turtle R2 -> sprint (not predator attack)
      isPred = false;
      const sTurtle = mgr.sample(0.016);
      assert.equal(sTurtle.sprint, true);
      assert.equal(sTurtle.attack, false);

      // Egg mode left-stick wiggle -> onHatchTap
      isEgg = true;
      mockPads = [ds4Raw, { ...xboxVirt, axes: [0.85, 0, 0, 0], buttons: mkButtons([], 0) }];
      mgr.sample(0.016);
      assert.equal(hatches, 1, 'Left-stick wiggle in Egg mode must trigger hatch tap');
    } finally {
      Object.defineProperty(globalThis, 'navigator', { configurable: true, value: origNav });
    }
  });

  it('enforces strict <= 1,000 LoC cap across every source file in the-boil/', () => {
    const rootDir = path.resolve(__dirname, '../..');
    const exts = new Set(['.js', '.css', '.html', '.py', '.mjs', '.cjs']);
    const skip = new Set(['node_modules', 'dist', 'playwright-report', 'test-results', 'certs']);
    const violations = [];

    function walk(dir) {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (skip.has(entry.name)) continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (exts.has(path.extname(entry.name))) {
          const lines = fs.readFileSync(full, 'utf8').split(/\r?\n/).length;
          if (lines > 1000) {
            violations.push(`${path.relative(rootDir, full)} (${lines} lines)`);
          }
        }
      }
    }
    walk(rootDir);
    assert.deepEqual(violations, [], `Files exceeding 1,000 LoC cap: ${violations.join(', ')}`);
  });
});
