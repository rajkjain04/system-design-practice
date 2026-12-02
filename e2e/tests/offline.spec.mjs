// Local-first: the UI never waits for the network. Answers given offline queue up and sync later.
import { expect, test } from '../helpers/fixtures.mjs';
import { answer, expectView, loadBank, loopCount, next, openApp, readQuiz, stored, syncPill } from '../helpers/app.mjs';

test('answers given offline queue up, survive a reload, and sync when the connection returns', async ({ page, api }) => {
  await openApp(page);
  const bank = await loadBank(page);
  await expect(syncPill(page)).toHaveAttribute('data-state', 'synced');

  api.offline = true;
  await page.locator('.action[data-action="learn"]').click();
  const answered = [];
  for (const how of ['wrong', 'right', 'right']) {
    answered.push(await answer(page, bank, how)); // feedback appears at once, with no server
    await next(page);
  }
  expect(api.storedAttempts().length).toBe(0);
  expect((await stored(page, 'outbox')).length).toBe(3);

  await page.goto('/#/');
  await expectView(page, 'home');
  await expect(syncPill(page)).toHaveAttribute('data-state', 'offline');
  await expect(syncPill(page)).toHaveText('Offline · 3 waiting');
  expect(await loopCount(page, 'mistakes'), 'progress is applied locally straight away').toBe(1);
  await expect(page.locator('.stat').nth(1)).toContainText('3'); // answered today

  // An iOS tab reload while still offline loses nothing.
  await page.reload();
  await expectView(page, 'home');
  await expect(syncPill(page)).toHaveText('Offline · 3 waiting');
  expect(await loopCount(page, 'mistakes')).toBe(1);
  expect((await stored(page, 'outbox')).length).toBe(3);

  // Back online.
  api.offline = false;
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(syncPill(page)).toHaveAttribute('data-state', 'synced');
  await expect(syncPill(page)).toHaveText('Synced');
  expect(await stored(page, 'outbox')).toEqual([]);

  const attempts = api.storedAttempts();
  expect(attempts.map((attempt) => attempt.question_id)).toEqual(answered.map((entry) => entry.id));
  expect(attempts.map((attempt) => attempt.correct)).toEqual([false, true, true]);
  expect(api.rows.get(answered[0].id).in_mistakes).toBe(true);
  expect(await loopCount(page, 'mistakes')).toBe(1);

  // The local copy now equals the server's.
  const local = await stored(page, 'progress');
  for (const entry of answered) expect(local[entry.id]).toEqual(api.rows.get(entry.id));
});

test('the outbox is sent in one request and never applied twice', async ({ page, api }) => {
  await openApp(page);
  const bank = await loadBank(page);
  api.offline = true;
  await page.locator('.action[data-action="learn"]').click();
  for (let i = 0; i < 4; i++) {
    await answer(page, bank, 'right');
    await next(page);
  }
  api.offline = false;
  const before = api.calls('POST', '/api/attempts').length;
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect.poll(() => api.storedAttempts().length).toBe(4);
  const sent = api.calls('POST', '/api/attempts').slice(before).filter((call) => call.status === 200);
  expect(sent.length).toBe(1);
  expect(sent[0].body.attempts.length).toBe(4);

  // Each attempt carries a UUID, the question, the mode and an ISO timestamp ending in Z.
  for (const attempt of sent[0].body.attempts) {
    expect(attempt.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(Object.keys(attempt).sort()).toEqual(['answered_at', 'book', 'chapter', 'chosen', 'correct', 'id', 'mode', 'question_id']);
    expect(attempt.answered_at).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
    expect(attempt.chosen.length).toBeLessThanOrEqual(200);
  }
  expect(new Set(api.storedAttempts().map((attempt) => attempt.id)).size).toBe(4);
});

test('the quiz never waits for a slow server', async ({ page, api }) => {
  await openApp(page);
  const bank = await loadBank(page);
  api.pause(); // from here on the server accepts requests but does not answer
  await page.locator('.action[data-action="learn"]').click();
  for (let i = 0; i < 3; i++) {
    await answer(page, bank, 'right'); // feedback shows although nothing came back
    await next(page);
  }
  expect((await readQuiz(page)).position).toBe(4);
  expect(api.storedAttempts().length, 'the server has not answered once').toBe(0);
  expect((await stored(page, 'outbox')).length).toBe(3);

  api.resume();
  await expect.poll(() => api.storedAttempts().length).toBe(3);
  await expect.poll(async () => (await stored(page, 'outbox')).length).toBe(0);
});

test('a database outage (503) is treated like being offline and retried', async ({ page, api }) => {
  await openApp(page);
  const bank = await loadBank(page);
  api.dbDown = true;
  await page.locator('.action[data-action="learn"]').click();
  await answer(page, bank, 'right');
  await next(page);
  await page.goto('/#/');
  await expect(syncPill(page)).toHaveText('Offline · 1 waiting');

  api.dbDown = false;
  await syncPill(page).click(); // tapping the indicator syncs now
  await expect(syncPill(page)).toHaveText('Synced');
  expect(api.storedAttempts().length).toBe(1);
});

test('answers the server refuses (422) are dropped with a small notice instead of blocking the queue', async ({ page, api }) => {
  await openApp(page);
  const bank = await loadBank(page);
  await page.locator('.action[data-action="learn"]').click();
  api.offline = true;
  const refused = await answer(page, bank, 'right');
  await next(page);
  const accepted = await answer(page, bank, 'right');
  await next(page);

  api.rejectAttempts = (attempt) => attempt.question_id === refused.id;
  api.offline = false;
  await page.goto('/#/');
  await page.evaluate(() => window.dispatchEvent(new Event('online')));

  await expect(page.locator('.notice')).toContainText('1 answer was rejected');
  await expect(syncPill(page)).toHaveText('Synced');
  expect(await stored(page, 'outbox')).toEqual([]);
  expect(api.storedAttempts().map((attempt) => attempt.question_id)).toEqual([accepted.id]);
  await page.locator('.notice').click();
  await expect(page.locator('.notice')).toHaveCount(0);
});

test('reset needs the server: offline it changes nothing and says so', async ({ page, api }) => {
  await openApp(page);
  const bank = await loadBank(page);
  await page.locator('.action[data-action="learn"]').click();
  await answer(page, bank, 'wrong');
  await next(page);
  await expect.poll(() => api.storedAttempts().length).toBe(1);

  api.offline = true;
  await page.goto('/#/settings');
  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: 'Reset all progress' }).click();
  await expect(page.getByRole('alert')).toHaveText("Offline. Can't reset right now.");
  expect(Object.keys(await stored(page, 'progress')).length).toBe(1);
});
