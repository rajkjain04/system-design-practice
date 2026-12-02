// Counts for the screens and the pools sessions are drawn from.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  countQuestions,
  firstChapterWithNew,
  listMistakes,
  poolAll,
  poolDue,
  poolFor,
  poolMistakes,
  poolNew,
} from '../../public/js/progress.js';
import { DAY_MS, applyAttempt, newState } from '../../public/js/srs.js';

const T0 = Date.parse('2026-12-02T10:00:00.000Z');
const iso = (ms) => new Date(ms).toISOString();

function makeQuestions(count, chapter = 1) {
  const questions = [];
  for (let i = 1; i <= count; i++) questions.push({ id: 'c' + chapter + '-' + String(i).padStart(2, '0'), book: 'sdi', chapter: chapter });
  return questions;
}

/** Progress after a list of [questionId, isCorrect, daysAfterT0] answers. */
function progressAfter(answers) {
  const progress = {};
  for (const [id, correct, day] of answers) {
    const before = progress[id] || newState(id, 'sdi', 1);
    progress[id] = applyAttempt(before, correct, iso(T0 + day * DAY_MS));
  }
  return progress;
}

test('poolNew: unanswered questions in book order', () => {
  const questions = makeQuestions(5);
  const progress = progressAfter([['c1-02', true, 0], ['c1-04', false, 0]]);
  assert.deepEqual(poolNew(questions, progress).map((q) => q.id), ['c1-01', 'c1-03', 'c1-05']);
  assert.deepEqual(poolNew(questions, {}).map((q) => q.id), questions.map((q) => q.id));
});

test('poolAll: everything, in book order, whatever the history', () => {
  const questions = makeQuestions(4);
  const progress = progressAfter([['c1-02', true, 0], ['c1-03', false, 0]]);
  assert.deepEqual(poolFor('all', questions, progress, T0).map((q) => q.id), ['c1-01', 'c1-02', 'c1-03', 'c1-04']);
  assert.notEqual(poolAll(questions), questions, 'a copy, so callers can slice it freely');
});

test('poolDue: only due questions, most overdue first', () => {
  const questions = makeQuestions(5);
  const progress = progressAfter([
    ['c1-01', true, 2], // due day 3
    ['c1-02', true, 0], // due day 1 (most overdue)
    ['c1-03', true, 1], // due day 2
    ['c1-04', false, 0], // a mistake: never due
    ['c1-05', true, 9], // due day 10: not yet
  ]);
  const now = T0 + 5 * DAY_MS;
  assert.deepEqual(poolDue(questions, progress, now).map((q) => q.id), ['c1-02', 'c1-03', 'c1-01']);
  assert.deepEqual(poolDue(questions, progress, T0).map((q) => q.id), []);
  assert.deepEqual(poolDue(questions, {}, now), []);
});

test('poolDue: a question is due exactly at its due time', () => {
  const questions = makeQuestions(1);
  const progress = progressAfter([['c1-01', true, 0]]);
  assert.equal(poolDue(questions, progress, T0 + DAY_MS - 1).length, 0);
  assert.equal(poolDue(questions, progress, T0 + DAY_MS).length, 1);
});

test('poolMistakes: only mistakes, shuffled', () => {
  const questions = makeQuestions(6);
  const progress = progressAfter([['c1-01', false, 0], ['c1-03', false, 0], ['c1-05', false, 0], ['c1-06', true, 0]]);
  assert.deepEqual(listMistakes(questions, progress).map((q) => q.id), ['c1-01', 'c1-03', 'c1-05']);
  const lastFirst = poolMistakes(questions, progress, () => 0); // a fixed "random" gives a fixed order
  assert.deepEqual(lastFirst.map((q) => q.id).sort(), ['c1-01', 'c1-03', 'c1-05']);
  assert.notDeepEqual(lastFirst.map((q) => q.id), ['c1-01', 'c1-03', 'c1-05']);
});

test('a mistake answered right once is still a mistake; twice in a row clears it', () => {
  const questions = makeQuestions(1);
  let progress = progressAfter([['c1-01', false, 0], ['c1-01', true, 0.1]]);
  assert.equal(listMistakes(questions, progress).length, 1);
  progress = progressAfter([['c1-01', false, 0], ['c1-01', true, 0.1], ['c1-01', true, 0.2]]);
  assert.equal(listMistakes(questions, progress).length, 0);
});

test('poolFor: an unknown kind gives nothing', () => {
  assert.deepEqual(poolFor('retry-misses', makeQuestions(3), {}, T0), []);
});

test('countQuestions: buckets add up to the total; due is counted on top', () => {
  const questions = makeQuestions(6);
  const progress = progressAfter([['c1-01', true, 0], ['c1-02', false, 0], ['c1-03', true, 4.5]]);
  progress['c1-04'] = Object.assign(newState('c1-04', 'sdi', 1), { seen: 3, correct: 3, box: 3, due_at: iso(T0 + 3 * DAY_MS) });
  const counts = countQuestions(questions, progress, T0 + 5 * DAY_MS);
  assert.deepEqual(counts, { total: 6, new: 2, learning: 2, mastered: 1, mistake: 1, due: 2 });
  assert.equal(counts.new + counts.learning + counts.mastered + counts.mistake, counts.total);
});

test('countQuestions ignores progress for questions that no longer exist', () => {
  const progress = progressAfter([['c9-99', false, 0]]);
  assert.deepEqual(countQuestions(makeQuestions(2), progress, T0), { total: 2, new: 2, learning: 0, mastered: 0, mistake: 0, due: 0 });
});

test('firstChapterWithNew: the first chapter that still has unanswered questions', () => {
  const chapters = [
    { chapter: 1, questions: makeQuestions(2, 1) },
    { chapter: 2, questions: makeQuestions(3, 2) },
  ];
  assert.equal(firstChapterWithNew(chapters, {}).chapter.chapter, 1);
  const progress = progressAfter([['c1-01', true, 0], ['c1-02', false, 0], ['c2-01', true, 0]]);
  const next = firstChapterWithNew(chapters, progress);
  assert.equal(next.chapter.chapter, 2);
  assert.equal(next.count, 2);
  const all = progressAfter([['c1-01', true, 0], ['c1-02', true, 0], ['c2-01', true, 0], ['c2-02', true, 0], ['c2-03', true, 0]]);
  assert.equal(firstChapterWithNew(chapters, all), null);
});
