// REAL backend. g. Spaced review: a question answered right comes back when its interval is over.
//
// The server pulls an answer stamped in the future back to "now", so the test cannot jump
// ahead in time. It starts the browser clock two days in the PAST instead, answers there, and
// then moves the clock to the real present.
import { answer, expectView, finishSession, loadBank, loopCount, next, readQuiz } from '../../helpers/app.mjs';
import { DAY_MS, endSession, expect, expectSynced, openSignedIn, test } from '../../helpers/real.mjs';

const MINUTE_MS = 60000;

test('g. spaced review: answers from two days ago are due today, and a right review moves them on to 3 days', async ({ page, server }) => {
  const twoDaysAgo = Date.now() - 2 * DAY_MS;
  await page.clock.install({ time: new Date(twoDaysAgo) });

  const modes = new Map(); // question id -> the modes its attempts were sent with
  page.on('request', (request) => {
    if (request.method() !== 'POST' || new URL(request.url()).pathname !== '/api/attempts') return;
    for (const attempt of request.postDataJSON().attempts) modes.set(attempt.question_id, (modes.get(attempt.question_id) || []).concat([attempt.mode]));
  });

  await openSignedIn(page, server);
  const bank = await loadBank(page);

  // Two days ago: three right answers and one wrong.
  await page.locator('.action[data-action="learn"]').click();
  const learned = [];
  for (let i = 0; i < 3; i++) {
    learned.push(await answer(page, bank, 'right'));
    await expect(page.locator('.feedback .verdict')).toContainText('Back in 1 day.');
    await next(page);
  }
  const missed = await answer(page, bank, 'wrong');
  await endSession(page);
  expect(await loopCount(page, 'review'), 'nothing is due on the day it was learned').toBe(0);
  await expect(page.locator('.action[data-action="review"]')).toBeDisabled();

  // The database kept the time of the answers (the past is not pulled forward) and set them due a day later.
  let rows = await server.rows();
  for (const entry of learned) {
    const row = rows[entry.id];
    expect(row).toMatchObject({ box: 1, in_mistakes: false, seen: 1 });
    expect(Math.abs(Date.parse(row.last_seen_at) - twoDaysAgo), 'answered two days ago').toBeLessThan(5 * MINUTE_MS);
    expect(Date.parse(row.due_at) - Date.parse(row.last_seen_at)).toBe(DAY_MS);
    expect(Date.parse(row.due_at), 'due before today').toBeLessThan(Date.now());
  }
  expect(rows[missed.id]).toMatchObject({ in_mistakes: true, due_at: null });

  // Today.
  await page.clock.setSystemTime(new Date());
  await page.reload();
  await expectSynced(page);
  expect(Math.abs((await page.evaluate(() => Date.now())) - Date.now()), 'the browser clock is back in the present').toBeLessThan(MINUTE_MS);
  await expect(page.locator('.action[data-action="review"] .count')).toHaveText('3');
  await expect(page.locator('.action[data-action="review"]')).toBeEnabled();
  expect(await loopCount(page, 'mistakes'), 'the missed one waits in Mistakes, not in the review').toBe(1);

  // The review holds exactly the three due questions.
  await page.locator('.action[data-action="review"]').click();
  expect((await readQuiz(page)).total).toBe(3);
  const reviewed = await finishSession(page, bank, () => 'right');
  expect(reviewed.map((entry) => entry.id).sort()).toEqual(learned.map((entry) => entry.id).sort());
  await page.getByRole('button', { name: 'Done' }).click();
  await expectSynced(page);
  expect(await loopCount(page, 'review')).toBe(0);

  rows = await server.rows();
  for (const entry of learned) {
    const row = rows[entry.id];
    expect(row).toMatchObject({ box: 2, seen: 2, correct: 2, in_mistakes: false });
    expect(Date.parse(row.due_at) - Date.parse(row.last_seen_at), 'next review in 3 days').toBe(3 * DAY_MS);
    expect(Math.abs(Date.parse(row.last_seen_at) - Date.now())).toBeLessThan(5 * MINUTE_MS);
    expect(modes.get(entry.id)).toEqual(['practice', 'review']);
  }
});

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
  expect(await loopCount(page, 'review')).toBe(0);
  await expectView(page, 'home');
});
