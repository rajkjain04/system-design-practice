// The iOS and responsive checklist, measured: no sideways scrolling, big enough tap targets,
// readable text, a reachable Next button, both themes.
import { expect, test } from '../helpers/fixtures.mjs';
import { answer, chapterHash, expectView, finishSession, loadBank, next, openApp, showBook } from '../helpers/app.mjs';
import { longestQuestion, mistakeRow, seedMixed } from '../helpers/seed.mjs';

const MIN_TAP = 44;

/** Measure the page: sideways overflow, undersized tap targets and undersized text. */
async function audit(page, label) {
  const report = await page.evaluate((minTap) => {
    const visible = (element) => {
      const box = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      return box.width > 0 && box.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
    };
    const describe = (element) => element.tagName.toLowerCase() + '.' + String(element.className).replace(/\s+/g, '.') + ' "' + (element.textContent || '').trim().slice(0, 30) + '"';

    const smallTargets = [];
    // A switch is tapped through its whole row, so the row is what gets measured.
    for (const element of document.querySelectorAll('button, a[href], input:not(.switch), .toggle-row')) {
      if (!visible(element)) continue;
      const box = element.getBoundingClientRect();
      if (box.width < minTap - 0.5 || box.height < minTap - 0.5) smallTargets.push(describe(element) + ' ' + Math.round(box.width) + 'x' + Math.round(box.height));
    }

    const smallText = [];
    for (const element of document.querySelectorAll('.qtext, .opt, .feedback p, .reveal, .review-item .q, input, .btn, .action .label, .chapter-title, .setting-row > span, .toggle-row > span')) {
      if (!visible(element)) continue;
      const size = parseFloat(getComputedStyle(element).fontSize);
      if (size < 16) smallText.push(describe(element) + ' ' + size + 'px');
    }

    const overflowing = [];
    const pageWidth = document.documentElement.clientWidth;
    // Inside a sideways-scrolling strip (the question numbers) items past the edge are clipped by
    // the strip, not the page: what must fit is the strip itself.
    const insideScroller = (element) => {
      for (let parent = element.parentElement; parent && parent.id !== 'app'; parent = parent.parentElement) {
        const overflowX = getComputedStyle(parent).overflowX;
        if (overflowX === 'auto' || overflowX === 'scroll' || overflowX === 'hidden') return true;
      }
      return false;
    };
    for (const element of document.querySelectorAll('#app *')) {
      if (!visible(element) || insideScroller(element)) continue;
      const box = element.getBoundingClientRect();
      if (box.right > pageWidth + 0.5 || box.left < -0.5) overflowing.push(describe(element) + ' ' + Math.round(box.left) + '..' + Math.round(box.right));
    }

    return {
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: pageWidth,
      smallTargets: smallTargets,
      smallText: smallText,
      overflowing: overflowing.slice(0, 5),
      // The reading column: on wide screens the quiz has side panels, and the question sits between them.
      columnWidth: (document.querySelector('.quiz') || document.getElementById('app')).getBoundingClientRect().width,
    };
  }, MIN_TAP);

  expect(report.scrollWidth, label + ': no horizontal scrolling').toBeLessThanOrEqual(report.clientWidth);
  expect(report.overflowing, label + ': nothing sticks out sideways').toEqual([]);
  expect(report.smallTargets, label + ': tap targets are at least 44 x 44').toEqual([]);
  expect(report.smallText, label + ': body text is at least 16px').toEqual([]);
  expect(report.columnWidth, label + ': content column is at most 720px').toBeLessThanOrEqual(720);
}

for (const theme of ['light', 'dark']) {
  test.describe(theme, () => {
    test.use({ colorScheme: theme });

    test('every screen fits: no sideways scroll, 44px targets, 16px text', async ({ page, api }) => {
      api.passcode = 'open-sesame';
      await openApp(page, '', 'signin');
      await audit(page, 'sign in');
      await page.getByLabel('Passcode').fill('open-sesame');
      await page.getByRole('button', { name: 'Sign in' }).click();
      await expectView(page, 'home');
      await audit(page, 'home (fresh)');

      const bank = await loadBank(page);
      seedMixed(api, bank);
      api.seed(mistakeRow(longestQuestion(bank), Date.now()));
      await page.reload();
      await expect(page.locator('.action[data-action="mistakes"]')).toBeEnabled();
      await audit(page, 'home (in progress)');

      await page.goto('/' + chapterHash(bank.chapters[0]));
      await expectView(page, 'chapter');
      await audit(page, 'chapter');

      await page.getByRole('link', { name: /Read answers/ }).click();
      await expectView(page, 'sheet');
      await audit(page, 'read answers');
      await page.locator('.toggle-row').click();
      await audit(page, 'read answers (hidden)');

      await page.goto('/#/mistakes');
      await expectView(page, 'mistakes');
      await page.locator('.reveal-toggle').first().click();
      await audit(page, 'mistakes');

      await page.goto('/#/settings');
      await expectView(page, 'settings');
      await audit(page, 'settings');

      // The quiz, with the longest question in the bank among the mistakes being drilled.
      await page.goto('/#/mistakes');
      await page.getByRole('button', { name: 'Drill all' }).click();
      await expectView(page, 'quiz');
      await audit(page, 'quiz (question)');
      await answer(page, bank, 'wrong');
      await audit(page, 'quiz (answered)');
      await next(page);
      await finishSession(page, bank, (shown, n) => (n % 2 === 0 ? 'wrong' : 'right'));
      await audit(page, 'results');

      await page.goto('/#/');
      await expectView(page, 'home');
      await audit(page, 'home (with resume or results behind it)');
    });

    test('theme colours follow the system setting', async ({ page }) => {
      await openApp(page);
      const colors = await page.evaluate(() => {
        const style = getComputedStyle(document.documentElement);
        const meta = [...document.querySelectorAll('meta[name="theme-color"]')].find((tag) => matchMedia(tag.media).matches);
        return { background: getComputedStyle(document.body).backgroundColor, bg: style.getPropertyValue('--bg').trim(), themeColor: meta && meta.content };
      });
      expect(colors.themeColor, 'the browser chrome matches the page background').toBe(colors.bg);
      const [red, green, blue] = colors.background.match(/\d+/g).map(Number);
      const brightness = (red + green + blue) / 3;
      if (theme === 'dark') expect(brightness).toBeLessThan(60);
      else expect(brightness).toBeGreaterThan(200);
    });
  });
}

test('quiz on a phone: Next stays within thumb reach and never covers the explanation', async ({ page, api, isMobile }) => {
  test.skip(!isMobile, 'phones only: on a laptop Next simply follows the explanation');
  await openApp(page);
  const bank = await loadBank(page);
  const longest = longestQuestion(bank);
  api.seed(mistakeRow(longest, Date.now()));
  await page.reload();
  await showBook(page, bank, longest.book); // the longest question may be in another book's tab
  await expect(page.locator('.action[data-action="mistakes"]')).toBeEnabled();
  await page.goto('/#/mistakes');
  await page.getByRole('button', { name: 'Drill all' }).click();
  await expectView(page, 'quiz');

  // Before answering there is no Next bar in the way of the options.
  await expect(page.locator('.nextbar')).toHaveCount(0);
  await answer(page, bank, 'wrong');
  await page.waitForTimeout(500); // the smooth scroll to the feedback

  const measure = () =>
    page.evaluate(() => {
      const button = document.querySelector('.nextbar .btn').getBoundingClientRect();
      const bar = document.querySelector('.nextbar').getBoundingClientRect();
      const feedback = document.querySelector('.feedback').getBoundingClientRect();
      return {
        viewport: window.innerHeight,
        buttonTop: button.top, buttonBottom: button.bottom, buttonHeight: button.height, buttonWidth: button.width,
        barTop: bar.top, feedbackTop: feedback.top, feedbackBottom: feedback.bottom,
        atEnd: Math.ceil(window.scrollY + window.innerHeight) >= document.documentElement.scrollHeight,
        position: getComputedStyle(document.querySelector('.nextbar')).position,
      };
    });

  const afterAnswer = await measure();
  expect(afterAnswer.position).toBe('sticky');
  expect(afterAnswer.buttonBottom, 'Next is on screen').toBeLessThanOrEqual(afterAnswer.viewport);
  expect(afterAnswer.viewport - afterAnswer.buttonBottom, 'Next sits at the bottom, within thumb reach').toBeLessThan(40);
  expect(afterAnswer.buttonHeight).toBeGreaterThanOrEqual(44);
  expect(afterAnswer.buttonWidth, 'a wide target').toBeGreaterThan(200);
  expect(afterAnswer.feedbackTop, 'the verdict is on screen after answering').toBeGreaterThanOrEqual(0);
  expect(afterAnswer.feedbackTop).toBeLessThan(afterAnswer.barTop);

  // Scrolled to the end, the whole explanation is above the bar.
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  const atEnd = await measure();
  expect(atEnd.atEnd).toBe(true);
  expect(atEnd.feedbackBottom, 'the bar is below the explanation, not on top of it').toBeLessThanOrEqual(atEnd.barTop + 0.5);
  expect(atEnd.buttonBottom).toBeLessThanOrEqual(atEnd.viewport);

  // Scrolled back to the top, Next is still at the bottom of the screen.
  await page.evaluate(() => window.scrollTo(0, 0));
  const atTop = await measure();
  expect(atTop.viewport - atTop.buttonBottom).toBeLessThan(40);
});

test('quiz with a short question on a phone: Next is still pinned to the bottom', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'phones only');
  await openApp(page);
  const bank = await loadBank(page);
  await page.locator('.action[data-action="learn"]').click();
  await answer(page, bank, 'right');
  const gap = await page.evaluate(() => window.innerHeight - document.querySelector('.nextbar .btn').getBoundingClientRect().bottom);
  expect(gap).toBeGreaterThanOrEqual(0);
  expect(gap).toBeLessThan(40);
});

test('the answer feedback is announced to screen readers', async ({ page }) => {
  await openApp(page);
  const bank = await loadBank(page);
  await page.locator('.action[data-action="learn"]').click();
  const live = page.locator('.feedback-slot');
  await expect(live).toHaveAttribute('aria-live', 'polite'); // in place before the answer
  await expect(live).toBeEmpty();
  await answer(page, bank, 'right');
  await expect(live).toContainText('Correct');
  for (const option of await page.locator('.opt').all()) expect(await option.evaluate((element) => element.tagName)).toBe('BUTTON');
});

test('reduced motion: no smooth scrolling or transitions', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await openApp(page);
  const bank = await loadBank(page);
  await page.locator('.action[data-action="learn"]').click();
  await answer(page, bank, 'right');
  const duration = await page.locator('.progress i').evaluate((element) => getComputedStyle(element).transitionDuration);
  expect(duration === '0s' || duration === '' || /^0s(, 0s)*$/.test(duration)).toBe(true);
});

test('notch and home indicator: the page keeps clear of the safe areas', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'phones only');
  await openApp(page);
  const bank = await loadBank(page);

  // The page asks for the whole screen and reads the insets the phone reports.
  expect(await page.locator('meta[name="viewport"]').getAttribute('content')).toContain('viewport-fit=cover');
  const stylesheet = await (await page.request.get('/styles.css')).text();
  for (const side of ['top', 'right', 'bottom', 'left']) {
    expect(stylesheet, '--safe-' + side + ' comes from the phone').toContain('--safe-' + side + ': env(safe-area-inset-' + side + ', 0px);');
  }

  // Playwright's WebKit always reports insets of 0, so stand in for an iPhone held upright:
  // 59px for the Dynamic Island and 34px for the home indicator.
  const TOP = 59;
  const BOTTOM = 34;
  await page.evaluate(([top, bottom]) => {
    document.documentElement.style.setProperty('--safe-top', top + 'px');
    document.documentElement.style.setProperty('--safe-bottom', bottom + 'px');
  }, [TOP, BOTTOM]);

  const heroTop = await page.locator('.hero h1').evaluate((element) => element.getBoundingClientRect().top + window.scrollY);
  expect(heroTop, 'the title starts below the notch').toBeGreaterThanOrEqual(TOP);

  await page.locator('.action[data-action="learn"]').click();
  await expectView(page, 'quiz');
  const endTop = await page.getByRole('button', { name: 'End session' }).evaluate((element) => element.getBoundingClientRect().top);
  expect(endTop, 'the End button is below the notch').toBeGreaterThanOrEqual(TOP);

  await answer(page, bank, 'wrong');
  await page.waitForTimeout(500); // the smooth scroll to the feedback
  const measured = await page.evaluate(() => {
    const button = document.querySelector('.nextbar .btn').getBoundingClientRect();
    const feedback = document.querySelector('.feedback').getBoundingClientRect();
    return { viewport: window.innerHeight, buttonTop: button.top, buttonBottom: button.bottom, feedbackTop: feedback.top };
  });
  expect(measured.viewport - measured.buttonBottom, 'Next sits above the home indicator, not under it').toBeGreaterThanOrEqual(BOTTOM);
  expect(measured.viewport - measured.buttonBottom, 'and still within thumb reach').toBeLessThan(BOTTOM + 40);
  expect(measured.feedbackTop, 'the verdict is not hidden behind Next').toBeLessThan(measured.buttonTop);

  // At the very end of the page the last content is above the home indicator too.
  await next(page);
  await finishSession(page, bank);
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  const lastBottom = await page.locator('#app > :last-child:not(.sr-only), #app .footer').last().evaluate((element) => element.getBoundingClientRect().bottom);
  expect(await page.evaluate(() => window.innerHeight) - lastBottom, 'room for the home indicator under the last link').toBeGreaterThanOrEqual(BOTTOM);
});
