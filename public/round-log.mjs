import { readSummary } from './session.mjs';

const LEGACY = 'ask.mental-math.history.v1';
const LOG = 'ask.mental-math.rounds.v2.';
const GENERATION = LOG + 'generation';
const INITIAL = 'initial';

function keysOf(storage) {
  if (typeof Storage !== 'undefined' && storage instanceof Storage) return Object.keys(storage);
  if (typeof storage.keys === 'function') return storage.keys();
  const keys = [];
  for (let index = 0; index < storage.length; index++) {
    const key = storage.key(index);
    if (key !== null) keys.push(key);
  }
  return keys;
}

// The old fixture used the same prefix for both review URLs. Resolve the store
// inside each operation because even reading window.localStorage can be denied.
export function scopedStorage(prefix, source) {
  const store = () => source ?? globalThis.localStorage;
  return {
    getItem: key => store().getItem(prefix + key),
    setItem: (key, value) => store().setItem(prefix + key, value),
    removeItem: key => store().removeItem(prefix + key),
    keys: () => keysOf(store()).filter(key => key.startsWith(prefix)).map(key => key.slice(prefix.length)),
  };
}

function parse(text) {
  try { return JSON.parse(text); } catch { return null; }
}

function newestFirst(a, b) {
  return Date.parse(b.date) - Date.parse(a.date) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

export function createRoundLog(storage = scopedStorage('')) {
  let generation;
  let saved = new Map();
  let cleanupPending = false;
  const unsaved = new Map();
  const getGeneration = () => storage.getItem(GENERATION) ?? INITIAL;
  const prefix = gen => LOG + gen + '.';

  function observe(gen) {
    if (generation !== undefined && gen !== generation) {
      saved.clear();
      unsaved.clear();
    }
    generation = gen;
  }

  // Copy valid legacy summaries before removing their source. Under quota
  // pressure the original array remains readable, including uncopied records.
  function readLegacy(rows) {
    const source = storage.getItem(LEGACY);
    if (!source) return;
    const old = parse(source);
    if (!Array.isArray(old)) return;
    let copied = true;
    for (const entry of old) {
      const row = readSummary(entry);
      if (!row || rows.has(row.id)) continue;
      rows.set(row.id, row);
      try {
        storage.setItem(prefix(INITIAL) + row.id, JSON.stringify(row));
      } catch { copied = false; }
    }
    if (copied && getGeneration() === INITIAL && storage.getItem(LEGACY) === source) {
      try { storage.removeItem(LEGACY); } catch { /* Copies and source deduplicate on read. */ }
    }
  }

  function refresh() {
    // Do not spin on the UI thread if other tabs repeatedly clear the log.
    for (let attempt = 0; attempt < 3; attempt++) {
      const gen = getGeneration();
      observe(gen);
      const rows = new Map();
      const start = prefix(gen);
      const keys = keysOf(storage);
      for (const key of keys) {
        if (!key.startsWith(start)) continue;
        const row = readSummary(parse(storage.getItem(key)));
        if (row && key === start + row.id) rows.set(row.id, row);
      }
      if (gen === INITIAL) readLegacy(rows);
      if (gen !== getGeneration()) continue;
      cleanObsolete(keys, gen);
      saved = rows;
      for (const id of saved.keys()) unsaved.delete(id);
      return;
    }
    observe(getGeneration());
    throw new Error('Round log changed during snapshot');
  }

  // Keys were collected before confirming the active generation. Generation
  // identifiers never repeat, so deleting older keys cannot touch a new save.
  function cleanObsolete(keys, active) {
    const current = prefix(active);
    cleanupPending = false;
    for (const key of keys) {
      const retiredRound = key.startsWith(LOG) && key !== GENERATION && !key.startsWith(current);
      const retiredLegacy = key === LEGACY && active !== INITIAL;
      if (!retiredRound && !retiredLegacy) continue;
      try { storage.removeItem(key); } catch { cleanupPending = true; }
    }
  }

  function snapshot() {
    let readable = true;
    try { refresh(); } catch { readable = false; }
    const state = { rows: [...saved.values(), ...unsaved.values()].sort(newestFirst), unsavedCount: unsaved.size, readable };
    if (cleanupPending) state.cleanupPending = true;
    return state;
  }

  // A round has its own key, so independent tabs never rewrite a shared array.
  // Clearing rotates the key namespace. A write overtaken by a clear cannot
  // enter its new generation, even in browsers without Web Locks.
  function save(summary) {
    const row = readSummary(summary);
    if (!row) return false;
    try {
      const gen = getGeneration();
      observe(gen);
      const key = prefix(gen) + row.id;
      const existing = readSummary(parse(storage.getItem(key)));
      if (!existing || existing.id !== row.id) storage.setItem(key, JSON.stringify(row));
      const latest = getGeneration();
      if (latest !== gen) {
        observe(latest);
        try { storage.removeItem(key); } catch { cleanupPending = true; }
        return false;
      }
      saved.set(row.id, existing?.id === row.id ? existing : row);
      unsaved.delete(row.id);
      return true;
    } catch {
      if (!saved.has(row.id)) unsaved.set(row.id, row);
      return false;
    }
  }

  function clear() {
    const before = snapshot();
    try {
      const gen = getGeneration();
      observe(gen);
      const oldKeys = keysOf(storage).filter(key => key.startsWith(prefix(gen)) || key === LEGACY);
      const next = globalThis.crypto.randomUUID();
      // A full store can refuse even the small first-generation marker. Free
      // one owned record, keeping its original bytes until rotation succeeds.
      try {
        storage.setItem(GENERATION, next);
      } catch (error) {
        if (error.name !== 'QuotaExceededError' || !oldKeys.length) throw error;
        const key = oldKeys[0];
        const bytes = storage.getItem(key);
        storage.removeItem(key);
        try { storage.setItem(GENERATION, next); }
        catch (retryError) {
          if (bytes !== null) {
            try { storage.setItem(key, bytes); }
            catch {
              // Retain export access if the browser denies even rollback.
              const original = parse(bytes);
              const entries = Array.isArray(original) ? original : [original];
              for (const entry of entries) {
                const row = readSummary(entry);
                if (row) {
                  saved.delete(row.id);
                  unsaved.set(row.id, row);
                }
              }
            }
          }
          throw retryError;
        }
      }
      observe(next);
      // Rotation has committed the logical clear. Even if deletion fails,
      // the next readable snapshot retries physical cleanup of retired keys.
      cleanupPending = true;
      try {
        const keys = keysOf(storage);
        cleanObsolete(keys, getGeneration());
      } catch { /* Rotation remains effective. */ }
      return true;
    } catch {
      if (before.unsavedCount && before.unsavedCount === before.rows.length) {
        unsaved.clear();
        return true;
      }
      return false;
    }
  }

  return { snapshot, save, clear };
}
