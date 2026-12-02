// REAL backend. The fast specs in tests/ run against a fake of the API (helpers/fake-api.mjs).
// This spec sends the same calls to that fake and to the real backend and compares the answers,
// so the fake cannot quietly drift away from what the server really does.
import { FakeApi } from '../../helpers/fake-api.mjs';
import { DAY_MS, expect, test } from '../../helpers/real.mjs';

const BOOK = 'par';
const sortedById = (rows) => rows.slice().sort((a, b) => (a.question_id < b.question_id ? -1 : 1));

/** A small repeatable random number generator, so a failure can be reproduced. */
function generator(seed) {
  let state = seed;
  return () => {
    state = (state * 1103515245 + 12345) & 0x7fffffff;
    return state / 0x7fffffff;
  };
}

test('the fake API of the fast specs answers like the real backend: attempts, progress and reset', async ({ request }) => {
  const fake = new FakeApi(); // sign-in off in the fake; the real client is signed in
  const random = generator(20261202);

  async function both(method, path, body) {
    const fakeAnswer = fake.respond(method, new URL(path, 'http://localhost'), body);
    const response = method === 'GET' ? await request.get(path) : await request.post(path, { data: body });
    let json = null;
    try {
      json = await response.json();
    } catch (error) {
      json = null;
    }
    return { fake: fakeAnswer, real: { status: response.status(), json: json } };
  }

  // 12 batches of answers to 8 questions in 2 chapters, spread over the last 40 days:
  // right and wrong, out of order inside a batch, and some sent twice.
  const questionIds = Array.from({ length: 8 }, (unused, index) => BOOK + '1-0' + (index + 1));
  let clock = Date.now() - 40 * DAY_MS;
  const everything = [];
  for (let batchNumber = 0; batchNumber < 12; batchNumber++) {
    const batch = [];
    const size = 1 + Math.floor(random() * 8);
    for (let i = 0; i < size; i++) {
      clock += Math.floor(random() * 0.39 * DAY_MS); // at most 96 answers: never reaches today
      const index = Math.floor(random() * questionIds.length);
      batch.push({
        id: crypto.randomUUID(), // new every run: the server remembers attempt ids for good
        question_id: questionIds[index],
        book: BOOK,
        chapter: index < 5 ? 1 : 2,
        correct: random() < 0.65,
        chosen: 'option ' + i,
        mode: ['practice', 'review', 'mistakes'][Math.floor(random() * 3)],
        answered_at: new Date(clock).toISOString(),
      });
    }
    if (random() < 0.5) batch.reverse(); // the server must sort by answered_at itself
    if (everything.length > 0 && random() < 0.6) batch.push(everything[Math.floor(random() * everything.length)]); // an old one again
    if (random() < 0.3) batch.push(batch[0]); // the same attempt twice in one request
    everything.push(...batch);

    const answer = await both('POST', '/api/attempts', { attempts: batch });
    expect(answer.real.status, 'batch ' + batchNumber).toBe(200);
    expect(answer.fake.status).toBe(200);
    expect(answer.real.json.applied, 'applied, batch ' + batchNumber).toBe(answer.fake.json.applied);
    expect(answer.real.json.duplicates, 'duplicates, batch ' + batchNumber).toBe(answer.fake.json.duplicates);
    expect(sortedById(answer.real.json.progress), 'progress, batch ' + batchNumber).toEqual(sortedById(answer.fake.json.progress));
    expect(answer.real.json.server_time).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
  }
  expect(clock, 'no answer was stamped in the future').toBeLessThan(Date.now());

  // The whole progress list, then a chapter reset, then a full reset.
  let progress = await both('GET', '/api/progress?tz=Europe%2FLondon');
  expect(sortedById(progress.real.json.progress)).toEqual(sortedById(progress.fake.json.progress));
  expect(Object.keys(progress.real.json).sort()).toEqual(Object.keys(progress.fake.json).sort());
  expect(Object.keys(progress.real.json.stats).sort()).toEqual(Object.keys(progress.fake.json.stats).sort());

  const chapterReset = await both('POST', '/api/reset', { scope: 'chapter', book: BOOK, chapter: 1 });
  expect(chapterReset.real).toEqual(chapterReset.fake);
  expect(chapterReset.real.json.deleted).toBeGreaterThan(0);
  progress = await both('GET', '/api/progress?tz=Europe%2FLondon');
  expect(sortedById(progress.real.json.progress)).toEqual(sortedById(progress.fake.json.progress));

  // After a reset an old attempt is still a duplicate: it is not applied a second time.
  const resent = await both('POST', '/api/attempts', { attempts: [everything[0]] });
  expect(resent.real.json.applied).toBe(0);
  expect(resent.real.json.duplicates).toBe(1);
  expect(resent.fake.json.applied).toBe(0);
  expect(sortedById(resent.real.json.progress)).toEqual(sortedById(resent.fake.json.progress));

  const fullReset = await both('POST', '/api/reset', { scope: 'all' });
  expect(fullReset.real).toEqual(fullReset.fake);
  progress = await both('GET', '/api/progress?tz=Europe%2FLondon');
  expect(progress.real.json.progress).toEqual([]);
  expect(progress.fake.json.progress).toEqual([]);
});

test('the fake and the real backend refuse the same invalid requests with 422', async ({ request }) => {
  const fake = new FakeApi();
  const good = {
    id: '7f3c1f0e-4b7a-4c58-9d38-2f1c5a6b7c8d', question_id: 'par1-01', book: BOOK, chapter: 1,
    correct: true, chosen: 'x', mode: 'practice', answered_at: '2026-11-01T10:00:00.000Z',
  };
  const badAttempts = {
    'no attempts': [],
    '201 attempts': Array.from({ length: 201 }, () => good),
    'id is not a uuid': [{ ...good, id: 'not-a-uuid' }],
    'question_id in capitals': [{ ...good, question_id: 'C4-07' }],
    'question_id with one digit after the hyphen': [{ ...good, question_id: 'c4-7' }],
    'question_id with five letters': [{ ...good, question_id: 'abcde1-01' }],
    'book in capitals': [{ ...good, book: 'SDI' }],
    'book with a digit': [{ ...good, book: 'sdi2' }],
    'chapter 0': [{ ...good, chapter: 0 }],
    'chapter 100': [{ ...good, chapter: 100 }],
    'chapter as text': [{ ...good, chapter: '4' }],
    'correct as text': [{ ...good, correct: 'yes' }],
    'unknown mode': [{ ...good, mode: 'exam' }],
    'chosen longer than 200 characters': [{ ...good, chosen: 'x'.repeat(201) }],
    'answered_at is not a time': [{ ...good, answered_at: 'yesterday' }],
    'answered_at without a time zone': [{ ...good, answered_at: '2026-11-01T10:00:00.000' }],
    'question_id missing': [{ ...good, question_id: undefined }],
  };
  for (const [name, attempts] of Object.entries(badAttempts)) {
    const body = { attempts: attempts };
    expect(fake.respond('POST', new URL('http://localhost/api/attempts'), body).status, 'fake: ' + name).toBe(422);
    expect((await request.post('/api/attempts', { data: body })).status(), 'real: ' + name).toBe(422);
  }
  for (const body of [{ scope: 'book' }, { scope: 'chapter' }, { scope: 'chapter', book: BOOK }, {}]) {
    expect(fake.respond('POST', new URL('http://localhost/api/reset'), body).status, 'fake: reset ' + JSON.stringify(body)).toBe(422);
    expect((await request.post('/api/reset', { data: body })).status(), 'real: reset ' + JSON.stringify(body)).toBe(422);
  }
  // Nothing invalid was stored.
  expect((await (await request.get('/api/progress')).json()).progress).toEqual([]);

  // A 200-character answer made of emoji is fine on both sides (the limit counts characters, not bytes).
  const emoji = { attempts: [{ ...good, id: crypto.randomUUID(), chosen: '🧠'.repeat(200) }] };
  expect(fake.respond('POST', new URL('http://localhost/api/attempts'), emoji).status).toBe(200);
  expect((await request.post('/api/attempts', { data: emoji })).status()).toBe(200);
});

test('the fake and the real backend apply answers "from the future" in the same order', async ({ request }) => {
  // A phone whose clock runs fast: wrong, right, right. Only the last answer is far enough ahead
  // to be pulled back to the server's time, and it must still count as the last one.
  const fake = new FakeApi();
  const MINUTE_MS = 60000;
  const attempt = (correct, minutesAhead) => ({
    id: crypto.randomUUID(), question_id: 'par3-01', book: BOOK, chapter: 3,
    correct: correct, chosen: 'x', mode: 'practice', answered_at: new Date(Date.now() + minutesAhead * MINUTE_MS).toISOString(),
  });
  const body = { attempts: [attempt(true, 60), attempt(false, 2), attempt(true, 3)] }; // sent newest first
  const fakeRow = fake.respond('POST', new URL('http://localhost/api/attempts'), body).json.progress[0];
  const realRow = (await (await request.post('/api/attempts', { data: body })).json()).progress[0];

  // The two clocks differ by a few milliseconds, so the timestamps are left out of the comparison.
  const withoutTimes = (row) => ({ ...row, due_at: null, last_seen_at: null });
  expect(withoutTimes(realRow)).toEqual(withoutTimes(fakeRow));
  expect(realRow).toMatchObject({ seen: 3, in_mistakes: false, fix_streak: 0, box: 1, last_correct: true });
  expect(Math.abs(Date.parse(realRow.last_seen_at) - Date.now()), 'the last answer was pulled back to now').toBeLessThan(MINUTE_MS);
});

test('signed out, the fake and the real backend say the same', async ({ server, playwright, baseURL }) => {
  test.skip(!(await server.authRequired()), 'this server has no passcode');
  const fake = new FakeApi({ passcode: server.passcode });
  const signedOut = await playwright.request.newContext({ baseURL: baseURL });
  try {
    const calls = [
      ['GET', '/api/session', undefined],
      ['GET', '/api/progress', undefined],
      ['POST', '/api/attempts', { attempts: [] }],
      ['POST', '/api/reset', { scope: 'all' }],
      ['GET', '/api/nothing-here', undefined],
      ['POST', '/api/login', { passcode: server.passcode + '-wrong' }],
      ['POST', '/api/logout', {}],
    ];
    for (const [method, path, body] of calls) {
      const expected = fake.respond(method, new URL(path, 'http://localhost'), body === undefined ? null : body);
      const response = method === 'GET' ? await signedOut.get(path) : await signedOut.post(path, { data: body });
      expect(response.status(), method + ' ' + path).toBe(expected.status);
      expect(await response.json(), method + ' ' + path).toEqual(expected.json);
      expect(response.headers()['cache-control'], 'API answers are never cached').toBe('no-store');
    }
    // The health check is open and never fails.
    const health = await signedOut.get('/api/health');
    expect(health.status()).toBe(200);
    expect(await health.json()).toEqual({ ok: true, db: true });
  } finally {
    await signedOut.dispose();
  }
});
