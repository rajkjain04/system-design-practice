// End-to-end tests, run in WebKit (the engine behind every iOS browser).
//
//   cd e2e && npm install && npx playwright install webkit     (once)
//   npx playwright test                                          (everything: this is THE command)
//
// Two kinds of specs, two servers, both started by Playwright:
//
// 1. tests/*.spec.mjs: the frontend against an in-memory FAKE of the API (helpers/fake-api.mjs).
//    Fast, no database. public/ is served by static-server.mjs on port 8011. Runs on an
//    iPhone SE (320 px), a large iPhone and a desktop window.
//
// 2. tests/real/*.spec.mjs: the same app against the REAL backend: scripts/dev.py (FastAPI,
//    static files, the production response headers) with a throw-away Postgres and a test
//    passcode, started by real-server.mjs on port 8766. Runs on an iPhone, one test at a time,
//    because all tests share the one database. Needs uv. See README.md in this folder.
//
// Useful variations (see helpers/real-config.mjs for all the knobs):
//   SKIP_REAL=1 npx playwright test                      only the fast faked specs
//   npx playwright test --project=real-iphone            only the real-backend specs
//   SHOTS_DIR=/some/folder npx playwright test screens.spec.mjs      screenshots of every screen
import { defineConfig, devices } from '@playwright/test';
import { EXTERNAL_BASE_URL, REAL_BASE_URL, REAL_PORT, SKIP_REAL } from './helpers/real-config.mjs';

const FAKE_PORT = 8011;
const REAL_SPECS = '**/real/**';

const fakeApiServer = {
  name: 'static',
  command: 'node static-server.mjs ' + FAKE_PORT,
  url: 'http://127.0.0.1:' + FAKE_PORT + '/index.html',
  reuseExistingServer: true,
  timeout: 30000,
};

const realServer = {
  name: 'real',
  command: 'node real-server.mjs ' + REAL_PORT,
  url: 'http://127.0.0.1:' + REAL_PORT + '/api/health',
  // Never reuse: a server found on this port has an unknown passcode and old data.
  reuseExistingServer: false,
  // The first start may have to download Python packages and create the database files.
  timeout: 180000,
  // SIGTERM lets scripts/dev.py stop its Postgres. The default (SIGKILL) would leave it running.
  gracefulShutdown: { signal: 'SIGTERM', timeout: 20000 },
};

const startRealServer = !SKIP_REAL && EXTERNAL_BASE_URL === '';

const fakeProjects = [
  { name: 'iphone-se', use: { ...devices['iPhone SE'] } }, // 320 px wide: the narrowest supported
  { name: 'iphone-17-pro-max', use: { ...devices['iPhone 17 Pro Max'] } },
  { name: 'desktop', use: { browserName: 'webkit', viewport: { width: 1280, height: 800 } } },
].map((project) => ({ ...project, testIgnore: REAL_SPECS }));

const realProjects = SKIP_REAL
  ? []
  : [
      {
        name: 'real-iphone',
        testMatch: REAL_SPECS + '/*.spec.mjs',
        // One shared database: one test at a time, in file order.
        fullyParallel: false,
        workers: 1,
        use: { ...devices['iPhone 17'], baseURL: REAL_BASE_URL },
      },
    ];

export default defineConfig({
  testDir: './tests',
  outputDir: './test-results',
  timeout: 45000,
  expect: { timeout: 7000 },
  fullyParallel: true,
  workers: 3, // the machine is shared
  retries: 0,
  reporter: [['list']],
  use: {
    baseURL: 'http://127.0.0.1:' + FAKE_PORT,
    // page.route() cannot see requests that go through a service worker, and a cache between
    // tests would hide bugs: the service worker has its own spec that turns it back on.
    serviceWorkers: 'block',
    locale: 'en-GB',
    timezoneId: 'Europe/London',
    trace: 'retain-on-failure',
  },
  webServer: startRealServer ? [fakeApiServer, realServer] : [fakeApiServer],
  projects: [...fakeProjects, ...realProjects],
});
