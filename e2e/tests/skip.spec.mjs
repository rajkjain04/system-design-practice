// Skipping and revisiting questions, the question list with right / wrong marks, and the area tracker.
import { expect, screenshot, test } from '../helpers/fixtures.mjs';
import { answer, expectView, loadBank, next, openApp, readQuiz } from '../helpers/app.mjs';
import { learnedRow, mistakeRow } from '../helpers/seed.mjs';

/** A Hello Interview chapter with areas, its questions in file order, and its area list. */
async function chapterWithAreas(page, bank, smallest = false) {
  const book = bank.books.find((entry) => entry.key === 'hi');
  test.skip(!book, 'no Hello Interview book in the data');
  const bySize = book.chapters.slice().sort((a, b) => a.count - b.count);
  const entry = smallest ? bySize[0] : book.chapters.find((chapter) => chapter.count >= 20 && chapter.count <= 60) || book.chapters[0];
  const file = await (await page.request.get('/data/' + entry.file)).json();
  test.skip(!Array.isArray(file.areas), 'this chapter has no areas');
  return { number: entry.chapter, areas: file.areas, questions: file.questions };
}

const position = async (page) => (await readQuiz(page)).position;

test('the ‹ › buttons skip and go back; the list marks right and wrong; Next comes back for skipped ones', async ({ page, isMobile }, testInfo) => {
  await openApp(page);
  const bank = await loadBank(page);
  const chapter = await chapterWithAreas(page, bank);
  await page.goto('/#/chapter/hi/' + chapter.number);
  await expectView(page, 'chapter');
  await page.getByRole('button', { name: /Practice all/ }).click();

  // The round follows the chapter's areas, in order.
  const first = await readQuiz(page);
  expect(first.id).toBe(chapter.questions[0].id);
  await expect(page.locator('.area-row .area-name')).toHaveText(chapter.areas);
  await expect(page.locator('.area-line .area-name')).toHaveText(chapter.questions[0].area);
  await expect(page.locator('.area-row.is-current .area-name')).toHaveText(chapter.questions[0].area);
  await expect(page.locator('.qnav-prev')).toBeDisabled();

  // Wide screens show the side panels; phones show the strip and the area line instead.
  if (isMobile) {
    await expect(page.locator('.qstrip')).toBeVisible();
    await expect(page.locator('.area-line')).toBeVisible();
    await expect(page.locator('.qlist')).toBeHidden();
    await expect(page.locator('.areas-panel')).toBeHidden();
  } else {
    await expect(page.locator('.qlist')).toBeVisible();
    await expect(page.locator('.areas-panel')).toBeVisible();
    await expect(page.locator('.qstrip')).toBeHidden();
  }

  // Skip the first question, answer the second right.
  await page.locator('.qnav-next').click();
  expect(await position(page)).toBe(2);
  await expect(page.locator('.feedback')).toHaveCount(0);
  await answer(page, bank, 'right');
  await expect(page.locator('.qlist-row').nth(1)).toHaveClass(/is-right/);
  await expect(page.locator('.qstrip-dot').nth(1)).toHaveClass(/is-right/);
  await expect(page.locator('.qlist-row').nth(0)).toHaveClass(/is-open/);

  // Back to the first: still open. Answer it wrong.
  await page.locator('.qnav-prev').click();
  expect(await position(page)).toBe(1);
  await expect(page.locator('.feedback')).toHaveCount(0);
  await answer(page, bank, 'wrong');
  await expect(page.locator('.qlist-row').nth(0)).toHaveClass(/is-wrong/);
  await expect(page.locator('.qlist-row').nth(0).locator('.qlist-mark')).toHaveText('✗');
  await expect(page.locator('.qlist-row').nth(1).locator('.qlist-mark')).toHaveText('✓');
  await expect(page.locator('.qlist .panel-count')).toHaveText('2/' + chapter.questions.length);

  // Forward again: the answered question shows its answer and cannot be answered twice.
  await page.locator('.qnav-next').click();
  expect(await position(page)).toBe(2);
  await expect(page.locator('.feedback')).toBeVisible();
  await expect(page.locator('.opt.correct')).toHaveCount(1);
  await expect(page.locator('.opt').first()).toBeDisabled();

  // Next after an answered question goes to the next one not answered yet.
  await next(page);
  expect(await position(page)).toBe(3);

  // Jump from the list (or the strip) straight to the last question.
  const last = chapter.questions.length;
  if (isMobile) await page.locator('.qstrip-dot').nth(last - 1).click();
  else await page.locator('.qlist-row').nth(last - 1).click();
  expect(await position(page)).toBe(last);
  await expect(page.locator('.qnav-next')).toBeDisabled();
  await expect(page.locator('.area-line .area-name')).toHaveText(chapter.questions[last - 1].area);
  if (process.env.SHOT_DIR) await screenshot(page, { path: process.env.SHOT_DIR + '/skip-' + testInfo.project.name + '.png' });

  // Ending shows the two answered, in the round's order.
  await page.getByRole('button', { name: 'End session' }).click();
  await expectView(page, 'results');
  await expect(page.locator('.result-score')).toHaveText('1 / 2');
});

test('a skipped question comes back after the last one, then the round finishes', async ({ page }) => {
  test.setTimeout(120000); // answers a whole (small) chapter
  await openApp(page);
  const bank = await loadBank(page);
  const chapter = await chapterWithAreas(page, bank, true);
  await page.goto('/#/chapter/hi/' + chapter.number);
  await expectView(page, 'chapter');
  await page.getByRole('button', { name: /Practice all/ }).click();
  const total = (await readQuiz(page)).total;

  await page.locator('.qnav-next').click(); // skip question 1
  for (let n = 2; n <= total; n++) {
    expect(await position(page)).toBe(n);
    await answer(page, bank, 'right');
    if (n === total) await expect(page.locator('.nextbar .btn'), 'one is still open').toHaveText('Next');
    await next(page);
  }
  expect(await position(page), 'back to the skipped one').toBe(1);
  await answer(page, bank, 'right');
  await expect(page.locator('.nextbar .btn')).toHaveText('See results');
  await next(page);
  await expectView(page, 'results');
  await expect(page.locator('.result-score')).toHaveText(total + ' / ' + total);
});

test('the arrow keys skip ahead and go back, answered or not', async ({ page, isMobile }) => {
  test.skip(Boolean(isMobile), 'keyboard shortcuts are for the laptop');
  await openApp(page);
  const bank = await loadBank(page);
  await page.locator('.action[data-action="learn"]').click();
  expect(await position(page)).toBe(1);
  await page.keyboard.press('ArrowLeft'); // nothing before the first
  expect(await position(page)).toBe(1);
  await page.keyboard.press('ArrowRight');
  expect(await position(page)).toBe(2);
  await page.keyboard.press('ArrowLeft');
  expect(await position(page)).toBe(1);
  await answer(page, bank, 'right');
  await page.keyboard.press('ArrowRight');
  expect(await position(page)).toBe(2);
  await expect(page.locator('.feedback')).toHaveCount(0);
  await page.keyboard.press('ArrowLeft');
  expect(await position(page)).toBe(1);
  await expect(page.locator('.feedback')).toBeVisible();
});

test('Practice all shows the full overview: past results outlined until answered this round', async ({ page, api }) => {
  await openApp(page);
  const bank = await loadBank(page);
  const chapter = bank.chapters[0];
  api.seed(learnedRow(chapter.questions[0], Date.now(), 1, 5)); // right last time
  api.seed(mistakeRow(chapter.questions[1], Date.now())); // wrong last time
  await page.reload();
  await page.goto('/#/chapter/' + chapter.book + '/' + chapter.chapter);
  await expectView(page, 'chapter');
  await page.getByRole('button', { name: /Practice all/ }).click();
  expect((await readQuiz(page)).total, 'Practice all includes answered questions').toBe(chapter.questions.length);
  await expect(page.locator('.qlist-row').nth(0)).toHaveClass(/was-right/);
  await expect(page.locator('.qlist-row').nth(1)).toHaveClass(/was-wrong/);
  await expect(page.locator('.qlist-row').nth(2)).not.toHaveClass(/was-/);
  await expect(page.locator('.qstrip-dot').nth(1)).toHaveClass(/was-wrong/);
  // Answering this round replaces the past look with this round's result.
  await answer(page, bank, 'wrong');
  await expect(page.locator('.qlist-row').nth(0)).toHaveClass(/is-wrong/);
  await expect(page.locator('.qlist-row').nth(0)).not.toHaveClass(/was-right/);
});
