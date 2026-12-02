// REAL backend. "Today" and the day streak are counted in the phone's own time zone: the app
// sends the zone with GET /api/progress?tz=..., and Postgres works out the calendar days.
import { loadBank } from '../../helpers/app.mjs';
import { DAY_MS, expect, expectSynced, openSignedIn, readHome, test } from '../../helpers/real.mjs';

// UTC+14 with no daylight saving: its calendar day differs from the UTC day for 14 hours out of 24.
const ZONE = 'Pacific/Kiritimati';
const OFFSET_MS = 14 * 3600000;
test.use({ timezoneId: ZONE });

test('the day boundary follows the phone\'s time zone, not UTC', async ({ page, server }) => {
  const bank = await loadBank(page);
  const question = bank.chapters[0].questions[0];

  // Pick a moment that falls on different sides of "today" in the two zones:
  // one minute after local midnight (today here, still yesterday in UTC), or
  // one minute before it (yesterday here, already today in UTC), whichever applies right now.
  const now = Date.now();
  const localMidnight = Math.floor((now + OFFSET_MS) / DAY_MS) * DAY_MS - OFFSET_MS;
  const utcMidnight = Math.floor(now / DAY_MS) * DAY_MS;
  const afterMidnight = localMidnight + 60000;
  const todayHere = afterMidnight < utcMidnight; // otherwise use the minute before midnight
  const answeredAt = todayHere ? afterMidnight : localMidnight - 60000;
  expect(answeredAt, 'the moment is in the past').toBeLessThan(now);

  const before = { here: (await server.progress(ZONE)).stats, utc: (await server.progress('UTC')).stats };
  const posted = await server.postAttempts([
    { id: crypto.randomUUID(), question_id: question.id, book: question.book, chapter: question.chapter, correct: true, chosen: 'x', mode: 'practice', answered_at: new Date(answeredAt).toISOString() },
  ]);
  expect(posted.applied).toBe(1);
  const after = { here: (await server.progress(ZONE)).stats, utc: (await server.progress('UTC')).stats };

  // The server puts the same answer on different days depending on the zone asked for.
  expect(after.here.today.answered - before.here.today.answered, 'counted today in ' + ZONE).toBe(todayHere ? 1 : 0);
  expect(after.utc.today.answered - before.utc.today.answered, 'counted today in UTC').toBe(todayHere ? 0 : 1);
  // A zone the server does not know falls back to UTC instead of failing.
  expect((await server.progress('Not/AZone')).stats).toEqual(after.utc);

  // The app asks with the phone's zone and shows the numbers for that zone.
  const asked = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.pathname === '/api/progress') asked.push(url.searchParams.get('tz'));
  });
  await openSignedIn(page, server);
  await expectSynced(page);
  expect(asked.length).toBeGreaterThan(0);
  expect(new Set(asked)).toEqual(new Set([ZONE]));
  const home = await readHome(page);
  expect(home.today).toBe(String(after.here.today.answered));
  expect(home.streak).toBe(String(after.here.streak_days));
});
