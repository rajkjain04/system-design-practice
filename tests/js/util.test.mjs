import assert from 'node:assert/strict';
import { test } from 'node:test';
import { daysBetween, isPermutation, isTrueFalse, localDateKey, percent, plural, shuffle, shuffledIndexes, uuid } from '../../public/js/util.js';

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

test('shuffle returns a new list with the same items', () => {
  const list = [1, 2, 3, 4, 5, 6];
  const shuffled = shuffle(list);
  assert.notEqual(shuffled, list);
  assert.deepEqual(list, [1, 2, 3, 4, 5, 6]);
  assert.deepEqual(shuffled.slice().sort(), list);
  assert.deepEqual(shuffle([]), []);
});

test('shuffledIndexes is always a permutation, and does shuffle', () => {
  const seen = new Set();
  for (let i = 0; i < 200; i++) {
    const order = shuffledIndexes(4);
    assert.ok(isPermutation(order, 4));
    seen.add(order.join(''));
  }
  assert.ok(seen.size > 10, 'many different orders turn up');
});

test('isPermutation', () => {
  assert.equal(isPermutation([2, 0, 1], 3), true);
  assert.equal(isPermutation([0, 1], 3), false);
  assert.equal(isPermutation([0, 0, 1], 3), false);
  assert.equal(isPermutation([0, 1, 3], 3), false);
  assert.equal(isPermutation([0, 1, '2'], 3), false);
  assert.equal(isPermutation(null, 3), false);
});

test('uuid: version 4 from randomUUID, getRandomValues, or neither', () => {
  assert.match(uuid(), UUID_V4);
  const onlyRandomValues = { getRandomValues: (bytes) => globalThis.crypto.getRandomValues(bytes) };
  const a = uuid(onlyRandomValues);
  const b = uuid(onlyRandomValues);
  assert.match(a, UUID_V4);
  assert.notEqual(a, b);
  assert.match(uuid(null), UUID_V4);
  assert.match(uuid({}), UUID_V4);
});

test('percent, plural, daysBetween', () => {
  assert.equal(percent(1, 3), 33);
  assert.equal(percent(0, 0), 0);
  assert.equal(plural(1, 'day'), '1 day');
  assert.equal(plural(3, 'day'), '3 days');
  assert.equal(daysBetween('2026-12-31', '2027-01-01'), 1);
  assert.equal(daysBetween('2028-02-28', '2028-03-01'), 2);
  assert.equal(daysBetween('2026-12-02', '2026-12-01'), -1);
  assert.ok(Number.isNaN(daysBetween('x', '2026-12-01')));
});

test('localDateKey is the device-local calendar day', () => {
  const date = new Date(2026, 0, 5, 23, 59, 59); // local time
  assert.equal(localDateKey(date.getTime()), '2026-01-05');
  assert.equal(localDateKey(date.getTime() + 1000), '2026-01-06');
});

test('isTrueFalse: only exactly ["True", "False"] counts, so those are never shuffled', () => {
  assert.equal(isTrueFalse({ options: ['True', 'False'] }), true);
  assert.equal(isTrueFalse({ options: ['False', 'True'] }), false);
  assert.equal(isTrueFalse({ options: ['True', 'False', 'Maybe', 'Never'] }), false);
  assert.equal(isTrueFalse({ options: ['true', 'false'] }), false);
  assert.equal(isTrueFalse(null), false);
});
