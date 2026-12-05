# System Design Drill

A small web app for memorising Alex Xu's "System Design Interview" (volume 1) by answering
multiple-choice questions again and again. Built for a phone: open it, do a short round, close it.

- 552 questions on 15 chapters (30 to 40 per chapter). The questions are written for this app;
  the book itself is not in this repository.
- Frontend: plain JavaScript, no build step (`public/`).
- Backend: Python FastAPI (`main.py`, `backend/`) with Postgres. Progress is stored in the database.
- One Vercel project serves both.

## How you learn

The home screen has three buttons. Do them top to bottom each day.

1. **Review due**: questions you got right before and that are due again.
2. **Mistakes**: questions you last got wrong.
3. **Learn new**: questions you have not seen, in chapter order.

The rules:

- A round is 10 questions (20 or the whole chapter can be picked in Settings).
- A **right** answer on a new or due question moves it one step up. The waits are
  **1, 3, 7, 16 and 35 days**. After three steps the question counts as mastered.
- A **wrong** answer goes to **Mistakes**. It is **never asked again in the same round**.
  A round of 10 is always exactly 10 questions.
- A question leaves Mistakes after 1 right answer, then comes back for review in 1 day. Get it wrong again and it goes back to Mistakes.
- Answers are saved on the phone first and sent to the server in the background, so a round
  works with no signal. A reload resumes the round at the same question.

## Layout

| Path | What it holds |
|---|---|
| `public/` | The app: `index.html`, `styles.css`, `js/`, icons, service worker |
| `public/data/` | Question banks, one file per chapter, plus `manifest.json` (generated) |
| `main.py` | The FastAPI app Vercel runs |
| `backend/` | Routes, sign-in, database access, the review schedule, `schema.sql` |
| `scripts/dev.py` | Runs everything on your machine |
| `tools/` | Checks and helpers for the question banks |
| `tests/` | Python tests, and JavaScript unit tests in `tests/js/` |
| `e2e/` | Playwright tests in WebKit (the iPhone browser engine) |
| `vercel.json` | Deploy settings and response headers |

## Run locally

Needs [uv](https://docs.astral.sh/uv/). It fetches Python 3.12, the packages and a private Postgres by itself.

```
uv run --python 3.12 --with-requirements requirements.txt --with-requirements requirements-dev.txt python scripts/dev.py
```

Open http://127.0.0.1:8000. Add `--host 0.0.0.0` to reach it from a phone on the same Wi-Fi.
Sign-in is off unless `APP_PASSCODE` is set. Local data lives in `.local/`.

## Tests

```
uv run --python 3.12 --with-requirements requirements.txt --with-requirements requirements-dev.txt pytest -q
node --test tests/js/
cd e2e && npm install && npx playwright install webkit && npx playwright test
```

The first line tests the API against a real Postgres. The last line drives the app on iPhone
screen sizes, against a fake API and against the real backend. See `e2e/README.md`.

## Deploy on Vercel

1. In Vercel, **Add New > Project** and import this repository. Keep the default settings:
   `vercel.json` already says it is a FastAPI project, and there is no build step.
2. In the project, open **Storage**, create a **Neon** Postgres database from the Marketplace
   and connect it. That sets `DATABASE_URL`.
3. In **Settings > Environment Variables** add:
   - `APP_PASSCODE`: the passcode you will type on your phone. Without it anyone with the link
     can use the app.
   - `SESSION_SECRET`: a long random string, for example from `openssl rand -hex 32`.
4. Deploy (or redeploy, so the new variables are picked up). The tables are created on the
   first request.
5. On the iPhone, open the site in Safari and choose **Share > Add to Home Screen**.

Check a deployment with `/api/health`: it answers `{"ok": true, "db": true}` when the database is reachable.

## API

Everything is JSON under `/api`. When `APP_PASSCODE` is set, the last three need the session
cookie and answer 401 without it.

| Method | Path | What it does |
|---|---|---|
| GET | `/api/health` | Is the API up, and can it reach the database |
| GET | `/api/session` | Is a passcode needed, and is this browser signed in |
| POST | `/api/login` | Body `{"passcode": "..."}`. Sets the session cookie. Locks for 15 minutes after more than 10 wrong tries |
| POST | `/api/logout` | Removes the session cookie |
| GET | `/api/progress?tz=Europe/London` | The state of every answered question, plus answers per day and the day streak |
| POST | `/api/attempts` | Body `{"attempts": [...]}`, up to 200 answers. Sending the same answer twice is harmless |
| POST | `/api/reset` | Body `{"scope": "all"}` or `{"scope": "chapter", "book": "sdi", "chapter": 4}` |

## Add or edit questions

Each chapter is one file, `public/data/sdi-chNN.json`. A question looks like this:

```json
{
  "id": "c5-01",
  "topic": "Rehashing Problem",
  "q": "The question, in one or two lines?",
  "options": ["First", "Second", "Third", "Fourth"],
  "answer": 3,
  "explain": "One or two sentences on why.",
  "level": "easy"
}
```

`answer` is the position of the right option, counted from 0. `level` is either `"easy"` or
left out. The app shuffles the options every time.

After any change:

```
node tools/validate_bank.mjs --all --min 30 --max 40
node tools/build_manifest.mjs
```

The first checks every bank. The second rebuilds `public/data/manifest.json`; never edit that file by hand.

Never change the id of a question that is already live: saved progress is keyed by id.
New chapters, new books and the other tools are covered in `tools/README.md`.
