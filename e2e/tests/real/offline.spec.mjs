// REAL backend. e. Answers given while the server cannot be reached wait on the device, are sent
//                  later, and sending them again changes nothing.
import { answer, expectView, loadBank, loopCount, next, stored, syncPill } from '../../helpers/app.mjs';
import { expect, openSignedIn, test } from '../../helpers/real.mjs';

test('e. offline: answers wait on the device, sync when the server is back, and a resend counts as duplicates', async ({ page, server }) => {
  await openSignedIn(page, server);
  const bank = await loadBank(page);

  // Remember every attempt the app tries to send, whether it gets through or not.
  const sent = new Map();
  page.on('request', (request) => {
    if (request.method() !== 'POST' || new URL(request.url()).pathname !== '/api/attempts') return;
    for (const attempt of request.postDataJSON().attempts) sent.set(attempt.id, attempt);
  });

  // The connection to /api/attempts is cut.
  await page.route('**/api/attempts', (route) => route.abort('internetdisconnected'));
  await page.locator('.action[data-action="learn"]').click();
  const answered = [];
  for (const how of ['right', 'wrong', 'right']) {
    answered.push({ ...(await answer(page, bank, how)), how: how }); // feedback shows at once, with no server
    await next(page);
  }

  await page.goto('/#/');
  await expectView(page, 'home');
  await expect(syncPill(page)).toHaveText('Offline · 3 waiting');
  await expect(syncPill(page)).toHaveAttribute('data-state', 'offline');
  expect((await stored(page, 'outbox')).length).toBe(3);
  expect(await loopCount(page, 'mistakes'), 'the answer counts on the device straight away').toBe(1);
  expect(await server.rows(), 'nothing has reached the database').toEqual({});

  // A reload while still cut off loses nothing.
  await page.reload();
  await expectView(page, 'home');
  await expect(syncPill(page)).toHaveText('Offline · 3 waiting');
  expect((await stored(page, 'outbox')).length).toBe(3);

  // Back online.
  await page.unroute('**/api/attempts');
  await syncPill(page).click();
  await expect(syncPill(page)).toHaveText('Synced');
  expect(await stored(page, 'outbox')).toEqual([]);

  const rows = await server.rows();
  expect(Object.keys(rows).sort()).toEqual(answered.map((entry) => entry.id).sort());
  for (const entry of answered) {
    expect(rows[entry.id].seen).toBe(1);
    expect(rows[entry.id].last_correct).toBe(entry.how === 'right');
    expect(rows[entry.id].in_mistakes).toBe(entry.how === 'wrong');
  }
  expect(await stored(page, 'progress'), 'the device now holds the server\'s rows').toEqual(rows);

  // Send the very same attempts again, straight to the API: all duplicates, nothing changes.
  const attempts = [...sent.values()];
  expect(attempts.map((attempt) => attempt.question_id).sort()).toEqual(answered.map((entry) => entry.id).sort());
  const again = await server.postAttempts(attempts);
  expect(again.applied).toBe(0);
  expect(again.duplicates).toBe(3);
  expect(again.progress.map((row) => row.question_id).sort()).toEqual(Object.keys(rows).sort());
  expect(await server.rows()).toEqual(rows);
});
