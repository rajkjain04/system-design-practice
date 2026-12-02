// Shared test setup: every test gets the fake API installed and fails on an uncaught page error
// or a Content-Security-Policy violation (the static server sends the production policy).
// The specs that run against the REAL backend use helpers/real.mjs instead.
import { expect, test as base } from '@playwright/test';
import { FakeApi } from './fake-api.mjs';

// Pages currently taking a screenshot. Playwright injects a <style> tag while it takes one,
// which the page's CSP refuses; that refusal is Playwright's doing, not the app's.
const takingScreenshot = new WeakSet();

/**
 * Collect what must never happen on a page: an uncaught error or a Content-Security-Policy
 * violation. Returns the (live) list of problems; check it is empty when the test ends.
 */
export function watchForProblems(page) {
  const problems = [];
  page.on('pageerror', (error) => problems.push('uncaught error: ' + error.message));
  page.on('console', (message) => {
    const text = message.text();
    if (!/content security policy|refused to (load|execute|apply)/i.test(text)) return;
    if (takingScreenshot.has(page) && /stylesheet/i.test(text)) return;
    problems.push('CSP: ' + text);
  });
  return problems;
}

export const test = base.extend({
  // The fake backend. Auth is off by default; a test turns it on with api.passcode = '...'.
  api: async ({ context }, use) => {
    const api = new FakeApi();
    await api.install(context);
    await use(api);
  },

  page: async ({ page, api }, use) => {
    void api; // make sure the API routes are in place before any page loads
    const problems = watchForProblems(page);
    await use(page);
    expect(problems, 'page errors and CSP violations').toEqual([]);
  },
});

/** page.screenshot() that does not count Playwright's own injected stylesheet as a CSP violation. */
export async function screenshot(page, options) {
  takingScreenshot.add(page);
  try {
    return await page.screenshot(options);
  } finally {
    await page.evaluate(() => 0); // let the console messages from the screenshot arrive first
    takingScreenshot.delete(page);
  }
}

export { expect };
