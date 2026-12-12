// True/False questions: always shown as True, then False (every other question's options are shuffled).
import { expect, screenshot, test } from '../helpers/fixtures.mjs';
import { answer, expectView, loadBank, next, openApp, readQuiz } from '../helpers/app.mjs';
import { learnedRow } from '../helpers/seed.mjs';

const isTrueFalse = (question) => question.options.length === 2 && question.options[0] === 'True' && question.options[1] === 'False';

test('True/False questions always read True, then False', async ({ page, api }, testInfo) => {
  await openApp(page);
  const bank = await loadBank(page);
  // Find a chapter, in any book, that has True/False questions.
  const all = [...bank.byId.values()];
  const sample = all.find(isTrueFalse);
  test.skip(!sample, 'no True/False questions in the data');
  const chapterQuestions = all.filter((question) => question.book === sample.book && question.chapter === sample.chapter);
  const trueFalse = chapterQuestions.filter(isTrueFalse);

  // Mark every other question in the chapter as learned, so "Practice new" holds only True/False ones.
  for (const question of chapterQuestions) if (!isTrueFalse(question)) api.seed(learnedRow(question, Date.now(), 1, 5));
  await page.goto('/#/chapter/' + sample.book + '/' + sample.chapter);
  await page.reload();
  await expectView(page, 'chapter');
  await expect(page.locator('.btn[data-kind="new"] .n')).toHaveText(String(trueFalse.length));
  await page.getByRole('button', { name: /Practice new/ }).click();

  const shown = await readQuiz(page);
  expect(isTrueFalse(bank.byId.get(shown.id))).toBe(true);
  expect(shown.options).toEqual(['True', 'False']);
  if (process.env.SHOT_DIR) await screenshot(page, { path: process.env.SHOT_DIR + '/tf-' + testInfo.project.name + '-question.png' });
  await answer(page, bank, 'wrong');
  await expect(page.locator('.feedback .verdict')).toContainText('Not quite');
  if (process.env.SHOT_DIR) await screenshot(page, { path: process.env.SHOT_DIR + '/tf-' + testInfo.project.name + '-feedback.png' });
  await next(page);
  if (trueFalse.length > 1) expect((await readQuiz(page)).options, 'still True, then False').toEqual(['True', 'False']);
});
