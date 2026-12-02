// The calls to the backend, with fetch replaced: what is sent, and what comes back when it fails.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { api } from '../../public/js/api.js';

const ATTEMPT = { id: 'a1', question_id: 'c1-01', book: 'sdi', chapter: 1, correct: true, chosen: 'x', mode: 'practice', answered_at: '2026-12-02T10:00:00.000Z' };

/** Replace fetch for one test. Returns the list of calls made: [{ path, init }]. */
function replaceFetch(t, respond) {
  const calls = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (path, init) => {
    calls.push({ path: path, init: init });
    return respond();
  };
  t.after(() => {
    globalThis.fetch = original;
  });
  return calls;
}

const answerWith = (status, body) => () => ({ ok: status >= 200 && status < 300, status: status, json: async () => body });

function batchOf(count, chosen) {
  const attempts = [];
  for (let i = 0; i < count; i++) attempts.push(Object.assign({}, ATTEMPT, { id: '7f3c1f0e-4b7a-4c58-9d38-' + String(i).padStart(12, '0'), chosen: chosen }));
  return attempts;
}

test('answers are sent as a keepalive request, so one in flight outlives the page, and still have a time limit', async (t) => {
  const calls = replaceFetch(t, answerWith(200, { applied: 1 }));
  const result = await api.postAttempts([ATTEMPT]);

  assert.deepEqual(result, { ok: true, status: 200, data: { applied: 1 } });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].path, '/api/attempts');
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.keepalive, true);
  assert.ok(calls[0].init.signal instanceof AbortSignal, 'the 15 second limit is still in place');
  assert.deepEqual(JSON.parse(calls[0].init.body), { attempts: [ATTEMPT] });
});

test('a full batch of 100 ordinary answers fits into a keepalive request', async (t) => {
  const calls = replaceFetch(t, answerWith(200, {}));
  await api.postAttempts(batchOf(100, 'An option of ordinary length, about as long as the longest in the question bank is.'));
  assert.equal(calls[0].init.keepalive, true);
});

test('a batch over the 64 KB keepalive limit is sent the normal way instead of being refused by the browser', async (t) => {
  const calls = replaceFetch(t, answerWith(200, {}));
  await api.postAttempts(batchOf(100, '中'.repeat(200))); // 600 bytes of answer text each
  assert.equal(calls[0].init.keepalive, undefined);
  assert.ok(calls[0].init.signal instanceof AbortSignal);
});

test('the other calls are ordinary requests', async (t) => {
  const calls = replaceFetch(t, answerWith(200, {}));
  await api.getSession();
  await api.getProgress('Europe/London');
  await api.login('secret');
  await api.logout();
  await api.reset({ scope: 'all' });
  assert.deepEqual(calls.map((call) => call.path), ['/api/session', '/api/progress?tz=Europe%2FLondon', '/api/login', '/api/logout', '/api/reset']);
  for (const call of calls) assert.equal(call.init.keepalive, undefined, call.path);
});

test('a server that cannot be reached, or that answers with something else than JSON, never throws', async (t) => {
  replaceFetch(t, () => {
    throw new TypeError('Load failed');
  });
  assert.deepEqual(await api.postAttempts([ATTEMPT]), { ok: false, status: 0, data: null });

  globalThis.fetch = async () => ({
    ok: false,
    status: 502,
    json: async () => {
      throw new SyntaxError('not JSON');
    },
  });
  assert.deepEqual(await api.getProgress('UTC'), { ok: false, status: 502, data: null });
});
