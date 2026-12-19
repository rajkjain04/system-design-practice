#!/usr/bin/env node
// Prints a bank for reading or for a blind solve.
//   node tools/dump_bank.mjs <bank.json> [--blind]
// Options are lettered A to D in file order. With --blind the key, the explanation and the easy flag are hidden;
// grade the solve afterwards with tools/check_answers.mjs.
import { LETTERS, loadBankOrExit } from './lib.mjs';

const args = process.argv.slice(2);
const blind = args.includes('--blind');
const files = args.filter(function (arg) { return !arg.startsWith('--'); });
const unknown = args.filter(function (arg) { return arg.startsWith('--') && arg !== '--blind'; });
if (files.length !== 1 || unknown.length) {
  console.error('Usage: node tools/dump_bank.mjs <bank.json> [--blind]');
  process.exit(2);
}

const bank = loadBankOrExit(files[0]);
const lines = [];
lines.push(String(bank.book) + ' chapter ' + bank.chapter + ': ' + bank.title + ' (' + bank.questions.length + ' questions)');
if (blind) {
  lines.push('# Answer with one line per question: "<id> <letter>", or "<id> ?" if you cannot decide.');
  lines.push('# Add " ?? <note>" after the letter when a question is ambiguous, wrong or has two defensible options.');
}

for (const question of bank.questions) {
  let header = question.id + ' [' + (question.area ? question.area + ' / ' : '') + question.topic + ']';
  if (!blind && question.level === 'easy') header += ' (easy)';
  lines.push('');
  lines.push(header);
  lines.push(String(question.q));
  const options = Array.isArray(question.options) ? question.options : [];
  for (let i = 0; i < options.length; i++) {
    lines.push('  ' + (LETTERS[i] || '?') + '. ' + options[i]);
  }
  if (!blind) {
    const keyLetter = LETTERS[question.answer] || '? (answer is ' + JSON.stringify(question.answer) + ')';
    lines.push('  Key: ' + keyLetter);
    lines.push('  Why: ' + question.explain);
  }
}

console.log(lines.join('\n'));
