// Sign in: shown only when the server asks for a passcode and this device is not signed in.
import { expect, test } from '../helpers/fixtures.mjs';
import { answer, chapterHash, expectView, firstChapter, loadBank, next, openApp, readQuiz, stored, syncPill } from '../helpers/app.mjs';
import { learnedRow, mistakeRow } from '../helpers/seed.mjs';

const PASSCODE = 'open-sesame';

test('wrong passcode, then the right one', async ({ page, api }) => {
  api.passcode = PASSCODE;
  await openApp(page, '', 'signin');

  // Nothing of the app shows, and nothing private was asked for yet.
  await expect(page.locator('.action')).toHaveCount(0);
  expect(api.calls('GET', '/api/progress').length).toBe(0);

  const field = page.getByLabel('Passcode');
  await expect(field).toHaveAttribute('type', 'password');
  await expect(field).toHaveAttribute('autocomplete', 'current-password');
  const fontSize = await field.evaluate((element) => parseFloat(getComputedStyle(element).fontSize));
  expect(fontSize, 'iOS zooms the page when an input is under 16px').toBeGreaterThanOrEqual(16);

  await field.fill('not-the-passcode');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('alert')).toHaveText('Wrong passcode.');
  await expectView(page, 'signin');

  await field.fill(PASSCODE);
  await field.press('Enter'); // the keyboard's Go button submits the form
  await expectView(page, 'home');
  await expect(page.locator('.action')).toHaveCount(3);
  await expect(syncPill(page)).toHaveAttribute('data-state', 'synced');
  expect(api.calls('POST', '/api/login').map((call) => call.status)).toEqual([401, 200]);
  expect(api.calls('POST', '/api/login')[1].body).toEqual({ passcode: PASSCODE });

  // Still signed in after a reload.
  await page.reload();
  await expectView(page, 'home');
});

test('an empty passcode is not sent', async ({ page, api }) => {
  api.passcode = PASSCODE;
  await openApp(page, '', 'signin');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('alert')).toHaveText('Enter your passcode.');
  expect(api.calls('POST', '/api/login').length).toBe(0);
});

test('too many attempts shows a clear message', async ({ page, api }) => {
  api.passcode = PASSCODE;
  for (let i = 0; i < 11; i++) api.failedLogins.push(api.now());
  await openApp(page, '', 'signin');
  await page.getByLabel('Passcode').fill(PASSCODE);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('alert')).toHaveText('Too many attempts. Try again in 15 minutes.');
  await expectView(page, 'signin');
});

test('the server being unreachable is not reported as a wrong passcode', async ({ page, api }) => {
  api.passcode = PASSCODE;
  await openApp(page, '', 'signin');
  api.offline = true;
  await page.getByLabel('Passcode').fill(PASSCODE);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('alert')).toHaveText("Can't reach the server. Try again.");
});

test('no passcode configured: no sign-in screen and no Sign out button', async ({ page }) => {
  await openApp(page);
  await page.goto('/#/settings');
  await expectView(page, 'settings');
  await expect(page.getByRole('button', { name: 'Sign out' })).toHaveCount(0);
});

test('sign out clears the local cache and returns to Sign in', async ({ page, api }) => {
  api.passcode = PASSCODE;
  api.signedIn = true;
  await openApp(page);
  const bank = await loadBank(page);
  await page.locator('.action[data-action="learn"]').click();
  await answer(page, bank, 'wrong');
  await next(page);
  await expect.poll(() => api.storedAttempts().length).toBe(1);
  expect(Object.keys(await stored(page, 'progress')).length).toBe(1);

  await page.goto('/#/settings');
  await expectView(page, 'settings');
  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expectView(page, 'signin');

  expect(api.calls('POST', '/api/logout').length).toBe(1);
  expect(await stored(page, 'progress')).toBe(null);
  expect(await stored(page, 'outbox')).toBe(null);
  expect(await stored(page, 'session')).toBe(null);
  expect(await stored(page, 'settings')).toBe(null);

  // The progress itself lives on the server: signing in again brings it back.
  await page.getByLabel('Passcode').fill(PASSCODE);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expectView(page, 'home');
  await expect(page.locator('.action[data-action="mistakes"] .count')).toHaveText('1');
});

test('a session that expires mid-quiz does not interrupt the question; Sign in comes after, and nothing is lost', async ({ page, api }) => {
  api.passcode = PASSCODE;
  api.signedIn = true;
  await openApp(page);
  const bank = await loadBank(page);
  await page.locator('.action[data-action="learn"]').click();
  await answer(page, bank, 'right');
  await next(page);
  await expect.poll(() => api.storedAttempts().length).toBe(1);

  api.signedIn = false; // the cookie expired
  await answer(page, bank, 'wrong');
  await next(page);
  await expectView(page, 'quiz'); // still in the quiz
  await answer(page, bank, 'right');
  await expect.poll(async () => (await stored(page, 'outbox')).length).toBe(2);

  await page.getByRole('button', { name: 'End session' }).click();
  await expectView(page, 'signin');
  await page.getByLabel('Passcode').fill(PASSCODE);
  await page.getByRole('button', { name: 'Sign in' }).click();

  // Back where the learner was (the results), and the two queued answers reach the server.
  await expectView(page, 'results');
  await expect.poll(() => api.storedAttempts().length).toBe(3);
  expect(await stored(page, 'outbox')).toEqual([]);
});

test('a device that remembers being signed out recovers when no passcode is needed any more', async ({ page, api }) => {
  // The device's last known state: a passcode is required and it is not signed in.
  await page.addInitScript(() => localStorage.setItem('sdd.v1.auth', JSON.stringify({ required: true, authenticated: false })));
  api.pause(); // a server slower than the app is willing to wait before drawing its first screen
  await page.goto('/');
  await expectView(page, 'signin');
  api.resume(); // the answer arrives at last: no sign-in needed
  await expectView(page, 'home');
  await expect(page.locator('.action')).toHaveCount(3);
});

test('a device that remembers being signed in starts from its cache without waiting for the server', async ({ page, api }) => {
  api.passcode = PASSCODE;
  api.signedIn = true;
  await openApp(page);
  await expect(syncPill(page)).toHaveAttribute('data-state', 'synced');

  api.pause(); // the server does not answer at all for now
  const callsBefore = api.calls('GET', '/api/session').length;
  await page.reload();
  await expectView(page, 'home'); // drawn from the cache while the session check is still waiting
  await expect(page.locator('.action')).toHaveCount(3);
  await expect.poll(() => api.calls('GET', '/api/session').length).toBeGreaterThan(callsBefore);
  expect(api.calls('GET', '/api/session').at(-1).status, 'still unanswered').toBe(0);
  await expect(syncPill(page)).toHaveAttribute('data-state', 'syncing');
  api.resume();
  await expect(syncPill(page)).toHaveAttribute('data-state', 'synced');
});

test('just signed in on a device with nothing cached: no round can start before the progress has arrived', async ({ page, api }) => {
  api.passcode = PASSCODE;
  const bank = await loadBank(page);
  const chapter = firstChapter(bank);
  // Long ago, on another device: the first question was learned and the second one missed.
  api.seed(learnedRow(chapter.questions[0], Date.now(), 1, 2));
  api.seed(mistakeRow(chapter.questions[1], Date.now()));
  const left = chapter.questions.length - 2;

  // The server is slow to answer GET /api/progress (a cold start).
  let letProgressThrough;
  const held = new Promise((resolve) => {
    letProgressThrough = resolve;
  });
  await page.route('**/api/progress*', async (route) => {
    await held;
    await route.fallback();
  });

  await openApp(page, '', 'signin');
  await page.getByLabel('Passcode').fill(PASSCODE);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expectView(page, 'home');

  // Everything would look new right now, so nothing can be started yet.
  const learn = page.locator('.action[data-action="learn"]');
  await expect(learn).toBeDisabled();
  await expect(learn.locator('.sub')).toHaveText('Loading your progress…');
  await page.goto('/' + chapterHash(chapter));
  await expectView(page, 'chapter');
  await expect(page.locator('.counts-line')).toHaveText('Loading your progress…');
  for (const kind of ['new', 'all', 'review', 'mistakes']) await expect(page.locator('.btn[data-kind="' + kind + '"]')).toBeDisabled();

  // The progress arrives: the screen is drawn again by itself, with the real numbers.
  letProgressThrough();
  await expect(page.locator('.btn[data-kind="new"]')).toBeEnabled();
  await expect(page.locator('.btn[data-kind="new"] .n')).toHaveText(String(left));
  await expect(page.locator('.btn[data-kind="mistakes"] .n')).toHaveText('1');
  await page.goto('/#/');
  await expect(learn).toBeEnabled();
  await expect(learn.locator('.count')).toHaveText(String(left));

  // "Learn new" starts with the first question that really is new.
  await learn.click();
  expect((await readQuiz(page)).id).toBe(chapter.questions[2].id);
  expect(api.storedAttempts()).toEqual([]);
});

test('a device with nothing cached and no server in reach can practise at once', async ({ page, api }) => {
  api.offline = true;
  await openApp(page);
  await expect(syncPill(page)).toHaveAttribute('data-state', 'offline');
  const learn = page.locator('.action[data-action="learn"]');
  await expect(learn).toBeEnabled();
  await expect(learn.locator('.sub')).not.toHaveText('Loading your progress…');
  await learn.click();
  await expectView(page, 'quiz');
});

test('a brand-new learner with a server that answers: "Learn new" opens as soon as the empty progress is in', async ({ page }) => {
  await openApp(page);
  await expect(syncPill(page)).toHaveAttribute('data-state', 'synced');
  expect(await stored(page, 'progress')).toEqual({});
  await expect(page.locator('.action[data-action="learn"]')).toBeEnabled();
});
