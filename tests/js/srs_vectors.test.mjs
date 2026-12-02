// The contract between the two SRS implementations.
//
// tests/srs_vectors.json is run by the Python tests (tests/test_srs.py against backend/srs.py)
// and by this file (against public/js/srs.js). Every case must give exactly the same ten fields
// in both languages, so the app's instant local update and the server's stored state cannot
// drift apart. To change a rule: change backend/srs.py, public/js/srs.js and the vectors together.
//
//   node --test tests/js/srs_vectors.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { DAY_MS, FIX_STREAK_TO_CLEAR, INTERVAL_DAYS, MAX_BOX, applyAttempt, newState } from '../../public/js/srs.js';

const STATE_FIELDS = ['seen', 'correct', 'wrong', 'streak', 'fix_streak', 'box', 'due_at', 'in_mistakes', 'last_correct', 'last_seen_at'];
const ISO_UTC = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/;

const vectors = JSON.parse(readFileSync(new URL('../srs_vectors.json', import.meta.url), 'utf8'));
const pythonSource = readFileSync(new URL('../../backend/srs.py', import.meta.url), 'utf8');

function onlyStateFields(state) {
  const picked = {};
  for (const field of STATE_FIELDS) picked[field] = state[field];
  return picked;
}

/** Run one vector through public/js/srs.js and return the final state. */
function run(vector) {
  let state = Object.assign(newState('c1-01', 'sdi', 1), vector.start || {});
  for (const step of vector.steps) state = applyAttempt(state, step.correct, step.at);
  return state;
}

test('the vectors file is well formed', () => {
  assert.ok(Array.isArray(vectors) && vectors.length >= 20, 'at least 20 cases');
  const names = new Set();
  for (const vector of vectors) {
    assert.equal(typeof vector.name, 'string');
    assert.ok(!names.has(vector.name), 'duplicate case name: ' + vector.name);
    names.add(vector.name);
    assert.ok(Array.isArray(vector.steps) && vector.steps.length > 0, vector.name + ': has steps');
    for (const step of vector.steps) {
      assert.equal(typeof step.correct, 'boolean', vector.name + ': step.correct is a boolean');
      assert.match(step.at, ISO_UTC, vector.name + ': step.at is an ISO UTC timestamp');
    }
    // "expect" spells out every field, so nothing is compared against a default by accident.
    assert.deepEqual(Object.keys(vector.expect).sort(), STATE_FIELDS.slice().sort(), vector.name + ': expect names all ten fields');
    if (vector.start !== null && vector.start !== undefined) {
      for (const field of Object.keys(vector.start)) assert.ok(STATE_FIELDS.includes(field), vector.name + ': unknown start field ' + field);
    }
  }
});

for (const vector of vectors) {
  test('srs vector: ' + vector.name, () => {
    const state = run(vector);
    assert.deepEqual(onlyStateFields(state), vector.expect);
    // Timestamps come out in the one format the API uses.
    assert.match(state.last_seen_at, ISO_UTC);
    if (state.due_at !== null) assert.match(state.due_at, ISO_UTC);
    // The identity of the question is carried along untouched.
    assert.deepEqual([state.question_id, state.book, state.chapter], ['c1-01', 'sdi', 1]);
  });
}

test('epoch milliseconds and ISO strings give the same result', () => {
  for (const vector of vectors) {
    let state = Object.assign(newState('c1-01', 'sdi', 1), vector.start || {});
    for (const step of vector.steps) state = applyAttempt(state, step.correct, Date.parse(step.at));
    assert.deepEqual(onlyStateFields(state), vector.expect, vector.name);
  }
});

test('the vectors reach every branch of the transition', () => {
  const reached = { wrong: false, fixOne: false, fixCleared: false, newOrDue: false, early: false, cap: false };
  for (const vector of vectors) {
    let state = Object.assign(newState('c1-01', 'sdi', 1), vector.start || {});
    for (const step of vector.steps) {
      const before = state;
      state = applyAttempt(before, step.correct, step.at);
      if (!step.correct) reached.wrong = true;
      else if (before.in_mistakes && state.in_mistakes) reached.fixOne = true;
      else if (before.in_mistakes) reached.fixCleared = true;
      else if (state.due_at === before.due_at) reached.early = true;
      else {
        reached.newOrDue = true;
        if (before.box === MAX_BOX && state.box === MAX_BOX) reached.cap = true;
      }
    }
  }
  assert.deepEqual(reached, { wrong: true, fixOne: true, fixCleared: true, newOrDue: true, early: true, cap: true });
});

test('the constants are the same numbers as in backend/srs.py', () => {
  const intervals = pythonSource.match(/^INTERVAL_DAYS = \{([^}]*)\}/m);
  assert.ok(intervals, 'INTERVAL_DAYS found in backend/srs.py');
  const fromPython = {};
  for (const pair of intervals[1].split(',')) {
    const [box, days] = pair.split(':').map((part) => Number(part.trim()));
    fromPython[box] = days;
  }
  assert.deepEqual(fromPython, Object.assign({}, INTERVAL_DAYS));
  assert.equal(Number(pythonSource.match(/^MAX_BOX = (\d+)/m)[1]), MAX_BOX);
  assert.equal(Number(pythonSource.match(/^FIX_STREAK_TO_CLEAR = (\d+)/m)[1]), FIX_STREAK_TO_CLEAR);
  assert.equal(DAY_MS, 86400000);
});
