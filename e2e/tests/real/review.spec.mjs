// REAL backend. g. Spaced review: a question answered right comes back when its interval is over.
//
// The server pulls an answer stamped in the future back to "now", so the test cannot jump
// ahead in time. It starts the browser clock two days in the PAST instead, answers there, and
// then moves the clock to the real present.
import { answer, expectView, finishSession, loadBank, loopCount, next, readQuiz } from '../../helpers/app.mjs';
import { DAY_MS, endSession, expect, expectSynced, openSignedIn, test } from '../../helpers/real.mjs';

const MINUTE_MS = 60000;

test('g2. an answer stamped in the future is pulled back to the server\'s time', async ({ page, server }) => {
  // The other half of the reason for the test above, checked straight on the API.
  await openSignedIn(page, server);
  const bank = await loadBank(page);
  const question = bank.chapters[0].questions[0];
  const tomorrow = new Date(Date.now() + DAY_MS).toISOString();
  const body = await server.postAttempts([
    { id: crypto.randomUUID(), question_id: question.id, book: question.book, chapter: question.chapter, correct: true, chosen: 'x', mode: 'practice', answered_at: tomorrow },
  ]);
  expect(body.applied).toBe(1);
  const row = body.progress[0];
  expect(row.last_seen_at, 'stored as the server\'s own time').toBe(body.server_time);
  expect(Date.parse(row.due_at) - Date.parse(body.server_time)).toBe(DAY_MS);

  // The app shows it as learning, not due.
  await page.reload();
  await expectSynced(page);
  await expectView(page, 'home');
});
