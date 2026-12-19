#!/usr/bin/env node
// Regenerates public/data/manifest.json from public/data/books.json and every public/data/<book>-chNN.json.
//   node tools/build_manifest.mjs [--check]
// Books come out in registry order, chapters ascending. --check writes nothing and exits 1 when the manifest is stale.
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { MANIFEST_PATH, bankFileName, canonicalJson, listBankFiles, loadBooks, shortHash } from './lib.mjs';

const args = process.argv.slice(2);
const checkOnly = args.includes('--check');
if (args.some(function (arg) { return arg !== '--check'; })) {
  console.error('Usage: node tools/build_manifest.mjs [--check]');
  process.exit(2);
}

function stop(message) {
  console.error('build_manifest: ' + message);
  console.error('Nothing written. Run: node tools/validate_bank.mjs --all');
  process.exit(1);
}

let books;
try {
  books = loadBooks();
} catch (err) {
  stop('cannot load public/data/books.json: ' + err.message);
}

// Read every bank file once: its bytes give the hash, its JSON gives chapter, title and count.
const chaptersByBook = new Map();
for (const file of listBankFiles()) {
  let bytes;
  let bank;
  try {
    bytes = readFileSync(file.path);
    bank = JSON.parse(bytes.toString('utf8'));
  } catch (err) {
    stop(file.name + ' cannot be read as JSON: ' + err.message);
  }
  if (bank === null || typeof bank !== 'object' || !Array.isArray(bank.questions)) stop(file.name + ' has no questions array');
  if (typeof bank.book !== 'string' || !Object.hasOwn(books, bank.book)) stop(file.name + ': book ' + JSON.stringify(bank.book) + ' is not registered in books.json');
  if (!Number.isInteger(bank.chapter) || bank.chapter < 1) stop(file.name + ': chapter must be a positive integer');
  if (file.name !== bankFileName(bank.book, bank.chapter)) stop(file.name + ' should be named ' + bankFileName(bank.book, bank.chapter) + ' (book ' + bank.book + ', chapter ' + bank.chapter + ')');
  if (typeof bank.title !== 'string' || !bank.title.trim()) stop(file.name + ': title must be a non-empty string');

  if (!chaptersByBook.has(bank.book)) chaptersByBook.set(bank.book, []);
  chaptersByBook.get(bank.book).push({
    chapter: bank.chapter,
    title: bank.title,
    file: file.name,
    count: bank.questions.length,
    hash: shortHash(bytes),
  });
}

const manifest = { generated_by: 'tools/build_manifest.mjs', books: [] };
let chapterTotal = 0;
let questionTotal = 0;
for (const key of Object.keys(books)) {
  const chapters = chaptersByBook.get(key) || [];
  if (!chapters.length) {
    console.error('build_manifest: note: book "' + key + '" has no bank files yet, so it is left out of the manifest');
    continue;
  }
  chapters.sort(function (a, b) { return a.chapter - b.chapter; });
  for (const chapter of chapters) {
    chapterTotal++;
    questionTotal += chapter.count;
  }
  const book = books[key];
  manifest.books.push({
    key: key,
    title: book.title,
    author: book.author,
    short: book.short,
    idPrefix: book.idPrefix,
    chapters: chapters,
  });
  if (Array.isArray(book.sections)) {
    // Optional grouping for the home screen: [{ title, groups: [{ title, chapters: [numbers] }] }].
    const known = new Set(chapters.map(function (chapter) { return chapter.chapter; }));
    const seen = new Set();
    for (const section of book.sections) {
      if (!section || typeof section.title !== 'string' || !section.title.trim() || !Array.isArray(section.groups)) stop(key + ': each section needs a title and a groups array');
      for (const group of section.groups) {
        if (!group || typeof group.title !== 'string' || !Array.isArray(group.chapters)) stop(key + ' / ' + section.title + ': each group needs a title (may be empty) and a chapters array');
        for (const number of group.chapters) {
          if (!known.has(number)) stop(key + ' / ' + section.title + ': chapter ' + number + ' has no bank file');
          if (seen.has(number)) stop(key + ': chapter ' + number + ' is listed in two sections');
          seen.add(number);
        }
      }
    }
    for (const number of known) if (!seen.has(number)) console.error('build_manifest: note: ' + key + ' chapter ' + number + ' is in no section; it shows under "More"');
    manifest.books[manifest.books.length - 1].sections = book.sections;
  }
}

const output = canonicalJson(manifest);
let current = null;
try {
  current = readFileSync(MANIFEST_PATH, 'utf8');
} catch (err) {
  current = null;
}
const stats = manifest.books.length + ' book(s), ' + chapterTotal + ' chapter(s), ' + questionTotal + ' question(s)';

if (checkOnly) {
  if (current === output) {
    console.log('manifest.json is up to date: ' + stats);
    process.exit(0);
  }
  console.log('manifest.json is ' + (current === null ? 'missing' : 'stale') + '. Run: node tools/build_manifest.mjs');
  process.exit(1);
}

if (current === output) {
  console.log('manifest.json already up to date: ' + stats);
} else {
  // Write to a temp file and rename, so a reader never sees a half-written manifest.
  const tempPath = MANIFEST_PATH + '.' + process.pid + '.tmp';
  writeFileSync(tempPath, output);
  renameSync(tempPath, MANIFEST_PATH);
  console.log('Wrote public/data/manifest.json: ' + stats);
}
