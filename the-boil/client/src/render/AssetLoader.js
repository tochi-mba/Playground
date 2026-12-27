import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

const MODEL_PATHS = {
  hatchlingHero: '/models/hatchling_hero.glb',
  hatchlingSwarm: '/models/hatchling_swarm.glb',
  gull: '/models/predator_gull.glb',
  crab: '/models/predator_crab.glb',
  crabSoft: '/models/predator_crab_soft.glb',
  raccoon: '/models/predator_raccoon.glb',
  shark: '/models/predator_shark.glb',
  sealion: '/models/sealion.glb',
  driftwood: '/models/driftwood.glb',
  rock: '/models/rock_coastal.glb',
  eggshellHalf: '/models/eggshell_half.glb',
  lanternPost: '/models/lantern_post.glb',
  seaweedClump: '/models/seaweed_clump.glb',
  beachMine: '/models/beach_mine.glb',
};

const TEXTURE_SPECS = {
  sandAlbedo: { path: '/textures/sand_albedo.png', srgb: true, repeat: true },
  sandNormal: { path: '/textures/sand_normal.png', srgb: false, repeat: true },
  sandRoughness: { path: '/textures/sand_roughness.png', srgb: false, repeat: true },
  turtleNormal: { path: '/textures/turtle_normal.png', srgb: false, repeat: true },
  turtleRoughness: { path: '/textures/turtle_roughness.png', srgb: false, repeat: true },
  foamLace: { path: '/textures/foam_lace.png', srgb: false, repeat: true },
  driftwoodAlbedo: { path: '/textures/driftwood_albedo.png', srgb: true, repeat: true },
  driftwoodNormal: { path: '/textures/driftwood_normal.png', srgb: false, repeat: true },
  driftwoodRoughness: { path: '/textures/driftwood_roughness.png', srgb: false, repeat: true },
  rockAlbedo: { path: '/textures/rock_albedo.png', srgb: true, repeat: true },
  rockNormal: { path: '/textures/rock_normal.png', srgb: false, repeat: true },
  rockRoughness: { path: '/textures/rock_roughness.png', srgb: false, repeat: true },
  eggshellAlbedo: { path: '/textures/eggshell_albedo.png', srgb: true, repeat: true },
  eggshellNormal: { path: '/textures/eggshell_normal.png', srgb: false, repeat: true },
  eggshellTransmittance: { path: '/textures/eggshell_transmittance.png', srgb: false, repeat: true },
  particleSand: { path: '/textures/particle_sand.png', srgb: true, repeat: false },
  particleMist: { path: '/textures/particle_mist.png', srgb: true, repeat: false },
  shadowGull: { path: '/textures/shadow_gull.png', srgb: true, repeat: false },
};

const ASSET_TIMEOUT_MS = 15_000;

let cachedAssetsPromise = null;
let cachedAssetsRef = null;
const progressListeners = new Set();

function withTimeout(promise, ms, label) {
  let timer = null;
  return Promise.race([
    promise.finally(() => {
      if (timer) clearTimeout(timer);
    }),
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`Timeout after ${ms}ms loading ${label}`)), ms);
    }),
  ]);
}

function notifyProgress(kind, key) {
  if (!cachedAssetsRef) return;
  for (const fn of progressListeners) {
    try {
      fn(cachedAssetsRef, { kind, key });
    } catch {
      // Never let one listener break asset streaming
    }
  }
}

/**
 * Loads all Blender 5.3 sculpted PBR .glb models and seamless PBR textures progressively,
 * notifying `onProgress(assets, { kind, key })` immediately as each model/texture finishes
 * so slow textures over mobile Wi-Fi NEVER stall already-downloaded turtle/predator models!
 */
export function loadGameAssets(maxAnisotropy = 8, onProgress = null) {
  if (typeof onProgress === 'function') {
    progressListeners.add(onProgress);
  }
  if (cachedAssetsPromise) {
    if (typeof onProgress === 'function' && cachedAssetsRef) {
      onProgress(cachedAssetsRef, { kind: 'cached', key: 'all' });
    }
    return cachedAssetsPromise;
  }

  const gltfLoader = new GLTFLoader();
  const texLoader = new THREE.TextureLoader();

  const models = {};
  const textures = {};
  cachedAssetsRef = { models, textures };

  const modelTasks = Object.entries(MODEL_PATHS).map(([key, url]) =>
    withTimeout(gltfLoader.loadAsync(url), ASSET_TIMEOUT_MS, url)
      .then((gltf) => {
        models[key] = gltf.scene;
        notifyProgress('model', key);
      })
      .catch((err) => {
        console.warn(`[AssetLoader] Could not load model ${url}:`, err?.message || err);
        models[key] = null;
      })
  );

  const texTasks = Object.entries(TEXTURE_SPECS).map(([key, spec]) =>
    withTimeout(texLoader.loadAsync(spec.path), ASSET_TIMEOUT_MS, spec.path)
      .then((tex) => {
        tex.colorSpace = spec.srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
        if (spec.repeat) {
          tex.wrapS = THREE.RepeatWrapping;
          tex.wrapT = THREE.RepeatWrapping;
        } else {
          tex.wrapS = THREE.ClampToEdgeWrapping;
          tex.wrapT = THREE.ClampToEdgeWrapping;
        }
        tex.anisotropy = Math.min(maxAnisotropy, 8);
        tex.needsUpdate = true;
        textures[key] = tex;
        notifyProgress('texture', key);
      })
      .catch((err) => {
        console.warn(`[AssetLoader] Could not load texture ${spec.path}:`, err?.message || err);
        textures[key] = null;
      })
  );

  cachedAssetsPromise = Promise.all([...modelTasks, ...texTasks]).then(() => cachedAssetsRef);
  return cachedAssetsPromise;
}

export function getModelManifest() {
  return { models: { ...MODEL_PATHS }, textures: { ...TEXTURE_SPECS } };
}
