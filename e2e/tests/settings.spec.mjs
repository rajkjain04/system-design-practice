// Settings and round sizes: every round takes its whole pool; reset; the old "re-ask misses" behaviour is gone for good.
import { expect, test } from '../helpers/fixtures.mjs';
import { answer, chapterHash, expectView, finishSession, firstChapter, loadBank, loopCount, next, openApp, readQuiz, stored } from '../helpers/app.mjs';
import { mistakeRow, seedMixed } from '../helpers/seed.mjs';

test('every round takes its whole pool: new, all, and every mistake (not 10); no round-size setting', async ({ page, api }) => {
  await openApp(page);
  const bank = await loadBank(page);
  const chapter = firstChapter(bank);
  const count = chapter.questions.length;
  test.skip(count < 13, 'needs a chapter with more than 12 questions');

  const lengthOf = async (button) => {
    await page.goto('/' + chapterHash(chapter));
    await expectView(page, 'chapter');
    await page.getByRole('button', { name: button }).click();
    const total = (await readQuiz(page)).total;
    await page.getByRole('button', { name: 'End session' }).click();
    await expectView(page, 'home');
    return total;
  };

  expect(await lengthOf(/Practice new/), 'new questions come as the whole chapter').toBe(count);
  expect(await lengthOf(/Practice all/), 'Practice all is the whole chapter').toBe(count);

  // Twelve mistakes, more than the old round of 10: one round takes all of them.
  for (const question of chapter.questions.slice(0, 12)) api.seed(mistakeRow(question, Date.now()));
  await page.reload();
  await expectView(page, 'home');
  expect(await lengthOf(/Mistakes/), 'Mistakes takes every mistake in the chapter').toBe(12);

  await page.goto('/#/settings');
  await expect(page.getByRole('group', { name: 'Theme' })).toBeVisible();
  await expect(page.getByRole('group', { name: 'Round size' })).toHaveCount(0);
});

test('there is no "re-ask misses" option anywhere', async ({ page, api }) => {
  await openApp(page);
  const bank = await loadBank(page);
  seedMixed(api, bank);
  await page.reload();
  await expect(page.locator('.action[data-action="mistakes"]')).toBeEnabled();

  const screens = ['#/', '#/settings', '#/mistakes', chapterHash(bank.chapters[0])];
  for (const hash of screens) {
    await page.goto('/' + hash);
    await expect(page.locator('#app')).not.toContainText(/re-?ask|come back in a few|retry the/i);
  }
  await page.goto('/#/settings');
  await expect(page.locator('.switch')).toHaveCount(1); // auto-advance is the only toggle
  await expect(page.locator('.switch')).not.toBeChecked();
});

test('reset chapter progress asks first, then clears that chapter only', async ({ page, api }) => {
  await openApp(page);
  const bank = await loadBank(page);
  test.skip(bank.chapters.length < 2, 'needs two chapters');
  seedMixed(api, bank);
  await page.reload();
  await expect(page.locator('.action[data-action="mistakes"]')).toBeEnabled();
  const [first, second] = bank.chapters;
  const rowsInSecond = [...api.rows.values()].filter((row) => row.chapter === second.chapter).length;
  expect(rowsInSecond).toBeGreaterThan(0);

  await page.goto('/' + chapterHash(first));
  await expectView(page, 'chapter');
  await expect(page.locator('.btn[data-kind="new"] .n')).toHaveText('0');

  // Cancel: nothing happens.
  page.once('dialog', (dialog) => dialog.dismiss());
  await page.getByRole('button', { name: 'Reset chapter progress' }).click();
  expect(api.calls('POST', '/api/reset').length).toBe(0);

  page.once('dialog', (dialog) => {
    expect(dialog.message()).toContain('chapter ' + first.chapter);
    dialog.accept();
  });
  await page.getByRole('button', { name: 'Reset chapter progress' }).click();
  await expect(page.locator('.btn[data-kind="new"] .n')).toHaveText(String(first.questions.length));
  expect(api.calls('POST', '/api/reset')[0].body).toEqual({ scope: 'chapter', book: first.book, chapter: first.chapter });
  expect([...api.rows.values()].filter((row) => row.chapter === first.chapter).length).toBe(0);
  expect([...api.rows.values()].filter((row) => row.chapter === second.chapter).length).toBe(rowsInSecond);
});

test('reset all progress asks first, then clears everything', async ({ page, api }) => {
  await openApp(page);
  const bank = await loadBank(page);
  await page.locator('.action[data-action="learn"]').click();
  await answer(page, bank, 'wrong');
  await next(page);
  await finishSession(page, bank, () => 'right');
  await page.getByRole('button', { name: 'Done' }).click();
  expect(await loopCount(page, 'mistakes')).toBe(1);

  await page.goto('/#/settings');
  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: 'Reset all progress' }).click();
  await expect(page.getByRole('alert')).toHaveText('Progress erased.');
  expect(api.calls('POST', '/api/reset')[0].body).toEqual({ scope: 'all' });
  expect(api.rows.size).toBe(0);
  expect(await stored(page, 'progress')).toEqual({});

  await page.getByRole('link', { name: /Home/ }).click();
  await expectView(page, 'home');
  expect(await loopCount(page, 'mistakes')).toBe(0);
  expect(await loopCount(page, 'learn')).toBe(firstChapter(bank).questions.length);
});

test('read answers: every question with its answer, hide all, tap to reveal one', async ({ page }) => {
  await openApp(page);
  const bank = await loadBank(page);
  const chapter = firstChapter(bank);
  await page.goto('/' + chapterHash(chapter));
  await page.getByRole('link', { name: /Read answers/ }).click();
  await expectView(page, 'sheet');

  await expect(page.locator('.review-item')).toHaveCount(chapter.questions.length);
  const firstQuestion = chapter.questions[0];
  const firstCard = page.locator('.review-item').first();
  await expect(firstCard).toContainText(firstQuestion.q);
  await expect(firstCard.locator('.reveal')).toContainText(firstQuestion.options[firstQuestion.answer]);
  await expect(firstCard.locator('.reveal')).toContainText(firstQuestion.explain);

  await page.locator('.toggle-row').click();
  await expect(page.locator('.review-item .reveal:visible')).toHaveCount(0);
  await firstCard.locator('.reveal-toggle').click();
  await expect(firstCard.locator('.reveal')).toBeVisible();
  await expect(page.locator('.review-item .reveal:visible')).toHaveCount(1);
});
