// The service worker: after one visit the app opens with no connection at all.
import { expect, test } from '../helpers/fixtures.mjs';
import { expectView } from '../helpers/app.mjs';

test.use({ serviceWorkers: 'allow' });

test('after one visit the app starts offline, from the service worker cache', async ({ page, context }) => {
  await page.goto('/');
  await expectView(page, 'home');
  const supported = await page.evaluate(() => 'serviceWorker' in navigator);
  test.skip(!supported, 'this browser build has no service workers on this origin');

  // Wait until the worker has installed (it caches the shell and the question banks) and taken control.
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller) {
      await new Promise((resolve) => navigator.serviceWorker.addEventListener('controllerchange', resolve, { once: true }));
    }
  });
  const cached = await page.evaluate(async () => {
    const names = await caches.keys();
    const cache = await caches.open(names[0]);
    return { names: names, urls: (await cache.keys()).map((request) => new URL(request.url).pathname) };
  });
  expect(cached.names).toEqual(['sdd-v1']);
  expect(cached.urls).toContain('/');
  expect(cached.urls).toContain('/js/main.js');
  expect(cached.urls).toContain('/data/manifest.json');
  expect(cached.urls.some((path) => path.startsWith('/api/')), 'API responses are never cached').toBe(false);

  await context.setOffline(true);
  await page.reload();
  await expectView(page, 'home');
  await expect(page.locator('.action')).toHaveCount(3);
  await expect(page.locator('.chapter-row').first()).toBeVisible();
  await expect(page.locator('.sync-pill')).toHaveAttribute('data-state', 'offline');
  await context.setOffline(false);
});
