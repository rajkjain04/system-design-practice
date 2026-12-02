// Merge rules between the local cache and the server. Pure.
//
// The server is the truth, with one exception: a question that still has answers waiting in the
// outbox keeps its local state, because the server has not seen those answers yet.

import { isPlainObject } from './util.js';

export const BATCH_SIZE = 100;

/** The ids of the questions that still have answers waiting to be sent. */
export function pendingQuestionIds(outbox) {
  const ids = new Set();
  for (const attempt of outbox) ids.add(attempt.question_id);
  return ids;
}

export function isProgressRow(row) {
  return isPlainObject(row) && typeof row.question_id === 'string' && row.question_id !== '';
}

/**
 * After GET /api/progress: the server's rows replace the local map.
 * Local rows the server does not have are dropped (for example after a reset on another
 * device), except for questions with answers still waiting in the outbox.
 */
export function mergeServerProgress(local, serverRows, outbox) {
  const pending = pendingQuestionIds(outbox);
  const merged = {};
  for (const row of serverRows) {
    if (isProgressRow(row)) merged[row.question_id] = row;
  }
  for (const questionId of pending) {
    if (local[questionId]) merged[questionId] = local[questionId];
    else delete merged[questionId];
  }
  return merged;
}

/**
 * After POST /api/attempts: the returned rows update the local map.
 * `outbox` is the outbox AFTER the confirmed attempts were removed, so a question answered
 * again while the request was in flight keeps its newer local state.
 */
export function mergeFlushResult(local, returnedRows, outbox) {
  const pending = pendingQuestionIds(outbox);
  const merged = Object.assign({}, local);
  for (const row of returnedRows) {
    if (!isProgressRow(row)) continue;
    if (pending.has(row.question_id)) continue;
    merged[row.question_id] = row;
  }
  return merged;
}

/** The next attempts to send: the oldest first, at most `size` of them. */
export function takeBatch(outbox, size = BATCH_SIZE) {
  return outbox.slice(0, size);
}

/** The outbox without the attempts that were just confirmed (or dropped). */
export function removeFromOutbox(outbox, attempts) {
  const gone = new Set(attempts.map((attempt) => attempt.id));
  return outbox.filter((attempt) => !gone.has(attempt.id));
}

/** Remove progress rows inside a reset scope: { scope: 'all' } or { scope: 'chapter', book, chapter }. */
export function removeScope(progress, scope) {
  if (scope.scope === 'all') return {};
  const kept = {};
  for (const questionId of Object.keys(progress)) {
    const row = progress[questionId];
    const inScope = row.book === scope.book && row.chapter === scope.chapter;
    if (!inScope) kept[questionId] = row;
  }
  return kept;
}

/** Remove waiting attempts inside a reset scope. */
export function removeScopeFromOutbox(outbox, scope) {
  if (scope.scope === 'all') return [];
  return outbox.filter((attempt) => !(attempt.book === scope.book && attempt.chapter === scope.chapter));
}
