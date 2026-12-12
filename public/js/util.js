// Small pure helpers shared by the other modules. No DOM here.

/** A shuffled copy (Fisher-Yates). `random` can be replaced in tests. */
export function shuffle(list, random = Math.random) {
  const copy = list.slice();
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    const held = copy[i];
    copy[i] = copy[j];
    copy[j] = held;
  }
  return copy;
}

/** A random order of the indexes 0..count-1, used to shuffle answer options. */
export function shuffledIndexes(count, random = Math.random) {
  const indexes = [];
  for (let i = 0; i < count; i++) indexes.push(i);
  return shuffle(indexes, random);
}

/** A True/False question: exactly the options ["True", "False"], always shown in that order. */
export function isTrueFalse(question) {
  return Boolean(question) && Array.isArray(question.options) && question.options.length === 2 &&
    question.options[0] === 'True' && question.options[1] === 'False';
}

/** True when `order` is a valid arrangement of the indexes 0..count-1. */
export function isPermutation(order, count) {
  if (!Array.isArray(order) || order.length !== count) return false;
  const seen = new Set();
  for (const value of order) {
    if (!Number.isInteger(value) || value < 0 || value >= count || seen.has(value)) return false;
    seen.add(value);
  }
  return true;
}

/**
 * A version-4 UUID. crypto.randomUUID only exists on https and localhost,
 * so fall back to crypto.getRandomValues (and, last of all, Math.random).
 */
export function uuid(cryptoImpl = globalThis.crypto) {
  if (cryptoImpl && typeof cryptoImpl.randomUUID === 'function') return cryptoImpl.randomUUID();
  const bytes = new Uint8Array(16);
  if (cryptoImpl && typeof cryptoImpl.getRandomValues === 'function') {
    cryptoImpl.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40; // version 4
  bytes[8] = (bytes[8] & 0x3f) | 0x80; // variant 10
  let hex = '';
  for (let i = 0; i < 16; i++) hex += (bytes[i] + 0x100).toString(16).slice(1);
  return (
    hex.slice(0, 8) + '-' + hex.slice(8, 12) + '-' + hex.slice(12, 16) + '-' + hex.slice(16, 20) + '-' + hex.slice(20)
  );
}

export function percent(part, whole) {
  if (!whole) return 0;
  return Math.round((100 * part) / whole);
}

function twoDigits(n) {
  return n < 10 ? '0' + n : String(n);
}

/** The calendar day of a moment in the device's own time zone, as YYYY-MM-DD. */
export function localDateKey(ms) {
  const date = new Date(ms);
  return date.getFullYear() + '-' + twoDigits(date.getMonth() + 1) + '-' + twoDigits(date.getDate());
}

/** Whole days from one YYYY-MM-DD key to another (negative when `to` is earlier). */
export function daysBetween(fromKey, toKey) {
  const from = Date.parse(fromKey + 'T00:00:00Z');
  const to = Date.parse(toKey + 'T00:00:00Z');
  if (Number.isNaN(from) || Number.isNaN(to)) return NaN;
  return Math.round((to - from) / 86400000);
}

/** "1 day", "3 days". */
export function plural(count, word) {
  return count + ' ' + word + (count === 1 ? '' : 's');
}

export function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
