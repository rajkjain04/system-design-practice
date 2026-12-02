// Spaced-repetition rules. Pure: no DOM, no browser globals, so it also runs under node.
// The Python backend (backend/srs.py) implements exactly the same transition; the server is
// the source of truth and this copy only lets the app update instantly and work offline.

export const INTERVAL_DAYS = { 1: 1, 2: 3, 3: 7, 4: 16, 5: 35 };
export const MAX_BOX = 5;
export const FIX_STREAK_TO_CLEAR = 2;
export const DAY_MS = 86400000;
export const MASTERED_BOX = 3;

/** The state of a question that has never been answered. */
export function newState(questionId, book, chapter) {
  return {
    question_id: questionId,
    book: book,
    chapter: chapter,
    seen: 0,
    correct: 0,
    wrong: 0,
    streak: 0,
    fix_streak: 0,
    box: 0,
    due_at: null,
    in_mistakes: false,
    last_correct: null,
    last_seen_at: null,
  };
}

/** Milliseconds since the epoch for an ISO string, or null when missing or unreadable. */
export function toMs(iso) {
  if (iso === null || iso === undefined) return null;
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return null;
  return ms;
}

function toIso(ms) {
  return new Date(ms).toISOString();
}

/**
 * Apply one answer and return the next state (the input is not changed).
 * `answeredAt` is the attempt's answered_at: an ISO string or epoch milliseconds.
 */
export function applyAttempt(state, isCorrect, answeredAt) {
  const t = typeof answeredAt === 'number' ? answeredAt : Date.parse(answeredAt);
  const next = Object.assign({}, state);

  next.seen = state.seen + 1;
  next.last_seen_at = toIso(t);
  next.last_correct = isCorrect;

  if (!isCorrect) {
    next.wrong = state.wrong + 1;
    next.streak = 0;
    next.fix_streak = 0;
    next.in_mistakes = true;
    next.box = 0;
    next.due_at = null;
    return next;
  }

  next.correct = state.correct + 1;
  next.streak = state.streak + 1;

  if (state.in_mistakes) {
    // Working a mistake off: it leaves the list after two right answers in a row.
    next.fix_streak = state.fix_streak + 1;
    if (next.fix_streak >= FIX_STREAK_TO_CLEAR) {
      next.in_mistakes = false;
      next.fix_streak = 0;
      next.box = 1;
      next.due_at = toIso(t + DAY_MS);
    }
    return next;
  }

  const dueMs = toMs(state.due_at);
  const isNewOrDue = state.box === 0 || dueMs === null || dueMs <= t;
  if (isNewOrDue) {
    next.box = Math.min(state.box + 1, MAX_BOX);
    next.due_at = toIso(t + INTERVAL_DAYS[next.box] * DAY_MS);
  }
  // Otherwise it was answered before it was due: the schedule stays as it is.
  return next;
}

/**
 * What an answer did to a question, for the one-line note under the feedback.
 * Returns { kind, days }:
 *   'to_mistakes' - wrong: saved to Mistakes
 *   'one_more'    - right, still in Mistakes: one more right answer clears it
 *   'cleared'     - right, left Mistakes; back for review in `days`
 *   'scheduled'   - right, moved up a box; back for review in `days`
 *   'early'       - right, but answered before it was due: nothing changed
 */
export function describeOutcome(before, after) {
  if (after.in_mistakes) {
    if (after.last_correct === false) return { kind: 'to_mistakes', days: 0 };
    return { kind: 'one_more', days: 0 };
  }
  const days = INTERVAL_DAYS[after.box] || 0;
  if (before.in_mistakes) return { kind: 'cleared', days: days };
  if (after.due_at !== before.due_at) return { kind: 'scheduled', days: days };
  return { kind: 'early', days: 0 };
}

export function isDue(state, nowMs) {
  if (!state || state.in_mistakes) return false;
  const dueMs = toMs(state.due_at);
  return dueMs !== null && dueMs <= nowMs;
}

/**
 * One label per question, for chips. Order matters: a mastered question that is due shows "due".
 * Returns 'new' | 'mistake' | 'due' | 'mastered' | 'learning'.
 */
export function statusOf(state, nowMs) {
  if (!state || !state.seen) return 'new';
  if (state.in_mistakes) return 'mistake';
  if (isDue(state, nowMs)) return 'due';
  if (state.box >= MASTERED_BOX) return 'mastered';
  return 'learning';
}

/**
 * The bucket used by progress bars and the "mastered x of y" count. Being due does not change it.
 * Returns 'new' | 'mistake' | 'mastered' | 'learning'.
 */
export function bucketOf(state) {
  if (!state || !state.seen) return 'new';
  if (state.in_mistakes) return 'mistake';
  if (state.box >= MASTERED_BOX) return 'mastered';
  return 'learning';
}
