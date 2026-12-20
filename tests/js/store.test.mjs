// The local cache must survive corrupt, missing and failing localStorage.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_SETTINGS, STORAGE_PREFIX, createStore, openLocalStorage } from '../../public/js/store.js';
import { emptyStats } from '../../public/js/stats.js';

function memoryStorage(initial = {}) {
  const items = new Map(Object.entries(initial));
  return {
    items: items,
    getItem: (key) => (items.has(key) ? items.get(key) : null),
    setItem: (key, value) => items.set(key, String(value)),
    removeItem: (key) => items.delete(key),
  };
}

const ROW = { question_id: 'c1-01', book: 'sdi', chapter: 1, seen: 1 };
const ATTEMPT = { id: 'a1', question_id: 'c1-01', book: 'sdi', chapter: 1, correct: true, chosen: 'x', mode: 'practice', answered_at: '2026-12-02T10:00:00.000Z' };

test('defaults when nothing is stored', () => {
  const store = createStore(memoryStorage());
  assert.deepEqual(store.get('progress'), {});
  assert.deepEqual(store.get('outbox'), []);
  assert.equal(store.get('session'), null);
  assert.deepEqual(store.get('settings'), DEFAULT_SETTINGS);
  assert.deepEqual(store.get('stats'), emptyStats());
  assert.equal(store.get('auth'), null);
  assert.equal(store.get('settings').roundSize, 10);
  assert.equal(store.get('settings').autoAdvance, false);
});

test('values are written under namespaced, versioned keys and read back by a new store', () => {
  const storage = memoryStorage();
  const store = createStore(storage);
  store.set('progress', { 'c1-01': ROW });
  store.set('outbox', [ATTEMPT]);
  store.set('settings', { roundSize: 'all', autoAdvance: true, book: 'sdi' });
  store.set('auth', { required: true, authenticated: true });
  for (const key of storage.items.keys()) assert.ok(key.startsWith(STORAGE_PREFIX), key);
  assert.match(STORAGE_PREFIX, /\.v\d+\.$/);

  const again = createStore(storage);
  assert.deepEqual(again.get('progress'), { 'c1-01': ROW });
  assert.deepEqual(again.get('outbox'), [ATTEMPT]);
  assert.deepEqual(again.get('settings'), { roundSize: 'all', autoAdvance: true, book: 'sdi', theme: 'system' });
  assert.deepEqual(again.get('auth'), { required: true, authenticated: true });
});

test('corrupt JSON falls back to defaults', () => {
  const storage = memoryStorage({
    [STORAGE_PREFIX + 'progress']: '{not json',
    [STORAGE_PREFIX + 'outbox']: '"a string"',
    [STORAGE_PREFIX + 'session']: '[1,2,3]',
    [STORAGE_PREFIX + 'settings']: 'null',
    [STORAGE_PREFIX + 'stats']: '{"date":7}',
    [STORAGE_PREFIX + 'auth']: '{"required":"yes"}',
  });
  const store = createStore(storage);
  assert.deepEqual(store.get('progress'), {});
  assert.deepEqual(store.get('outbox'), []);
  assert.equal(store.get('session'), null);
  assert.deepEqual(store.get('settings'), DEFAULT_SETTINGS);
  assert.deepEqual(store.get('stats'), emptyStats());
  assert.equal(store.get('auth'), null);
});

test('bad entries inside otherwise valid data are dropped', () => {
  const storage = memoryStorage({
    [STORAGE_PREFIX + 'progress']: JSON.stringify({ 'c1-01': ROW, 'c1-02': null, 'c1-03': { question_id: 'other' }, 'c1-04': 'x' }),
    [STORAGE_PREFIX + 'outbox']: JSON.stringify([ATTEMPT, null, { id: 'a2' }, 5]),
    [STORAGE_PREFIX + 'settings']: JSON.stringify({ roundSize: 15, autoAdvance: 'yes', requeue: true }),
  });
  const store = createStore(storage);
  assert.deepEqual(Object.keys(store.get('progress')), ['c1-01']);
  assert.deepEqual(store.get('outbox'), [ATTEMPT]);
  assert.deepEqual(store.get('settings'), DEFAULT_SETTINGS, 'unknown values and the old "re-ask misses" setting are ignored');
});

test('storage that throws (private mode, quota) keeps the app running from memory', () => {
  const broken = {
    getItem: () => { throw new Error('denied'); },
    setItem: () => { throw new Error('quota'); },
    removeItem: () => { throw new Error('denied'); },
  };
  const store = createStore(broken);
  assert.deepEqual(store.get('progress'), {});
  store.set('progress', { 'c1-01': ROW });
  assert.deepEqual(store.get('progress'), { 'c1-01': ROW });
  assert.equal(store.persistFailed, true);
  store.set('session', null);
  store.clearAll();
  assert.deepEqual(store.get('progress'), {});
});

test('no storage at all works too', () => {
  const store = createStore(null);
  store.set('outbox', [ATTEMPT]);
  assert.deepEqual(store.get('outbox'), [ATTEMPT]);
  assert.equal(store.persistFailed, false);
});

test('clearAll forgets everything (Sign out)', () => {
  const storage = memoryStorage();
  const store = createStore(storage);
  store.set('progress', { 'c1-01': ROW });
  store.set('outbox', [ATTEMPT]);
  store.set('session', { v: 1 });
  store.set('settings', { roundSize: 20, autoAdvance: true, book: 'sdi' });
  store.set('auth', { required: true, authenticated: true });
  store.clearAll();
  assert.equal(storage.items.size, 0);
  assert.deepEqual(store.get('progress'), {});
  assert.deepEqual(store.get('outbox'), []);
  assert.equal(store.get('session'), null);
  assert.deepEqual(store.get('settings'), DEFAULT_SETTINGS);
  assert.equal(store.get('auth'), null);
});

test('setting a value to null removes its key', () => {
  const storage = memoryStorage();
  const store = createStore(storage);
  store.set('session', { v: 1 });
  assert.equal(storage.items.size, 1);
  store.set('session', null);
  assert.equal(storage.items.size, 0);
});

test('openLocalStorage returns null when there is no usable localStorage (node)', () => {
  const had = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, get: () => { throw new Error('denied'); } });
  try {
    assert.equal(openLocalStorage(), null);
  } finally {
    if (had) Object.defineProperty(globalThis, 'localStorage', had);
    else delete globalThis.localStorage;
  }
});

// ---------- two tabs of the app share one localStorage ----------

const attemptWithId = (id) => Object.assign({}, ATTEMPT, { id: id });
const idsOf = (attempts) => attempts.map((attempt) => attempt.id).sort();
const storedOutboxIds = (storage) => idsOf(JSON.parse(storage.getItem(STORAGE_PREFIX + 'outbox') || '[]'));

test('two tabs: answers waiting in one tab survive a write from the other', () => {
  const storage = memoryStorage();
  const tabA = createStore(storage);
  const tabB = createStore(storage); // opened before tab A answered anything
  tabA.set('outbox', [attemptWithId('a1')]);
  tabA.set('outbox', tabA.get('outbox').concat([attemptWithId('a2')]));
  tabB.set('outbox', tabB.get('outbox').concat([attemptWithId('b1')]));

  assert.deepEqual(storedOutboxIds(storage), ['a1', 'a2', 'b1']);
  assert.deepEqual(idsOf(tabB.get('outbox')), ['a1', 'a2', 'b1'], 'tab B now sends them too; the server ignores the repeats');
  // Both tabs are thrown away and the app is opened again: nothing was lost.
  assert.deepEqual(idsOf(createStore(storage).get('outbox')), ['a1', 'a2', 'b1']);
});

test('two tabs: an attempt a tab has sent stays out, and the other tab\'s attempts stay in', () => {
  const storage = memoryStorage();
  const tabA = createStore(storage);
  const tabB = createStore(storage);
  tabA.set('outbox', [attemptWithId('a1'), attemptWithId('a2')]);
  tabB.set('outbox', [attemptWithId('b1')]);

  // Tab A hears from the server that a1 and a2 arrived.
  tabA.set('outbox', tabA.get('outbox').filter((attempt) => attempt.id !== 'a1' && attempt.id !== 'a2'));
  assert.deepEqual(storedOutboxIds(storage), ['b1']);
  assert.deepEqual(idsOf(tabA.get('outbox')), ['b1']);

  // Tab B sends everything it holds (a1 and a2 a second time, which is harmless) and empties its outbox.
  tabB.set('outbox', []);
  assert.deepEqual(storedOutboxIds(storage), []);
  tabA.set('outbox', []);
  assert.deepEqual(tabA.get('outbox'), []);
});

test('one tab: the outbox is written exactly as given', () => {
  const storage = memoryStorage();
  const store = createStore(storage);
  const first = attemptWithId('a1');
  const second = attemptWithId('a2');
  store.set('outbox', [first, second]);
  assert.deepEqual(store.get('outbox'), [first, second]);
  store.set('outbox', [second]);
  assert.deepEqual(store.get('outbox'), [second]);
  assert.deepEqual(storedOutboxIds(storage), ['a2']);
  store.set('outbox', []);
  assert.deepEqual(storedOutboxIds(storage), []);
});
