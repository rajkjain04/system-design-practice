// The sync engine against a scripted fake API: local-first writes, flush, pull, retry, 401 and 422.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyAttempt, newState } from '../../public/js/srs.js';
import { createStore } from '../../public/js/store.js';
import { CLOCK_TOLERANCE_MS, RETRY_BASE_MS, RETRY_MAX_MS, createSync } from '../../public/js/sync.js';
import { viewStats } from '../../public/js/stats.js';

const NOW = Date.parse('2026-12-02T10:00:00.000Z');
const TODAY = '2026-12-02';
const UNREACHABLE = { ok: false, status: 0, data: null };

let attemptNumber = 0;
function makeAttempt(questionId, correct, extra = {}) {
  attemptNumber += 1;
  return Object.assign(
    { id: 'attempt-' + attemptNumber, question_id: questionId, book: 'sdi', chapter: 1, correct: correct, chosen: 'x', mode: 'practice', answered_at: new Date(NOW).toISOString() },
    extra
  );
}

/** A tiny server: keeps progress with the same SRS rules and can be told how to answer next. */
function makeHarness(options = {}) {
  const server = { rows: {}, seen: new Set(), calls: [], postBodies: [], time: 'x' }; // time: the server_time it reports
  const device = { now: NOW }; // the device clock; a test may move it
  const script = { post: [], get: [], reset: [] }; // queued canned responses, used before the real behaviour
  const timers = [];
  const events = [];

  const api = {
    async postAttempts(attempts) {
      server.calls.push('post');
      server.postBodies.push({ attempts: attempts.slice() });
      if (script.post.length > 0) {
        const canned = script.post.shift();
        if (typeof canned === 'function') return canned(attempts);
        return canned;
      }
      let applied = 0;
      let duplicates = 0;
      for (const attempt of attempts) {
        if (server.seen.has(attempt.id)) {
          duplicates += 1;
          continue;
        }
        server.seen.add(attempt.id);
        const before = server.rows[attempt.question_id] || newState(attempt.question_id, attempt.book, attempt.chapter);
        server.rows[attempt.question_id] = applyAttempt(before, attempt.correct, attempt.answered_at);
        applied += 1;
      }
      const ids = [...new Set(attempts.map((attempt) => attempt.question_id))];
      return { ok: true, status: 200, data: { applied: applied, duplicates: duplicates, server_time: server.time, progress: ids.map((id) => server.rows[id]) } };
    },
    async getProgress(timeZone) {
      server.calls.push('get');
      server.lastTimeZone = timeZone;
      const real = () => ({
        ok: true,
        status: 200,
        data: { server_time: server.time, progress: Object.values(server.rows), stats: { today: { answered: server.seen.size, correct: 0 }, streak_days: server.seen.size > 0 ? 1 : 0, days: [] } },
      });
      if (script.get.length > 0) {
        const canned = script.get.shift();
        if (typeof canned === 'function') return canned(real);
        return canned;
      }
      return real();
    },
    async reset(scope) {
      server.calls.push('reset');
      server.lastReset = scope;
      if (script.reset.length > 0) return script.reset.shift();
      let deleted = 0;
      for (const id of Object.keys(server.rows)) {
        if (scope.scope === 'all' || (server.rows[id].book === scope.book && server.rows[id].chapter === scope.chapter)) {
          delete server.rows[id];
          deleted += 1;
        }
      }
      return { ok: true, status: 200, data: { ok: true, deleted: deleted } };
    },
  };

  const store = options.store || createStore(null);
  const sync = createSync({
    api: api,
    store: store,
    now: () => device.now,
    dateKey: () => TODAY,
    timeZone: 'Europe/London',
    onEvent: (type) => events.push(type),
    setTimer: (callback, ms) => {
      const timer = { callback: callback, ms: ms, cancelled: false };
      timers.push(timer);
      return timer;
    },
    clearTimer: (timer) => {
      timer.cancelled = true;
    },
  });
  const liveTimers = () => timers.filter((timer) => !timer.cancelled && !timer.fired);
  const fireTimer = () => {
    const timer = liveTimers()[0];
    timer.fired = true;
    timer.callback();
  };
  return { api, server, device, script, store, sync, events, timers, liveTimers, fireTimer };
}

test('record applies the answer locally at once and queues it', () => {
  const { store, sync, server } = makeHarness();
  const attempt = makeAttempt('c1-01', false);
  const change = sync.record(attempt);

  assert.equal(change.before.seen, 0);
  assert.equal(change.after.in_mistakes, true);
  assert.equal(store.get('progress')['c1-01'].in_mistakes, true);
  assert.deepEqual(store.get('outbox'), [attempt]);
  assert.deepEqual(viewStats(store.get('stats'), TODAY), { answered: 1, correct: 0, streak: 1 });
  assert.equal(server.calls.length, 0, 'nothing waits for the network');
  assert.equal(sync.status().waiting, 1);
});

test('flush sends the outbox, empties it and takes the returned rows', async () => {
  const { store, sync, server } = makeHarness();
  sync.record(makeAttempt('c1-01', true));
  sync.record(makeAttempt('c1-02', false));
  await sync.flushSoon();

  assert.deepEqual(server.calls, ['post']);
  assert.equal(server.postBodies[0].attempts.length, 2);
  assert.deepEqual(store.get('outbox'), []);
  assert.deepEqual(store.get('progress')['c1-01'], server.rows['c1-01']);
  assert.deepEqual(sync.status(), { state: 'synced', waiting: 0, notice: null });
});

test('flush sends at most 100 attempts per request', async () => {
  const { store, sync, server } = makeHarness();
  for (let i = 0; i < 230; i++) sync.record(makeAttempt('c1-' + String((i % 30) + 1).padStart(2, '0'), i % 3 !== 0));
  await sync.flushSoon();
  assert.deepEqual(server.postBodies.map((body) => body.attempts.length), [100, 100, 30]);
  assert.equal(store.get('outbox').length, 0);
  assert.deepEqual(store.get('progress'), server.rows, 'local and server agree after replaying every answer');
});

test('several flush requests in a row collapse into one', async () => {
  const { sync, server } = makeHarness();
  sync.record(makeAttempt('c1-01', true));
  sync.flushSoon();
  sync.flushSoon();
  await sync.flushSoon();
  assert.deepEqual(server.calls, ['post']);
});

test('a network failure keeps the outbox, shows offline and retries with backoff', async () => {
  const { store, sync, script, server, liveTimers, fireTimer } = makeHarness();
  script.post.push(UNREACHABLE, UNREACHABLE);
  sync.record(makeAttempt('c1-01', true));
  await sync.flushSoon();

  assert.equal(store.get('outbox').length, 1);
  assert.deepEqual(sync.status(), { state: 'offline', waiting: 1, notice: null });
  assert.equal(liveTimers().length, 1);
  assert.equal(liveTimers()[0].ms, RETRY_BASE_MS);

  fireTimer(); // second try also fails: wait twice as long
  await sync.idle();
  assert.equal(store.get('outbox').length, 1);
  assert.equal(liveTimers()[0].ms, RETRY_BASE_MS * 2);

  fireTimer(); // third try works: flush, then pull
  await sync.idle();
  assert.equal(store.get('outbox').length, 0);
  assert.equal(sync.status().state, 'synced');
  assert.equal(liveTimers().length, 0);
  assert.deepEqual(server.calls, ['post', 'post', 'post', 'get']);
});

test('backoff is capped', async () => {
  const { sync, script, liveTimers, fireTimer } = makeHarness();
  for (let i = 0; i < 12; i++) script.post.push(UNREACHABLE);
  sync.record(makeAttempt('c1-01', true));
  await sync.flushSoon();
  for (let i = 0; i < 10; i++) {
    fireTimer();
    await sync.idle();
  }
  assert.equal(liveTimers()[0].ms, RETRY_MAX_MS);
});

test('a 5xx (for example 503 db_unavailable) is treated like being offline', async () => {
  const { store, sync, script } = makeHarness();
  script.post.push({ ok: false, status: 503, data: { detail: 'db_unavailable' } });
  sync.record(makeAttempt('c1-01', true));
  await sync.flushSoon();
  assert.equal(store.get('outbox').length, 1);
  assert.equal(sync.status().state, 'offline');
});

test('a 200 that is not the expected JSON (an HTML page) is not trusted', async () => {
  const { store, sync, script } = makeHarness();
  script.post.push({ ok: true, status: 200, data: null });
  sync.record(makeAttempt('c1-01', true));
  await sync.flushSoon();
  assert.equal(store.get('outbox').length, 1);
  assert.equal(sync.status().state, 'offline');
});

test('401 keeps the outbox, raises "auth" and stays quiet until sign-in', async () => {
  const { store, sync, script, events, server, liveTimers } = makeHarness();
  script.post.push({ ok: false, status: 401, data: { detail: 'auth_required' } });
  sync.record(makeAttempt('c1-01', true));
  await sync.flushSoon();

  assert.equal(store.get('outbox').length, 1);
  assert.ok(events.includes('auth'));
  assert.equal(sync.isAuthBlocked(), true);
  assert.equal(liveTimers().length, 0);
  await sync.syncNow();
  await sync.flushSoon();
  assert.deepEqual(server.calls, ['post'], 'no more requests while signed out');

  sync.authRestored();
  await sync.syncNow();
  assert.equal(store.get('outbox').length, 0);
  assert.equal(sync.status().state, 'synced');
});

test('422: only the attempts the server still refuses are dropped, with a notice', async () => {
  const { store, sync, script, server } = makeHarness();
  const good1 = makeAttempt('c1-01', true);
  const bad = makeAttempt('BAD ID', true);
  const good2 = makeAttempt('c1-02', false);
  sync.record(good1);
  sync.record(bad);
  sync.record(good2);
  // The batch as a whole is refused; sent one by one, the server refuses only the bad id.
  script.post.push(
    { ok: false, status: 422, data: { detail: [] } },
    (attempts) => ({ ok: true, status: 200, data: { applied: 1, duplicates: 0, server_time: 'x', progress: [applyAttempt(newState('c1-01', 'sdi', 1), true, attempts[0].answered_at)] } }),
    () => ({ ok: false, status: 422, data: { detail: [] } }),
    (attempts) => ({ ok: true, status: 200, data: { applied: 1, duplicates: 0, server_time: 'x', progress: [applyAttempt(newState('c1-02', 'sdi', 1), false, attempts[0].answered_at)] } })
  );
  await sync.flushSoon();

  assert.deepEqual(server.postBodies.map((body) => body.attempts.length), [3, 1, 1, 1]);
  assert.deepEqual(store.get('outbox'), []);
  assert.match(sync.status().notice, /1 answer was rejected/);
  assert.equal(store.get('progress')['c1-02'].in_mistakes, true);
  sync.dismissNotice();
  assert.equal(sync.status().notice, null);
});

test('422 on a single attempt drops it instead of retrying forever', async () => {
  const { store, sync, script, liveTimers } = makeHarness();
  script.post.push({ ok: false, status: 422, data: { detail: [] } });
  sync.record(makeAttempt('c1-01', true));
  await sync.flushSoon();
  assert.deepEqual(store.get('outbox'), []);
  assert.match(sync.status().notice, /rejected/);
  assert.equal(liveTimers().length, 0);
});

test('syncNow flushes first, then takes the server rows as the truth', async () => {
  const { store, sync, server, events } = makeHarness();
  server.rows['c2-05'] = Object.assign(newState('c2-05', 'sdi', 2), { seen: 4, correct: 4, box: 3 });
  store.set('progress', { 'c9-01': Object.assign(newState('c9-01', 'sdi', 9), { seen: 1 }) }); // stale local row
  sync.record(makeAttempt('c1-01', true));
  await sync.syncNow();

  assert.deepEqual(server.calls, ['post', 'get']);
  assert.equal(server.lastTimeZone, 'Europe/London');
  assert.deepEqual(Object.keys(store.get('progress')).sort(), ['c1-01', 'c2-05']);
  assert.ok(events.includes('progress'));
  assert.equal(viewStats(store.get('stats'), TODAY).answered, 1);
  assert.ok(sync.lastPullAt() > 0);
});

test('pull: an answer given while the request is in flight is not overwritten', async () => {
  const { store, sync, script, server } = makeHarness();
  server.rows['c1-01'] = Object.assign(newState('c1-01', 'sdi', 1), { seen: 1, correct: 1, streak: 1, box: 1, due_at: '2026-12-09T10:00:00.000Z' });
  server.rows['c1-02'] = Object.assign(newState('c1-02', 'sdi', 1), { seen: 2, correct: 2, streak: 2, box: 2, due_at: '2026-12-09T10:00:00.000Z' });

  // While GET /api/progress is on its way back, the learner answers c1-01 wrong.
  script.get.push((real) => {
    const response = real();
    sync.record(makeAttempt('c1-01', false));
    return response;
  });
  await sync.syncNow();

  assert.equal(store.get('progress')['c1-01'].in_mistakes, true, 'local state wins while its answer is waiting');
  assert.equal(store.get('progress')['c1-01'].seen, 1, 'built on what the device knew when the answer was given');
  assert.equal(store.get('progress')['c1-02'].box, 2, 'every other question comes from the server');
  assert.equal(store.get('outbox').length, 1);

  // Once the answer is delivered the server's row (which now includes it) takes over.
  await sync.syncNow();
  assert.equal(store.get('outbox').length, 0);
  assert.deepEqual(store.get('progress')['c1-01'], server.rows['c1-01']);
  assert.equal(store.get('progress')['c1-01'].seen, 2);
});

test('pull emits "progress" only when something changed', async () => {
  const { sync, events } = makeHarness();
  await sync.syncNow();
  const first = events.filter((type) => type === 'progress').length;
  await sync.syncNow();
  assert.equal(events.filter((type) => type === 'progress').length, first, 'an identical answer from the server draws nothing again');
});

test('flushOnHide sends what is waiting and does nothing when the outbox is empty', async () => {
  const { sync, server, store } = makeHarness();
  sync.flushOnHide();
  await sync.idle();
  assert.equal(server.calls.length, 0);
  sync.record(makeAttempt('c1-01', true));
  sync.flushOnHide();
  await sync.idle();
  assert.deepEqual(server.calls, ['post']);
  assert.deepEqual(store.get('outbox'), []);
});

test('flushOnHide adds no second request while one is in flight', async () => {
  const { sync, server, script } = makeHarness();
  sync.record(makeAttempt('c1-01', true));
  // The page is hidden while the POST for the answer is still on its way.
  script.post.push((attempts) => {
    sync.flushOnHide();
    server.seen.add(attempts[0].id);
    return { ok: true, status: 200, data: { applied: 1, duplicates: 0, server_time: 'x', progress: [] } };
  });
  await sync.flushSoon();
  await sync.idle();
  assert.deepEqual(server.calls, ['post']);
});

// ---------- a device clock that is wrong ----------

const DAY_MS = 86400000;
const iso = (ms) => new Date(ms).toISOString();

test('a device clock that runs ahead: time is counted in the server\'s time after the first answer from it', async () => {
  const { sync, server, device, events } = makeHarness();
  device.now = NOW + DAY_MS; // the phone thinks it is tomorrow
  server.time = iso(NOW);
  assert.equal(sync.now(), NOW + DAY_MS, 'nothing known yet: the device clock is all there is');

  await sync.syncNow();
  assert.equal(sync.now(), NOW);
  assert.ok(events.includes('progress'), 'the screens are drawn again: "due" depends on the clock');
  assert.equal(sync.lastPullAt(), NOW);

  // Later answers from the server differ by a moment of network delay: the offset stays put.
  device.now += 60000;
  server.time = iso(NOW + 60000 - 3000);
  const progressEvents = events.filter((type) => type === 'progress').length;
  await sync.syncNow();
  assert.equal(sync.now(), NOW + 60000);
  assert.equal(events.filter((type) => type === 'progress').length, progressEvents);
});

test('a device clock that runs ahead is also noticed from the answer to POST /api/attempts', async () => {
  const { sync, server, device } = makeHarness();
  device.now = NOW + 10 * 60000;
  server.time = iso(NOW);
  sync.record(makeAttempt('c1-01', true));
  await sync.flushSoon();
  assert.equal(sync.now(), NOW);
});

test('a device clock that is right, a little off, or behind is left alone', async () => {
  for (const deviceOffset of [0, -900, CLOCK_TOLERANCE_MS, -CLOCK_TOLERANCE_MS, -2 * DAY_MS]) {
    const { sync, server, device, events } = makeHarness();
    device.now = NOW + deviceOffset;
    server.time = iso(NOW);
    await sync.syncNow();
    const progressEvents = events.filter((type) => type === 'progress').length;
    await sync.syncNow();
    assert.equal(sync.now(), NOW + deviceOffset, 'device offset ' + deviceOffset);
    assert.equal(events.filter((type) => type === 'progress').length, progressEvents, 'nothing is drawn again for it');
  }
});

test('a device clock that is put right again goes back to counting on its own', async () => {
  const { sync, server, device } = makeHarness();
  device.now = NOW + DAY_MS;
  server.time = iso(NOW);
  await sync.syncNow();
  assert.equal(sync.now(), NOW);

  device.now = NOW + 5000; // fixed in Settings; the answer took 200 ms to arrive
  server.time = iso(NOW + 4800);
  await sync.syncNow();
  assert.ok(Math.abs(sync.now() - device.now) < 1000);
});

test('a server_time that is missing or not a time changes nothing', async () => {
  const { sync, server, device } = makeHarness();
  device.now = NOW + DAY_MS;
  for (const time of ['x', undefined, null, 12]) {
    server.time = time;
    await sync.syncNow();
    assert.equal(sync.now(), NOW + DAY_MS);
  }
});

// ---------- the first pull ----------

test('isFirstPullPending: true until the first pull has worked or failed', async () => {
  const fresh = makeHarness();
  assert.equal(fresh.sync.isFirstPullPending(), true);
  await fresh.sync.syncNow();
  assert.equal(fresh.sync.isFirstPullPending(), false, 'the server answered');

  const offline = makeHarness();
  offline.script.get.push(UNREACHABLE);
  await offline.sync.syncNow();
  assert.equal(offline.sync.isFirstPullPending(), false, 'no server: the app works from what it has');

  const signedOut = makeHarness();
  signedOut.script.get.push({ ok: false, status: 401, data: { detail: 'auth_required' } });
  await signedOut.sync.syncNow();
  assert.equal(signedOut.sync.isFirstPullPending(), false, 'the Sign in screen takes over');
  signedOut.sync.authRestored();
  assert.equal(signedOut.sync.isFirstPullPending(), true, 'signed in: wait for the progress again');
  await signedOut.sync.syncNow();
  assert.equal(signedOut.sync.isFirstPullPending(), false);

  signedOut.sync.signedOut();
  signedOut.sync.authRestored();
  assert.equal(signedOut.sync.isFirstPullPending(), true, 'after Sign out and a new sign-in the cache is empty again');
});

test('attempts are idempotent: sending the same outbox twice applies it once', async () => {
  const { store, sync, script, server } = makeHarness();
  const attempt = makeAttempt('c1-01', true);
  sync.record(attempt);
  // The first response is lost on the way back: the server applied it, the client never heard.
  script.post.push((attempts) => {
    server.seen.add(attempts[0].id);
    server.rows['c1-01'] = applyAttempt(newState('c1-01', 'sdi', 1), true, attempts[0].answered_at);
    return UNREACHABLE;
  });
  await sync.flushSoon();
  assert.equal(store.get('outbox').length, 1);
  await sync.flushSoon();
  assert.equal(store.get('outbox').length, 0);
  assert.equal(server.rows['c1-01'].seen, 1);
  assert.equal(store.get('progress')['c1-01'].seen, 1);
});

test('reset: flushes waiting answers, resets on the server, then clears locally', async () => {
  const { store, sync, server } = makeHarness();
  sync.record(makeAttempt('c1-01', true));
  sync.record(makeAttempt('c2-01', true, { chapter: 2 }));
  const outcome = await sync.reset({ scope: 'chapter', book: 'sdi', chapter: 1 });

  assert.deepEqual(outcome, { ok: true });
  assert.deepEqual(server.calls, ['post', 'reset', 'get']);
  assert.deepEqual(server.lastReset, { scope: 'chapter', book: 'sdi', chapter: 1 });
  assert.deepEqual(Object.keys(store.get('progress')), ['c2-01']);

  assert.deepEqual(await sync.reset({ scope: 'all' }), { ok: true });
  assert.deepEqual(store.get('progress'), {});
});

test('reset while offline changes nothing and says so', async () => {
  const { store, sync, script } = makeHarness();
  sync.record(makeAttempt('c1-01', true));
  script.post.push(UNREACHABLE);
  assert.deepEqual(await sync.reset({ scope: 'all' }), { ok: false, reason: 'offline' });
  assert.equal(Object.keys(store.get('progress')).length, 1);
  assert.equal(store.get('outbox').length, 1);

  const second = makeHarness();
  second.script.reset.push(UNREACHABLE);
  assert.deepEqual(await second.sync.reset({ scope: 'all' }), { ok: false, reason: 'offline' });
  const third = makeHarness();
  third.script.reset.push({ ok: false, status: 401, data: { detail: 'auth_required' } });
  assert.deepEqual(await third.sync.reset({ scope: 'all' }), { ok: false, reason: 'auth' });
  const fourth = makeHarness();
  fourth.script.reset.push({ ok: false, status: 422, data: {} });
  assert.deepEqual(await fourth.sync.reset({ scope: 'all' }), { ok: false, reason: 'error' });
});

test('status: syncing before the first contact, offline when unreachable, synced after', async () => {
  const { sync, script, fireTimer } = makeHarness();
  assert.equal(sync.status().state, 'syncing');
  script.get.push(UNREACHABLE);
  await sync.syncNow();
  assert.equal(sync.status().state, 'offline');
  fireTimer();
  await sync.idle();
  assert.equal(sync.status().state, 'synced');
});

test('signedOut stops retries and blocks requests until sign-in', async () => {
  const { sync, script, server, liveTimers } = makeHarness();
  script.get.push(UNREACHABLE);
  await sync.syncNow();
  assert.equal(liveTimers().length, 1);
  sync.signedOut();
  assert.equal(liveTimers().length, 0);
  await sync.syncNow();
  assert.deepEqual(server.calls, ['get']);
});
