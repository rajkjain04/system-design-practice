// REAL backend. d. A mistakes drill: two right answers in a row take the question off the list.
import { answer, expectView, loadBank, loopCount, next, readQuiz } from '../../helpers/app.mjs';
import { DAY_MS, endSession, expect, expectSynced, openSignedIn, test, wipeDeviceAndReload } from '../../helpers/real.mjs';

test('d. a mistakes drill: one right answer is not enough, two in a row remove the question from Mistakes', async ({ page, server }) => {
  await openSignedIn(page, server);
  const bank = await loadBank(page);

  // Get one question wrong.
  await page.locator('.action[data-action="learn"]').click();
  const missed = await answer(page, bank, 'wrong');
  await endSession(page);
  expect(await loopCount(page, 'mistakes')).toBe(1);

  /** Open Mistakes, start the drill and answer the one question right. */
  async function drillOnce(chipBefore, verdictAfter) {
    await page.locator('.action[data-action="mistakes"]').click();
    await expectView(page, 'mistakes');
    await expect(page.locator('.review-item')).toHaveCount(1);
    await expect(page.locator('.review-item')).toContainText(missed.text);
    await expect(page.locator('.review-item .chip.mistake')).toHaveText(chipBefore);
    await page.getByRole('button', { name: 'Drill all' }).click();
    const shown = await readQuiz(page);
    expect(shown.id).toBe(missed.id);
    expect(shown.total, 'the drill holds the one mistake, once').toBe(1);
    await answer(page, bank, 'right');
    await expect(page.locator('.feedback .verdict')).toContainText(verdictAfter);
    await next(page);
    await expectView(page, 'results');
    await page.getByRole('button', { name: 'Done' }).click();
    await expectSynced(page);
  }

  // First right answer: still a mistake.
  await drillOnce('0 of 2 right', 'One more right answer clears it.');
  expect(await loopCount(page, 'mistakes')).toBe(1);
  expect((await server.rows())[missed.id]).toMatchObject({ in_mistakes: true, fix_streak: 1, seen: 2, box: 0, due_at: null });

  // Second right answer in a row: cleared.
  await drillOnce('1 of 2 right', 'Cleared from Mistakes. Back in 1 day.');
  expect(await loopCount(page, 'mistakes')).toBe(0);
  await expect(page.locator('.action[data-action="mistakes"]')).toBeDisabled();

  const row = (await server.rows())[missed.id];
  expect(row).toMatchObject({ in_mistakes: false, fix_streak: 0, box: 1, seen: 3, correct: 2, wrong: 1, streak: 2, last_correct: true });
  expect(Date.parse(row.due_at) - Date.parse(row.last_seen_at), 'back for review one day later').toBe(DAY_MS);

  // And it is really gone on the server, not only on this device.
  await wipeDeviceAndReload(page);
  await expectSynced(page);
  expect(await loopCount(page, 'mistakes')).toBe(0);
  await page.goto('/#/mistakes');
  await expectView(page, 'mistakes');
  await expect(page.getByRole('heading', { name: 'No mistakes' })).toBeVisible();
});
