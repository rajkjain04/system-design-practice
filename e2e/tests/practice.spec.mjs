// THE RULE: a session never re-asks a question. A wrong answer is saved to Mistakes and the
// session moves on; missed questions are reached separately, from the Mistakes list.
import { expect, test } from '../helpers/fixtures.mjs';
import { answer, chapterHash, expectView, finishSession, firstChapter, loadBank, loopCount, next, openApp, readQuiz, stored } from '../helpers/app.mjs';

test('practice from scratch: a wrong first answer never comes back and the session never grows', async ({ page, api }) => {
  await openApp(page);
  const bank = await loadBank(page);
  const chapter = firstChapter(bank);

  await page.goto('/' + chapterHash(chapter));
  await expectView(page, 'chapter');
  await page.getByRole('button', { name: /Practice all/ }).click();

  const first = await readQuiz(page);
  const sessionLength = first.total;
  expect(sessionLength).toBe(chapter.questions.length); // Practice all = the whole chapter
  expect(first.position).toBe(1);
  expect(first.id, 'practising from scratch starts at the first question of the chapter').toBe(chapter.questions[0].id);

  // First answer: wrong.
  const missed = await answer(page, bank, 'wrong');
  await expect(page.locator('.feedback .verdict')).toContainText('Not quite');
  await expect(page.locator('.feedback .verdict')).toContainText('Saved to Mistakes');
  await expect(page.locator('.feedback .answer-line')).toContainText(missed.rightText);
  await expect(page.locator('.qcard .count')).toHaveText('1 / ' + sessionLength);
  await next(page);

  // Everything else right. The helper checks the counter after every question.
  const rest = await finishSession(page, bank, () => 'right');
  const shownIds = [missed.id, ...rest.map((entry) => entry.id)];

  expect(shownIds.length, 'exactly N questions were shown').toBe(sessionLength);
  expect(new Set(shownIds).size, 'no question was shown twice').toBe(sessionLength);
  expect(rest.some((entry) => entry.id === missed.id), 'the missed question never reappears').toBe(false);
  for (const entry of rest) expect(entry.total, 'the session length never grows').toBe(sessionLength);
  expect(shownIds, 'book order').toEqual(chapter.questions.slice(0, sessionLength).map((question) => question.id));

  // Results: the score, the miss with its answer, and no automatic retry.
  await expect(page.locator('.result-score')).toHaveText(sessionLength - 1 + ' / ' + sessionLength);
  await expect(page.locator('.review-item')).toHaveCount(1);
  await expect(page.locator('.review-item')).toContainText(missed.text);
  await expect(page.locator('.review-item')).toContainText(missed.rightText);
  await expect(page.getByRole('button', { name: /retry/i })).toHaveCount(0);
  await expect(page.getByRole('link', { name: /Mistakes/ })).toBeVisible();

  // The server got exactly one attempt per question, in the "practice" mode.
  await expect.poll(() => api.storedAttempts().length).toBe(sessionLength);
  const attempts = api.storedAttempts();
  expect(attempts.every((attempt) => attempt.mode === 'practice')).toBe(true);
  expect(attempts.filter((attempt) => !attempt.correct).map((attempt) => attempt.question_id)).toEqual([missed.id]);
  expect(attempts.find((attempt) => attempt.question_id === missed.id).chosen).toBe(missed.tapped);
  expect(api.rows.get(missed.id).in_mistakes).toBe(true);

  // Mistakes lists it afterwards.
  await page.getByRole('link', { name: /Mistakes/ }).click();
  await expectView(page, 'mistakes');
  await expect(page.locator('.review-item')).toHaveCount(1);
  await expect(page.locator('.review-item')).toContainText(missed.text);
  await page.locator('.reveal-toggle').click();
  await expect(page.locator('.review-item .reveal')).toContainText(missed.rightText);

  await page.goto('/#/');
  await expectView(page, 'home');
  expect(await loopCount(page, 'mistakes')).toBe(1);
});

test('every answer wrong: still exactly N questions, each shown once', async ({ page, api }) => {
  await openApp(page);
  const bank = await loadBank(page);
  await page.locator('.action[data-action="learn"]').click();
  const total = (await readQuiz(page)).total;

  const seen = await finishSession(page, bank, () => 'wrong');
  expect(seen.length).toBe(total);
  expect(new Set(seen.map((entry) => entry.id)).size).toBe(total);
  await expect(page.locator('.result-score')).toHaveText('0 / ' + total);
  await expect(page.locator('.review-item')).toHaveCount(total);
  await expect.poll(() => api.storedAttempts().length).toBe(total);

  // The session that was saved has the same fixed list it started with.
  const session = await stored(page, 'session');
  expect(session.ids.length).toBe(total);
  expect(session.finished).toBe(true);
});

test('"Practice new" asks every unanswered question in the chapter once; restarting skips what was answered', async ({ page }) => {
  await openApp(page);
  const bank = await loadBank(page);
  const chapter = firstChapter(bank);
  test.skip(chapter.questions.length < 4, 'needs a chapter with a few questions');

  // Answer two, then stop: the next "Practice new" starts with the rest, no repeats.
  await page.goto('/' + chapterHash(chapter));
  await page.getByRole('button', { name: /Practice new/ }).click();
  expect((await readQuiz(page)).total, 'the whole chapter in one round').toBe(chapter.questions.length);
  const firstRound = [];
  for (let n = 0; n < 2; n++) {
    firstRound.push(await readQuiz(page));
    await answer(page, bank, n === 0 ? 'wrong' : 'right');
    await next(page);
  }
  await page.getByRole('button', { name: 'End session' }).click();
  await page.getByRole('button', { name: 'Done' }).click();

  await page.goto('/' + chapterHash(chapter));
  await page.getByRole('button', { name: /Practice new/ }).click();
  expect((await readQuiz(page)).total).toBe(chapter.questions.length - 2);
  const secondRound = await finishSession(page, bank, () => 'right');
  const firstIds = new Set(firstRound.map((entry) => entry.id));
  for (const entry of secondRound) expect(firstIds.has(entry.id), 'the restart repeats nothing').toBe(false);
  await expect(page.getByRole('button', { name: 'Next round' }), 'nothing new is left').toHaveCount(0);

  // Back on the chapter: every question was answered once.
  await page.getByRole('button', { name: 'Done' }).click();
  await page.goto('/' + chapterHash(chapter));
  const answered = firstRound.length + secondRound.length;
  await expect(page.locator('.btn[data-kind="new"] .n')).toHaveText(String(chapter.questions.length - answered));
  await expect(page.locator('.btn[data-kind="mistakes"] .n')).toHaveText('1');
  await expect(page.locator('.btn[data-kind="all"] .n')).toHaveText(String(chapter.questions.length));
});

test('options always appear in the same (bank) order: every start, after going back, after a reload', async ({ page }) => {
  await openApp(page);
  const bank = await loadBank(page);
  const chapter = firstChapter(bank);
  for (let i = 0; i < 3; i++) {
    await page.goto('/' + chapterHash(chapter));
    await expectView(page, 'chapter');
    await page.getByRole('button', { name: /Practice all/ }).click();
    const shown = await readQuiz(page);
    expect(shown.id).toBe(chapter.questions[0].id);
    expect(shown.options).toEqual(chapter.questions[0].options);
    await page.getByRole('button', { name: 'End session' }).click();
    await expectView(page, 'home');
  }
  await page.goto('/' + chapterHash(chapter));
  await page.getByRole('button', { name: /Practice all/ }).click();
  await page.locator('.qnav-next').click();
  await page.locator('.qnav-prev').click();
  expect((await readQuiz(page)).options, 'same order after going back').toEqual(chapter.questions[0].options);
  await page.reload();
  expect((await readQuiz(page)).options, 'same order after a reload').toEqual(chapter.questions[0].options);
});

test('ending early shows results for what was answered; nothing answered just goes home', async ({ page, api }) => {
  await openApp(page);
  const bank = await loadBank(page);
  await page.locator('.action[data-action="learn"]').click();
  await expectView(page, 'quiz');
  await page.getByRole('button', { name: 'End session' }).click();
  await expectView(page, 'home');
  await expect(page.locator('.resume')).toHaveCount(0);

  await page.locator('.action[data-action="learn"]').click();
  await answer(page, bank, 'right');
  await next(page);
  await answer(page, bank, 'wrong');
  await page.getByRole('button', { name: 'End session' }).click();
  await expectView(page, 'results');
  await expect(page.locator('.result-score')).toHaveText('1 / 2');
  await expect.poll(() => api.storedAttempts().length).toBe(2);
});

test('auto-advance when correct is off by default and moves on by itself when switched on', async ({ page }) => {
  await openApp(page);
  const bank = await loadBank(page);
  await page.locator('.action[data-action="learn"]').click();
  const first = await answer(page, bank, 'right');
  await page.waitForTimeout(1600);
  expect((await readQuiz(page)).id, 'off by default: it waits for Next').toBe(first.id);
  await page.getByRole('button', { name: 'End session' }).click();
  await page.getByRole('button', { name: 'Done' }).click();

  await page.goto('/#/settings');
  await page.locator('.toggle-row', { hasText: 'Auto-advance when correct' }).click();
  expect((await stored(page, 'settings')).autoAdvance).toBe(true);

  await page.goto('/#/');
  await page.locator('.action[data-action="learn"]').click();
  const second = await answer(page, bank, 'right');
  await expect(page.locator('.qcard')).not.toHaveAttribute('data-qid', second.id); // moved on without a tap
  const third = await answer(page, bank, 'wrong');
  await page.waitForTimeout(1600);
  expect((await readQuiz(page)).id, 'a wrong answer always waits, so the explanation can be read').toBe(third.id);
});
