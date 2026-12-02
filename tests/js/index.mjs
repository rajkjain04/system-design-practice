// Makes "node --test tests/js/" work on Node 22 and later.
// Older Node versions searched a directory argument for test files. Newer ones run the directory
// as a single module, which resolves to this file (see "main" in package.json), so load every
// *.test.mjs from here. Running the files directly also works: node --test tests/js/*.test.mjs
import { readdirSync } from 'node:fs';

const here = new URL('.', import.meta.url);
const testFiles = readdirSync(here).filter((name) => name.endsWith('.test.mjs')).sort();
for (const name of testFiles) {
  await import(new URL(name, here).href);
}
