// Starts the REAL stack for the end-to-end tests: scripts/dev.py, which is the FastAPI app, the
// static files and an embedded Postgres in one process. Playwright runs this as a webServer.
//
//   node real-server.mjs [port]        (default 8766)
//
// - The database is a throw-away: a new folder .local/e2e-xxxx inside the repository, deleted
//   again when the server stops. It has to live there and have a short name, because Postgres
//   listens on a unix socket inside it and a socket path may be at most about 100 characters.
// - Sign-in is ON, with the test passcode from helpers/real-config.mjs.
// - Stop it with SIGTERM or Ctrl+C, never SIGKILL: dev.py needs a moment to stop Postgres.
//   Should a run be killed hard anyway, the next start cleans up what it left behind: each
//   throw-away folder has an "owner" file with the pid of the script that made it, and a folder
//   whose owner is gone is stopped and deleted.
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LOCAL_PASSCODE, LOCAL_SESSION_SECRET, REAL_PORT } from './helpers/real-config.mjs';

const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '');
mkdirSync(join(REPO_ROOT, '.local'), { recursive: true });
const LOCAL_DIR = realpathSync(join(REPO_ROOT, '.local'));
const THROWAWAY_NAME = /^(e2e-[0-9a-f]{4})(\.owner)?$/; // the folder, or its owner file
const port = String(process.argv[2] || REAL_PORT);

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

function ownerFileOf(dataDir) {
  return dataDir + '.owner';
}

/** True while the script that created a throw-away folder is still running. */
function ownerIsAlive(dataDir) {
  try {
    const pid = Number(readFileSync(ownerFileOf(dataDir), 'utf8').trim());
    return Number.isInteger(pid) && pid > 1 && isAlive(pid);
  } catch (error) {
    return false;
  }
}

/** The pid of the Postgres that runs on a data folder, or null when none does. */
function postgresPidOf(dataDir) {
  try {
    const pid = Number(readFileSync(join(dataDir, 'postmaster.pid'), 'utf8').split('\n')[0].trim());
    if (!Number.isInteger(pid) || pid <= 1 || !isAlive(pid)) return null;
    // Make sure the pid still belongs to a Postgres on this very folder before touching it.
    const command = spawnSync('ps', ['-p', String(pid), '-o', 'command='], { encoding: 'utf8' }).stdout || '';
    return command.includes('postgres') && command.includes(dataDir) ? pid : null;
  } catch (error) {
    return null;
  }
}

/** The pids of scripts/dev.py processes that run on a data folder. */
function devServerPidsOf(dataDir) {
  const listing = spawnSync('ps', ['-axo', 'pid=,command='], { encoding: 'utf8' }).stdout || '';
  const pids = [];
  for (const line of listing.split('\n')) {
    if (!line.includes('scripts/dev.py') || !line.includes(dataDir) || line.includes('uv run')) continue;
    const pid = Number(line.trim().split(/\s+/)[0]);
    if (Number.isInteger(pid) && pid > 1 && pid !== process.pid) pids.push(pid);
  }
  return pids;
}

/** Stop whatever still runs on a throw-away folder (a dev.py, a Postgres), then delete the folder. */
async function stopAndRemove(dataDir) {
  // A dev.py that outlived its owner: ask it to stop. It shuts its own Postgres down.
  const servers = devServerPidsOf(dataDir);
  for (const pid of servers) {
    console.log('[real-server] stopping a leftover test server (pid ' + pid + ')');
    process.kill(pid, 'SIGTERM');
  }
  for (let i = 0; i < 100 && servers.some(isAlive); i++) await sleep(100);
  // A Postgres that outlived its dev.py.
  const pid = postgresPidOf(dataDir);
  if (pid !== null) {
    console.log('[real-server] stopping a leftover test Postgres (pid ' + pid + ')');
    process.kill(pid, 'SIGINT'); // Postgres "fast shutdown"
    for (let i = 0; i < 100 && isAlive(pid); i++) await sleep(100);
  }
  rmSync(dataDir, { recursive: true, force: true });
  rmSync(ownerFileOf(dataDir), { force: true });
}

/** Remove throw-away databases whose owner was killed before it could clean up. */
async function removeLeftovers() {
  const folders = new Set();
  for (const name of readdirSync(LOCAL_DIR)) {
    const match = THROWAWAY_NAME.exec(name);
    if (match) folders.add(join(LOCAL_DIR, match[1]));
  }
  for (const dataDir of folders) {
    if (ownerIsAlive(dataDir)) continue; // another test run is using it right now
    await stopAndRemove(dataDir);
  }
}

await removeLeftovers();
const dataDir = join(LOCAL_DIR, 'e2e-' + randomBytes(2).toString('hex'));
writeFileSync(ownerFileOf(dataDir), String(process.pid));

const child = spawn(
  'uv',
  [
    'run', '--python', '3.12',
    '--with-requirements', 'requirements.txt',
    '--with-requirements', 'requirements-dev.txt',
    'python', 'scripts/dev.py', '--port', port, '--data-dir', dataDir,
  ],
  {
    cwd: REPO_ROOT,
    stdio: 'inherit',
    env: Object.assign({}, process.env, { APP_PASSCODE: LOCAL_PASSCODE, SESSION_SECRET: LOCAL_SESSION_SECRET }),
  }
);

// Pass a stop request on once. Playwright signals the whole process group, so dev.py usually
// has it already; this covers "kill <pid of this script>".
let stopping = false;
function stop() {
  if (stopping) return;
  stopping = true;
  if (child.exitCode === null) child.kill('SIGTERM');
}
process.on('SIGTERM', stop);
process.on('SIGINT', stop);

child.on('error', async (error) => {
  console.error('[real-server] could not start uv: ' + error.message);
  await stopAndRemove(dataDir);
  process.exit(1);
});

child.on('exit', async (code) => {
  // dev.py has stopped Postgres on its way out; stopAndRemove deals with anything that is left.
  await stopAndRemove(dataDir);
  process.exit(stopping ? 0 : code === null ? 1 : code);
});
