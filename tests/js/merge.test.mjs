// Merge rules: the server is the truth, except for questions with answers still in the outbox.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  BATCH_SIZE,
  mergeFlushResult,
  mergeServerProgress,
  pendingQuestionIds,
  removeFromOutbox,
  removeScope,
  removeScopeFromOutbox,
  takeBatch,
} from '../../public/js/merge.js';

const row = (id, extra = {}) => Object.assign({ question_id: id, book: 'sdi', chapter: Number(id.slice(1, id.indexOf('-'))), seen: 1, box: 1 }, extra);
const attempt = (id, questionId, extra = {}) =>
  Object.assign({ id: id, question_id: questionId, book: 'sdi', chapter: Number(questionId.slice(1, questionId.indexOf('-'))), correct: true }, extra);

test('pendingQuestionIds', () => {
  assert.deepEqual([...pendingQuestionIds([attempt('a', 'c1-01'), attempt('b', 'c1-01'), attempt('c', 'c2-05')])].sort(), ['c1-01', 'c2-05']);
  assert.equal(pendingQuestionIds([]).size, 0);
});

test('GET /api/progress: server rows replace the local map', () => {
  const local = { 'c1-01': row('c1-01', { seen: 1 }), 'c1-02': row('c1-02', { seen: 4 }) };
  const merged = mergeServerProgress(local, [row('c1-01', { seen: 9 }), row('c1-03', { seen: 2 })], []);
  assert.deepEqual(Object.keys(merged).sort(), ['c1-01', 'c1-03']);
  assert.equal(merged['c1-01'].seen, 9);
  assert.equal(merged['c1-02'], undefined, 'gone on the server (reset elsewhere) means gone here');
});

test('GET /api/progress: questions with waiting answers keep their local state', () => {
  const local = { 'c1-01': row('c1-01', { seen: 5 }), 'c1-02': row('c1-02', { seen: 4 }), 'c1-04': row('c1-04', { seen: 1 }) };
  const outbox = [attempt('a', 'c1-01'), attempt('b', 'c1-04')];
  const merged = mergeServerProgress(local, [row('c1-01', { seen: 2 }), row('c1-02', { seen: 7 })], outbox);
  assert.equal(merged['c1-01'].seen, 5, 'local wins while an answer is waiting');
  assert.equal(merged['c1-02'].seen, 7, 'server wins otherwise');
  assert.equal(merged['c1-04'].seen, 1, 'kept even though the server has no row yet');
});

test('GET /api/progress: malformed rows are skipped', () => {
  const merged = mergeServerProgress({}, [null, 'x', {}, { question_id: '' }, { question_id: 5 }, row('c1-01')], []);
  assert.deepEqual(Object.keys(merged), ['c1-01']);
});

test('POST /api/attempts: returned rows update only the questions named', () => {
  const local = { 'c1-01': row('c1-01', { seen: 1 }), 'c1-02': row('c1-02', { seen: 1 }) };
  const merged = mergeFlushResult(local, [row('c1-01', { seen: 2 })], []);
  assert.equal(merged['c1-01'].seen, 2);
  assert.equal(merged['c1-02'].seen, 1);
  assert.notEqual(merged, local);
});

test('POST /api/attempts: a question answered again during the request keeps its newer local state', () => {
  const local = { 'c1-01': row('c1-01', { seen: 3 }) };
  const stillWaiting = [attempt('later', 'c1-01')];
  const merged = mergeFlushResult(local, [row('c1-01', { seen: 2 })], stillWaiting);
  assert.equal(merged['c1-01'].seen, 3);
});

test('takeBatch sends the oldest first, at most 100 at a time', () => {
  const outbox = [];
  for (let i = 0; i < 250; i++) outbox.push(attempt('a' + i, 'c1-01'));
  assert.equal(BATCH_SIZE, 100);
  const batch = takeBatch(outbox);
  assert.equal(batch.length, 100);
  assert.equal(batch[0].id, 'a0');
  assert.equal(batch[99].id, 'a99');
  assert.equal(takeBatch(outbox.slice(0, 3)).length, 3);
  assert.equal(outbox.length, 250, 'the outbox itself is untouched');
});

test('removeFromOutbox removes exactly the confirmed attempts', () => {
  const outbox = [attempt('a', 'c1-01'), attempt('b', 'c1-02'), attempt('c', 'c1-03')];
  assert.deepEqual(removeFromOutbox(outbox, [outbox[0], outbox[2]]).map((item) => item.id), ['b']);
  assert.equal(removeFromOutbox(outbox, []).length, 3);
});

test('removeScope and removeScopeFromOutbox follow the reset scope', () => {
  const progress = { 'c1-01': row('c1-01'), 'c2-01': row('c2-01'), 'd2-01': Object.assign(row('c2-01'), { question_id: 'd2-01', book: 'ddia' }) };
  assert.deepEqual(removeScope(progress, { scope: 'all' }), {});
  assert.deepEqual(Object.keys(removeScope(progress, { scope: 'chapter', book: 'sdi', chapter: 2 })).sort(), ['c1-01', 'd2-01']);

  const outbox = [attempt('a', 'c1-01'), attempt('b', 'c2-01')];
  assert.deepEqual(removeScopeFromOutbox(outbox, { scope: 'all' }), []);
  assert.deepEqual(removeScopeFromOutbox(outbox, { scope: 'chapter', book: 'sdi', chapter: 2 }).map((item) => item.id), ['a']);
});
