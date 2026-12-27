/**
 * Persistent browser storage for DRUM DECK:
 * - IndexedDB (`drum-deck-samples-v1`) stores uploaded custom .wav/.mp3/.ogg/.flac samples
 * - localStorage stores custom kits, active pad state, and remapped controller profiles
 */

const DB_NAME = 'drum-deck-samples-v1';
const STORE_NAME = 'samples';
const KEY_CUSTOM_KITS = 'drum-deck:custom-kits:v1';
const KEY_CONTROL_PROFILES = 'drum-deck:control-profiles:v1';
const KEY_PREFS = 'drum-deck:prefs:v1';

function openDb() {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => resolve(null);
  });
}

export async function saveSampleBytes(id, name, mimeType, arrayBuffer) {
  const db = await openDb();
  if (!db) return false;
  return new Promise((resolve) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).put({ id, name, mimeType, bytes: arrayBuffer });
    tx.oncomplete = () => resolve(true);
    tx.onerror = () => resolve(false);
  });
}

export async function getAllSamples() {
  const db = await openDb();
  if (!db) return [];
  return new Promise((resolve) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const req = tx.objectStore(STORE_NAME).getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => resolve([]);
  });
}

export async function deleteSampleBytes(id) {
  const db = await openDb();
  if (!db) return false;
  return new Promise((resolve) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).delete(id);
    tx.oncomplete = () => resolve(true);
    tx.onerror = () => resolve(false);
  });
}

function safeReadJson(key, fallback) {
  try {
    if (typeof localStorage === 'undefined') return fallback;
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function safeWriteJson(key, value) {
  try {
    if (typeof localStorage === 'undefined') return false;
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

export function loadCustomKits() {
  const arr = safeReadJson(KEY_CUSTOM_KITS, []);
  return Array.isArray(arr) ? arr : [];
}

export function saveCustomKits(kits) {
  return safeWriteJson(KEY_CUSTOM_KITS, kits);
}

export function loadCustomProfiles() {
  const obj = safeReadJson(KEY_CONTROL_PROFILES, {});
  return obj && typeof obj === 'object' ? obj : {};
}

export function saveCustomProfiles(profiles) {
  return safeWriteJson(KEY_CONTROL_PROFILES, profiles);
}

export function loadPrefs() {
  return safeReadJson(KEY_PREFS, {
    activeKitId: 'acoustic_maple',
    activeProfileId: 'natural_drummer',
    glyphStyle: 'playstation',
    kitCycleButtons: true,
    rumbleEnabled: true,
    humanize: true,
  });
}

export function savePrefs(prefs) {
  return safeWriteJson(KEY_PREFS, prefs);
}

export function makeCustomKitId(name = 'kit') {
  const slug = String(name)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 24);
  return `custom_${slug || 'kit'}_${Date.now().toString(36)}`;
}
