// Where the "real backend" specs (tests/real/) find their server. Shared by playwright.config.mjs,
// real-server.mjs and the specs, so the port and the passcode are written down once.
//
// By default Playwright starts its own server (real-server.mjs) with a throw-away database.
// Environment variables:
//   SKIP_REAL=1            do not start the real server and skip the real specs (fast, faked API only)
//   REAL_PORT=8766         port for the server Playwright starts
//   REAL_BASE_URL=http://127.0.0.1:8000    use a server that is already running instead
//   REAL_PASSCODE=...      that server's APP_PASSCODE (leave out when it has none)
//   REAL_ALLOW_REMOTE=1    allow a REAL_BASE_URL that is not localhost. The specs ERASE ALL PROGRESS.

export const REAL_PORT = Number(process.env.REAL_PORT || 8766);

// The passcode and cookie secret of the throw-away server. Test values, not secrets.
export const LOCAL_PASSCODE = 'e2e-only-passcode';
export const LOCAL_SESSION_SECRET = 'e2e-only-session-secret';

export const EXTERNAL_BASE_URL = (process.env.REAL_BASE_URL || '').replace(/\/$/, '');
export const SKIP_REAL = process.env.SKIP_REAL === '1';
export const REAL_BASE_URL = EXTERNAL_BASE_URL || 'http://127.0.0.1:' + REAL_PORT;
export const REAL_PASSCODE = EXTERNAL_BASE_URL ? process.env.REAL_PASSCODE || '' : LOCAL_PASSCODE;

const isLocalhost = /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(REAL_BASE_URL);
/** The real specs reset progress, so they only ever run against localhost unless told otherwise. */
export const REAL_TARGET_ALLOWED = isLocalhost || process.env.REAL_ALLOW_REMOTE === '1';
