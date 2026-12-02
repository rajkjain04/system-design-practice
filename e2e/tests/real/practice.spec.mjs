// REAL backend. b. A practice session never re-asks a missed question; it goes to Mistakes.
//               f. A reload in the middle of a session resumes at the same question.
import { answer, expectView, finishSession, loadBank, loopCount, next, readQuiz } from '../../helpers/app.mjs';
import { expect, expectSynced, openSignedIn, test } from '../../helpers/real.mjs';

test('b. practice with a wrong first answer: exactly the planned questions, never the same one twice, and Mistakes lists it', async ({ page, server }) => {
  await openSignedIn(page, server);
  const bank = await loadBank(page);

  await page.locator('.action[data-action="learn"]').click();
  const planned = (await readQuiz(page)).total;
  expect(planned, 'a session of several questions').toBeGreaterThan(1);

  // First answer: wrong.
  const missed = await answer(page, bank, 'wrong');
  await expect(page.locator('.feedback .verdict')).toContainText('Not quite');
  await expect(page.locator('.feedback .verdict')).toContainText('Saved to Mistakes');
  await expect(page.locator('.qcard .count')).toHaveText('1 / ' + planned);
  await next(page);

  // Everything else right. finishSession checks the "n / total" counter after every question.
  const rest = await finishSession(page, bank, () => 'right');
  const shownIds = [missed.id, ...rest.map((entry) => entry.id)];
  expect(shownIds.length, 'exactly the planned number of questions was shown').toBe(planned);
  expect(new Set(shownIds).size, 'no question was shown twice').toBe(planned);
  expect(rest.map((entry) => entry.id), 'the missed question never came back').not.toContain(missed.id);
  for (const entry of rest) expect(entry.total, 'the session never grew').toBe(planned);

  // Results: the score and the miss, and no automatic retry.
  await expect(page.locator('.result-score')).toHaveText(planned - 1 + ' / ' + planned);
  await expect(page.locator('.review-item')).toHaveCount(1);
  await expect(page.locator('.review-item')).toContainText(missed.text);
  await page.getByRole('button', { name: 'Done' }).click();
  await expectSynced(page);
  expect(await loopCount(page, 'mistakes')).toBe(1);

  // The database: one row per question shown, each answered exactly once.
  const rows = await server.rows();
  expect(Object.keys(rows).sort()).toEqual(shownIds.slice().sort());
  for (const id of shownIds) expect(rows[id].seen, id + ' was asked once').toBe(1);
  expect(rows[missed.id]).toMatchObject({ in_mistakes: true, wrong: 1, correct: 0, box: 0, due_at: null, last_correct: false, fix_streak: 0 });
  for (const entry of rest) expect(rows[entry.id]).toMatchObject({ in_mistakes: false, wrong: 0, correct: 1, box: 1, last_correct: true });

  // Mistakes lists it afterwards.
  await page.goto('/#/mistakes');
  await expectView(page, 'mistakes');
  await expect(page.locator('.review-item')).toHaveCount(1);
  await expect(page.locator('.review-item')).toContainText(missed.text);
  await expect(page.locator('.review-item .chip.mistake')).toHaveText('0 of 2 right');
});

test('f. a reload in the middle of a session resumes at the same question, and nothing is sent twice', async ({ page, server }) => {
  await openSignedIn(page, server);
  const bank = await loadBank(page);

  await page.locator('.action[data-action="learn"]').click();
  await answer(page, bank, 'right');
  await next(page);
  await answer(page, bank, 'wrong');
  await next(page);

  // On question 3, not answered yet: reload.
  const before = await readQuiz(page);
  expect(before.position).toBe(3);
  await page.reload();
  const after = await readQuiz(page);
  expect(after, 'same question, same counter, same order of the options').toEqual(before);
  await expect(page.locator('.feedback')).toHaveCount(0);
  await expect(page.locator('.topbar .score .g')).toHaveText('✓ 1');
  await expect(page.locator('.topbar .score .r')).toHaveText('✗ 1');

  // Answer it and reload while the feedback is showing: same question, same feedback.
  const third = await answer(page, bank, 'right');
  await page.reload();
  expect((await readQuiz(page)).id).toBe(third.id);
  await expect(page.locator('.feedback .verdict')).toContainText('Correct');
  await expect(page.locator('.opt.correct .opt-text')).toHaveText(third.rightText);
  await next(page);
  expect((await readQuiz(page)).position).toBe(4);

  // The same after the tab is closed and opened again (iOS does this to background tabs).
  const fourth = await readQuiz(page);
  await page.close();
  const reopened = await page.context().newPage();
  await reopened.goto('/');
  await expectView(reopened, 'home');
  await expect(reopened.locator('.resume')).toContainText('3 of ' + fourth.total + ' done');
  await reopened.getByRole('button', { name: 'Resume' }).click();
  expect(await readQuiz(reopened)).toEqual(fourth);

  // The three answers reached the database once each, reloads or not.
  await expect.poll(async () => Object.keys(await server.rows()).length).toBe(3);
  const rows = await server.rows();
  for (const id of Object.keys(rows)) expect(rows[id].seen).toBe(1);
  expect((await server.progress()).progress.filter((row) => row.in_mistakes).length).toBe(1);
});
