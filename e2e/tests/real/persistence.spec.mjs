// REAL backend. c. Progress lives in the database, not on the device.
//               h. Reset chapter progress.
import { answer, chapterHash, expectView, loadBank, next, stored } from '../../helpers/app.mjs';
import { endSession, expect, expectSynced, openSignedIn, readHome, test, wipeDeviceAndReload } from '../../helpers/real.mjs';

test('c. progress lives in the database: wipe the device, keep the cookie, and everything comes back', async ({ page, server, browser }) => {
  await openSignedIn(page, server);
  const bank = await loadBank(page);

  // A few answers: one wrong, three right.
  await page.locator('.action[data-action="learn"]').click();
  const missed = await answer(page, bank, 'wrong');
  await next(page);
  const learned = [];
  for (let i = 0; i < 3; i++) {
    learned.push(await answer(page, bank, 'right'));
    if (i < 2) await next(page);
  }
  await endSession(page);

  const homeBefore = await readHome(page);
  const deviceBefore = await stored(page, 'progress');
  expect(homeBefore.mistakes).toBe(1);
  expect(Object.keys(deviceBefore).sort()).toEqual([missed.id, ...learned.map((entry) => entry.id)].sort());
  // What the device holds after the sync is exactly what the database holds.
  expect(deviceBefore).toEqual(await server.rows());
  const statsBefore = (await server.progress()).stats;
  expect(String(statsBefore.today.answered), 'Home shows the server\'s count for today').toBe(homeBefore.today);
  expect(statsBefore.streak_days).toBeGreaterThanOrEqual(1);

  // Wipe everything the device stored. The session cookie is not in localStorage, so it survives.
  await wipeDeviceAndReload(page);
  await expectSynced(page);
  expect(await readHome(page), 'the same numbers, now from the server alone').toEqual(homeBefore);
  expect(await stored(page, 'progress')).toEqual(deviceBefore);

  await page.goto('/#/mistakes');
  await expectView(page, 'mistakes');
  await expect(page.locator('.review-item')).toHaveCount(1);
  await expect(page.locator('.review-item')).toContainText(missed.text);

  // A second device that has nothing but the cookie sees the same.
  const cookies = await page.context().cookies();
  const otherDevice = await browser.newContext({ storageState: { cookies: cookies, origins: [] } });
  try {
    const otherPage = await otherDevice.newPage();
    await otherPage.goto('/');
    await expectSynced(otherPage);
    expect(await readHome(otherPage)).toEqual(homeBefore);
  } finally {
    await otherDevice.close();
  }
});

test('h. reset chapter progress: that chapter starts over on the server, the other chapters are untouched', async ({ page, server }) => {
  await openSignedIn(page, server);
  const bank = await loadBank(page);
  test.skip(bank.chapters.length < 2, 'needs two chapters to show that only one is reset');
  const [first, second] = bank.chapters;

  /** Practise new questions of one chapter: answer as told, then end the session. */
  async function practise(chapter, pattern) {
    await page.goto('/' + chapterHash(chapter));
    await expectView(page, 'chapter');
    await page.locator('.btn[data-kind="new"]').click();
    const ids = [];
    for (let i = 0; i < pattern.length; i++) {
      ids.push((await answer(page, bank, pattern[i])).id);
      if (i < pattern.length - 1) await next(page);
    }
    await endSession(page);
    return ids;
  }
  const firstIds = await practise(first, ['wrong', 'right', 'right']);
  const secondIds = await practise(second, ['right', 'wrong']);
  expect(Object.keys(await server.rows()).sort()).toEqual([...firstIds, ...secondIds].sort());
  const todayBefore = (await server.progress()).stats.today.answered;

  // The first chapter's screen, before and after the reset.
  await page.goto('/' + chapterHash(first));
  await expectView(page, 'chapter');
  await expect(page.locator('.btn[data-kind="new"] .n')).toHaveText(String(first.questions.length - 3));
  await expect(page.locator('.btn[data-kind="mistakes"] .n')).toHaveText('1');
  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: 'Reset chapter progress' }).click();
  await expect(page.locator('.btn[data-kind="new"] .n')).toHaveText(String(first.questions.length));
  await expect(page.locator('.btn[data-kind="mistakes"] .n')).toHaveText('0');
  await expect(page.locator('.btn[data-kind="mistakes"]')).toBeDisabled();

  // The database: the first chapter's rows are gone, the second chapter's are all still there.
  const rows = await server.rows();
  expect(Object.keys(rows).sort()).toEqual(secondIds.slice().sort());
  for (const id of secondIds) expect(rows[id]).toMatchObject({ book: second.book, chapter: second.chapter, seen: 1 });
  // The answer history is kept, so today's count does not go backwards.
  expect((await server.progress()).stats.today.answered).toBe(todayBefore);

  // From the server alone: one mistake left (the second chapter's), the first chapter all new again.
  await page.goto('/#/');
  await expectView(page, 'home');
  await wipeDeviceAndReload(page);
  await expectSynced(page);
  const home = await readHome(page);
  expect(home.mistakes).toBe(1);
  expect(home.learn, 'Learn new points at the first chapter again, with every question').toBe(first.questions.length);
});

test('h2. reset all progress from Settings empties the database; the answer history stays', async ({ page, server }) => {
  await openSignedIn(page, server);
  const bank = await loadBank(page);
  await page.locator('.action[data-action="learn"]').click();
  await answer(page, bank, 'wrong');
  await next(page);
  await answer(page, bank, 'right');
  await endSession(page);
  expect(Object.keys(await server.rows()).length).toBe(2);
  const todayBefore = (await server.progress()).stats.today.answered;

  await page.goto('/#/settings');
  await expectView(page, 'settings');
  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: 'Reset all progress' }).click();
  await expect(page.getByRole('alert')).toHaveText('Progress erased.');
  expect(await server.rows()).toEqual({});
  expect((await server.progress()).stats.today.answered).toBe(todayBefore);

  await page.goto('/#/');
  await expectSynced(page);
  const home = await readHome(page);
  expect(home.mistakes).toBe(0);
  expect(home.review).toBe(0);
  expect(home.learn).toBe(bank.chapters[0].questions.length);
  expect(home.mastered.startsWith('0/')).toBe(true);
  expect(home.today, 'today still counts the answers given before the reset').toBe(String(todayBefore));
});
