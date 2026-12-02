#!/usr/bin/env node
// Grades a blind solve (see dump_bank.mjs --blind) against a bank's keys, to catch wrong keys and ambiguous questions.
//   node tools/check_answers.mjs <bank.json> <answers.txt>
// answers.txt: one line per question, "<id> <letter>", optionally followed by "?? <note>". The letter may be "?"
// when the solver could not decide. Blank lines and lines starting with # are ignored.
// Last line: "agree X / total Y, disagree D, flagged F, missing M" (X + D + F + M = Y).
import { readFileSync } from 'node:fs';
import { LETTERS, loadBankOrExit, resolveInputPath } from './lib.mjs';

const args = process.argv.slice(2);
if (args.length !== 2 || args[0].startsWith('--') || args[1].startsWith('--')) {
  console.error('Usage: node tools/check_answers.mjs <bank.json> <answers.txt>');
  process.exit(2);
}

const bank = loadBankOrExit(args[0]);
let answersText;
try {
  answersText = readFileSync(resolveInputPath(args[1]), 'utf8');
} catch (err) {
  console.error('Cannot read answers file ' + args[1] + ': ' + err.message);
  process.exit(1);
}

// Returns { id, letter, note, extra } or null when the line is not "<id> <letter> [?? note]".
function parseAnswerLine(line) {
  const idMatch = /^([A-Za-z]+\d+-\d+)\s*[:.=)\-]*\s*(.*)$/.exec(line);
  if (!idMatch) return null;
  const id = idMatch[1].toLowerCase();
  const rest = idMatch[2].trim();
  if (rest.startsWith('??')) return { id: id, letter: '?', note: rest.slice(2).trim() || '(no note)', extra: '' };
  const letterMatch = /^\(?([A-Da-d?])\)?[.:,)]?(?:\s+(.*))?$/.exec(rest) || /^([A-Da-d?])(\?\?.*)$/.exec(rest);
  if (!letterMatch) return null;
  const letter = letterMatch[1].toUpperCase();
  const tail = (letterMatch[2] || '').trim();
  if (tail.startsWith('??')) return { id: id, letter: letter, note: tail.slice(2).trim() || '(no note)', extra: '' };
  return { id: id, letter: letter, note: '', extra: tail };
}

const given = new Map();     // lower-cased id -> parsed answer
const problems = [];         // lines of the answers file that need a human look
const rawLines = answersText.split(/\r?\n/);
for (let i = 0; i < rawLines.length; i++) {
  const line = rawLines[i].trim();
  if (!line || line.startsWith('#')) continue;
  const parsed = parseAnswerLine(line);
  if (!parsed) {
    problems.push('UNREADABLE line ' + (i + 1) + ': ' + line);
    continue;
  }
  if (parsed.extra) problems.push('IGNORED text on line ' + (i + 1) + ' (a note must start with ??): ' + parsed.extra);
  if (given.has(parsed.id)) problems.push('REPEATED ' + parsed.id + ' on line ' + (i + 1) + ': the last answer wins');
  given.set(parsed.id, parsed);
}

let agree = 0;
let disagree = 0;
let flagged = 0;
const missing = [];
const knownIds = new Set();

for (const question of bank.questions) {
  const id = String(question.id);
  knownIds.add(id.toLowerCase());
  const answer = given.get(id.toLowerCase());
  if (!answer) {
    missing.push(id);
    continue;
  }
  const keyLetter = LETTERS[question.answer] || '?';
  const keyText = Array.isArray(question.options) ? question.options[question.answer] : undefined;
  if (answer.letter === keyLetter && keyLetter !== '?') {
    if (answer.note) {
      flagged++;
      console.log('FLAGGED  ' + id + '  ' + keyLetter + '  ?? ' + answer.note);
      console.log('    Q: ' + question.q);
      console.log('    key ' + keyLetter + ': ' + keyText);
    } else {
      agree++;
      console.log('AGREE    ' + id + '  ' + keyLetter);
    }
    continue;
  }
  disagree++;
  console.log('DISAGREE ' + id + '  solver ' + answer.letter + ', key ' + keyLetter);
  console.log('    Q: ' + question.q);
  if (answer.letter === '?') console.log('    solver ?: (could not decide)');
  else console.log('    solver ' + answer.letter + ': ' + question.options[LETTERS.indexOf(answer.letter)]);
  console.log('    key    ' + keyLetter + ': ' + keyText);
  if (answer.note) console.log('    note: ' + answer.note);
}

if (missing.length) console.log('MISSING from the answers file (' + missing.length + '): ' + missing.join(' '));
for (const id of given.keys()) {
  if (!knownIds.has(id)) problems.push('UNKNOWN id ' + id + ': not in this bank');
}
for (const problem of problems) console.log(problem);

console.log('agree ' + agree + ' / total ' + bank.questions.length + ', disagree ' + disagree + ', flagged ' + flagged + ', missing ' + missing.length);
