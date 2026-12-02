#!/usr/bin/env node
// Rewrites bank files in canonical form (2-space JSON, trailing newline). Content and key order are untouched.
//   node tools/format_bank.mjs <bank.json> [more.json ...]
import { readFileSync, writeFileSync } from 'node:fs';
import { canonicalJson, resolveInputPath } from './lib.mjs';

const files = process.argv.slice(2);
if (!files.length || files.some(function (arg) { return arg.startsWith('--'); })) {
  console.error('Usage: node tools/format_bank.mjs <bank.json> [more.json ...]');
  process.exit(2);
}

let failed = false;
for (const file of files) {
  const path = resolveInputPath(file);
  try {
    const text = readFileSync(path, 'utf8');
    const formatted = canonicalJson(JSON.parse(text));
    if (formatted === text) {
      console.log('unchanged ' + path);
    } else {
      writeFileSync(path, formatted);
      console.log('formatted ' + path);
    }
  } catch (err) {
    console.error('FAILED ' + path + ': ' + err.message);
    failed = true;
  }
}
process.exit(failed ? 1 : 0);
