// Takes a screenshot of every screen and state, in light and dark, on each device.
// Not assertions so much as a contact sheet to look at:
//   SHOTS_DIR=/some/folder npx playwright test screens.spec.mjs
// (default folder: e2e/test-results/shots)
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, screenshot, test } from '../helpers/fixtures.mjs';
import { answer, chapterHash, expectView, finishSession, loadBank, next, openApp, showBook } from '../helpers/app.mjs';
import { longestQuestion, mistakeRow, seedMixed } from '../helpers/seed.mjs';

const SHOTS_DIR = process.env.SHOTS_DIR || fileURLToPath(new URL('../test-results/shots', import.meta.url));
mkdirSync(SHOTS_DIR, { recursive: true });

for (const theme of ['light', 'dark']) {
  test.describe(theme + ' theme', () => {
    test.use({ colorScheme: theme });

    function shooter(page, testInfo) {
      let counter = 0;
      return async (name, options = {}) => {
        counter += 1;
        const file = [testInfo.project.name, theme, testInfo.title.replace(/\W+/g, '-'), String(counter).padStart(2, '0'), name].join('-') + '.png';
        await screenshot(page, { path: join(SHOTS_DIR, file), fullPage: options.fullPage !== false, animations: 'disabled' });
      };
    }

    test('signin', async ({ page, api }, testInfo) => {
      const shot = shooter(page, testInfo);
      api.passcode = 'open-sesame';
      await openApp(page, '', 'signin');
      await shot('empty');
      await page.getByLabel('Passcode').fill('wrong');
      await page.getByRole('button', { name: 'Sign in' }).click();
      await expect(page.locator('#signin-error')).toHaveText('Wrong passcode.');
      await shot('wrong-passcode');
    });

    test('home', async ({ page, api }, testInfo) => {
      const shot = shooter(page, testInfo);
      await openApp(page);
      await shot('fresh');
      await shot('fresh-viewport', { fullPage: false });

      const bank = await loadBank(page);
      seedMixed(api, bank);
      await page.reload();
      await expect(page.locator('.action[data-action="mistakes"]')).toBeEnabled();
      await shot('in-progress');
      await shot('in-progress-viewport', { fullPage: false });
    });

    test('chapter-sheet-settings', async ({ page, api }, testInfo) => {
      const shot = shooter(page, testInfo);
      await openApp(page);
      const bank = await loadBank(page);
      seedMixed(api, bank);
      await page.reload();
      await expect(page.locator('.action[data-action="mistakes"]')).toBeEnabled();

      const chapter = bank.chapters[1] || bank.chapters[0];
      await page.goto('/' + chapterHash(chapter));
      await expectView(page, 'chapter');
      await shot('chapter');

      await page.getByRole('link', { name: /Read answers/ }).click();
      await expectView(page, 'sheet');
      await shot('sheet-answers-shown', { fullPage: false });
      await page.locator('.toggle-row').click();
      await shot('sheet-answers-hidden', { fullPage: false });
      await page.locator('.reveal-toggle').first().click();
      await shot('sheet-one-revealed', { fullPage: false });

      await page.goto('/#/settings');
      await expectView(page, 'settings');
      await shot('settings');
    });

    test('quiz-results', async ({ page, api }, testInfo) => {
      test.setTimeout(240000); // new questions come a whole chapter at a time, and this answers two chapters
      const shot = shooter(page, testInfo);
      await openApp(page);
      const bank = await loadBank(page);

      await page.locator('.action[data-action="learn"]').click();
      await expectView(page, 'quiz');
      await shot('question', { fullPage: false });
      await answer(page, bank, 'right');
      await shot('answered-right', { fullPage: false });
      await next(page);
      await answer(page, bank, 'wrong');
      await page.waitForTimeout(400); // let the scroll to the feedback settle
      await shot('answered-wrong', { fullPage: false });
      await shot('answered-wrong-full');
      await next(page);
      await finishSession(page, bank, (shown, n) => (n % 3 === 1 ? 'wrong' : 'right'));
      await shot('results-with-misses');
      await shot('results-with-misses-viewport', { fullPage: false });

      // The first chapter is done; "Learn new" moves on to the next one.
      await page.getByRole('button', { name: 'Done' }).click();
      await expectView(page, 'home');
      await page.locator('.action[data-action="learn"]').click();
      await finishSession(page, bank);
      await shot('results-all-right');

      await page.getByRole('button', { name: 'Done' }).click();
      await expectView(page, 'home');
      await shot('home-after-two-rounds');
    });

    test('quiz-longest-question', async ({ page, api }, testInfo) => {
      const shot = shooter(page, testInfo);
      await openApp(page);
      const bank = await loadBank(page);
      const longest = longestQuestion(bank);
      api.seed(mistakeRow(longest, Date.now()));
      await page.reload();
      await showBook(page, bank, longest.book); // the longest question may be in another book's tab
      await expect(page.locator('.action[data-action="mistakes"]')).toBeEnabled();

      await page.goto('/#/mistakes');
      await expectView(page, 'mistakes');
      await page.getByRole('button', { name: 'Drill all' }).click();
      await expectView(page, 'quiz');
      await shot('question', { fullPage: false });
      await answer(page, bank, 'wrong');
      await page.waitForTimeout(400);
      await shot('answered-wrong', { fullPage: false });
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
      await shot('answered-wrong-scrolled-to-end', { fullPage: false });
    });

    test('mistakes', async ({ page, api }, testInfo) => {
      const shot = shooter(page, testInfo);
      await openApp(page, '#/mistakes', 'mistakes');
      await shot('empty');

      const bank = await loadBank(page);
      seedMixed(api, bank);
      await page.reload();
      await expect(page.getByRole('button', { name: 'Drill all' })).toBeVisible();
      await shot('list');
      await page.locator('.reveal-toggle').first().click();
      await shot('one-revealed', { fullPage: false });
    });

    test('offline-and-resume', async ({ page, api }, testInfo) => {
      const shot = shooter(page, testInfo);
      await openApp(page);
      const bank = await loadBank(page);
      api.offline = true;
      await page.locator('.action[data-action="learn"]').click();
      await answer(page, bank, 'right');
      await next(page);
      await answer(page, bank, 'wrong');
      await next(page);
      await page.goto('/#/');
      await expectView(page, 'home');
      await expect(page.locator('.sync-pill')).toContainText('2 waiting');
      await shot('home-offline-with-resume', { fullPage: false });
    });
  });
}
