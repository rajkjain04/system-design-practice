# End-to-end tests

Playwright drives the app in WebKit, the engine behind every browser on an iPhone.

## Run everything

Once:

```
cd e2e
npm install
npx playwright install webkit
```

Then, every time:

```
cd e2e
npx playwright test
```

That one command starts both servers it needs, runs every spec and stops the servers again.
It needs Node 20 or later and [uv](https://docs.astral.sh/uv/) (uv fetches Python 3.12 and the
Python packages by itself).

## What runs

| Specs | Against | Devices |
|---|---|---|
| `tests/*.spec.mjs` | A fake of the API that lives in the test (`helpers/fake-api.mjs`). Fast, no database. | iPhone SE (320 px), iPhone 17 Pro Max, desktop |
| `tests/real/*.spec.mjs` | The real backend: `scripts/dev.py` (FastAPI, the static files, the production response headers) with a throw-away Postgres and a test passcode. | iPhone 17 |

The real-backend specs prove the main flows end to end:

- `signin`: a wrong passcode, the right one, the session cookie, sign out; a session that ends in
  the middle of a quiz loses no answers.
- `practice`: a wrong first answer is never asked again in the session and lands in Mistakes;
  a reload in the middle of a session resumes at the same question.
- `persistence`: wipe the device, keep the cookie, and the progress comes back from the database;
  reset one chapter; reset everything.
- `mistakes`: two right answers in a row take a question off the Mistakes list.
- `offline`: answers given while the server is unreachable wait on the device, sync later, and a
  resend is counted as duplicates. `sw` does the same with the service worker switched on.
- `review`: answers given "two days ago" are due today.
- `timezone`: "Today" follows the phone's time zone.
- `parity`: the fake API and the real backend give the same answers to the same calls, so the
  fast specs stay honest.

## Useful variations

```
SKIP_REAL=1 npx playwright test                 # only the fast specs (no Python, no database)
npx playwright test --project=real-iphone       # only the real-backend specs
npx playwright test --project=iphone-se         # one device
SHOTS_DIR=/some/folder npx playwright test screens.spec.mjs    # a screenshot of every screen, light and dark
```

To point the real-backend specs at a server that is already running (they ERASE ALL PROGRESS on
it, so they refuse anything but localhost unless `REAL_ALLOW_REMOTE=1` is set):

```
REAL_BASE_URL=http://127.0.0.1:8000 REAL_PASSCODE=<its APP_PASSCODE, if it has one> \
  npx playwright test --project=real-iphone
```

## How the real server is started

`real-server.mjs` runs `scripts/dev.py` on port 8766 (change it with `REAL_PORT`) with a new
database folder `.local/e2e-xxxx` inside the repository, and deletes the folder when the run
ends. The folder has to be there: Postgres listens on a unix socket inside it, and a socket path
longer than about 100 characters does not work. If a run is killed hard, the next run stops the
Postgres it left behind and removes its folder.

Ports used: 8011 (static files for the fast specs) and 8766 (the real server).

Good to know: the quiz takes no taps on the options for 400 ms after a question is drawn, and none
on Next for 300 ms after it appears, so that a double tap cannot answer or skip a question. The
helpers `answer()` and `next()` wait for exactly that. A plain `click()` waits too, but more slowly,
and `tests/taps.spec.mjs` shows how to tap without waiting.

Also good to know: every run of the real-backend specs types a wrong passcode twice on purpose. The
server locks sign-in for 15 minutes after more than 10 wrong passcodes, so `--repeat-each=6` or
more, or many runs in a row against the same `REAL_BASE_URL`, will end in "Too many attempts".
The throw-away server starts with an empty database on every run, so a normal run never gets there.
