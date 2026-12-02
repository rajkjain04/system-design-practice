// REAL backend. a. Sign in with a wrong and then the right passcode; the session cookie.
import { answer, expectView, loadBank, next, stored, syncPill } from '../../helpers/app.mjs';
import { expect, expectSynced, openSignedIn, test } from '../../helpers/real.mjs';

const YEAR_SECONDS = 31536000;

test('a. sign in: a wrong passcode is refused, the right one opens the app and sets the session cookie', async ({ page, server }) => {
  test.skip(!(await server.authRequired()), 'this server has no passcode: there is no sign-in to test');
  const sessionCookie = async () => (await page.context().cookies()).find((cookie) => cookie.name === 'sdp_session');
  const loginStatuses = [];
  page.on('response', (response) => {
    if (new URL(response.url()).pathname === '/api/login') loginStatuses.push(response.status());
  });

  await page.goto('/');
  await expectView(page, 'signin');
  await expect(page.locator('.action'), 'nothing of the app shows before sign-in').toHaveCount(0);

  // Signed out, the API refuses everything private, in the words of the contract.
  expect(await (await page.request.get('/api/session')).json()).toEqual({ authenticated: false, auth_required: true });
  for (const call of [
    () => page.request.get('/api/progress'),
    () => page.request.post('/api/attempts', { data: { attempts: [] } }),
    () => page.request.post('/api/reset', { data: { scope: 'all' } }),
  ]) {
    const refused = await call();
    expect(refused.status()).toBe(401);
    expect(await refused.json()).toEqual({ detail: 'auth_required' });
  }

  // Wrong passcode.
  await page.getByLabel('Passcode').fill(server.passcode + '-wrong');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('alert')).toHaveText('Wrong passcode.');
  await expectView(page, 'signin');
  expect(await sessionCookie(), 'no cookie after a wrong passcode').toBeUndefined();

  // Right passcode, sent with the keyboard's Go button.
  await page.getByLabel('Passcode').fill(server.passcode);
  await page.getByLabel('Passcode').press('Enter');
  await expectView(page, 'home');
  await expect(page.locator('.action')).toHaveCount(3);
  await expect(syncPill(page)).toHaveAttribute('data-state', 'synced');
  expect(loginStatuses).toEqual([401, 200]);

  // The cookie is the one the contract describes, and scripts on the page cannot read it.
  const cookie = await sessionCookie();
  expect(cookie, 'the session cookie is set').toBeTruthy();
  expect(cookie.value).toMatch(/^v1\.\d+\.[0-9a-f]{64}$/);
  expect(cookie.httpOnly).toBe(true);
  expect(cookie.sameSite).toBe('Lax');
  expect(cookie.path).toBe('/');
  expect(cookie.secure, 'not Secure on plain http (it is on https)').toBe(false);
  const nowSeconds = Date.now() / 1000;
  expect(Math.abs(cookie.expires - (nowSeconds + YEAR_SECONDS)), 'lasts one year').toBeLessThan(120);
  expect(Math.abs(Number(cookie.value.split('.')[1]) - (nowSeconds + YEAR_SECONDS))).toBeLessThan(120);
  expect(await page.evaluate(() => document.cookie)).not.toContain('sdp_session');
  expect(await (await page.request.get('/api/session')).json()).toEqual({ authenticated: true, auth_required: true });

  // Still signed in after a reload (the phone closing and reopening the tab).
  await page.reload();
  await expectView(page, 'home');
  await expect(syncPill(page)).toHaveAttribute('data-state', 'synced');

  // A cookie that was tampered with is worth nothing.
  const forged = cookie.value.slice(0, -1) + (cookie.value.endsWith('0') ? '1' : '0');
  const refusedForgery = await page.request.get('/api/progress', { headers: { Cookie: 'sdp_session=' + forged } });
  expect(refusedForgery.status()).toBe(401);

  // Sign out: the cookie goes and the API is closed again.
  await page.goto('/#/settings');
  await expectView(page, 'settings');
  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expectView(page, 'signin');
  expect(await sessionCookie()).toBeUndefined();
  expect((await page.request.get('/api/progress')).status()).toBe(401);
  await page.reload();
  await expectView(page, 'signin');
});

test('a2. the session ends in the middle of a quiz: the question is not interrupted, and the answers are sent after signing in again', async ({ page, server }) => {
  test.skip(!(await server.authRequired()), 'this server has no passcode: sessions cannot end');
  await openSignedIn(page, server);
  const bank = await loadBank(page);

  await page.locator('.action[data-action="learn"]').click();
  const first = await answer(page, bank, 'right');
  await expect.poll(async () => Object.keys(await server.rows())).toEqual([first.id]);
  await next(page);

  // The cookie is gone (expired, or the passcode was changed): the next answer gets a 401.
  await page.context().clearCookies();
  const refused = page.waitForResponse((response) => new URL(response.url()).pathname === '/api/attempts' && response.status() === 401);
  const second = await answer(page, bank, 'wrong');
  await refused;
  await expectView(page, 'quiz'); // still on the question, feedback showing
  await expect(page.locator('.feedback .verdict')).toContainText('Saved to Mistakes');
  await next(page);
  const third = await answer(page, bank, 'right');
  expect((await stored(page, 'outbox')).length, 'both answers wait on the device').toBe(2);
  expect(Object.keys(await server.rows()), 'the server has only the first answer').toEqual([first.id]);

  // Leaving the quiz is when Sign in appears.
  await page.getByRole('button', { name: 'End session' }).click();
  await expectView(page, 'signin');
  await page.getByLabel('Passcode').fill(server.passcode);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expectView(page, 'results');
  await expect(page.locator('.result-score')).toHaveText('2 / 3');
  await page.getByRole('button', { name: 'Done' }).click();
  await expectSynced(page);

  // Nothing was lost and nothing was counted twice.
  const rows = await server.rows();
  expect(Object.keys(rows).sort()).toEqual([first.id, second.id, third.id].sort());
  for (const id of Object.keys(rows)) expect(rows[id].seen).toBe(1);
  expect(rows[second.id].in_mistakes).toBe(true);
});
