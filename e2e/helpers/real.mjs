// Test setup for the specs in tests/real/: the app in WebKit against the REAL backend and a real
// Postgres, with nothing faked. Every test starts with an empty progress table and a signed-out
// browser, and fails on an uncaught page error or a Content-Security-Policy violation.
//
// Two views of the server are used on purpose:
//   page      - the browser, with the app's own session cookie
//   server    - a separate signed-in API client that looks straight at what the database holds
import { expect, test as base } from '@playwright/test';
import { expectView, syncPill } from './app.mjs';
import { watchForProblems } from './fixtures.mjs';
import { REAL_BASE_URL, REAL_PASSCODE, REAL_TARGET_ALLOWED } from './real-config.mjs';

export const DAY_MS = 86400000;
const TIME_ZONE = 'Europe/London'; // the same zone the browser is given in playwright.config.mjs

/** A direct line to the API, independent of the browser under test. */
class RealServer {
  constructor(request) {
    this.request = request;
    this.passcode = REAL_PASSCODE;
  }

  async session() {
    const response = await this.request.get('/api/session');
    expect(response.status()).toBe(200);
    return response.json();
  }

  async authRequired() {
    return (await this.session()).auth_required === true;
  }

  async signIn() {
    if (!(await this.authRequired())) return;
    expect(this.passcode, 'the server wants a passcode: set REAL_PASSCODE').not.toBe('');
    const response = await this.request.post('/api/login', { data: { passcode: this.passcode } });
    expect(response.status(), 'sign in with the test passcode').toBe(200);
  }

  async resetAll() {
    const response = await this.request.post('/api/reset', { data: { scope: 'all' } });
    expect(response.status()).toBe(200);
  }

  /** The whole body of GET /api/progress, with the statistics worked out for the given time zone. */
  async progress(timeZone = TIME_ZONE) {
    const response = await this.request.get('/api/progress?tz=' + encodeURIComponent(timeZone));
    expect(response.status()).toBe(200);
    return response.json();
  }

  /** What the database holds: { question_id: question state }. */
  async rows() {
    const rows = {};
    for (const row of (await this.progress()).progress) rows[row.question_id] = row;
    return rows;
  }

  async postAttempts(attempts) {
    const response = await this.request.post('/api/attempts', { data: { attempts: attempts } });
    expect(response.status()).toBe(200);
    return response.json();
  }
}

export const test = base.extend({
  server: [
    async ({ request }, use, testInfo) => {
      testInfo.skip(!REAL_TARGET_ALLOWED, 'these specs erase all progress: refusing ' + REAL_BASE_URL + ' (set REAL_ALLOW_REMOTE=1 to allow it)');
      const server = new RealServer(request);
      await server.signIn();
      await server.resetAll();
      await use(server);
    },
    { auto: true },
  ],

  page: async ({ page }, use) => {
    const problems = watchForProblems(page);
    await use(page);
    expect(problems, 'page errors and CSP violations under the real response headers').toEqual([]);
  },
});

/** Give the browser a session cookie without going through the Sign in screen. */
export async function signInThroughApi(page, server) {
  if (!(await server.authRequired())) return;
  const response = await page.request.post('/api/login', { data: { passcode: server.passcode } });
  expect(response.status()).toBe(200);
}

/** Wait until every answer has reached the server and Home says so. */
export async function expectSynced(page) {
  await expectView(page, 'home');
  await expect(syncPill(page)).toHaveAttribute('data-state', 'synced');
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('sdd.v1.outbox') || '[]').length)).toBe(0);
}

/** Sign in (through the API) and open Home, fully synced. */
export async function openSignedIn(page, server) {
  await signInThroughApi(page, server);
  await page.goto('/');
  await expectSynced(page);
}

/** Leave the quiz early: End, then Done on the results screen. Ends on Home, synced. */
export async function endSession(page) {
  await page.getByRole('button', { name: 'End session' }).click();
  await expectView(page, 'results');
  await page.getByRole('button', { name: 'Done' }).click();
  await expectSynced(page);
}

/** The numbers Home shows. */
export async function readHome(page) {
  await expectView(page, 'home');
  const count = async (name) => Number(await page.locator('.action[data-action="' + name + '"] .count').innerText());
  const stat = async (index) => (await page.locator('.stat').nth(index).locator('b').innerText()).trim();
  return {
    review: await count('review'),
    mistakes: await count('mistakes'),
    learn: await count('learn'),
    mastered: await stat(0),
    today: await stat(1),
    streak: await stat(2),
    chapters: await page.locator('.chapter-row .counts').allInnerTexts(),
  };
}

/**
 * Forget everything stored on the device and load the app again. The session cookie is not in
 * localStorage, so it stays: whatever the app shows afterwards came from the server.
 */
export async function wipeDeviceAndReload(page) {
  const left = await page.evaluate(() => {
    localStorage.clear();
    return localStorage.length;
  });
  expect(left).toBe(0);
  await page.reload();
}

export { expect };
