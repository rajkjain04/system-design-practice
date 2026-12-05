// The app starts, shows the daily loop and the chapters, and talks to the API as the contract says.
import { expect, test } from '../helpers/fixtures.mjs';
import { loadBank, loopCount, openApp, syncPill } from '../helpers/app.mjs';

test('home shows the daily loop, the stats and every chapter', async ({ page, api }) => {
  await openApp(page);
  const bank = await loadBank(page);

  await expect(page.getByRole('heading', { level: 1, name: 'System Design Drill' })).toBeVisible();
  await expect(page.locator('.action')).toHaveCount(3);
  await expect(page.locator('.action .label')).toHaveText(['Review due', 'Mistakes', 'Learn new']);
  expect(await loopCount(page, 'review')).toBe(0);
  expect(await loopCount(page, 'mistakes')).toBe(0);
  expect(await loopCount(page, 'learn')).toBe(bank.chapters[0].questions.length);
  await expect(page.locator('.action[data-action="review"]')).toBeDisabled();
  await expect(page.locator('.action[data-action="learn"]')).toBeEnabled();

  await expect(page.locator('.chapter-row')).toHaveCount(bank.chapters.length);
  await expect(page.locator('.stat')).toHaveCount(3);
  await expect(page.locator('.books button')).toHaveCount(bank.books.length < 2 ? 0 : bank.books.length); // tabs only with 2+ books

  await expect(syncPill(page)).toHaveAttribute('data-state', 'synced');
  expect(api.calls('GET', '/api/session').length).toBeGreaterThan(0);
  const progressCalls = api.calls('GET', '/api/progress');
  expect(progressCalls.length).toBeGreaterThan(0);
  expect(progressCalls[0].query).toBe('?tz=' + encodeURIComponent('Europe/London'));
});

test('with no backend at all the app still runs, from the local cache, and says offline', async ({ page, api }) => {
  api.offline = true;
  await openApp(page);
  await expect(page.locator('.action')).toHaveCount(3);
  await expect(syncPill(page)).toHaveAttribute('data-state', 'offline');
  await expect(syncPill(page)).toHaveText('Offline');
});
