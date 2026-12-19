// A session is one round of questions. Pure: every function returns a new object.
//
// THE RULE: a session never re-asks a question. `ids` is fixed when the session is built,
// so a session built with N questions shows exactly N questions, right or wrong.
//
// Questions can be skipped and revisited (arrow keys, the question list), so answers are kept by
// question id, in the order they were given; each id is answered at most once.
//
// Shape (this is what gets saved so a reload resumes in the same place):
//   { v, id, mode, kind, book, chapter, title, multi, ids, offset,
//     pos, order, results: [{ id, correct, chosen, pick, note }], started_at, finished }
//   mode   - sent to the API: 'practice' | 'review' | 'mistakes'
//   kind   - which pool it came from: 'new' | 'all' | 'review' | 'mistakes'
//   chapter- a number, or null when the session spans every chapter of the book
//   pos    - index in ids of the question on screen (answered or not)
//   order  - the shuffled option order of the question on screen (kept so a reload shows the same)
//   offset - for kind 'all': where this round starts in the chapter, so "Next round" continues
// Version 1 sessions (answers always in order) are a special case and load as they are.

import { isPermutation, isPlainObject } from './util.js';

export const SESSION_VERSION = 2;
const READABLE_VERSIONS = [1, 2];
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
  // The pool's order decides which questions make the round (most overdue first, and so on);
  // `rank`, when given, decides the order they are shown in (the course and its areas).
  if (typeof spec.rank === 'function') {
    const ranked = picked.map((question, index) => ({ question: question, rank: spec.rank(question), index: index }));
    ranked.sort((a, b) => a.rank - b.rank || a.index - b.index);
    for (let i = 0; i < ranked.length; i++) picked[i] = ranked[i].question;
  }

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

/** The answer given to question `id` in this session, or null. */
export function resultFor(session, id) {
  for (const result of session.results) if (result.id === id) return result;
  return null;
}

/** The answer to the question on screen, or null. */
export function currentResult(session) {
  return resultFor(session, currentId(session));
}

/** True when the question on screen has been answered (its feedback is showing). */
export function isCurrentAnswered(session) {
  return currentResult(session) !== null;
}

/** Index of the first unanswered question after `from`, wrapping round; -1 when every other one is answered. */
function nextUnanswered(session, from) {
  const answered = new Set(session.results.map((result) => result.id));
  const count = session.ids.length;
  for (let step = 1; step < count; step++) {
    const index = (from + step) % count;
    if (!answered.has(session.ids[index])) return index;
  }
  return -1;
}

/** True when no question other than the one on screen is left unanswered (its Next shows the results). */
export function isLastQuestion(session) {
  return nextUnanswered(session, session.pos) === -1;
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

/**
 * "Next" after an answer: move to the next unanswered question (wrapping round to any that were
 * skipped), or finish when none is left. Only moves on from an answered question.
 */
export function advance(session) {
  if (session.finished || !isCurrentAnswered(session)) return session;
  const nextPos = nextUnanswered(session, session.pos);
  if (nextPos === -1) return Object.assign({}, session, { pos: session.ids.length, order: null, finished: true });
  return Object.assign({}, session, { pos: nextPos, order: null });
}

/** Show question `index` (skip ahead, go back, or jump from the question list). Answered or not. */
export function goTo(session, index) {
  if (session.finished || !Number.isInteger(index) || index < 0 || index >= session.ids.length || index === session.pos) return session;
  return Object.assign({}, session, { pos: index, order: null });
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
  const answered = new Set(session.results.map((result) => result.id));
  const rest = session.kind === 'all' ? pool.slice(session.offset || 0) : pool;
  return rest.filter((question) => !answered.has(question.id));
}

/** For 'all': where the next round starts in the chapter (the first question this round left unanswered). */
export function nextOffset(session) {
  if (session.kind !== 'all') return 0;
  const answered = new Set(session.results.map((result) => result.id));
  let firstOpen = session.ids.findIndex((id) => !answered.has(id));
  if (firstOpen === -1) firstOpen = session.ids.length;
  return (session.offset || 0) + firstOpen;
}

/**
 * Check a session loaded from storage and repair it against the current question bank.
 * Question ids that no longer exist are dropped from the part not yet answered.
 * Returns null when the saved value is unusable.
 */
export function sanitizeSession(saved, hasQuestion) {
  if (!isPlainObject(saved) || !READABLE_VERSIONS.includes(saved.v)) return null;
  if (!Array.isArray(saved.ids) || !Array.isArray(saved.results)) return null;
  if (!Object.prototype.hasOwnProperty.call(MODE_OF_KIND, saved.kind)) return null;
  if (!saved.ids.every((id) => typeof id === 'string')) return null;

  const results = saved.results.filter(
    (result) => isPlainObject(result) && typeof result.id === 'string' && typeof result.correct === 'boolean'
  );
  if (results.length !== saved.results.length || results.length > saved.ids.length) return null;
  const answered = new Set();
  for (const result of results) {
    if (!saved.ids.includes(result.id) || answered.has(result.id)) return null;
    answered.add(result.id);
  }

  // Keep answered questions as they are (the results screen skips any that are gone)
  // and drop unknown ids from the questions not answered yet.
  const ids = saved.ids.filter((id) => answered.has(id) || hasQuestion(id));
  if (ids.length === 0) return null;

  // Stay on the same question when it is still there; otherwise go to the first unanswered one.
  const savedCurrent = Number.isInteger(saved.pos) ? saved.ids[saved.pos] : undefined;
  let pos = savedCurrent !== undefined && hasQuestion(savedCurrent) ? ids.indexOf(savedCurrent) : -1;
  let order = Array.isArray(saved.order) ? saved.order : null;
  if (pos === -1) {
    pos = ids.findIndex((id) => !answered.has(id));
    order = null;
  }

  let finished = Boolean(saved.finished) || pos === -1;
  if (finished) {
    pos = ids.length;
    order = null;
  }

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
