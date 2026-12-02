// A tap that comes right after the tap that changed the screen was not meant for what is there
// now: the second half of a double tap, or a tap on Next that lands just after auto-advance.
// Such a tap must never be recorded as an answer, and must never skip the feedback.
//
// The page clock is paused in these tests, so "right after" is exact: nothing the quiz times
// can run out until the test moves the clock on.
import { expect, test } from '../helpers/fixtures.mjs';
import { expectView, loadBank, openApp, readQuiz, stored, syncPill, tapsOpen } from '../helpers/app.mjs';

// The same numbers as in public/js/views/quiz.js.
const OPTIONS_HOLD_MS = 400;
const NEXT_HOLD_MS = 300;
const AUTO_ADVANCE_MS = 1100;

/** A finger (or a mouse) coming down in the middle of an element: no waiting and no checks, unlike click(). */
async function rawTap(page, locator, hasTouch) {
  const box = await locator.boundingBox();
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  if (hasTouch) await page.touchscreen.tap(x, y);
  else await page.mouse.click(x, y);
}

/** Tap every option, wherever on the screen the stray tap may land. */
async function rawTapEveryOption(page, hasTouch) {
  const options = await page.locator('.opt').all();
  expect(options.length).toBeGreaterThanOrEqual(2);
  for (const option of options) await rawTap(page, option, hasTouch);
}

async function openWithPausedClock(page) {
  await page.clock.install();
  await openApp(page);
  await expect(syncPill(page)).toHaveAttribute('data-state', 'synced');
  await page.clock.pauseAt(Date.now() + 1000);
}

async function answeredSoFar(page) {
  return (await stored(page, 'session')).results.length;
}

test('a double tap never answers the question it opens and never skips the feedback', async ({ page, api, hasTouch }) => {
  await openWithPausedClock(page);

  // A double tap on "Learn new": the second tap comes down on the question the first one opened.
  await rawTap(page, page.locator('.action[data-action="learn"]'), hasTouch);
  const first = await readQuiz(page);
  await rawTapEveryOption(page, hasTouch);
  await expect(page.locator('.feedback')).toHaveCount(0);
  expect(await answeredSoFar(page)).toBe(0);

  // A moment later the options take taps as usual.
  await page.clock.runFor(OPTIONS_HOLD_MS);
  await rawTap(page, page.locator('.opt').first(), hasTouch);
  await expect(page.locator('.feedback')).toBeVisible();
  expect(await answeredSoFar(page)).toBe(1);

  // A double tap on an option: the second tap comes down on Next, which has just appeared.
  await rawTap(page, page.locator('.nextbar .btn'), hasTouch);
  await expect(page.locator('.qcard')).toHaveAttribute('data-qid', first.id);
  await expect(page.locator('.feedback')).toBeVisible();

  // A moment later Next works, and a double tap on it does not answer the question that follows.
  await page.clock.runFor(NEXT_HOLD_MS);
  await rawTap(page, page.locator('.nextbar .btn'), hasTouch);
  await expect(page.locator('.qcard .count')).toHaveText('2 / ' + first.total);
  await rawTapEveryOption(page, hasTouch);
  await expect(page.locator('.feedback')).toHaveCount(0);
  expect(await answeredSoFar(page)).toBe(1);

  await expect.poll(() => api.storedAttempts().length).toBe(1);
  expect(api.storedAttempts()[0].question_id).toBe(first.id);
});

test('auto-advance: a tap meant for Next that arrives just after the app moved on answers nothing', async ({ page, api, hasTouch }) => {
  await page.addInitScript(() => localStorage.setItem('sdd.v1.settings', JSON.stringify({ roundSize: 10, autoAdvance: true, book: null })));
  await openWithPausedClock(page);
  const bank = await loadBank(page);

  await rawTap(page, page.locator('.action[data-action="learn"]'), hasTouch);
  const first = await readQuiz(page);
  const question = bank.byId.get(first.id);
  await page.clock.runFor(OPTIONS_HOLD_MS);
  const rightOption = page.locator('.opt').nth(first.options.indexOf(question.options[question.answer]));
  await rightOption.scrollIntoViewIfNeeded();
  await rawTap(page, rightOption, hasTouch);
  await expect(page.locator('.feedback .verdict')).toContainText('Correct');
  const nextButton = await page.locator('.nextbar .btn').boundingBox();

  // The app moves on by itself; the finger was already on its way to where Next was.
  await page.clock.runFor(AUTO_ADVANCE_MS);
  await expect(page.locator('.qcard .count')).toHaveText('2 / ' + first.total);
  const x = nextButton.x + nextButton.width / 2;
  const y = nextButton.y + nextButton.height / 2;
  if (hasTouch) await page.touchscreen.tap(x, y);
  else await page.mouse.click(x, y);
  await rawTapEveryOption(page, hasTouch);
  await expect(page.locator('.feedback')).toHaveCount(0);
  expect(await answeredSoFar(page)).toBe(1);
  await expect.poll(() => api.storedAttempts().length).toBe(1);
});

test('Enter held down on an option answers it once and leaves the feedback on screen', async ({ page, isMobile }) => {
  test.skip(Boolean(isMobile), 'a laptop keyboard');
  await openApp(page);
  await page.locator('.action[data-action="learn"]').click();
  const first = await readQuiz(page);
  await tapsOpen(page, '.options');

  await page.locator('.opt').first().focus();
  await page.keyboard.down('Enter');
  await expect(page.locator('.feedback')).toBeVisible();
  // The key repeats for as long as it is held: at once, and long after Next has become usable.
  for (let i = 0; i < 3; i++) await page.keyboard.down('Enter');
  await tapsOpen(page, '.nextbar');
  for (let i = 0; i < 3; i++) await page.keyboard.down('Enter');
  await page.keyboard.up('Enter');
  await expect(page.locator('.qcard')).toHaveAttribute('data-qid', first.id);
  await expect(page.locator('.feedback')).toBeVisible();
  expect(await answeredSoFar(page)).toBe(1);

  // Let go and press again: that is a new key press, and it moves on.
  await page.keyboard.press('Enter');
  await expect(page.locator('.qcard .count')).toHaveText('2 / ' + first.total);
});
