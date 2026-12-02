// REAL backend, with the service worker switched ON, as on the phone after the first visit:
// every page, script and question file then goes through the worker, and /api must not.
import { answer, expectView, loadBank, loopCount, next, stored, syncPill } from '../../helpers/app.mjs';
import { expect, expectSynced, openSignedIn, test } from '../../helpers/real.mjs';

test.use({ serviceWorkers: 'allow' });

test('service worker on: the app opens with no network, answers wait on the device, and sync when it is back', async ({ page, context, server }) => {
  await openSignedIn(page, server);
  const supported = await page.evaluate(() => 'serviceWorker' in navigator);
  test.skip(!supported, 'this browser build has no service workers on this origin');
  const bank = await loadBank(page);

  // Wait until the worker has cached the app and taken control of the page.
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller) {
      await new Promise((resolve) => navigator.serviceWorker.addEventListener('controllerchange', resolve, { once: true }));
    }
  });

  // Online, through the worker: still signed in and synced, and no API answer was put in the cache.
  await page.reload();
  await expectSynced(page);
  const cachedPaths = await page.evaluate(async () => {
    const paths = [];
    for (const name of await caches.keys()) {
      const cache = await caches.open(name);
      for (const request of await cache.keys()) paths.push(new URL(request.url).pathname);
    }
    return paths;
  });
  expect(cachedPaths).toContain('/');
  expect(cachedPaths).toContain('/js/main.js');
  expect(cachedPaths).toContain('/data/manifest.json');
  expect(cachedPaths.filter((path) => path.startsWith('/api/')), 'API answers are never cached').toEqual([]);

  // No network at all (a tunnel, flight mode): the app opens from the cache and works.
  await context.setOffline(true);
  await page.reload();
  await expectView(page, 'home');
  await expect(page.locator('.chapter-row').first()).toBeVisible();
  await expect(syncPill(page)).toHaveAttribute('data-state', 'offline');

  await page.locator('.action[data-action="learn"]').click();
  const missed = await answer(page, bank, 'wrong');
  await next(page);
  const known = await answer(page, bank, 'right');
  await next(page);
  await page.goto('/#/');
  await expectView(page, 'home');
  await expect(syncPill(page)).toHaveText('Offline · 2 waiting');
  expect(await loopCount(page, 'mistakes')).toBe(1);
  expect(await server.rows(), 'nothing has reached the database').toEqual({});

  // The network is back: one tap on the indicator (or simply waiting) sends everything.
  await context.setOffline(false);
  await syncPill(page).click();
  await expect(syncPill(page)).toHaveText('Synced');
  expect(await stored(page, 'outbox')).toEqual([]);
  const rows = await server.rows();
  expect(Object.keys(rows).sort()).toEqual([missed.id, known.id].sort());
  expect(rows[missed.id]).toMatchObject({ in_mistakes: true, seen: 1 });
  expect(rows[known.id]).toMatchObject({ in_mistakes: false, box: 1, seen: 1 });
});
