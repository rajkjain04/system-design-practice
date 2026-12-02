// Mistakes: where missed questions wait. One leaves after two right answers in a row.
import { expect, test } from '../helpers/fixtures.mjs';
import { answer, expectView, finishSession, loadBank, loopCount, next, openApp, readQuiz } from '../helpers/app.mjs';
import { mistakeRow } from '../helpers/seed.mjs';

test('a mistakes drill clears a question after two right answers in a row', async ({ page, api }) => {
  await openApp(page);
  const bank = await loadBank(page);
  const question = bank.chapters[0].questions[0];
  api.seed(mistakeRow(question, Date.now()));
  await page.reload();
  await expect(page.locator('.action[data-action="mistakes"] .count')).toHaveText('1');

  // Home -> Mistakes list -> Drill all.
  await page.locator('.action[data-action="mistakes"]').click();
  await expectView(page, 'mistakes');
  await expect(page.locator('.mistakes-count')).toContainText('1');
  await expect(page.getByText('A question leaves this list after 2 right answers in a row.')).toBeVisible();
  await expect(page.locator('.review-item')).toContainText(question.q);
  await expect(page.locator('.review-item .chip.mistake')).toHaveText('0 of 2 right');

  // First right answer: still a mistake.
  await page.getByRole('button', { name: 'Drill all' }).click();
  expect((await readQuiz(page)).id).toBe(question.id);
  await answer(page, bank, 'right');
  await expect(page.locator('.feedback .verdict')).toContainText('Correct');
  await expect(page.locator('.feedback .verdict')).toContainText('One more right answer clears it.');
  await next(page);
  await expectView(page, 'results');
  await expect(page.getByRole('button', { name: 'Next round' }), 'no automatic or offered re-ask of the same question').toHaveCount(0);
  await page.getByRole('button', { name: 'Done' }).click();
  expect(await loopCount(page, 'mistakes')).toBe(1);
  await expect.poll(() => api.rows.get(question.id).fix_streak).toBe(1);

  // Second right answer in a row: cleared.
  await page.locator('.action[data-action="mistakes"]').click();
  await expect(page.locator('.review-item .chip.mistake')).toHaveText('1 of 2 right');
  await page.getByRole('button', { name: 'Drill all' }).click();
  await answer(page, bank, 'right');
  await expect(page.locator('.feedback .verdict')).toContainText('Cleared from Mistakes. Back in 1 day.');
  await next(page);
  await page.getByRole('link', { name: /Mistakes/ }).click();
  await expectView(page, 'mistakes');
  await expect(page.getByRole('heading', { name: 'No mistakes' })).toBeVisible();
  await expect(page.locator('.review-item')).toHaveCount(0);

  await expect.poll(() => api.rows.get(question.id).in_mistakes).toBe(false);
  const row = api.rows.get(question.id);
  expect([row.box, row.fix_streak]).toEqual([1, 0]);
  expect(api.storedAttempts().every((attempt) => attempt.mode === 'mistakes')).toBe(true);

  await page.goto('/#/');
  await expectView(page, 'home');
  expect(await loopCount(page, 'mistakes')).toBe(0);
  await expect(page.locator('.action[data-action="mistakes"]')).toBeDisabled();
});

test('a wrong answer in between starts the count again', async ({ page, api }) => {
  await openApp(page);
  const bank = await loadBank(page);
  const question = bank.chapters[0].questions[0];
  api.seed(mistakeRow(question, Date.now(), 1)); // one right answer so far
  await page.reload();
  await expect(page.locator('.action[data-action="mistakes"] .count')).toHaveText('1');

  for (const how of ['wrong', 'right']) {
    await page.goto('/#/mistakes');
    await expectView(page, 'mistakes');
    await page.getByRole('button', { name: 'Drill all' }).click();
    await answer(page, bank, how);
    await next(page);
    await page.getByRole('button', { name: 'Done' }).click();
    await expectView(page, 'home');
    expect(await loopCount(page, 'mistakes'), 'still a mistake after answering ' + how).toBe(1);
  }
  await expect.poll(() => api.rows.get(question.id).fix_streak).toBe(1);
});

test('mistakes are grouped by chapter, each with its own Drill', async ({ page, api }) => {
  await openApp(page);
  const bank = await loadBank(page);
  test.skip(bank.chapters.length < 2, 'needs two chapters');
  const [first, second] = bank.chapters;
  api.seed(mistakeRow(first.questions[0], Date.now()));
  api.seed(mistakeRow(first.questions[1], Date.now()));
  api.seed(mistakeRow(second.questions[0], Date.now()));
  await page.reload();
  await expect(page.locator('.action[data-action="mistakes"] .count')).toHaveText('3');

  await page.goto('/#/mistakes');
  await expectView(page, 'mistakes');
  await expect(page.locator('.group')).toHaveCount(2);
  await expect(page.locator('.group').nth(0).locator('.review-item')).toHaveCount(2);
  await expect(page.locator('.group').nth(1).locator('.review-item')).toHaveCount(1);
  // Answers stay hidden until tapped.
  await expect(page.locator('.review-item .reveal').first()).toBeHidden();

  // Drill only the second chapter.
  await page.locator('.group').nth(1).getByRole('button', { name: /Drill/ }).click();
  const shown = await readQuiz(page);
  expect(shown.total).toBe(1);
  expect(shown.id).toBe(second.questions[0].id);
  await page.getByRole('button', { name: 'End session' }).click();

  // Drill all: every mistake once, with a chapter chip because it spans chapters.
  await page.goto('/#/mistakes');
  await page.getByRole('button', { name: 'Drill all' }).click();
  await expect(page.locator('.qmeta .chip').nth(1)).toHaveText(/^Ch \d+$/);
  const seen = await finishSession(page, bank, () => 'wrong');
  expect(seen.map((entry) => entry.id).sort()).toEqual([first.questions[0].id, first.questions[1].id, second.questions[0].id].sort());
});
