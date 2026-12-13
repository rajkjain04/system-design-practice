// Helpers that drive the app the way a learner would. They never assume particular question
// ids, texts or counts: the question banks are read from the server at test time.
import { expect } from './fixtures.mjs';

export const STORAGE_PREFIX = 'sdd.v1.';
const bankCache = new Map();

/** Load the question banks exactly as the app does. Returns { chapters: [...], byId: Map }. */
export async function loadBank(page) {
  const manifestResponse = await page.request.get('/data/manifest.json');
  const manifest = await manifestResponse.json();
  const cacheKey = JSON.stringify(manifest);
  if (bankCache.has(cacheKey)) return bankCache.get(cacheKey);

  const chapters = [];
  const byId = new Map();
  // The home screen shows one book at a time (the first by default), so tests use that book's chapters.
  const homeBook = manifest.books[0];
  for (const book of manifest.books) {
    for (const entry of book.chapters) {
      const response = await page.request.get('/data/' + entry.file + '?v=' + entry.hash);
      const file = await response.json();
      const questions = file.questions.map((question) => ({ ...question, book: book.key, chapter: entry.chapter }));
      for (const question of questions) byId.set(question.id, question);
      if (book.key === homeBook.key) chapters.push({ book: book.key, chapter: entry.chapter, title: entry.title, questions: questions });
    }
  }
  chapters.sort((a, b) => a.chapter - b.chapter);
  const bank = { books: manifest.books, chapters: chapters, byId: byId };
  bankCache.set(cacheKey, bank);
  return bank;
}

/** Open the app and wait until the given screen is drawn. */
export async function openApp(page, hash = '', view = 'home') {
  await page.goto('/' + hash);
  await expectView(page, view);
}

export async function expectView(page, view) {
  await expect(page.locator('body')).toHaveAttribute('data-view', view);
}

/** What is stored on the device under one of the app's keys. */
export function stored(page, name) {
  return page.evaluate((key) => {
    const raw = localStorage.getItem(key);
    return raw === null ? null : JSON.parse(raw);
  }, STORAGE_PREFIX + name);
}

/** The quiz screen as the learner sees it right now. */
export async function readQuiz(page) {
  await expectView(page, 'quiz');
  const card = page.locator('.qcard');
  const id = await card.getAttribute('data-qid');
  const counter = (await card.locator('.count').innerText()).trim(); // "3 / 10"
  const [position, total] = counter.split('/').map((part) => Number(part.trim()));
  const options = await card.locator('.opt .opt-text').allInnerTexts();
  return { id: id, position: position, total: total, options: options.map((text) => text.trim()), text: (await card.locator('.qtext').innerText()).trim() };
}

/** Tap the right answer, or a wrong one. Returns what was on screen plus the option tapped. */
export async function answer(page, bank, how) {
  const shown = await readQuiz(page);
  const question = bank.byId.get(shown.id);
  expect(question, 'question ' + shown.id + ' exists in the bank').toBeTruthy();
  const rightText = question.options[question.answer];
  const index = how === 'right' ? shown.options.indexOf(rightText) : shown.options.findIndex((text) => text !== rightText);
  expect(index, 'an option to tap for a ' + how + ' answer').toBeGreaterThanOrEqual(0);
  await tapsOpen(page, '.options');
  await page.locator('.opt').nth(index).click();
  await expect(page.locator('.feedback')).toBeVisible();
  return { ...shown, question: question, tapped: shown.options[index], rightText: rightText };
}

export async function next(page) {
  await tapsOpen(page, '.nextbar');
  await page.locator('.nextbar .btn').click();
}

/**
 * The options take no taps for a moment after a question is drawn, and Next takes none for a
 * moment after it appears (so a double tap cannot answer or skip: see holdTaps in quiz.js).
 * click() would wait for that by itself, but in slow steps; this looks again on every frame.
 */
export async function tapsOpen(page, selector) {
  await page.waitForFunction((open) => document.querySelector(open) !== null, selector + ':not(.no-tap)');
}

/** Answer every remaining question of the session. `pattern(shown, n)` returns 'right' or 'wrong'. Ends on Results. */
export async function finishSession(page, bank, pattern = () => 'right') {
  const seen = [];
  for (let guard = 0; guard < 500; guard++) {
    const how = pattern(await readQuiz(page), seen.length);
    const done = await answer(page, bank, how);
    seen.push({ ...done, how: how });
    await next(page);
    if (done.position === done.total) break;
    await expect(page.locator('.qcard .count')).toHaveText(done.position + 1 + ' / ' + done.total);
  }
  await expectView(page, 'results');
  return seen;
}

/** The number shown on one of the three daily-loop buttons: 'review' | 'mistakes' | 'learn'. */
export async function loopCount(page, name) {
  return Number(await page.locator('.action[data-action="' + name + '"] .count').innerText());
}

export function syncPill(page) {
  return page.locator('.sync-pill');
}

/** The first chapter in the list, as { book, chapter, title, questions }. */
export function firstChapter(bank) {
  return bank.chapters[0];
}

export function chapterHash(chapter) {
  return '#/chapter/' + chapter.book + '/' + chapter.chapter;
}

/** Switch the home screen to a book's tab. Waits for home to finish drawing first: right after a
 * reload the tabs are not there yet, and "no tabs" must not be mistaken for "only one book". */
export async function showBook(page, bank, bookKey) {
  await expectView(page, 'home');
  await expect(page.locator('.chapter-row').first()).toBeVisible();
  if (bank.books.length < 2) return;
  const book = bank.books.find((entry) => entry.key === bookKey);
  const tab = page.locator('.books').getByRole('tab', { name: book.short, exact: true });
  if ((await tab.getAttribute('aria-selected')) !== 'true') await tab.click();
  await expect(tab).toHaveAttribute('aria-selected', 'true');
}
