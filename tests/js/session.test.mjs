// Sessions: fixed length, never re-asking, resuming, and "Next round".
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  advance,
  buildSession,
  currentId,
  currentResult,
  finish,
  goTo,
  isCurrentAnswered,
  isLastQuestion,
  nextOffset,
  recordResult,
  remainingPool,
  roundLimit,
  sanitizeSession,
  tally,
  validOrder,
  withOrder,
} from '../../public/js/session.js';

function makeQuestions(count, chapter = 1) {
  const questions = [];
  for (let i = 1; i <= count; i++) {
    questions.push({ id: 'c' + chapter + '-' + String(i).padStart(2, '0'), book: 'sdi', chapter: chapter, options: ['a', 'b', 'c', 'd'], answer: 0 });
  }
  return questions;
}

function build(pool, extra = {}) {
  return buildSession(Object.assign({ id: 's1', kind: 'new', book: 'sdi', chapter: 1, title: 'Ch 1 · New', pool: pool, roundSize: 10 }, extra));
}

/** Answer every question with the given right/wrong pattern and return the finished session plus what was shown. */
function play(session, pattern) {
  const shown = [];
  let step = 0;
  while (!session.finished) {
    shown.push(currentId(session));
    session = recordResult(session, { correct: pattern[step % pattern.length], chosen: 'x', pick: 0 });
    session = advance(session);
    step += 1;
    assert.ok(step < 1000, 'session never ended');
  }
  return { session: session, shown: shown };
}

test('roundLimit: 10, 20 or the whole pool', () => {
  assert.equal(roundLimit(10, 36), 10);
  assert.equal(roundLimit(20, 36), 20);
  assert.equal(roundLimit('all', 36), 36);
  assert.equal(roundLimit(10, 4), 4);
  assert.equal(roundLimit(undefined, 36), 10);
});

test('an empty pool builds no session', () => {
  assert.equal(build([]), null);
});

test('a session takes the first N of its pool, in order', () => {
  const pool = makeQuestions(25);
  const session = build(pool);
  assert.deepEqual(session.ids, pool.slice(0, 10).map((question) => question.id));
  assert.equal(session.mode, 'practice');
  assert.equal(session.multi, false);
  assert.equal(build(pool, { roundSize: 'all' }).ids.length, 25);
  assert.equal(build(pool, { kind: 'review' }).mode, 'review');
  assert.equal(build(pool, { kind: 'mistakes' }).mode, 'mistakes');
  assert.equal(build(pool, { kind: 'all' }).mode, 'practice');
});

test('a session spanning chapters is marked multi', () => {
  const pool = makeQuestions(3, 1).concat(makeQuestions(3, 2));
  assert.equal(build(pool, { chapter: null }).multi, true);
});

test('THE RULE: wrong answers never grow the session or bring a question back', () => {
  for (const pattern of [[false], [true], [false, true], [false, false, true]]) {
    const start = build(makeQuestions(25));
    const lengthAtStart = start.ids.length;
    const { session, shown } = play(start, pattern);
    assert.equal(shown.length, lengthAtStart, 'exactly N questions are shown');
    assert.equal(new Set(shown).size, shown.length, 'no question is shown twice');
    assert.equal(session.ids.length, lengthAtStart, 'the queue never grows');
    assert.deepEqual(session.ids, start.ids);
    assert.equal(session.results.length, lengthAtStart);
  }
});

test('answering and advancing', () => {
  let session = build(makeQuestions(2));
  assert.equal(isCurrentAnswered(session), false);
  assert.equal(advance(session), session, 'cannot skip an unanswered question');

  session = recordResult(session, { correct: false, chosen: 'b', pick: 1, note: 'Saved to Mistakes.' });
  assert.equal(isCurrentAnswered(session), true);
  assert.equal(session.pos, 0, 'stays on the question while its feedback shows');
  assert.deepEqual(session.results[0], { id: 'c1-01', correct: false, chosen: 'b', pick: 1, note: 'Saved to Mistakes.' });
  assert.equal(recordResult(session, { correct: true, chosen: 'a', pick: 0 }), session, 'a second answer is ignored');

  session = advance(session);
  assert.equal(session.pos, 1);
  assert.equal(session.order, null);
  assert.equal(isLastQuestion(session), true);
  session = advance(recordResult(session, { correct: true, chosen: 'a', pick: 0 }));
  assert.equal(session.finished, true);
  assert.deepEqual(tally(session), { right: 1, wrong: 1, answered: 2, total: 2 });
  assert.equal(advance(session), session);
});

test('finish ends a session early and keeps what was answered', () => {
  let session = build(makeQuestions(5));
  session = advance(recordResult(session, { correct: true, chosen: 'a', pick: 0 }));
  session = finish(session);
  assert.equal(session.finished, true);
  assert.deepEqual(tally(session), { right: 1, wrong: 0, answered: 1, total: 5 });
});

test('remainingPool: next round never repeats what was just answered', () => {
  const pool = makeQuestions(25);
  const { session } = play(build(pool, { kind: 'mistakes' }), [true, false]);
  const rest = remainingPool(session, pool);
  assert.equal(rest.length, 15);
  for (const question of rest) assert.ok(!session.ids.includes(question.id));
  assert.equal(nextOffset(session), 0);
});

test('remainingPool for "all" continues through the chapter by offset', () => {
  const pool = makeQuestions(25);
  const first = play(build(pool, { kind: 'all' }), [false]).session;
  assert.equal(nextOffset(first), 10);
  const secondPool = remainingPool(first, pool);
  assert.equal(secondPool[0].id, 'c1-11');
  const second = play(build(secondPool, { kind: 'all', offset: nextOffset(first) }), [true]).session;
  assert.equal(nextOffset(second), 20);
  const third = play(build(remainingPool(second, pool), { kind: 'all', offset: nextOffset(second) }), [true]).session;
  assert.equal(third.ids.length, 5);
  assert.equal(remainingPool(third, pool).length, 0);
});

test('remainingPool for "all" after ending early continues from where it stopped', () => {
  const pool = makeQuestions(25);
  let session = build(pool, { kind: 'all' });
  session = advance(recordResult(session, { correct: true, chosen: 'a', pick: 0 }));
  session = finish(session);
  assert.equal(remainingPool(session, pool)[0].id, 'c1-02');
});

test('option order is kept only while it fits the question', () => {
  const session = withOrder(build(makeQuestions(2)), [2, 0, 3, 1]);
  assert.deepEqual(validOrder(session, 4), [2, 0, 3, 1]);
  assert.equal(validOrder(session, 3), null);
  assert.equal(validOrder(withOrder(session, [0, 0, 1, 2]), 4), null);
  assert.equal(validOrder(build(makeQuestions(2)), 4), null);
});

test('sanitizeSession: a saved session survives a round trip through JSON', () => {
  let session = withOrder(build(makeQuestions(5)), [3, 2, 1, 0]);
  session = recordResult(session, { correct: false, chosen: 'b', pick: 1, note: 'Saved to Mistakes.' });
  const restored = sanitizeSession(JSON.parse(JSON.stringify(session)), () => true);
  assert.deepEqual(restored, session);
});

test('sanitizeSession: ids that no longer exist are dropped from the part still to come', () => {
  let session = build(makeQuestions(6));
  session = advance(recordResult(session, { correct: true, chosen: 'a', pick: 0 }));
  session = advance(recordResult(session, { correct: false, chosen: 'b', pick: 1 }));
  const gone = new Set(['c1-01', 'c1-04', 'c1-06']);
  const restored = sanitizeSession(JSON.parse(JSON.stringify(session)), (id) => !gone.has(id));
  assert.deepEqual(restored.ids, ['c1-01', 'c1-02', 'c1-03', 'c1-05']);
  assert.equal(restored.pos, 2);
  assert.equal(currentId(restored), 'c1-03');
  assert.equal(restored.results.length, 2);
  assert.equal(restored.finished, false);
});

test('sanitizeSession: nothing left to ask means the session is finished', () => {
  let session = build(makeQuestions(3));
  session = advance(recordResult(session, { correct: true, chosen: 'a', pick: 0 }));
  const restored = sanitizeSession(JSON.parse(JSON.stringify(session)), (id) => id === 'c1-01');
  assert.equal(restored.finished, true);
  assert.equal(restored.results.length, 1);
});

test('sanitizeSession: feedback was showing for a question that is now gone', () => {
  let session = build(makeQuestions(3));
  session = recordResult(session, { correct: true, chosen: 'a', pick: 0 });
  const restored = sanitizeSession(JSON.parse(JSON.stringify(session)), (id) => id !== 'c1-01');
  assert.equal(restored.pos, 1);
  assert.equal(currentId(restored), 'c1-02');
  assert.equal(isCurrentAnswered(restored), false);
});

test('sanitizeSession: rubbish is rejected', () => {
  const good = JSON.parse(JSON.stringify(build(makeQuestions(3))));
  const always = () => true;
  assert.equal(sanitizeSession(null, always), null);
  assert.equal(sanitizeSession('x', always), null);
  assert.equal(sanitizeSession([], always), null);
  assert.equal(sanitizeSession(Object.assign({}, good, { v: 99 }), always), null);
  assert.equal(sanitizeSession(Object.assign({}, good, { ids: 'c1-01' }), always), null);
  assert.equal(sanitizeSession(Object.assign({}, good, { ids: [1, 2] }), always), null);
  assert.equal(sanitizeSession(Object.assign({}, good, { kind: 'retry-misses' }), always), null);
  assert.equal(sanitizeSession(Object.assign({}, good, { results: [{ id: 'other', correct: true }] }), always), null);
  assert.equal(sanitizeSession(Object.assign({}, good, { results: [{ id: 'c1-01' }] }), always), null);
  assert.equal(sanitizeSession(good, () => false), null, 'no question left at all');
  assert.equal(sanitizeSession(Object.assign({}, good, { pos: 7 }), always).pos, 0, 'a bad position is repaired');
});

test('skipping: goTo moves anywhere, answered or not; Next goes to the next unanswered one, wrapping round', () => {
  let session = build(makeQuestions(4));
  session = goTo(session, 2); // skip the first two
  assert.equal(currentId(session), 'c1-03');
  assert.equal(isCurrentAnswered(session), false);
  session = recordResult(session, { correct: true, chosen: 'a', pick: 0 });
  assert.equal(currentResult(session).id, 'c1-03');
  assert.equal(isLastQuestion(session), false, 'three are still open');
  session = advance(session);
  assert.equal(currentId(session), 'c1-04', 'Next goes forward first');
  session = advance(recordResult(session, { correct: false, chosen: 'b', pick: 1 }));
  assert.equal(currentId(session), 'c1-01', 'then wraps round to what was skipped');
  session = goTo(session, 2);
  assert.equal(isCurrentAnswered(session), true, 'going back shows the answer');
  assert.equal(recordResult(session, { correct: false, chosen: 'b', pick: 1 }), session, 'an answered question cannot be answered again');
  session = goTo(session, 0);
  session = advance(recordResult(session, { correct: true, chosen: 'a', pick: 0 }));
  assert.equal(currentId(session), 'c1-02');
  assert.equal(isLastQuestion(session), true);
  session = advance(recordResult(session, { correct: true, chosen: 'a', pick: 0 }));
  assert.equal(session.finished, true);
  assert.deepEqual(tally(session), { right: 3, wrong: 1, answered: 4, total: 4 });
  assert.equal(goTo(session, 1), session, 'a finished session does not move');
});

test('skipping: goTo ignores bad indexes and the current one', () => {
  const session = build(makeQuestions(3));
  assert.equal(goTo(session, -1), session);
  assert.equal(goTo(session, 3), session);
  assert.equal(goTo(session, 1.5), session);
  assert.equal(goTo(session, 0), session);
});

test('skipping: answers out of order survive a reload, and a version 1 session still loads', () => {
  let session = build(makeQuestions(5));
  session = goTo(session, 3);
  session = recordResult(session, { correct: false, chosen: 'b', pick: 1 });
  session = goTo(session, 1);
  const restored = sanitizeSession(JSON.parse(JSON.stringify(session)), () => true);
  assert.deepEqual(restored, session);
  const old = Object.assign(JSON.parse(JSON.stringify(build(makeQuestions(3)))), { v: 1 });
  old.results = [{ id: 'c1-01', correct: true, chosen: 'a', pick: 0, note: '' }];
  old.pos = 1;
  const loaded = sanitizeSession(old, () => true);
  assert.equal(loaded.v, 2);
  assert.equal(currentId(loaded), 'c1-02');
});

test('skipping: a skipped question stays in the pool for the next round', () => {
  const pool = makeQuestions(4);
  let session = build(pool);
  session = goTo(session, 1);
  session = finish(recordResult(session, { correct: true, chosen: 'a', pick: 0 }));
  assert.deepEqual(remainingPool(session, pool).map((q) => q.id), ['c1-01', 'c1-03', 'c1-04']);
  let all = build(pool, { kind: 'all' });
  all = finish(recordResult(goTo(all, 2), { correct: true, chosen: 'a', pick: 0 }));
  assert.deepEqual(remainingPool(all, pool).map((q) => q.id), ['c1-01', 'c1-02', 'c1-04']);
  assert.equal(nextOffset(all), 0, 'the next "all" round starts at the first question left open');
});

test('sanitizeSession: duplicate answers are rubbish', () => {
  const good = JSON.parse(JSON.stringify(build(makeQuestions(3))));
  good.results = [{ id: 'c1-01', correct: true }, { id: 'c1-01', correct: false }];
  assert.equal(sanitizeSession(good, () => true), null);
});
