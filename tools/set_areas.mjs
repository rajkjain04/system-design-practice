#!/usr/bin/env node
// Assigns every question of a bank to an "area" (a section of the source article) and orders the
// questions by area. Question ids never change, so saved progress is untouched.
//   node tools/set_areas.mjs <bank.json> <mapping.json>
// mapping.json: { "areas": ["First area", "Second area", ...], "assign": { "<question id>": "<area>", ... } }
//   - areas is the article's order; areas no question uses are dropped (and reported).
//   - every question id in the bank must be assigned exactly one listed area.
// Within an area the questions keep their current relative order.
import { readFileSync, writeFileSync } from 'node:fs';
import { canonicalJson, charLength, resolveInputPath } from './lib.mjs';

const MAX_AREA = 34;
const args = process.argv.slice(2);
if (args.length !== 2) {
  console.error('Usage: node tools/set_areas.mjs <bank.json> <mapping.json>');
  process.exit(2);
}

function stop(message) {
  console.error('set_areas: ' + message);
  console.error('Nothing written.');
  process.exit(1);
}

const bankPath = resolveInputPath(args[0]);
const bank = JSON.parse(readFileSync(bankPath, 'utf8'));
const mapping = JSON.parse(readFileSync(args[1], 'utf8'));
if (!bank || !Array.isArray(bank.questions)) stop('bank has no questions array');
if (!mapping || !Array.isArray(mapping.areas) || typeof mapping.assign !== 'object' || mapping.assign === null) stop('mapping needs "areas" (array) and "assign" (object)');

const areas = mapping.areas;
const seenAreas = new Set();
for (const area of areas) {
  if (typeof area !== 'string' || !area.trim() || area !== area.trim()) stop('area names must be non-empty trimmed strings: ' + JSON.stringify(area));
  if (charLength(area) > MAX_AREA) stop('area "' + area + '" is longer than ' + MAX_AREA + ' characters');
  if (seenAreas.has(area)) stop('area "' + area + '" is listed twice');
  seenAreas.add(area);
}

const ids = new Set(bank.questions.map((question) => question.id));
for (const id of Object.keys(mapping.assign)) if (!ids.has(id)) stop('mapping assigns unknown question id ' + id);
const missing = bank.questions.filter((question) => !Object.prototype.hasOwnProperty.call(mapping.assign, question.id)).map((question) => question.id);
if (missing.length) stop(missing.length + ' question(s) not assigned: ' + missing.join(', '));
for (const [id, area] of Object.entries(mapping.assign)) if (!seenAreas.has(area)) stop(id + ' is assigned "' + area + '", which is not in the areas list');

const index = new Map(areas.map((area, i) => [area, i]));
const used = areas.filter((area) => Object.values(mapping.assign).includes(area));
const dropped = areas.filter((area) => !used.includes(area));

// Put "area" right after "topic" so the file reads naturally; keep every other key as it was.
const questions = bank.questions.map((question, position) => {
  const out = {};
  for (const key of Object.keys(question)) {
    if (key === 'area') continue;
    out[key] = question[key];
    if (key === 'topic') out.area = mapping.assign[question.id];
  }
  if (!('area' in out)) out.area = mapping.assign[question.id];
  return { out: out, position: position };
});
questions.sort((a, b) => index.get(a.out.area) - index.get(b.out.area) || a.position - b.position);

const result = {};
for (const key of Object.keys(bank)) {
  if (key === 'areas') continue;
  if (key === 'questions') {
    result.areas = used;
    result.questions = questions.map((entry) => entry.out);
  } else {
    result[key] = bank[key];
  }
}
writeFileSync(bankPath, canonicalJson(result));

const counts = used.map((area) => area + ' ' + result.questions.filter((question) => question.area === area).length);
console.log('Wrote ' + bankPath + ': ' + used.length + ' areas: ' + counts.join(' | '));
if (dropped.length) console.log('Dropped (no questions): ' + dropped.join(', '));
