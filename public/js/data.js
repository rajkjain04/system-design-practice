// Loading the question banks. The files under /data are rewritten by tooling, so nothing here
// assumes how many chapters or questions exist, and broken entries are skipped quietly.

import { isPlainObject } from './util.js';

function isUsableQuestion(question) {
  if (!isPlainObject(question)) return false;
  if (typeof question.id !== 'string' || question.id === '') return false;
  if (typeof question.q !== 'string' || question.q === '') return false;
  if (!Array.isArray(question.options) || question.options.length < 2) return false;
  if (!question.options.every((option) => typeof option === 'string')) return false;
  if (!Number.isInteger(question.answer) || question.answer < 0 || question.answer >= question.options.length) return false;
  return true;
}

/**
 * Turn the manifest plus the loaded bank files into the structure the app uses. Pure.
 *   banksByFile: { 'sdi-ch04.json': <parsed bank file>, ... } (missing files are fine)
 * Returns { books: [{ key, title, author, short, chapters: [{ book, chapter, title, questions }] }], byId: Map }.
 */
/**
 * Group a book's chapters for the home screen. Without sections, the book keeps chapter order and
 * each chapter shows its own number. With sections (from books.json), chapters follow the listed
 * course order and show their position in it; loaded chapters no section lists go last under "More".
 * Sets book.sections ([{ title, groups: [{ title, chapters }] }] or null), book.ordered and chapter.display.
 */
function arrangeSections(book, rawSections) {
  book.sections = null;
  book.ordered = book.chapters.slice();
  for (const chapter of book.chapters) chapter.display = chapter.chapter;
  if (!Array.isArray(rawSections)) return;

  const byNumber = new Map(book.chapters.map((chapter) => [chapter.chapter, chapter]));
  const placed = new Set();
  const sections = [];
  for (const rawSection of rawSections) {
    if (!isPlainObject(rawSection) || typeof rawSection.title !== 'string' || !Array.isArray(rawSection.groups)) continue;
    const groups = [];
    for (const rawGroup of rawSection.groups) {
      if (!isPlainObject(rawGroup) || !Array.isArray(rawGroup.chapters)) continue;
      const chapters = [];
      for (const number of rawGroup.chapters) {
        const chapter = byNumber.get(number);
        if (!chapter || placed.has(number)) continue;
        placed.add(number);
        chapters.push(chapter);
      }
      if (chapters.length > 0) groups.push({ title: typeof rawGroup.title === 'string' ? rawGroup.title : '', chapters: chapters });
    }
    if (groups.length > 0) sections.push({ title: rawSection.title, groups: groups });
  }
  const rest = book.chapters.filter((chapter) => !placed.has(chapter.chapter));
  if (rest.length > 0) sections.push({ title: 'More', groups: [{ title: '', chapters: rest }] });
  if (sections.length === 0) return;

  book.sections = sections;
  book.ordered = [];
  for (const section of sections) for (const group of section.groups) for (const chapter of group.chapters) book.ordered.push(chapter);
  for (let i = 0; i < book.ordered.length; i++) book.ordered[i].display = i + 1;
}

/** The number to show for a chapter: its position in the course for sectioned books, else its own number. */
export function displayNumber(books, bookKey, chapterNumber) {
  for (const book of books) {
    if (book.key !== bookKey) continue;
    for (const chapter of book.chapters) if (chapter.chapter === chapterNumber) return chapter.display;
  }
  return chapterNumber;
}

export function buildIndex(manifest, banksByFile) {
  const books = [];
  const byId = new Map();
  const manifestBooks = isPlainObject(manifest) && Array.isArray(manifest.books) ? manifest.books : [];

  for (const entry of manifestBooks) {
    if (!isPlainObject(entry) || typeof entry.key !== 'string') continue;
    const book = {
      key: entry.key,
      title: typeof entry.title === 'string' ? entry.title : entry.key.toUpperCase(),
      author: typeof entry.author === 'string' ? entry.author : '',
      short: typeof entry.short === 'string' ? entry.short : entry.key.toUpperCase(),
      chapters: [],
    };
    const chapterEntries = Array.isArray(entry.chapters) ? entry.chapters : [];

    for (const chapterEntry of chapterEntries) {
      if (!isPlainObject(chapterEntry) || !Number.isInteger(chapterEntry.chapter)) continue;
      const bank = banksByFile[chapterEntry.file];
      if (!isPlainObject(bank) || !Array.isArray(bank.questions)) continue;

      const questions = [];
      for (const raw of bank.questions) {
        if (!isUsableQuestion(raw) || byId.has(raw.id)) continue;
        const question = {
          id: raw.id,
          book: book.key,
          chapter: chapterEntry.chapter,
          topic: typeof raw.topic === 'string' && raw.topic !== '' ? raw.topic : 'General',
          // The section of the source this question belongs to; books without areas use the topic.
          area: '',
          q: raw.q,
          options: raw.options.slice(),
          answer: raw.answer,
          explain: typeof raw.explain === 'string' ? raw.explain : '',
          level: raw.level === 'easy' ? 'easy' : null,
        };
        question.area = typeof raw.area === 'string' && raw.area !== '' ? raw.area : question.topic;
        questions.push(question);
        byId.set(question.id, question);
      }
      if (questions.length === 0) continue;

      // Areas in the bank's order; any area a question uses but the list misses goes last.
      const areas = Array.isArray(bank.areas) ? bank.areas.filter((area) => typeof area === 'string' && area !== '') : [];
      for (const question of questions) if (!areas.includes(question.area)) areas.push(question.area);

      const title = typeof chapterEntry.title === 'string' ? chapterEntry.title : typeof bank.title === 'string' ? bank.title : '';
      book.chapters.push({ book: book.key, chapter: chapterEntry.chapter, title: title, areas: areas, questions: questions });
    }

    book.chapters.sort((a, b) => a.chapter - b.chapter);
    arrangeSections(book, entry.sections);
    books.push(book);
  }

  return { books: books, byId: byId };
}

async function fetchJson(url, cacheMode) {
  const response = await fetch(url, { cache: cacheMode, credentials: 'same-origin' });
  if (!response.ok) throw new Error('HTTP ' + response.status + ' for ' + url);
  return response.json();
}

/**
 * Fetch the manifest (never from the HTTP cache) and then every chapter file in parallel.
 * Chapter URLs carry the content hash, so they can be cached for as long as the browser likes.
 * Throws only when the manifest itself cannot be loaded. A chapter that fails is left out, and
 * its file is named in `failed` on the result: such a chapter is missing for now, not gone from
 * the book, so nothing that points at its questions may be thrown away.
 */
export async function loadData() {
  const manifest = await fetchJson('/data/manifest.json', 'no-store');
  const banksByFile = {};
  const failed = [];
  const loads = [];
  const manifestBooks = isPlainObject(manifest) && Array.isArray(manifest.books) ? manifest.books : [];

  for (const book of manifestBooks) {
    const chapters = isPlainObject(book) && Array.isArray(book.chapters) ? book.chapters : [];
    for (const chapter of chapters) {
      if (!isPlainObject(chapter) || typeof chapter.file !== 'string') continue;
      const url = '/data/' + encodeURIComponent(chapter.file) + '?v=' + encodeURIComponent(String(chapter.hash || ''));
      loads.push(
        fetchJson(url, 'default').then(
          (bank) => {
            banksByFile[chapter.file] = bank;
          },
          () => {
            // Leave this chapter out; the rest of the app still works.
            failed.push(chapter.file);
          }
        )
      );
    }
  }

  await Promise.all(loads);
  const index = buildIndex(manifest, banksByFile);
  index.failed = failed;
  return index;
}
