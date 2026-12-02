// The sync engine: local-first writes plus background sync with the API.
// No DOM in here; the API, the store, the clock and the timers are passed in, so it runs under node.
//
// - record(attempt): apply the answer locally at once and queue it in the outbox.
// - flushSoon():     send the outbox in the background.
// - syncNow():       send the outbox, then fetch the server's progress and take it as the truth.
// All network work runs one request at a time, in order, so a slow response can never
// overwrite newer state.

import { applyAttempt, newState } from './srs.js';
import {
  mergeFlushResult,
  mergeServerProgress,
  removeFromOutbox,
  removeScope,
  removeScopeFromOutbox,
  takeBatch,
} from './merge.js';
import { recordAnswer, statsFromServer } from './stats.js';

export const RETRY_BASE_MS = 2000;
export const RETRY_MAX_MS = 60000;
// A device clock this far ahead of the server's is really wrong; anything less is network delay.
export const CLOCK_TOLERANCE_MS = 120000;

export function createSync(deps) {
  const api = deps.api;
  const store = deps.store;
  const deviceNow = deps.now || (() => Date.now());
  const dateKey = deps.dateKey; // (ms) -> local day as YYYY-MM-DD
  const timeZone = deps.timeZone || 'UTC';
  const emit = deps.onEvent || (() => {});
  const setTimer = deps.setTimer || ((callback, ms) => setTimeout(callback, ms));
  const clearTimer = deps.clearTimer || ((handle) => clearTimeout(handle));

  let queue = Promise.resolve();
  let running = 0; // requests chains in flight
  let flushQueued = false;
  let syncQueued = false;
  let failed = false; // the last attempt to reach the API failed
  let failures = 0;
  let retryTimer = null;
  let authBlocked = false; // the API answered 401: wait for a sign-in
  let reachedServer = false;
  let notice = null;
  let lastPullAt = 0;
  let clockOffset = 0; // added to the device clock; below zero when that clock runs ahead of the server's

  /**
   * The time answers are stamped with and "due" is judged by. The server pulls an answer stamped
   * in its future back to its own time, so a phone whose clock runs ahead has to count in the
   * server's time too. Otherwise it shows a question as due that the server still calls early,
   * and reviewing it changes nothing. A clock that runs behind needs no correction: the server
   * takes its timestamps as they are.
   */
  function now() {
    return deviceNow() + clockOffset;
  }

  /** Compare the device clock with the server_time of an API answer. Returns true when the offset changed. */
  function noteServerTime(serverTime) {
    const measured = typeof serverTime === 'string' ? Date.parse(serverTime) - deviceNow() : NaN;
    if (Number.isNaN(measured)) return false;
    const wanted = Math.min(0, measured);
    // Keep the offset steady: a small difference is only the time the answer spent on the network.
    if (Math.abs(wanted - clockOffset) <= CLOCK_TOLERANCE_MS) return false;
    clockOffset = wanted;
    return true;
  }

  function enqueue(task) {
    const run = async () => {
      running += 1;
      emit('status');
      try {
        await task();
      } catch (error) {
        // A bug in a task must not block the queue for good.
        settle('retry');
      } finally {
        running -= 1;
        emit('status');
      }
    };
    queue = queue.then(run, run);
    return queue;
  }

  function scheduleRetry() {
    if (retryTimer !== null) return;
    const delay = Math.min(RETRY_MAX_MS, RETRY_BASE_MS * Math.pow(2, Math.max(0, failures - 1)));
    retryTimer = setTimer(() => {
      retryTimer = null;
      syncNow();
    }, delay);
  }

  function cancelRetry() {
    if (retryTimer === null) return;
    clearTimer(retryTimer);
    retryTimer = null;
  }

  /** Book-keeping after a step: 'ok' | 'idle' | 'retry' | 'auth'. */
  function settle(result) {
    if (result === 'idle') return;
    if (result === 'ok') {
      failed = false;
      failures = 0;
      reachedServer = true;
      cancelRetry();
    } else if (result === 'auth') {
      // Keep the outbox; it is sent after the next sign-in.
      authBlocked = true;
      cancelRetry();
      emit('auth');
    } else {
      failed = true;
      failures += 1;
      scheduleRetry();
    }
  }

  function addDroppedNotice(count) {
    if (count === 0) return;
    notice = count === 1 ? '1 answer was rejected by the server and dropped.' : count + ' answers were rejected by the server and dropped.';
  }

  async function sendBatch(batch) {
    const response = await api.postAttempts(batch);
    if (response.status === 401) return 'auth';
    if (response.status === 422) return 'rejected';
    if (!response.ok || !response.data || !Array.isArray(response.data.progress)) return 'retry';
    store.set('outbox', removeFromOutbox(store.get('outbox'), batch));
    store.set('progress', mergeFlushResult(store.get('progress'), response.data.progress, store.get('outbox')));
    if (noteServerTime(response.data.server_time)) emit('progress'); // "due" depends on the clock
    return 'ok';
  }

  /**
   * The server refused the batch as invalid (422). Retrying it forever would block every later
   * answer, so resend the attempts one by one and drop only the ones still refused.
   */
  async function resendOneByOne(batch) {
    let dropped = 0;
    let result = 'ok';
    for (const attempt of batch) {
      const single = batch.length === 1 ? 'rejected' : await sendBatch([attempt]);
      if (single === 'rejected') {
        store.set('outbox', removeFromOutbox(store.get('outbox'), [attempt]));
        dropped += 1;
      } else if (single !== 'ok') {
        result = single;
        break;
      }
    }
    addDroppedNotice(dropped);
    return result;
  }

  /** Send the whole outbox, a batch at a time. Returns 'idle' when there was nothing to send. */
  async function flushAll() {
    let sentSomething = false;
    for (;;) {
      const batch = takeBatch(store.get('outbox'));
      if (batch.length === 0) return sentSomething ? 'ok' : 'idle';
      let result = await sendBatch(batch);
      if (result === 'rejected') result = await resendOneByOne(batch);
      if (result !== 'ok') return result;
      sentSomething = true;
    }
  }

  function pendingToday(outbox, today) {
    const pending = { answered: 0, correct: 0 };
    for (const attempt of outbox) {
      if (dateKey(Date.parse(attempt.answered_at)) !== today) continue;
      pending.answered += 1;
      if (attempt.correct) pending.correct += 1;
    }
    return pending;
  }

  /** Fetch the server's progress and take it as the truth. */
  async function pullOnce() {
    const response = await api.getProgress(timeZone);
    if (response.status === 401) return 'auth';
    if (!response.ok || !response.data || !Array.isArray(response.data.progress)) return 'retry';

    const clockMoved = noteServerTime(response.data.server_time);
    const outbox = store.get('outbox');
    const today = dateKey(now());
    const before = JSON.stringify([store.get('progress'), store.get('stats')]);
    store.set('progress', mergeServerProgress(store.get('progress'), response.data.progress, outbox));
    store.set('stats', statsFromServer(response.data.stats, today, pendingToday(outbox, today)));
    lastPullAt = now();
    const after = JSON.stringify([store.get('progress'), store.get('stats')]);
    if (after !== before || clockMoved) emit('progress');
    return 'ok';
  }

  /** Apply an answer locally right away and queue it for the server. */
  function record(attempt) {
    const progress = Object.assign({}, store.get('progress'));
    const before = progress[attempt.question_id] || newState(attempt.question_id, attempt.book, attempt.chapter);
    const after = applyAttempt(before, attempt.correct, attempt.answered_at);
    progress[attempt.question_id] = after;
    store.set('progress', progress);
    store.set('outbox', store.get('outbox').concat([attempt]));
    store.set('stats', recordAnswer(store.get('stats'), dateKey(now()), attempt.correct));
    emit('status');
    return { before: before, after: after };
  }

  function flushSoon() {
    if (authBlocked || flushQueued) return queue;
    flushQueued = true;
    return enqueue(async () => {
      flushQueued = false;
      settle(await flushAll());
    });
  }

  function syncNow() {
    if (authBlocked || syncQueued) return queue;
    syncQueued = true;
    return enqueue(async () => {
      syncQueued = false;
      const flushed = await flushAll();
      if (flushed === 'retry' || flushed === 'auth') {
        settle(flushed);
        return;
      }
      settle(await pullOnce());
    });
  }

  /**
   * The page is being hidden: send what is waiting. Every POST of answers is a keepalive request
   * (see api.js), so this one and one already in flight both outlive the page.
   */
  function flushOnHide() {
    if (authBlocked || running > 0 || store.get('outbox').length === 0) return;
    enqueue(async () => {
      settle(await flushAll());
    });
  }

  /**
   * Erase progress on the server, then locally. Needs the network: waiting answers are sent
   * first so the reset also covers them. Resolves to { ok } or { ok: false, reason }.
   */
  function reset(scope) {
    let outcome = { ok: false, reason: 'offline' };
    return enqueue(async () => {
      const flushed = await flushAll();
      if (flushed === 'retry' || flushed === 'auth') {
        settle(flushed);
        if (flushed === 'auth') outcome = { ok: false, reason: 'auth' };
        return;
      }
      const response = await api.reset(scope);
      if (response.status === 401) {
        settle('auth');
        outcome = { ok: false, reason: 'auth' };
        return;
      }
      if (!response.ok || !response.data || response.data.ok !== true) {
        const unreachable = response.status === 0 || response.status >= 500;
        if (unreachable) settle('retry');
        outcome = { ok: false, reason: unreachable ? 'offline' : 'error' };
        return;
      }
      store.set('progress', removeScope(store.get('progress'), scope));
      store.set('outbox', removeScopeFromOutbox(store.get('outbox'), scope));
      emit('progress');
      settle(await pullOnce());
      outcome = { ok: true };
    }).then(() => outcome);
  }

  /** What the sync indicator shows. state: 'synced' | 'syncing' | 'offline'. */
  function status() {
    const waiting = store.get('outbox').length;
    let state = 'synced';
    if (running > 0) state = 'syncing';
    else if (failed || authBlocked) state = 'offline';
    else if (waiting > 0 || !reachedServer) state = 'syncing';
    return { state: state, waiting: waiting, notice: notice };
  }

  return {
    record: record,
    flushSoon: flushSoon,
    syncNow: syncNow,
    flushOnHide: flushOnHide,
    reset: reset,
    status: status,
    now: now,
    lastPullAt: () => lastPullAt,
    /** True until the first answer to GET /api/progress has arrived or failed. */
    isFirstPullPending: () => lastPullAt === 0 && !failed && !authBlocked,
    isAuthBlocked: () => authBlocked,
    dismissNotice: () => {
      notice = null;
      emit('status');
    },
    /** Call after a successful sign-in (or when auth turns out not to be needed). */
    authRestored: () => {
      authBlocked = false;
      failed = false;
    },
    /** After Sign out: stop retries and stay quiet until the next sign-in. */
    signedOut: () => {
      cancelRetry();
      authBlocked = true;
      failed = false;
      failures = 0;
      reachedServer = false;
      notice = null;
      lastPullAt = 0;
    },
    /** Resolves when everything queued so far has finished (used by tests). */
    idle: () => queue,
  };
}
