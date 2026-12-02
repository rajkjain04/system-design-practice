// Service worker: lets the app open with no connection. Small and conservative.
// - Network first for same-origin GET requests (pages, js, css, json, icons); the cache is only
//   the fallback, so a new deploy is picked up on the next load with no stale-app surprises.
// - Never touches /api/ or anything that is not a GET: progress syncing is the app's own job.
// - Bump VERSION to throw the old cache away.

const VERSION = 'v1';
const CACHE_PREFIX = 'sdd-';
const CACHE_NAME = CACHE_PREFIX + VERSION;
const NETWORK_WAIT_MS = 4000; // on a very slow connection, fall back to the cache after this long

// The app shell. tests/js/shell.test.mjs checks this list against the files in /js.
const SHELL = [
  '/',
  '/styles.css',
  '/manifest.webmanifest',
  '/icons/icon.svg',
  '/icons/icon-192.png',
  '/icons/apple-touch-icon.png',
  '/js/main.js',
  '/js/api.js',
  '/js/data.js',
  '/js/dom.js',
  '/js/merge.js',
  '/js/progress.js',
  '/js/session.js',
  '/js/srs.js',
  '/js/stats.js',
  '/js/store.js',
  '/js/sync.js',
  '/js/util.js',
  '/js/views/chapter.js',
  '/js/views/common.js',
  '/js/views/home.js',
  '/js/views/mistakes.js',
  '/js/views/quiz.js',
  '/js/views/results.js',
  '/js/views/settings.js',
  '/js/views/sheet.js',
  '/js/views/signin.js',
];

function isCacheable(response) {
  return Boolean(response) && response.ok && response.type === 'basic';
}

/** Store a response. For a question bank (/data/x.json?v=hash) drop the older versions of the same file. */
async function store(cache, request, response) {
  const url = new URL(request.url);
  if (url.pathname.startsWith('/data/') && url.search !== '') {
    const keys = await cache.keys();
    await Promise.all(
      keys
        .filter((key) => {
          const keyUrl = new URL(key.url);
          return keyUrl.pathname === url.pathname && keyUrl.search !== url.search;
        })
        .map((key) => cache.delete(key))
    );
  }
  await cache.put(request, response);
}

/** Fetch the shell and the question banks up front, so the first offline start already works. */
async function precache() {
  const cache = await caches.open(CACHE_NAME);
  const fetchInto = async (url) => {
    try {
      const request = new Request(url, { cache: 'no-cache' });
      const response = await fetch(request);
      if (isCacheable(response)) await store(cache, request, response);
    } catch (error) {
      // One missing file must not stop the install; it is cached later when it is first used.
    }
  };

  await Promise.all(SHELL.map(fetchInto));

  try {
    const response = await fetch('/data/manifest.json', { cache: 'no-store' });
    if (!isCacheable(response)) return;
    await cache.put('/data/manifest.json', response.clone());
    const manifest = await response.json();
    const urls = [];
    for (const book of manifest.books || []) {
      for (const chapter of book.chapters || []) {
        urls.push('/data/' + encodeURIComponent(chapter.file) + '?v=' + encodeURIComponent(String(chapter.hash || '')));
      }
    }
    await Promise.all(urls.map(fetchInto));
  } catch (error) {
    // No question banks cached yet: they are cached when the app loads them.
  }
}

self.addEventListener('install', (event) => {
  event.waitUntil(precache().then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys();
      await Promise.all(names.filter((name) => name.startsWith(CACHE_PREFIX) && name !== CACHE_NAME).map((name) => caches.delete(name)));
      await self.clients.claim();
    })()
  );
});

async function fromCache(cache, request) {
  const exact = await cache.match(request);
  if (exact) return exact;
  // A question bank cached under another ?v= hash is better than nothing.
  const anyVersion = await cache.match(request, { ignoreSearch: true });
  if (anyVersion) return anyVersion;
  // Any page request can be answered by the app shell.
  if (request.mode === 'navigate') return cache.match('/');
  return undefined;
}

async function networkFirst(event) {
  const request = event.request;
  const cache = await caches.open(CACHE_NAME);

  const fromNetwork = fetch(request).then((response) => {
    if (isCacheable(response)) {
      const saved = store(cache, request, response.clone()).catch(() => {});
      try {
        event.waitUntil(saved); // keep the worker alive until the copy is written
      } catch (error) {
        // The event already finished (the cached copy was served first): the write still runs.
      }
    }
    return response;
  });
  const tooSlow = new Promise((resolve, reject) => setTimeout(() => reject(new Error('slow network')), NETWORK_WAIT_MS));

  try {
    return await Promise.race([fromNetwork, tooSlow]);
  } catch (error) {
    const cached = await fromCache(cache, request);
    if (cached) {
      fromNetwork.catch(() => {}); // still running: let it refresh the cache quietly
      return cached;
    }
    return fromNetwork; // nothing cached: the network is the only hope
  }
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return;
  event.respondWith(networkFirst(event));
});
