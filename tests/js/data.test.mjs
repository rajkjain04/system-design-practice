// Building the question index from the manifest and bank files, skipping anything broken.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildIndex, displayNumber, loadData } from '../../public/js/data.js';

const question = (id, extra = {}) => Object.assign({ id: id, topic: 'T', q: 'Q ' + id + '?', options: ['a', 'b', 'c', 'd'], answer: 2, explain: 'Because.' }, extra);
const manifestFor = (chapters, bookExtra = {}) => ({
  generated_by: 'tools/build_manifest.mjs',
  books: [Object.assign({ key: 'sdi', title: 'System Design Interview', author: 'Alex Xu', short: 'SDI', idPrefix: 'c', chapters: chapters }, bookExtra)],
});

test('builds books, chapters and an id lookup', () => {
  const manifest = manifestFor([
    { chapter: 4, title: 'Design A Rate Limiter', file: 'sdi-ch04.json', count: 2, hash: 'aaaaaaaa' },
    { chapter: 1, title: 'Scale', file: 'sdi-ch01.json', count: 1, hash: 'bbbbbbbb' },
  ]);
  const index = buildIndex(manifest, {
    'sdi-ch04.json': { book: 'sdi', chapter: 4, title: 'Design A Rate Limiter', questions: [question('c4-01'), question('c4-02', { level: 'easy' })] },
    'sdi-ch01.json': { book: 'sdi', chapter: 1, title: 'Scale', questions: [question('c1-01')] },
  });
  assert.equal(index.books.length, 1);
  const book = index.books[0];
  assert.deepEqual([book.key, book.title, book.author, book.short], ['sdi', 'System Design Interview', 'Alex Xu', 'SDI']);
  assert.deepEqual(book.chapters.map((chapter) => chapter.chapter), [1, 4], 'chapters are sorted');
  assert.equal(index.byId.size, 3);
  const found = index.byId.get('c4-02');
  assert.deepEqual([found.book, found.chapter, found.level, found.answer], ['sdi', 4, 'easy', 2]);
  assert.equal(index.byId.get('c4-01').level, null);
});

test('never assumes counts: the manifest count is ignored, the file decides', () => {
  const manifest = manifestFor([{ chapter: 1, title: 'One', file: 'sdi-ch01.json', count: 99, hash: 'x' }]);
  const index = buildIndex(manifest, { 'sdi-ch01.json': { questions: [question('c1-01'), question('c1-02')] } });
  assert.equal(index.books[0].chapters[0].questions.length, 2);
});

test('broken questions are skipped quietly', () => {
  const manifest = manifestFor([{ chapter: 1, title: 'One', file: 'sdi-ch01.json', count: 9, hash: 'x' }]);
  const index = buildIndex(manifest, {
    'sdi-ch01.json': {
      questions: [
        question('c1-01'),
        null,
        'x',
        question('', {}),
        question('c1-03', { q: '' }),
        question('c1-04', { options: ['only one'] }),
        question('c1-05', { options: ['a', 2, 'c', 'd'] }),
        question('c1-06', { answer: 4 }),
        question('c1-07', { answer: -1 }),
        question('c1-08', { answer: '1' }),
        question('c1-01', { q: 'duplicate id' }),
        question('c1-09', { topic: '', explain: undefined, level: 'hard' }),
      ],
    },
  });
  const ids = index.books[0].chapters[0].questions.map((q) => q.id);
  assert.deepEqual(ids, ['c1-01', 'c1-09']);
  const repaired = index.byId.get('c1-09');
  assert.deepEqual([repaired.topic, repaired.explain, repaired.level], ['General', '', null]);
  assert.equal(index.byId.get('c1-01').q, 'Q c1-01?', 'the first of two duplicates wins');
});

test('missing or broken chapter files leave that chapter out', () => {
  const manifest = manifestFor([
    { chapter: 1, title: 'One', file: 'sdi-ch01.json', count: 1, hash: 'x' },
    { chapter: 2, title: 'Two', file: 'sdi-ch02.json', count: 1, hash: 'x' },
    { chapter: 3, title: 'Three', file: 'sdi-ch03.json', count: 1, hash: 'x' },
    { chapter: 'four', title: 'Four', file: 'sdi-ch04.json', count: 1, hash: 'x' },
    { chapter: 5, title: 'Five', file: 'sdi-ch05.json', count: 0, hash: 'x' },
  ]);
  const index = buildIndex(manifest, {
    'sdi-ch01.json': { questions: [question('c1-01')] },
    'sdi-ch03.json': { questions: 'nope' },
    'sdi-ch04.json': { questions: [question('c4-01')] },
    'sdi-ch05.json': { questions: [] },
  });
  assert.deepEqual(index.books[0].chapters.map((chapter) => chapter.chapter), [1]);
});

test('several books are kept apart; odd manifests give an empty index', () => {
  const manifest = {
    books: [
      { key: 'sdi', title: 'SDI book', short: 'SDI', chapters: [{ chapter: 1, title: 'One', file: 'sdi-ch01.json' }] },
      { key: 'ddia', chapters: [{ chapter: 5, file: 'ddia-ch05.json' }] },
      null,
      { title: 'no key' },
    ],
  };
  const index = buildIndex(manifest, {
    'sdi-ch01.json': { questions: [question('c1-01')] },
    'ddia-ch05.json': { title: 'Replication', questions: [question('d5-01')] },
  });
  assert.deepEqual(index.books.map((book) => book.key), ['sdi', 'ddia']);
  assert.equal(index.books[1].short, 'DDIA');
  assert.equal(index.books[1].chapters[0].title, 'Replication', 'falls back to the title inside the bank file');
  assert.equal(index.byId.get('d5-01').book, 'ddia');

  for (const odd of [null, undefined, {}, { books: 'x' }, []]) {
    const empty = buildIndex(odd, {});
    assert.deepEqual(empty.books, []);
    assert.equal(empty.byId.size, 0);
  }
});

// ---------- loading over the network (fetch replaced) ----------

/** Replace fetch for one test. `files` maps a path such as '/data/manifest.json' to its JSON, or to a status code. */
function serveFiles(t, files) {
  const original = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const path = String(url).split('?')[0];
    const file = files[path];
    if (file === undefined) throw new TypeError('Load failed');
    if (typeof file === 'number') return { ok: false, status: file, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => file };
  };
  t.after(() => {
    globalThis.fetch = original;
  });
}

const THREE_CHAPTERS = manifestFor([
  { chapter: 1, title: 'One', file: 'sdi-ch01.json', count: 1, hash: 'a' },
  { chapter: 2, title: 'Two', file: 'sdi-ch02.json', count: 1, hash: 'b' },
  { chapter: 3, title: 'Three', file: 'sdi-ch03.json', count: 1, hash: 'c' },
]);

test('loadData: every chapter loaded means nothing is listed as failed', async (t) => {
  serveFiles(t, {
    '/data/manifest.json': THREE_CHAPTERS,
    '/data/sdi-ch01.json': { questions: [question('c1-01')] },
    '/data/sdi-ch02.json': { questions: [question('c2-01')] },
    '/data/sdi-ch03.json': { questions: [question('c3-01')] },
  });
  const data = await loadData();
  assert.deepEqual(data.books[0].chapters.map((chapter) => chapter.chapter), [1, 2, 3]);
  assert.deepEqual(data.failed, []);
});

test('loadData: a chapter file that does not arrive is left out and named in "failed"', async (t) => {
  serveFiles(t, {
    '/data/manifest.json': THREE_CHAPTERS,
    '/data/sdi-ch02.json': { questions: [question('c2-01')] },
    '/data/sdi-ch03.json': 503, // an error page instead of the file
    // sdi-ch01.json: the request itself fails
  });
  const data = await loadData();
  assert.deepEqual(data.books[0].chapters.map((chapter) => chapter.chapter), [2]);
  assert.deepEqual(data.failed.slice().sort(), ['sdi-ch01.json', 'sdi-ch03.json']);
  assert.equal(data.byId.has('c1-01'), false);
});

test('loadData: without the manifest there is nothing to show', async (t) => {
  serveFiles(t, {});
  await assert.rejects(loadData());
});

test('sections put chapters in course order, number them by position, and keep unlisted ones under More', () => {
  const chapters = [1, 2, 3, 4].map((n) => ({ chapter: n, title: 'Ch' + n, file: 'sdi-ch0' + n + '.json', count: 1, hash: 'h' + n }));
  const banks = {};
  for (const n of [1, 2, 3, 4]) banks['sdi-ch0' + n + '.json'] = { questions: [question('c' + n + '-01')] };
  const sections = [
    { title: 'First', groups: [{ title: '', chapters: [3, 1] }] },
    { title: 'Second', groups: [{ title: 'Sub', chapters: [2, 99, 3] }] }, // 99 has no file; 3 is already placed
  ];
  const index = buildIndex(manifestFor(chapters, { sections: sections }), banks);
  const book = index.books[0];
  assert.deepEqual(book.chapters.map((chapter) => chapter.chapter), [1, 2, 3, 4], 'chapters stay sorted by number');
  assert.deepEqual(book.ordered.map((chapter) => chapter.chapter), [3, 1, 2, 4]);
  assert.deepEqual(book.sections.map((section) => section.title), ['First', 'Second', 'More']);
  assert.equal(book.sections[1].groups[0].title, 'Sub');
  assert.deepEqual(book.ordered.map((chapter) => chapter.display), [1, 2, 3, 4]);
  assert.equal(displayNumber(index.books, 'sdi', 3), 1);
  assert.equal(displayNumber(index.books, 'sdi', 7), 7, 'unknown chapters fall back to their own number');
});

test('without sections a book keeps its chapter numbers', () => {
  const manifest = manifestFor([{ chapter: 5, title: 'Five', file: 'sdi-ch05.json', count: 1, hash: 'x' }]);
  const index = buildIndex(manifest, { 'sdi-ch05.json': { questions: [question('c5-01')] } });
  const book = index.books[0];
  assert.equal(book.sections, null);
  assert.equal(book.chapters[0].display, 5);
});

test('areas: questions carry their area, chapters list areas in order; without areas the topic stands in', () => {
  const manifest = manifestFor([
    { chapter: 1, title: 'With', file: 'sdi-ch01.json', count: 3, hash: 'a' },
    { chapter: 2, title: 'Without', file: 'sdi-ch02.json', count: 2, hash: 'b' },
  ]);
  const index = buildIndex(manifest, {
    'sdi-ch01.json': {
      areas: ['First', 'Second'],
      questions: [question('c1-01', { area: 'First' }), question('c1-02', { area: 'Second' }), question('c1-03', { area: 'Extra' })],
    },
    'sdi-ch02.json': { questions: [question('c2-01', { topic: 'Alpha' }), question('c2-02', { topic: 'Beta' })] },
  });
  const [withAreas, without] = index.books[0].chapters;
  assert.deepEqual(withAreas.areas, ['First', 'Second', 'Extra'], 'an area missing from the list goes last');
  assert.equal(index.byId.get('c1-02').area, 'Second');
  assert.deepEqual(without.areas, ['Alpha', 'Beta']);
  assert.equal(index.byId.get('c2-01').area, 'Alpha');
});
