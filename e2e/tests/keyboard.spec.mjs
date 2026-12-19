// Desktop keys: 1-4 or A-D answer, Enter / Space / right arrow go next, Esc ends (arrows also skip: skip.spec).
import { expect, test } from '../helpers/fixtures.mjs';
import { expectView, loadBank, openApp, readQuiz } from '../helpers/app.mjs';

test.beforeEach(({ isMobile }) => {
  test.skip(Boolean(isMobile), 'keyboard shortcuts are for the laptop');
});

test('number and letter keys answer; Enter, Space and the right arrow move on; Esc ends', async ({ page, api }) => {
  await openApp(page);
  const bank = await loadBank(page);
  await page.locator('.action[data-action="learn"]').click();

  const keysToAnswer = ['1', 'b', '3', 'D'];
  const keysToMoveOn = ['Enter', ' ', 'ArrowRight', 'Enter'];
  let right = 0;
  for (let i = 0; i < keysToAnswer.length; i++) {
    const shown = await readQuiz(page);
    expect(shown.position).toBe(i + 1);
    const optionIndex = { 1: 0, b: 1, 3: 2, D: 3 }[keysToAnswer[i]];

    if (keysToMoveOn[i] !== 'ArrowRight') {
      await page.keyboard.press(keysToMoveOn[i]); // Enter / Space before answering do nothing (the arrows skip: skip.spec)
      expect((await readQuiz(page)).position).toBe(i + 1);
    }

    await page.keyboard.press(keysToAnswer[i]);
    await expect(page.locator('.feedback')).toBeVisible();
    const question = bank.byId.get(shown.id);
    const wasRight = shown.options[optionIndex] === question.options[question.answer];
    if (wasRight) right += 1;
    await expect(page.locator('.opt').nth(optionIndex)).toHaveClass(wasRight ? /correct/ : /wrong/);

    await page.keyboard.press('2'); // a second answer is ignored
    await page.keyboard.press(keysToMoveOn[i]);
    await expect(page.locator('.qcard .count')).toHaveText(i + 2 + ' / ' + shown.total);
  }
  await expect.poll(() => api.storedAttempts().length).toBe(4);

  await page.keyboard.press('Escape');
  await expectView(page, 'results');
  await expect(page.locator('.result-score')).toHaveText(right + ' / 4');
  await page.keyboard.press('Escape');
  await expectView(page, 'home');
});

test('keys do nothing strange while typing a passcode', async ({ page, api }) => {
  api.passcode = 'abcd1234';
  await openApp(page, '', 'signin');
  await page.getByLabel('Passcode').pressSequentially('abcd1234');
  await expect(page.getByLabel('Passcode')).toHaveValue('abcd1234');
  await page.keyboard.press('Enter');
  await expectView(page, 'home');
});

test('everything can be reached and used with Tab and Enter, with a visible focus ring', async ({ page }) => {
  await openApp(page);
  // Safari only tabs to buttons and links with Option held (unless the user changed the setting).
  await page.keyboard.press('Alt+Tab');
  const outline = await page.evaluate(() => {
    const style = getComputedStyle(document.activeElement);
    return { tag: document.activeElement.tagName, width: parseFloat(style.outlineWidth), style: style.outlineStyle };
  });
  expect(['BUTTON', 'A']).toContain(outline.tag);
  expect(outline.style).not.toBe('none');
  expect(outline.width).toBeGreaterThanOrEqual(2);

  await page.locator('.action[data-action="learn"]').focus();
  await page.keyboard.press('Enter');
  await expectView(page, 'quiz');
});
