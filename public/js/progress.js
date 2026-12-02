// Reading the progress map: counts for the screens and question pools for sessions.
// Pure: `progress` is a plain object keyed by question id (see srs.js for the row shape).

import { bucketOf, isDue, toMs } from './srs.js';
import { shuffle } from './util.js';

/** How many questions sit in each bucket, plus how many are due for review. */
export function countQuestions(questions, progress, nowMs) {
  const counts = { total: questions.length, new: 0, learning: 0, mastered: 0, mistake: 0, due: 0 };
  for (const question of questions) {
    const state = progress[question.id];
    counts[bucketOf(state)] += 1;
    if (isDue(state, nowMs)) counts.due += 1;
  }
  return counts;
}

/** Questions never answered, in book order. */
export function poolNew(questions, progress) {
  return questions.filter((question) => {
    const state = progress[question.id];
    return !state || !state.seen;
  });
}

/** Every question, in book order, whatever its history. */
export function poolAll(questions) {
  return questions.slice();
}

/** Questions due for review, most overdue first (book order breaks ties). */
export function poolDue(questions, progress, nowMs) {
  const due = [];
  questions.forEach((question, index) => {
    const state = progress[question.id];
    if (isDue(state, nowMs)) due.push({ question: question, dueMs: toMs(state.due_at), index: index });
  });
  due.sort((a, b) => a.dueMs - b.dueMs || a.index - b.index);
  return due.map((entry) => entry.question);
}

/** Questions in the Mistakes list, in book order. */
export function listMistakes(questions, progress) {
  return questions.filter((question) => {
    const state = progress[question.id];
    return Boolean(state && state.in_mistakes);
  });
}

/** Questions in the Mistakes list, shuffled for drilling. */
export function poolMistakes(questions, progress, random = Math.random) {
  return shuffle(listMistakes(questions, progress), random);
}

/** The pool for one kind of session. kind: 'new' | 'all' | 'review' | 'mistakes'. */
export function poolFor(kind, questions, progress, nowMs, random = Math.random) {
  if (kind === 'new') return poolNew(questions, progress);
  if (kind === 'all') return poolAll(questions);
  if (kind === 'review') return poolDue(questions, progress, nowMs);
  if (kind === 'mistakes') return poolMistakes(questions, progress, random);
  return [];
}

/** The first chapter that still has unanswered questions, or null. */
export function firstChapterWithNew(chapters, progress) {
  for (const chapter of chapters) {
    const fresh = poolNew(chapter.questions, progress);
    if (fresh.length > 0) return { chapter: chapter, count: fresh.length };
  }
  return null;
}
