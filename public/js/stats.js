// "Answered today" and "day streak" for the home screen. Pure.
//
// The server works these out from the attempts it has stored. To keep the numbers moving while
// offline, the app keeps the server's last answer and adds the answers given since then.
//
// Shape: { date, answered, correct, streak_base, base_includes_today }
//   date                - the local day (YYYY-MM-DD) the counts belong to
//   answered, correct   - answers given on that day
//   streak_base         - the server's streak_days when it was last fetched
//   base_includes_today - whether that streak already counted `date` itself

import { daysBetween, isPlainObject } from './util.js';

export function emptyStats() {
  return { date: null, answered: 0, correct: 0, streak_base: 0, base_includes_today: false };
}

export function isStats(value) {
  return (
    isPlainObject(value) &&
    (value.date === null || typeof value.date === 'string') &&
    Number.isFinite(value.answered) &&
    Number.isFinite(value.correct) &&
    Number.isFinite(value.streak_base) &&
    typeof value.base_includes_today === 'boolean'
  );
}

function streakOf(stats) {
  const countsToday = !stats.base_includes_today && stats.answered > 0;
  return stats.streak_base + (countsToday ? 1 : 0);
}

/** Bring stats forward to `today`: a new day starts at zero and may keep or lose the streak. */
export function rollTo(stats, today) {
  if (stats.date === today) return stats;
  const answeredThatDay = stats.base_includes_today || stats.answered > 0;
  const wasYesterday = stats.date !== null && daysBetween(stats.date, today) === 1;
  const keptStreak = wasYesterday && answeredThatDay ? streakOf(stats) : 0;
  return { date: today, answered: 0, correct: 0, streak_base: keptStreak, base_includes_today: false };
}

/** Count one answer given just now. */
export function recordAnswer(stats, today, isCorrect) {
  const rolled = rollTo(stats, today);
  return Object.assign({}, rolled, {
    answered: rolled.answered + 1,
    correct: rolled.correct + (isCorrect ? 1 : 0),
  });
}

/**
 * Take the server's stats (from GET /api/progress) as the new base.
 * `pending` counts today's answers still waiting in the outbox, which the server has not seen.
 */
export function statsFromServer(serverStats, today, pending) {
  const serverToday = isPlainObject(serverStats) && isPlainObject(serverStats.today) ? serverStats.today : {};
  const serverAnswered = Number(serverToday.answered) || 0;
  const serverCorrect = Number(serverToday.correct) || 0;
  const streakDays = isPlainObject(serverStats) ? Number(serverStats.streak_days) || 0 : 0;
  return {
    date: today,
    answered: serverAnswered + pending.answered,
    correct: serverCorrect + pending.correct,
    streak_base: streakDays,
    base_includes_today: serverAnswered > 0,
  };
}

/** The numbers to show today. */
export function viewStats(stats, today) {
  const rolled = rollTo(stats, today);
  return { answered: rolled.answered, correct: rolled.correct, streak: streakOf(rolled) };
}
