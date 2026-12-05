// An in-memory fake of the backend, following the API contract, wired in with page.route().
// The frontend specs run against this, so they need no server and no database.
//
//   const api = new FakeApi({ passcode: 'secret' });   // omit passcode for "auth disabled"
//   await api.install(context);                         // intercepts every request to /api/*
//
// Knobs a test can turn:
//   api.offline = true        every request fails as if the network was gone
//   api.dbDown = true         database endpoints answer 503 {"detail":"db_unavailable"}
//   api.rejectAttempts = fn   (attempt) => true makes POST /api/attempts answer 422 for a batch containing it
//   api.pause() / resume()    hold every answer back until resume(): a server that is slow, not gone
//   api.timeOffsetMs          the server clock runs this far ahead of the real one (pair it with page.clock)
//   api.seed(row)             put a question_progress row in place before the app loads
// What it records: api.requests (every call), api.attempts (stored attempts), api.rows (progress).
//
// Auth is simplified: one boolean (signedIn) instead of a real cookie. The route handler cannot
// rely on Set-Cookie from a fulfilled response in every browser, and the app never reads the
// cookie anyway (it is HttpOnly); it only sees 200 / 401 answers.

const INTERVAL_DAYS = { 1: 1, 2: 3, 3: 7, 4: 16, 5: 35 };
const MAX_BOX = 5;
const FIX_STREAK_TO_CLEAR = 1;
const DAY_MS = 86400000;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const MAX_FAILED_LOGINS = 10;
const QUESTION_ID = /^[a-z]{1,4}\d{1,2}-\d{2,3}$/;
const BOOK = /^[a-z]{1,8}$/;
const MODES = ['practice', 'review', 'mistakes'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const iso = (ms) => new Date(ms).toISOString();

export function blankRow(questionId, book, chapter) {
  return {
    question_id: questionId, book: book, chapter: chapter,
    seen: 0, correct: 0, wrong: 0, streak: 0, fix_streak: 0,
    box: 0, due_at: null, in_mistakes: false, last_correct: null, last_seen_at: null,
  };
}

/** The SRS transition, written out again here on purpose: an independent check of public/js/srs.js. */
export function applyAttempt(row, isCorrect, atMs) {
  const next = { ...row, seen: row.seen + 1, last_seen_at: iso(atMs), last_correct: isCorrect };
  if (isCorrect) {
    next.correct += 1;
    next.streak += 1;
    if (row.in_mistakes) {
      next.fix_streak += 1;
      if (next.fix_streak >= FIX_STREAK_TO_CLEAR) {
        next.in_mistakes = false;
        next.fix_streak = 0;
        next.box = 1;
        next.due_at = iso(atMs + DAY_MS);
      }
    } else if (row.box === 0 || row.due_at === null || Date.parse(row.due_at) <= atMs) {
      next.box = Math.min(row.box + 1, MAX_BOX);
      next.due_at = iso(atMs + INTERVAL_DAYS[next.box] * DAY_MS);
    }
  } else {
    next.wrong += 1;
    next.streak = 0;
    next.fix_streak = 0;
    next.in_mistakes = true;
    next.box = 0;
    next.due_at = null;
  }
  return next;
}

function isValidAttempt(attempt) {
  return (
    attempt !== null &&
    typeof attempt === 'object' &&
    typeof attempt.id === 'string' && UUID.test(attempt.id) &&
    typeof attempt.question_id === 'string' && QUESTION_ID.test(attempt.question_id) &&
    typeof attempt.book === 'string' && BOOK.test(attempt.book) &&
    Number.isInteger(attempt.chapter) && attempt.chapter >= 1 && attempt.chapter <= 99 &&
    typeof attempt.correct === 'boolean' &&
    typeof attempt.chosen === 'string' && [...attempt.chosen].length <= 200 &&
    MODES.includes(attempt.mode) &&
    typeof attempt.answered_at === 'string' && /Z$/.test(attempt.answered_at) && !Number.isNaN(Date.parse(attempt.answered_at))
  );
}

function localDay(ms, timeZone) {
  // en-CA formats a date as YYYY-MM-DD.
  return new Intl.DateTimeFormat('en-CA', { timeZone: timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));
}

function validTimeZone(name) {
  try {
    new Intl.DateTimeFormat('en-CA', { timeZone: name });
    return name;
  } catch (error) {
    return 'UTC';
  }
}

export class FakeApi {
  constructor(options = {}) {
    this.passcode = options.passcode || null; // null: auth disabled, everyone is signed in
    this.signedIn = false;
    this.failedLogins = []; // server times of failed logins
    this.rows = new Map(); // question_id -> progress row
    this.attempts = new Map(); // attempt id -> stored attempt
    this.requests = []; // { method, path, query, body, status } in order; status 0 = aborted
    this.offline = false;
    this.dbDown = false;
    this.rejectAttempts = null;
    this.timeOffsetMs = 0;
    this.gate = null; // while paused: a promise every request waits on
    this.openGate = null;
  }

  /** Hold every answer back until resume(). Requests are still recorded as they arrive. */
  pause() {
    if (this.gate) return;
    this.gate = new Promise((resolve) => {
      this.openGate = resolve;
    });
  }

  resume() {
    if (!this.gate) return;
    this.openGate();
    this.gate = null;
    this.openGate = null;
  }

  now() {
    return Date.now() + this.timeOffsetMs;
  }

  seed(row) {
    this.rows.set(row.question_id, { ...blankRow(row.question_id, row.book, row.chapter), ...row });
  }

  /** Calls made so far to one endpoint, for example api.calls('POST', '/api/attempts'). */
  calls(method, path) {
    return this.requests.filter((request) => request.method === method && request.path === path);
  }

  /** Every attempt the server has accepted, oldest first. */
  storedAttempts() {
    return [...this.attempts.values()];
  }

  async install(context) {
    await context.route('**/api/**', (route) => this.handle(route));
  }

  async handle(route) {
    const request = route.request();
    const url = new URL(request.url());
    const method = request.method();
    let body = null;
    if (method === 'POST') {
      try {
        body = request.postDataJSON();
      } catch (error) {
        body = undefined;
      }
    }
    const entry = { method: method, path: url.pathname, query: url.search, body: body, status: 0 };
    this.requests.push(entry);

    if (this.gate) await this.gate;
    if (this.offline) {
      await route.abort('internetdisconnected').catch(() => {});
      return;
    }
    const answer = this.respond(method, url, body);
    entry.status = answer.status;
    await route
      .fulfill({ status: answer.status, contentType: 'application/json', body: JSON.stringify(answer.json) })
      .catch(() => {}); // the page may already be gone (reload, close)
  }

  respond(method, url, body) {
    const path = url.pathname;
    const ok = (json) => ({ status: 200, json: json });
    const fail = (status, detail) => ({ status: status, json: { detail: detail } });
    const authDisabled = this.passcode === null;

    if (method === 'GET' && path === '/api/health') return ok({ ok: true, db: !this.dbDown });
    if (method === 'GET' && path === '/api/session') {
      return ok({ authenticated: authDisabled || this.signedIn, auth_required: !authDisabled });
    }
    if (method === 'POST' && path === '/api/logout') {
      this.signedIn = false;
      return ok({ ok: true });
    }
    if (method === 'POST' && path === '/api/login') {
      if (!body || typeof body.passcode !== 'string') return fail(422, 'invalid');
      if (authDisabled) return ok({ ok: true });
      const windowStart = this.now() - LOGIN_WINDOW_MS;
      this.failedLogins = this.failedLogins.filter((time) => time >= windowStart);
      if (this.failedLogins.length > MAX_FAILED_LOGINS) return fail(429, 'too_many_attempts');
      if (body.passcode !== this.passcode) {
        this.failedLogins.push(this.now());
        return fail(401, 'bad_passcode');
      }
      this.signedIn = true;
      return ok({ ok: true });
    }

    // Everything below needs a signed-in session and the database.
    if (!authDisabled && !this.signedIn) return fail(401, 'auth_required');
    if (this.dbDown) return fail(503, 'db_unavailable');

    if (method === 'GET' && path === '/api/progress') return ok(this.progressBody(url.searchParams.get('tz')));
    if (method === 'POST' && path === '/api/attempts') return this.postAttempts(body);
    if (method === 'POST' && path === '/api/reset') return this.reset(body);
    return fail(404, 'Not Found');
  }

  progressBody(timeZoneName) {
    const timeZone = validTimeZone(timeZoneName || 'UTC');
    const now = this.now();
    const byDay = new Map();
    for (const attempt of this.attempts.values()) {
      const day = localDay(Date.parse(attempt.answered_at), timeZone);
      const counts = byDay.get(day) || { date: day, answered: 0, correct: 0 };
      counts.answered += 1;
      if (attempt.correct) counts.correct += 1;
      byDay.set(day, counts);
    }

    const today = localDay(now, timeZone);
    const days = [];
    for (let back = 13; back >= 0; back--) {
      const day = localDay(now - back * DAY_MS, timeZone);
      if (byDay.has(day) && !days.some((entry) => entry.date === day)) days.push(byDay.get(day));
    }

    // Consecutive days with an answer, ending today, or yesterday when today has none yet.
    let streak = 0;
    let cursor = now;
    if (!byDay.has(today)) cursor -= DAY_MS;
    while (byDay.has(localDay(cursor, timeZone))) {
      streak += 1;
      cursor -= DAY_MS;
    }

    const todayCounts = byDay.get(today) || { answered: 0, correct: 0 };
    return {
      server_time: iso(now),
      progress: [...this.rows.values()],
      stats: { today: { answered: todayCounts.answered, correct: todayCounts.correct }, streak_days: streak, days: days },
    };
  }

  postAttempts(body) {
    const list = body && body.attempts;
    if (!Array.isArray(list) || list.length < 1 || list.length > 200 || !list.every(isValidAttempt)) {
      return { status: 422, json: { detail: 'invalid attempts' } };
    }
    if (this.rejectAttempts && list.some((attempt) => this.rejectAttempts(attempt))) {
      return { status: 422, json: { detail: 'rejected by test' } };
    }

    const now = this.now();
    let duplicates = 0;
    const fresh = [];
    for (const attempt of list) {
      if (this.attempts.has(attempt.id) || fresh.some((other) => other.id === attempt.id)) {
        duplicates += 1;
        continue;
      }
      fresh.push({ ...attempt });
    }
    // Oldest first by the device's own clock, and only then the clamp: pulling a "future" answer
    // back to now must not move it in front of an earlier answer from the same device.
    fresh.sort((a, b) => Date.parse(a.answered_at) - Date.parse(b.answered_at));
    for (const attempt of fresh) {
      let answeredAt = Date.parse(attempt.answered_at);
      if (answeredAt > now + 5 * 60 * 1000) answeredAt = now; // a clock far in the future is not trusted
      attempt.answered_at = iso(answeredAt);
    }
    for (const attempt of fresh) {
      const before = this.rows.get(attempt.question_id) || blankRow(attempt.question_id, attempt.book, attempt.chapter);
      this.rows.set(attempt.question_id, applyAttempt(before, attempt.correct, Date.parse(attempt.answered_at)));
      this.attempts.set(attempt.id, attempt);
    }

    const named = [...new Set(list.map((attempt) => attempt.question_id))];
    return {
      status: 200,
      json: {
        applied: fresh.length,
        duplicates: duplicates,
        server_time: iso(now),
        progress: named.filter((id) => this.rows.has(id)).map((id) => this.rows.get(id)),
      },
    };
  }

  reset(body) {
    if (!body || (body.scope !== 'all' && body.scope !== 'chapter')) return { status: 422, json: { detail: 'invalid scope' } };
    let deleted = 0;
    if (body.scope === 'all') {
      deleted = this.rows.size;
      this.rows.clear();
    } else {
      if (typeof body.book !== 'string' || !Number.isInteger(body.chapter)) return { status: 422, json: { detail: 'invalid scope' } };
      for (const [id, row] of [...this.rows]) {
        if (row.book === body.book && row.chapter === body.chapter) {
          this.rows.delete(id);
          deleted += 1;
        }
      }
    }
    // The attempts history is kept: it feeds the stats and keeps old attempt ids idempotent.
    return { status: 200, json: { ok: true, deleted: deleted } };
  }
}
