// "Answered today" and "day streak", kept moving while offline.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { emptyStats, isStats, recordAnswer, rollTo, statsFromServer, viewStats } from '../../public/js/stats.js';

const NONE = { answered: 0, correct: 0 };

test('a fresh device shows zeros', () => {
  assert.deepEqual(viewStats(emptyStats(), '2026-12-02'), { answered: 0, correct: 0, streak: 0 });
  assert.equal(isStats(emptyStats()), true);
  assert.equal(isStats(null), false);
  assert.equal(isStats({ date: 5 }), false);
});

test('the first answer of a day starts a streak of 1', () => {
  let stats = recordAnswer(emptyStats(), '2026-12-02', true);
  stats = recordAnswer(stats, '2026-12-02', false);
  assert.deepEqual(viewStats(stats, '2026-12-02'), { answered: 2, correct: 1, streak: 1 });
});

test('server stats become the base; answers after that are added on top', () => {
  let stats = statsFromServer({ today: { answered: 12, correct: 9 }, streak_days: 4, days: [] }, '2026-12-02', NONE);
  assert.deepEqual(viewStats(stats, '2026-12-02'), { answered: 12, correct: 9, streak: 4 });
  stats = recordAnswer(stats, '2026-12-02', true);
  assert.deepEqual(viewStats(stats, '2026-12-02'), { answered: 13, correct: 10, streak: 4 }, 'today was already in the streak');
});

test('a streak that ended yesterday grows with the first answer today', () => {
  let stats = statsFromServer({ today: { answered: 0, correct: 0 }, streak_days: 4 }, '2026-12-02', NONE);
  assert.equal(viewStats(stats, '2026-12-02').streak, 4);
  stats = recordAnswer(stats, '2026-12-02', false);
  assert.deepEqual(viewStats(stats, '2026-12-02'), { answered: 1, correct: 0, streak: 5 });
  stats = recordAnswer(stats, '2026-12-02', true);
  assert.equal(viewStats(stats, '2026-12-02').streak, 5, 'only the first answer of the day counts');
});

test('answers still waiting in the outbox are added to the server count', () => {
  const stats = statsFromServer({ today: { answered: 0, correct: 0 }, streak_days: 2 }, '2026-12-02', { answered: 3, correct: 2 });
  assert.deepEqual(viewStats(stats, '2026-12-02'), { answered: 3, correct: 2, streak: 3 });
});

test('the next day starts at zero and keeps the streak; a skipped day loses it', () => {
  let stats = statsFromServer({ today: { answered: 5, correct: 5 }, streak_days: 3 }, '2026-12-02', NONE);
  assert.deepEqual(viewStats(stats, '2026-12-03'), { answered: 0, correct: 0, streak: 3 });
  assert.deepEqual(viewStats(stats, '2026-12-04'), { answered: 0, correct: 0, streak: 0 });

  stats = recordAnswer(stats, '2026-12-03', true);
  assert.deepEqual(viewStats(stats, '2026-12-03'), { answered: 1, correct: 1, streak: 4 });
});

test('a day with no answers breaks the streak the day after', () => {
  const stats = statsFromServer({ today: { answered: 0, correct: 0 }, streak_days: 3 }, '2026-12-02', NONE);
  assert.equal(viewStats(stats, '2026-12-03').streak, 0);
});

test('month and year boundaries count as consecutive days', () => {
  const stats = recordAnswer(emptyStats(), '2026-12-31', true);
  assert.equal(viewStats(stats, '2027-01-01').streak, 1);
  assert.equal(viewStats(recordAnswer(stats, '2027-01-01', true), '2027-01-01').streak, 2);
});

test('rollTo leaves the same day untouched and never goes negative on clock changes', () => {
  const stats = recordAnswer(emptyStats(), '2026-12-02', true);
  assert.equal(rollTo(stats, '2026-12-02'), stats);
  assert.deepEqual(viewStats(stats, '2026-12-01'), { answered: 0, correct: 0, streak: 0 });
});

test('missing or odd server stats do not break anything', () => {
  for (const odd of [undefined, null, {}, { today: null }, { today: { answered: 'x' }, streak_days: 'y' }]) {
    assert.deepEqual(viewStats(statsFromServer(odd, '2026-12-02', NONE), '2026-12-02'), { answered: 0, correct: 0, streak: 0 });
  }
});
