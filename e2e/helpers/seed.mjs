// Ready-made progress for tests and screenshots, built from whatever questions exist right now.
import { blankRow } from './fake-api.mjs';

const DAY_MS = 86400000;
const iso = (ms) => new Date(ms).toISOString();

export function mistakeRow(question, nowMs, fixStreak = 0) {
  return {
    ...blankRow(question.id, question.book, question.chapter),
    seen: 2 + fixStreak, correct: 1 + fixStreak, wrong: 1, streak: fixStreak, fix_streak: fixStreak,
    in_mistakes: true, last_correct: fixStreak > 0, last_seen_at: iso(nowMs - 3600000),
  };
}

export function learnedRow(question, nowMs, box, dueInDays) {
  return {
    ...blankRow(question.id, question.book, question.chapter),
    seen: box, correct: box, streak: box, box: box,
    due_at: iso(nowMs + dueInDays * DAY_MS), last_correct: true, last_seen_at: iso(nowMs - DAY_MS),
  };
}

/** The question with the most text: the stress case for small screens. */
export function longestQuestion(bank) {
  let longest = null;
  let longestLength = -1;
  for (const question of bank.byId.values()) {
    const length = question.q.length + question.explain.length + question.options.join('').length;
    if (length > longestLength) {
      longest = question;
      longestLength = length;
    }
  }
  return longest;
}

/**
 * A lived-in account: the first chapter mostly mastered with a few reviews due, the second half
 * learned with some mistakes, the rest untouched. Returns { due, mistakes } (the questions used).
 */
export function seedMixed(api, bank, nowMs = Date.now()) {
  const due = [];
  const mistakes = [];
  const first = bank.chapters[0];
  first.questions.forEach((question, index) => {
    if (index % 5 === 4) {
      api.seed(learnedRow(question, nowMs, 2, -1)); // due yesterday
      due.push(question);
    } else {
      api.seed(learnedRow(question, nowMs, 3 + (index % 3), 5 + index));
    }
  });
  const second = bank.chapters[1];
  if (second) {
    second.questions.forEach((question, index) => {
      if (index >= second.questions.length / 2) return; // still new
      if (index % 4 === 3) {
        api.seed(mistakeRow(question, nowMs, index % 8 === 7 ? 1 : 0));
        mistakes.push(question);
      } else {
        api.seed(learnedRow(question, nowMs, 1 + (index % 2), 2));
      }
    });
  }
  const third = bank.chapters[2];
  if (third && third.questions.length > 1) {
    api.seed(mistakeRow(third.questions[1], nowMs));
    mistakes.push(third.questions[1]);
  }
  return { due: due, mistakes: mistakes };
}
