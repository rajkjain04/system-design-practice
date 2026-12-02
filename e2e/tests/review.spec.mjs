// Spaced review: a question answered right comes back when its interval has passed.
import { expect, test } from '../helpers/fixtures.mjs';
import { answer, expectView, loadBank, loopCount, next, openApp, readQuiz, stored, syncPill } from '../helpers/app.mjs';

const HOUR = 3600000;
const START = new Date('2026-12-02T10:00:00.000Z');

test('Review due appears once time has passed, and a right answer pushes it further out', async ({ page, api }) => {
  await page.clock.install({ time: START });
  api.timeOffsetMs = START.getTime() - Date.now();
  await openApp(page);
  const bank = await loadBank(page);

  // Learn one new question.
  await page.locator('.action[data-action="learn"]').click();
  const learned = await answer(page, bank, 'right');
  await expect(page.locator('.feedback .verdict')).toContainText('Back in 1 day.');
  await page.getByRole('button', { name: 'End session' }).click();
  await page.getByRole('button', { name: 'Done' }).click();
  await expectView(page, 'home');
  expect(await loopCount(page, 'review')).toBe(0);
  await expect(page.locator('.action[data-action="review"]')).toBeDisabled();
  await expect.poll(() => api.storedAttempts().length).toBe(1);

  // 23 hours later: not yet.
  await page.clock.fastForward(23 * HOUR);
  api.timeOffsetMs += 23 * HOUR;
  await page.reload();
  await expectView(page, 'home');
  expect(await loopCount(page, 'review')).toBe(0);

  // 25 hours after the answer: due.
  await page.clock.fastForward(2 * HOUR);
  api.timeOffsetMs += 2 * HOUR;
  await page.reload();
  await expectView(page, 'home');
  await expect(page.locator('.action[data-action="review"] .count')).toHaveText('1');
  await expect(page.locator('.action[data-action="review"]')).toBeEnabled();
  await expect(page.locator('.stat').nth(2)).toContainText('1'); // yesterday's answer keeps a 1-day streak alive

  await page.locator('.action[data-action="review"]').click();
  const shown = await readQuiz(page);
  expect(shown.id).toBe(learned.id);
  expect(shown.total).toBe(1);
  await answer(page, bank, 'right');
  await expect(page.locator('.feedback .verdict')).toContainText('Back in 3 days.');
  await next(page);
  await expectView(page, 'results');
  await page.getByRole('button', { name: 'Done' }).click();
  expect(await loopCount(page, 'review')).toBe(0);

  await expect.poll(() => api.storedAttempts().length).toBe(2);
  expect(api.storedAttempts()[1].mode).toBe('review');
  const row = api.rows.get(learned.id);
  expect(row.box).toBe(2);
  expect(Date.parse(row.due_at) - Date.parse(row.last_seen_at)).toBe(3 * 24 * HOUR);
  await expect(page.locator('.stat').nth(2)).toContainText('2'); // two days in a row
});

test('a wrong answer in a review goes to Mistakes, not back into the review', async ({ page, api }) => {
  await page.clock.install({ time: START });
  api.timeOffsetMs = START.getTime() - Date.now();
  await openApp(page);
  const bank = await loadBank(page);
  const questions = bank.chapters[0].questions.slice(0, 3);
  for (const question of questions) {
    api.seed({ question_id: question.id, book: question.book, chapter: question.chapter, seen: 1, correct: 1, streak: 1, box: 1, due_at: '2026-12-01T09:00:00.000Z', last_correct: true, last_seen_at: '2026-11-30T09:00:00.000Z' });
  }
  await page.reload();
  await expect(page.locator('.action[data-action="review"] .count')).toHaveText('3');

  await page.locator('.action[data-action="review"]').click();
  const first = await answer(page, bank, 'wrong');
  await expect(page.locator('.feedback .verdict')).toContainText('Saved to Mistakes');
  await next(page);
  const second = await answer(page, bank, 'right');
  await next(page);
  const third = await answer(page, bank, 'right');
  await next(page);
  await expectView(page, 'results');
  expect(new Set([first.id, second.id, third.id]).size, 'three different questions, none repeated').toBe(3);
  await expect(page.getByRole('button', { name: 'Next round' })).toHaveCount(0);

  await page.getByRole('button', { name: 'Done' }).click();
  expect(await loopCount(page, 'review')).toBe(0);
  expect(await loopCount(page, 'mistakes')).toBe(1);
});

test('review asks the most overdue question first', async ({ page, api }) => {
  await page.clock.install({ time: START });
  api.timeOffsetMs = START.getTime() - Date.now();
  await openApp(page);
  const bank = await loadBank(page);
  const [a, b, c] = bank.chapters[0].questions;
  const row = (question, dueAt) => ({ question_id: question.id, book: question.book, chapter: question.chapter, seen: 1, correct: 1, streak: 1, box: 1, due_at: dueAt, last_correct: true });
  api.seed(row(a, '2026-12-01T09:00:00.000Z'));
  api.seed(row(b, '2026-11-20T09:00:00.000Z')); // the most overdue
  api.seed(row(c, '2026-11-28T09:00:00.000Z'));
  await page.reload();
  await expect(page.locator('.action[data-action="review"] .count')).toHaveText('3');

  await page.locator('.action[data-action="review"]').click();
  const order = [];
  for (let i = 0; i < 3; i++) {
    order.push((await answer(page, bank, 'right')).id);
    await next(page);
  }
  expect(order).toEqual([b.id, c.id, a.id]);
});

test('a phone clock that runs a day ahead: a question learned now is not due at once, and the answer carries the server\'s time', async ({ page, api }) => {
  // The server pulls an answer stamped in its future back to its own time. A phone that kept
  // counting in its own (wrong) time would see the question as due the moment it was learned,
  // and reviewing it would change nothing on the server: too early.
  await page.clock.install({ time: new Date(Date.now() + 24 * HOUR) });
  await openApp(page);
  const bank = await loadBank(page);
  await expect(syncPill(page)).toHaveAttribute('data-state', 'synced');

  await page.locator('.action[data-action="learn"]').click();
  const learned = await answer(page, bank, 'right');
  await expect(page.locator('.feedback .verdict')).toContainText('Back in 1 day.');
  await page.getByRole('button', { name: 'End session' }).click();
  await page.getByRole('button', { name: 'Done' }).click();
  await expectView(page, 'home');
  await expect(syncPill(page)).toHaveAttribute('data-state', 'synced');

  expect(api.storedAttempts().length).toBe(1);
  const sent = api.calls('POST', '/api/attempts')[0].body.attempts[0];
  expect(Math.abs(Date.parse(sent.answered_at) - Date.now()), 'sent with the server\'s time, not the phone\'s').toBeLessThan(60000);
  expect((await stored(page, 'progress'))[learned.id]).toEqual(api.rows.get(learned.id));
  expect(await loopCount(page, 'review')).toBe(0);
  await expect(page.locator('.action[data-action="review"]')).toBeDisabled();

  // The same after the app is opened again: the difference is found out anew from the server's first answer.
  await page.reload();
  await expectView(page, 'home');
  await expect(syncPill(page)).toHaveAttribute('data-state', 'synced');
  await expect(page.locator('.action[data-action="review"] .count')).toHaveText('0');
  await expect(page.locator('.action[data-action="review"]')).toBeDisabled();
});
