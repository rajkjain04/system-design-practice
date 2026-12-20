// The local cache: progress, outbox, active session, settings, stats and the last known auth state.
// Everything lives in memory and is mirrored to localStorage under namespaced, versioned keys.
// A broken or missing localStorage (private mode, quota, corrupt JSON) must never break the app:
// reads fall back to defaults and failed writes are remembered in `persistFailed`.

import { emptyStats, isStats } from './stats.js';
import { isPlainObject } from './util.js';
import { isProgressRow } from './merge.js';
import { ROUND_SIZES } from './session.js';

export const STORAGE_PREFIX = 'sdd.v1.';
export const DEFAULT_SETTINGS = { roundSize: 10, autoAdvance: false, book: null, theme: 'system' };
export const THEMES = ['system', 'light', 'dark'];

function cleanProgress(value) {
  const progress = {};
  if (!isPlainObject(value)) return progress;
  for (const questionId of Object.keys(value)) {
    const row = value[questionId];
    if (isProgressRow(row) && row.question_id === questionId) progress[questionId] = row;
  }
  return progress;
}

function cleanOutbox(value) {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (attempt) =>
      isPlainObject(attempt) &&
      typeof attempt.id === 'string' &&
      typeof attempt.question_id === 'string' &&
      typeof attempt.correct === 'boolean' &&
      typeof attempt.answered_at === 'string'
  );
}

function cleanSettings(value) {
  const settings = Object.assign({}, DEFAULT_SETTINGS);
  if (!isPlainObject(value)) return settings;
  if (ROUND_SIZES.includes(value.roundSize)) settings.roundSize = value.roundSize;
  if (typeof value.autoAdvance === 'boolean') settings.autoAdvance = value.autoAdvance;
  if (typeof value.book === 'string') settings.book = value.book;
  if (THEMES.includes(value.theme)) settings.theme = value.theme;
  return settings;
}

function cleanSession(value) {
  // The shape is checked properly against the question bank later (session.js sanitizeSession).
  return isPlainObject(value) ? value : null;
}

function cleanStats(value) {
  return isStats(value) ? value : emptyStats();
}

function cleanAuth(value) {
  if (!isPlainObject(value)) return null;
  if (typeof value.required !== 'boolean' || typeof value.authenticated !== 'boolean') return null;
  return { required: value.required, authenticated: value.authenticated };
}

const CLEANERS = {
  progress: cleanProgress,
  outbox: cleanOutbox,
  session: cleanSession,
  settings: cleanSettings,
  stats: cleanStats,
  auth: cleanAuth,
};

/**
 * The outbox to keep when this tab changes it from `previous` to `next` while storage holds `stored`.
 * A second tab of the app shares the same storage and may have put answers there that this tab has
 * never seen; they are kept. Attempts this tab took out itself (they reached the server) stay out.
 */
function keepOtherTabsAttempts(previous, next, stored) {
  const known = new Set();
  for (const attempt of previous) known.add(attempt.id);
  for (const attempt of next) known.add(attempt.id);
  const unseen = stored.filter((attempt) => !known.has(attempt.id));
  return unseen.length === 0 ? next : next.concat(unseen);
}

/** `storage` is localStorage or anything with getItem / setItem / removeItem; null means memory only. */
export function createStore(storage) {
  const state = {};
  const store = { persistFailed: false };

  function read(name) {
    let parsed;
    try {
      const raw = storage ? storage.getItem(STORAGE_PREFIX + name) : null;
      parsed = raw === null || raw === undefined ? undefined : JSON.parse(raw);
    } catch (error) {
      parsed = undefined;
    }
    return CLEANERS[name](parsed);
  }

  function write(name) {
    if (!storage) return;
    try {
      const value = state[name];
      if (value === null || value === undefined) storage.removeItem(STORAGE_PREFIX + name);
      else storage.setItem(STORAGE_PREFIX + name, JSON.stringify(value));
      store.persistFailed = false;
    } catch (error) {
      store.persistFailed = true;
    }
  }

  for (const name of Object.keys(CLEANERS)) state[name] = read(name);

  store.get = function (name) {
    return state[name];
  };

  store.set = function (name, value) {
    // Every other key is "last write wins". The outbox is not: it holds answers the server has
    // not seen yet, and a tab writing its own copy must never wipe out another tab's.
    if (name === 'outbox') value = keepOtherTabsAttempts(state.outbox, value, read('outbox'));
    state[name] = value;
    write(name);
  };

  /** Forget everything (used by Sign out). */
  store.clearAll = function () {
    for (const name of Object.keys(CLEANERS)) {
      state[name] = CLEANERS[name](undefined);
      try {
        if (storage) storage.removeItem(STORAGE_PREFIX + name);
      } catch (error) {
        store.persistFailed = true;
      }
    }
  };

  return store;
}

/** localStorage when it works, otherwise null (the store then runs from memory). */
export function openLocalStorage() {
  try {
    const storage = globalThis.localStorage;
    const probe = STORAGE_PREFIX + 'probe';
    storage.setItem(probe, '1');
    storage.removeItem(probe);
    return storage;
  } catch (error) {
    return null;
  }
}
