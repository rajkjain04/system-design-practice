// The device clock vs the server clock (the Review screen itself was removed).
import { expect, test } from '../helpers/fixtures.mjs';
import { answer, expectView, loadBank, loopCount, next, openApp, readQuiz, stored, syncPill } from '../helpers/app.mjs';

const HOUR = 3600000;
const START = new Date('2026-12-02T10:00:00.000Z');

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

  // The same after the app is opened again: the difference is found out anew from the server's first answer.
  await page.reload();
  await expectView(page, 'home');
  await expect(syncPill(page)).toHaveAttribute('data-state', 'synced');
});
