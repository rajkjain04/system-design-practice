// Shared helpers for the question-bank tools. Node >= 18, zero dependencies.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const DATA_DIR = join(REPO, 'public', 'data');
export const BOOKS_PATH = join(DATA_DIR, 'books.json');
export const MANIFEST_PATH = join(DATA_DIR, 'manifest.json');
export const LETTERS = ['A', 'B', 'C', 'D'];

// Any "<book>-ch<digits>.json" in public/data counts as a bank file.
const BANK_FILE_RE = /^(.+)-ch(\d+)\.json$/;

// The one canonical file name for a bank: sdi + 4 -> "sdi-ch04.json".
export function bankFileName(book, chapter) {
  return book + '-ch' + String(chapter).padStart(2, '0') + '.json';
}

// Relative paths are tried against the current directory first, then the repo root.
export function resolveInputPath(inputPath) {
  if (isAbsolute(inputPath)) return inputPath;
  const fromCwd = resolve(process.cwd(), inputPath);
  if (existsSync(fromCwd)) return fromCwd;
  const fromRepo = resolve(REPO, inputPath);
  if (existsSync(fromRepo)) return fromRepo;
  return fromCwd;
}

export function loadBooks() {
  const books = JSON.parse(readFileSync(BOOKS_PATH, 'utf8'));
  if (books === null || typeof books !== 'object' || Array.isArray(books)) {
    throw new Error('books.json must be an object keyed by book');
  }
  return books;
}

// Every bank file in public/data, sorted by book key and then by chapter number.
export function listBankFiles() {
  const found = [];
  for (const name of readdirSync(DATA_DIR)) {
    const match = BANK_FILE_RE.exec(name);
    if (!match) continue;
    found.push({ name: name, path: join(DATA_DIR, name), book: match[1], chapter: Number(match[2]) });
  }
  found.sort(function (a, b) {
    if (a.book !== b.book) return a.book < b.book ? -1 : 1;
    if (a.chapter !== b.chapter) return a.chapter - b.chapter;
    return a.name < b.name ? -1 : 1;
  });
  return found;
}

// First 8 hex characters of the SHA-1 of the given bytes.
export function shortHash(bytes) {
  return createHash('sha1').update(bytes).digest('hex').slice(0, 8);
}

// The canonical on-disk form of a bank: 2-space JSON plus a trailing newline.
export function canonicalJson(value) {
  return JSON.stringify(value, null, 2) + '\n';
}

// Length in characters (code points), so an emoji or accented letter counts once.
export function charLength(text) {
  return Array.from(text).length;
}

// Loads a bank for the read-only tools; prints a message and exits when it is unusable.
export function loadBankOrExit(inputPath) {
  const path = resolveInputPath(inputPath);
  let bank;
  try {
    bank = JSON.parse(readFileSync(path, 'utf8'));
  } catch (err) {
    console.error('Cannot load bank ' + path + ': ' + err.message);
    process.exit(1);
  }
  if (bank === null || typeof bank !== 'object' || !Array.isArray(bank.questions)) {
    console.error('Cannot use bank ' + path + ': it has no "questions" array');
    process.exit(1);
  }
  return bank;
}
