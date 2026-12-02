// The active session is saved after every answer, so an iOS tab reload or an app switch
// resumes exactly where the learner was.
import { expect, test } from '../helpers/fixtures.mjs';
import { answer, expectView, finishSession, firstChapter, loadBank, next, openApp, readQuiz, stored } from '../helpers/app.mjs';

test('reload in the middle of a session resumes on the same question with the same score', async ({ page, api }) => {
  await openApp(page);
  const bank = await loadBank(page);
  await page.locator('.action[data-action="learn"]').click();
  const first = await answer(page, bank, 'right');
  await next(page);
  const second = await answer(page, bank, 'wrong');
  await next(page);
  const third = await readQuiz(page);
  expect(third.position).toBe(3);

  await page.reload();
  const resumed = await readQuiz(page);
  expect(resumed.id).toBe(third.id);
  expect(resumed.position).toBe(3);
  expect(resumed.total).toBe(third.total);
  expect(resumed.options, 'same option order as before the reload').toEqual(third.options);
  await expect(page.locator('.topbar .score .g')).toHaveText('✓ 1');
  await expect(page.locator('.topbar .score .r')).toHaveText('✗ 1');

  // Finish: the two questions answered before the reload are never asked again.
  const rest = await finishSession(page, bank, () => 'right');
  const restIds = rest.map((entry) => entry.id);
  expect(restIds).not.toContain(first.id);
  expect(restIds).not.toContain(second.id);
  expect(rest.length).toBe(third.total - 2);
  await expect(page.locator('.result-score')).toHaveText(third.total - 1 + ' / ' + third.total);
  await expect.poll(() => api.storedAttempts().length).toBe(third.total);
});

test('reload while the feedback is showing shows the same feedback again, and does not count twice', async ({ page, api }) => {
  await openApp(page);
  const bank = await loadBank(page);
  await page.locator('.action[data-action="learn"]').click();
  const shown = await answer(page, bank, 'wrong');
  await expect(page.locator('.feedback .verdict')).toContainText('Saved to Mistakes');

  await page.reload();
  await expectView(page, 'quiz');
  await expect(page.locator('.qcard')).toHaveAttribute('data-qid', shown.id);
  await expect(page.locator('.feedback .verdict')).toContainText('Not quite');
  await expect(page.locator('.feedback .verdict')).toContainText('Saved to Mistakes');
  await expect(page.locator('.opt.wrong .opt-text')).toHaveText(shown.tapped);
  await expect(page.locator('.opt.correct .opt-text')).toHaveText(shown.rightText);
  for (const option of await page.locator('.opt').all()) await expect(option).toBeDisabled();
  await expect(page.locator('.topbar .score .r')).toHaveText('✗ 1');

  await next(page);
  expect((await readQuiz(page)).position).toBe(2);
  await expect.poll(() => api.storedAttempts().length).toBe(1);
});

test('leaving a session shows a Resume card on home; Resume continues, Drop discards', async ({ page }) => {
  await openApp(page);
  const bank = await loadBank(page);
  await page.locator('.action[data-action="learn"]').click();
  await answer(page, bank, 'right');
  await next(page);
  const current = await readQuiz(page);

  await page.goBack(); // the iOS back swipe
  await expectView(page, 'home');
  const card = page.locator('.resume');
  await expect(card).toContainText('Resume');
  await expect(card).toContainText('1 of ' + current.total + ' done');

  await card.getByRole('button', { name: 'Resume' }).click();
  expect((await readQuiz(page)).id).toBe(current.id);

  await page.goto('/#/');
  await expectView(page, 'home');
  await page.getByRole('button', { name: 'Drop this session' }).click();
  await expect(page.locator('.resume')).toHaveCount(0);
  expect(await stored(page, 'session')).toBe(null);
});

test('a saved session that points at questions which no longer exist is repaired quietly', async ({ page }) => {
  await openApp(page);
  const bank = await loadBank(page);
  await page.locator('.action[data-action="learn"]').click();
  const first = await answer(page, bank, 'right');
  await next(page);
  const second = await readQuiz(page);

  // Pretend the bank was rewritten: the question on screen and one more are gone.
  await page.evaluate((key) => {
    const session = JSON.parse(localStorage.getItem(key));
    session.ids[1] = 'zz9-901';
    session.ids.push('zz9-902');
    session.order = null;
    localStorage.setItem(key, JSON.stringify(session));
  }, 'sdd.v1.session');
  await page.reload();

  const resumed = await readQuiz(page);
  expect(resumed.id).not.toBe(first.id);
  expect(resumed.id).not.toBe(second.id);
  expect(bank.byId.has(resumed.id)).toBe(true);
  expect(resumed.total).toBe(second.total - 1);
  await finishSession(page, bank, () => 'right');
});

test('saved progress for questions that no longer exist is ignored', async ({ page, api }) => {
  api.seed({ question_id: 'zz9-901', book: 'sdi', chapter: 99, seen: 3, wrong: 3, in_mistakes: true, last_correct: false });
  api.seed({ question_id: 'zz9-902', book: 'sdi', chapter: 99, seen: 1, correct: 1, box: 1, due_at: '2020-01-01T00:00:00.000Z', last_correct: true });
  await openApp(page);
  await expect(page.locator('.sync-pill')).toHaveAttribute('data-state', 'synced');
  await expect(page.locator('.action[data-action="mistakes"] .count')).toHaveText('0');
  await expect(page.locator('.action[data-action="review"] .count')).toHaveText('0');
  await page.goto('/#/mistakes');
  await expect(page.getByRole('heading', { name: 'No mistakes' })).toBeVisible();
});

test('corrupt local storage does not break the app', async ({ page }) => {
  await page.addInitScript(() => {
    if (sessionStorage.getItem('corrupted')) return;
    sessionStorage.setItem('corrupted', '1');
    for (const name of ['progress', 'outbox', 'session', 'settings', 'stats', 'auth']) localStorage.setItem('sdd.v1.' + name, '{"broken');
  });
  await openApp(page);
  await expect(page.locator('.action')).toHaveCount(3);
  await expect(page.locator('.resume')).toHaveCount(0);
});

test('local storage that refuses to work does not break the app', async ({ page }) => {
  await page.addInitScript(() => {
    const deny = () => {
      throw new DOMException('denied', 'SecurityError');
    };
    Storage.prototype.setItem = deny;
    Storage.prototype.getItem = deny;
    Storage.prototype.removeItem = deny;
  });
  await openApp(page);
  const bank = await loadBank(page);
  await page.locator('.action[data-action="learn"]').click();
  await answer(page, bank, 'wrong');
  await next(page);
  await page.getByRole('button', { name: 'End session' }).click();
  await expectView(page, 'results');
  await page.getByRole('button', { name: 'Done' }).click();
  await expect(page.locator('.action[data-action="mistakes"] .count')).toHaveText('1');
});

test('a chapter file that fails to load does not end the saved session: Home says so, and a retry brings both back', async ({ page }) => {
  await openApp(page);
  const bank = await loadBank(page);
  const chapter = firstChapter(bank);
  const file = bank.books.find((book) => book.key === chapter.book).chapters.find((entry) => entry.chapter === chapter.chapter).file;

  await page.locator('.action[data-action="learn"]').click();
  for (let i = 0; i < 3; i++) {
    await answer(page, bank, 'right');
    await next(page);
  }
  const fourth = await readQuiz(page);
  const before = await stored(page, 'session');
  expect(before.results.length).toBe(3);
  expect(before.ids.length).toBe(fourth.total);

  // The app is opened again, and this time the file of that chapter does not arrive.
  let fileArrives = false;
  await page.route('**/data/' + file + '*', (route) => (fileArrives ? route.fallback() : route.abort()));
  await page.reload();
  await expectView(page, 'home');
  const notice = page.locator('.notice[data-notice="chapters"]');
  await expect(notice).toHaveText("Some chapters didn't load. Tap to retry.");
  await expect(page.locator('.chapter-row')).toHaveCount(bank.chapters.length - 1);
  await expect(page.locator('.resume'), 'the round cannot go on without its questions').toHaveCount(0);
  expect(await stored(page, 'session'), 'but it is kept exactly as it was').toEqual(before);

  // Retry: the chapter is back, and the round goes on where it stopped, at its full length.
  fileArrives = true;
  await notice.click();
  await expect(page.locator('.chapter-row')).toHaveCount(bank.chapters.length);
  await expect(notice).toHaveCount(0);
  await expect(page.locator('.resume')).toContainText('3 of ' + fourth.total + ' done');
  await page.locator('.resume').getByRole('button', { name: 'Resume' }).click();
  const resumed = await readQuiz(page);
  expect(resumed.id).toBe(fourth.id);
  expect(resumed.position).toBe(4);
  expect(resumed.total).toBe(fourth.total);
});
