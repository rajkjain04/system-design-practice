// The spaced-repetition rules. The shared vectors in tests/srs_vectors.json are also run by the
// Python backend tests, so both implementations must agree on every case.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  DAY_MS,
  INTERVAL_DAYS,
  applyAttempt,
  bucketOf,
  describeOutcome,
  isDue,
  newState,
  statusOf,
} from '../../public/js/srs.js';

const SRS_FIELDS = ['seen', 'correct', 'wrong', 'streak', 'fix_streak', 'box', 'due_at', 'in_mistakes', 'last_correct', 'last_seen_at'];
const T0 = '2026-12-02T10:00:00.000Z';
const at = (days) => new Date(Date.parse(T0) + days * DAY_MS).toISOString();

function pick(state) {
  const out = {};
  for (const field of SRS_FIELDS) out[field] = state[field];
  return out;
}

const vectors = JSON.parse(readFileSync(new URL('../srs_vectors.json', import.meta.url), 'utf8'));

test('shared vectors file is not empty', () => {
  assert.ok(Array.isArray(vectors) && vectors.length > 0);
});

for (const vector of vectors) {
  test('vector: ' + vector.name, () => {
    let state = Object.assign(newState('c1-01', 'sdi', 1), vector.start || {});
    for (const step of vector.steps) state = applyAttempt(state, step.correct, step.at);
    assert.deepEqual(pick(state), pick(Object.assign(newState('c1-01', 'sdi', 1), vector.expect)));
    assert.equal(state.question_id, 'c1-01');
    assert.equal(state.book, 'sdi');
    assert.equal(state.chapter, 1);
  });
}

test('a new question starts empty', () => {
  assert.deepEqual(pick(newState('c4-07', 'sdi', 4)), {
    seen: 0, correct: 0, wrong: 0, streak: 0, fix_streak: 0, box: 0, due_at: null, in_mistakes: false, last_correct: null, last_seen_at: null,
  });
});

test('applyAttempt does not change its input', () => {
  const before = newState('c1-01', 'sdi', 1);
  const copy = JSON.parse(JSON.stringify(before));
  applyAttempt(before, true, T0);
  applyAttempt(before, false, T0);
  assert.deepEqual(before, copy);
});

test('right answers on time walk the boxes 1, 3, 7, 16, 35 days and stop at box 5', () => {
  let state = newState('c1-01', 'sdi', 1);
  let now = Date.parse(T0);
  for (const box of [1, 2, 3, 4, 5, 5]) {
    state = applyAttempt(state, true, new Date(now).toISOString());
    assert.equal(state.box, box);
    assert.equal(Date.parse(state.due_at) - now, INTERVAL_DAYS[box] * DAY_MS);
    now = Date.parse(state.due_at); // answer exactly when it falls due
  }
});

test('a right answer before the due date leaves the schedule alone', () => {
  const first = applyAttempt(newState('c1-01', 'sdi', 1), true, at(0));
  const early = applyAttempt(first, true, at(0.5));
  assert.equal(early.box, 1);
  assert.equal(early.due_at, first.due_at);
  assert.equal(early.seen, 2);
  assert.equal(early.streak, 2);
});

test('a wrong answer sends the question to Mistakes; two right answers in a row clear it', () => {
  let state = applyAttempt(newState('c1-01', 'sdi', 1), true, at(0));
  state = applyAttempt(state, false, at(1));
  assert.equal(state.in_mistakes, true);
  assert.equal(state.box, 0);
  assert.equal(state.due_at, null);

  state = applyAttempt(state, true, at(1.1));
  assert.equal(state.in_mistakes, true);
  assert.equal(state.fix_streak, 1);

  state = applyAttempt(state, false, at(1.2)); // the run of right answers is broken
  assert.equal(state.fix_streak, 0);
  state = applyAttempt(state, true, at(1.3));
  state = applyAttempt(state, true, at(1.4));
  assert.equal(state.in_mistakes, false);
  assert.equal(state.fix_streak, 0);
  assert.equal(state.box, 1);
  assert.equal(state.due_at, at(2.4));
});

test('answered_at may be an ISO string or epoch milliseconds', () => {
  const fromIso = applyAttempt(newState('c1-01', 'sdi', 1), true, T0);
  const fromMs = applyAttempt(newState('c1-01', 'sdi', 1), true, Date.parse(T0));
  assert.deepEqual(fromIso, fromMs);
  assert.equal(fromIso.last_seen_at, T0);
});

test('server timestamps without milliseconds or with microseconds are understood', () => {
  const state = Object.assign(newState('c1-01', 'sdi', 1), { seen: 1, correct: 1, streak: 1, box: 1, due_at: '2026-12-03T10:00:00Z' });
  assert.equal(isDue(state, Date.parse('2026-12-03T10:00:00.000Z')), true);
  assert.equal(isDue(state, Date.parse('2026-12-03T09:59:59.999Z')), false);
  state.due_at = '2026-12-03T10:00:00.123456Z';
  assert.equal(isDue(state, Date.parse('2026-12-03T10:00:01.000Z')), true);
});

test('statusOf and bucketOf', () => {
  const now = Date.parse(at(10));
  assert.equal(statusOf(undefined, now), 'new');
  assert.equal(bucketOf(undefined), 'new');
  assert.equal(statusOf(newState('c1-01', 'sdi', 1), now), 'new');

  const learning = applyAttempt(newState('c1-01', 'sdi', 1), true, at(9.5));
  assert.equal(statusOf(learning, now), 'learning');
  assert.equal(bucketOf(learning), 'learning');

  const due = applyAttempt(newState('c1-01', 'sdi', 1), true, at(0));
  assert.equal(statusOf(due, now), 'due');
  assert.equal(bucketOf(due), 'learning');

  const mistake = applyAttempt(due, false, at(1));
  assert.equal(statusOf(mistake, now), 'mistake');
  assert.equal(bucketOf(mistake), 'mistake');
  assert.equal(isDue(mistake, now), false);

  const mastered = Object.assign(newState('c1-01', 'sdi', 1), { seen: 3, correct: 3, box: 3, due_at: at(12) });
  assert.equal(statusOf(mastered, now), 'mastered');
  assert.equal(bucketOf(mastered), 'mastered');
  // Mastered and due: it shows as due, but still counts as mastered.
  const masteredDue = Object.assign({}, mastered, { due_at: at(9) });
  assert.equal(statusOf(masteredDue, now), 'due');
  assert.equal(bucketOf(masteredDue), 'mastered');
});

test('describeOutcome names what an answer did', () => {
  const fresh = newState('c1-01', 'sdi', 1);
  const right = applyAttempt(fresh, true, at(0));
  assert.deepEqual(describeOutcome(fresh, right), { kind: 'scheduled', days: 1 });

  const early = applyAttempt(right, true, at(0.1));
  assert.deepEqual(describeOutcome(right, early), { kind: 'early', days: 0 });

  const wrong = applyAttempt(right, false, at(1));
  assert.deepEqual(describeOutcome(right, wrong), { kind: 'to_mistakes', days: 0 });

  const fixing = applyAttempt(wrong, true, at(1.1));
  assert.deepEqual(describeOutcome(wrong, fixing), { kind: 'one_more', days: 0 });

  const cleared = applyAttempt(fixing, true, at(1.2));
  assert.deepEqual(describeOutcome(fixing, cleared), { kind: 'cleared', days: 1 });
});
