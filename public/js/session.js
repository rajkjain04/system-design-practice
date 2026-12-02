// A session is one round of questions. Pure: every function returns a new object.
//
// THE RULE: a session never re-asks a question. `ids` is fixed when the session is built,
// so a session built with N questions shows exactly N questions, right or wrong.
//
// Shape (this is what gets saved so a reload resumes in the same place):
//   { v, id, mode, kind, book, chapter, title, multi, ids, offset,
//     pos, order, results: [{ id, correct, chosen, pick, note }], started_at, finished }
//   mode   - sent to the API: 'practice' | 'review' | 'mistakes'
//   kind   - which pool it came from: 'new' | 'all' | 'review' | 'mistakes'
//   chapter- a number, or null when the session spans every chapter of the book
//   pos    - index of the question on screen; it has been answered when results.length > pos
//   order  - the shuffled option order of the question on screen (kept so a reload shows the same)
//   offset - for kind 'all': where this round starts in the chapter, so "Next round" continues

import { isPermutation, isPlainObject } from './util.js';

export const SESSION_VERSION = 1;
export const ROUND_SIZES = [10, 20, 'all'];
export const MODE_OF_KIND = { new: 'practice', all: 'practice', review: 'review', mistakes: 'mistakes' };

/** How many questions a round takes from a pool of the given size. */
export function roundLimit(roundSize, poolLength) {
  if (roundSize === 'all') return poolLength;
  const size = Number(roundSize) > 0 ? Number(roundSize) : 10;
  return Math.min(size, poolLength);
}

/** Build a session from a pool of questions. Returns null when the pool is empty. */
export function buildSession(spec) {
  const pool = spec.pool || [];
  const picked = pool.slice(0, roundLimit(spec.roundSize, pool.length));
  if (picked.length === 0) return null;

  const chapterKeys = new Set(picked.map((question) => question.book + ':' + question.chapter));
  return {
    v: SESSION_VERSION,
    id: spec.id,
    mode: MODE_OF_KIND[spec.kind] || 'practice',
    kind: spec.kind,
    book: spec.book,
    chapter: spec.chapter === undefined ? null : spec.chapter,
    title: spec.title || '',
    multi: chapterKeys.size > 1,
    ids: picked.map((question) => question.id),
    offset: spec.offset || 0,
    pos: 0,
    order: null,
    results: [],
    started_at: spec.startedAt || null,
    finished: false,
  };
}

/**
 * One answered question: { id, correct, chosen, pick, note }.
 *   chosen - the text of the option picked;  pick - its index in the question's own option list
 *   note   - the short line shown under the feedback (kept so a reload shows the same feedback)
 */
function cleanResult(result) {
  return {
    id: result.id,
    correct: result.correct,
    chosen: typeof result.chosen === 'string' ? result.chosen : '',
    pick: Number.isInteger(result.pick) ? result.pick : -1,
    note: typeof result.note === 'string' ? result.note : '',
  };
}

export function currentId(session) {
  return session.ids[session.pos];
}

/** True when the question on screen has been answered (its feedback is showing). */
export function isCurrentAnswered(session) {
  return session.results.length > session.pos;
}

export function isLastQuestion(session) {
  return session.pos >= session.ids.length - 1;
}

/** Remember the option order of the question on screen. */
export function withOrder(session, order) {
  return Object.assign({}, session, { order: order });
}

/** Record the answer to the question on screen. Answering twice changes nothing. */
export function recordResult(session, result) {
  if (session.finished || isCurrentAnswered(session)) return session;
  const entry = cleanResult({ id: currentId(session), correct: Boolean(result.correct), chosen: result.chosen, pick: result.pick, note: result.note });
  return Object.assign({}, session, { results: session.results.concat([entry]) });
}

/** Move to the next question, or finish after the last one. Only moves on from an answered question. */
export function advance(session) {
  if (session.finished || !isCurrentAnswered(session)) return session;
  const nextPos = session.pos + 1;
  if (nextPos >= session.ids.length) {
    return Object.assign({}, session, { pos: nextPos, order: null, finished: true });
  }
  return Object.assign({}, session, { pos: nextPos, order: null });
}

/** End the session early. */
export function finish(session) {
  return Object.assign({}, session, { order: null, finished: true });
}

export function tally(session) {
  let right = 0;
  for (const result of session.results) {
    if (result.correct) right += 1;
  }
  return { right: right, wrong: session.results.length - right, answered: session.results.length, total: session.ids.length };
}

/**
 * What is left of a pool after this session, for "Next round".
 * For 'all' the round simply continues where this one stopped; for the other kinds the
 * questions answered in this session are left out, so the next round never repeats them.
 */
export function remainingPool(session, pool) {
  if (session.kind === 'all') return pool.slice(nextOffset(session));
  const answered = new Set(session.results.map((result) => result.id));
  return pool.filter((question) => !answered.has(question.id));
}

export function nextOffset(session) {
  if (session.kind !== 'all') return 0;
  return (session.offset || 0) + session.results.length;
}

/**
 * Check a session loaded from storage and repair it against the current question bank.
 * Question ids that no longer exist are dropped from the part not yet answered.
 * Returns null when the saved value is unusable.
 */
export function sanitizeSession(saved, hasQuestion) {
  if (!isPlainObject(saved) || saved.v !== SESSION_VERSION) return null;
  if (!Array.isArray(saved.ids) || !Array.isArray(saved.results)) return null;
  if (!Object.prototype.hasOwnProperty.call(MODE_OF_KIND, saved.kind)) return null;
  if (!saved.ids.every((id) => typeof id === 'string')) return null;

  const results = saved.results.filter(
    (result) => isPlainObject(result) && typeof result.id === 'string' && typeof result.correct === 'boolean'
  );
  if (results.length !== saved.results.length || results.length > saved.ids.length) return null;
  for (let i = 0; i < results.length; i++) {
    if (results[i].id !== saved.ids[i]) return null;
  }

  // Keep the answered part as it is (the results screen skips questions that are gone)
  // and drop unknown ids from the part still to come.
  const answeredIds = saved.ids.slice(0, results.length);
  const upcomingIds = saved.ids.slice(results.length).filter((id) => hasQuestion(id));
  const ids = answeredIds.concat(upcomingIds);
  if (ids.length === 0) return null;

  let pos = Number.isInteger(saved.pos) ? saved.pos : results.length;
  let order = Array.isArray(saved.order) ? saved.order : null;
  // pos is either the last answered question (feedback showing) or the first unanswered one.
  if (pos !== results.length && pos !== results.length - 1) pos = results.length;
  if (pos === results.length - 1 && !hasQuestion(ids[pos])) {
    pos = results.length;
    order = null;
  }
  if (pos < 0) pos = 0;

  let finished = Boolean(saved.finished);
  if (pos >= ids.length) {
    pos = ids.length;
    finished = true;
  }
  if (finished) order = null;

  return {
    v: SESSION_VERSION,
    id: typeof saved.id === 'string' ? saved.id : '',
    mode: MODE_OF_KIND[saved.kind],
    kind: saved.kind,
    book: typeof saved.book === 'string' ? saved.book : '',
    chapter: Number.isInteger(saved.chapter) ? saved.chapter : null,
    title: typeof saved.title === 'string' ? saved.title : '',
    multi: Boolean(saved.multi),
    ids: ids,
    offset: Number.isInteger(saved.offset) && saved.offset > 0 ? saved.offset : 0,
    pos: pos,
    order: order,
    results: results.map(cleanResult),
    started_at: typeof saved.started_at === 'string' ? saved.started_at : null,
    finished: finished,
  };
}

/** The saved option order if it still fits the question, otherwise null (reshuffle). */
export function validOrder(session, optionCount) {
  return isPermutation(session.order, optionCount) ? session.order : null;
}
