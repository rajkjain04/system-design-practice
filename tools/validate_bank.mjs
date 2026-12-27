#!/usr/bin/env node
// Validates question-bank files against the bank format and the question style rules.
//   node tools/validate_bank.mjs <bank.json> [--min N] [--max N]
//   node tools/validate_bank.mjs --all [--min N] [--max N]     (every public/data/<book>-chNN.json + cross-file checks)
// Prints one line per problem ("ERROR <id>: ..." or "WARN <id>: ..."), summary counts, and a last line that is
// exactly "RESULT: PASS" or "RESULT: FAIL". ERRORs fail the bank (exit code 1); WARNs do not.
import { readFileSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import {
  DATA_DIR, LETTERS, bankFileName, canonicalJson, charLength, listBankFiles, loadBooks, resolveInputPath,
} from './lib.mjs';

const USAGE = 'Usage: node tools/validate_bank.mjs <bank.json> [--min N] [--max N]\n' +
  '       node tools/validate_bank.mjs --all [--min N] [--max N]';

const MAX_STEM = 320;     // room for a short scenario ("A team does X. What happens?")
const MAX_OPTION = 130;   // options may be a full reason or an "X, but Y" trade-off
const MAX_EXPLAIN = 300;
const MIN_EXPLAIN = 40;
const BANK_KEYS = ['book', 'chapter', 'title', 'mergedChapters', 'areas', 'questions'];
const QUESTION_KEYS = ['id', 'topic', 'area', 'q', 'options', 'answer', 'explain', 'level'];
const MAX_AREA = 34;
const BOOKS_NEEDING_AREAS = ['hi', 'sdi', 'rev']; // Hello Interview chapters are split into the article's sections

// Not allowed anywhere in a stem or an option (ERROR).
const BANNED_PHRASES = [
  [/all of the above/i, '"all of the above"'],
  [/none of the above/i, '"none of the above"'],
  [/\bboth [a-d] and [a-d]\b/i, '"both A and B"'],
  [/\b(?:figure|fig\.)\s*\d/i, '"figure <number>"'],
  [/\btable\s*\d/i, '"table <number>"'],
  [/\bthe book\b/i, '"the book"'],
  [/\bthe authors?\b/i, '"the author"'],
  [/\bthis chapter\b/i, '"this chapter"'],
  [/\bthe chapter\b/i, '"the chapter"'],
  [/\bpage\s*\d/i, '"page <number>"'],
];

// A stem with one of these leans on context the learner does not have on screen (WARN).
const CONTEXT_POOR_PHRASES = [
  [/\bthe interviewer\b/i, '"the interviewer"'],
  [/\bthe article\b/i, '"the article"'],
  [/\bthe candidate\b/i, '"the candidate"'],
  [/\bin the example\b/i, '"in the example"'],
  [/\bour design\b/i, '"our design"'],
  [/\bour system\b/i, '"our system"'],
  [/\bthe proposed design\b/i, '"the proposed design"'],
  [/\bthe improved design\b/i, '"the improved design"'],
  [/\bstep\s*\d/i, '"step <number>"'],
];

function parseArgs(argv) {
  const opts = { all: false, min: null, max: null, files: [] };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    let name = null;
    let value = null;
    if (arg === '--all') {
      opts.all = true;
      continue;
    }
    if (arg === '--min' || arg === '--max') {
      name = arg.slice(2);
      value = argv[i + 1];
      i++;
    } else if (arg.startsWith('--min=') || arg.startsWith('--max=')) {
      name = arg.slice(2, 5);
      value = arg.slice(6);
    } else if (arg.startsWith('--')) {
      fail('Unknown option ' + arg);
    } else {
      opts.files.push(arg);
      continue;
    }
    if (value === undefined || !/^\d+$/.test(value)) fail('--' + name + ' needs a whole number');
    opts[name] = Number(value);
  }
  if (opts.all && opts.files.length) fail('Give either --all or a bank file, not both');
  if (!opts.all && !opts.files.length) fail('No bank file given');
  return opts;
}

function fail(message) {
  console.error(message + '\n' + USAGE);
  process.exit(2);
}

function percent(count, total) {
  return total ? Math.round((100 * count) / total) : 0;
}

function plural(count, word) {
  return count + ' ' + word + (count === 1 ? '' : 's');
}

// Same stem apart from case, punctuation and spacing -> same string.
function normaliseStem(stem) {
  return stem.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

// Same topic label apart from case, punctuation and spacing -> same string.
function normaliseTopic(topic) {
  return topic.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
}

function contentWords(normalisedStem) {
  const words = new Set();
  for (const word of normalisedStem.split(' ')) {
    if (word.length > 3) words.add(word);
  }
  return words;
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Validates one bank file. Never throws: every problem lands in errors or warns.
function validateBank(filePath, books, limits) {
  const report = { name: basename(filePath), heading: '', errors: [], warns: [], summary: [], ids: [], stems: [], count: 0 };
  const error = function (tag, message) { report.errors.push(tag + ': ' + message); };
  const warn = function (tag, message) { report.warns.push(tag + ': ' + message); };

  let text;
  try {
    text = readFileSync(filePath, 'utf8');
  } catch (err) {
    error('bank', 'cannot read ' + filePath + ' (' + err.code + ')');
    return report;
  }
  let bank;
  try {
    bank = JSON.parse(text);
  } catch (err) {
    error('bank', 'file is not valid JSON: ' + err.message);
    return report;
  }
  if (bank === null || typeof bank !== 'object' || Array.isArray(bank)) {
    error('bank', 'top level must be an object with book, chapter, title and questions');
    return report;
  }

  // ---- bank header ----
  let idPrefix = null;
  const bookOk = typeof bank.book === 'string' && bank.book !== '';
  if (!bookOk) {
    error('bank', 'book must be a non-empty string');
  } else if (!Object.hasOwn(books, bank.book)) {
    error('bank', 'book "' + bank.book + '" is not registered in public/data/books.json');
  } else if (typeof books[bank.book].idPrefix !== 'string' || !books[bank.book].idPrefix) {
    error('bank', 'book "' + bank.book + '" has no idPrefix in public/data/books.json');
  } else {
    idPrefix = books[bank.book].idPrefix;
  }

  const chapterOk = Number.isInteger(bank.chapter) && bank.chapter >= 1;
  if (!chapterOk) error('bank', 'chapter must be a positive integer');

  if (bookOk && chapterOk) {
    const expectedName = bankFileName(bank.book, bank.chapter);
    const inDataDir = resolve(dirname(filePath)) === DATA_DIR;
    const prefix = report.name.endsWith(expectedName) ? report.name.slice(0, -expectedName.length) : null;
    const draftNameOk = prefix !== null && /[^A-Za-z0-9]$/.test(prefix);   // e.g. "mylabel-sdi-ch04.json" in a scratch dir
    if (report.name === expectedName || (!inDataDir && draftNameOk)) {
      // file name agrees with book and chapter
    } else if (inDataDir || /-ch\d+\.json$/.test(report.name)) {
      error('bank', 'file name does not match book "' + bank.book + '" chapter ' + bank.chapter + ' (expected ' + expectedName + ')');
    } else {
      warn('bank', 'file name is not <book>-chNN.json; it must be published as ' + expectedName);
    }
  }

  if (typeof bank.title !== 'string' || !bank.title.trim()) error('bank', 'title must be a non-empty string');
  for (const key of Object.keys(bank)) {
    if (!BANK_KEYS.includes(key)) warn('bank', 'unknown top-level key "' + key + '"');
  }
  report.heading = (bookOk ? bank.book : '?') + ' chapter ' + (chapterOk ? bank.chapter : '?') + ' - ' +
    (typeof bank.title === 'string' ? bank.title : '?');

  const questions = bank.questions;
  if (!Array.isArray(questions)) {
    error('bank', 'questions must be an array');
    return report;
  }
  const total = questions.length;
  report.count = total;
  if (total === 0) error('bank', 'questions is empty');
  if (limits.min !== null && total < limits.min) error('bank', plural(total, 'question') + ' (minimum ' + limits.min + ')');
  if (limits.max !== null && total > limits.max) error('bank', plural(total, 'question') + ' (maximum ' + limits.max + ')');

  // ---- questions ----
  // A bank that absorbed other chapters ("mergedChapters") keeps their question ids, so saved progress survives.
  const idChapters = chapterOk ? [bank.chapter].concat(Array.isArray(bank.mergedChapters) ? bank.mergedChapters.filter(Number.isInteger) : []) : [];
  const idPattern = idPrefix !== null && chapterOk
    ? new RegExp('^' + escapeRegExp(idPrefix) + '(?:' + idChapters.join('|') + ')-\\d{2,3}$')
    : /^[a-z]+\d+-\d{2,3}$/;
  const idExample = (idPrefix !== null ? idPrefix : 'c') + (chapterOk ? bank.chapter : 4) + '-07';
  const seenIds = new Set();
  const stemOwner = new Map();      // normalised stem -> tag of the first question using it
  const topicCounts = new Map();    // topic label -> number of questions
  const wordSets = [];              // for the near-duplicate check
  const keyCounts = [0, 0, 0, 0];
  const negativeStems = [];
  let keyedQuestions = 0;
  let keyStrictlyLongest = 0;
  let easyCount = 0;
  let trueFalseCount = 0;
  let trueFalseTrue = 0;

  questions.forEach(function (question, index) {
    if (question === null || typeof question !== 'object' || Array.isArray(question)) {
      error('#' + (index + 1), 'question is not an object');
      return;
    }
    const idIsString = typeof question.id === 'string' && question.id.trim() !== '';
    const tag = idIsString ? question.id : '#' + (index + 1);

    if (!idIsString) {
      error(tag, 'id must be a non-empty string like ' + idExample);
    } else {
      if (!idPattern.test(question.id)) error(tag, 'id must be ' + idExample.replace(/-07$/, '') + '-<2 or 3 digits>, like ' + idExample);
      if (seenIds.has(question.id)) error(tag, 'duplicate id in this file');
      seenIds.add(question.id);
      report.ids.push(question.id);
    }

    if (typeof question.topic !== 'string' || !question.topic.trim()) {
      error(tag, 'topic must be a non-empty string');
    } else {
      topicCounts.set(question.topic, (topicCounts.get(question.topic) || 0) + 1);
      if (question.topic !== question.topic.trim()) warn(tag, 'topic has leading or trailing whitespace');
    }

    const stemOk = typeof question.q === 'string' && question.q.trim() !== '';
    if (!stemOk) {
      error(tag, 'q (the stem) must be a non-empty string');
    } else {
      const stem = question.q;
      if (charLength(stem) > MAX_STEM) error(tag, 'stem is ' + charLength(stem) + ' characters (max ' + MAX_STEM + ')');
      if (stem !== stem.trim()) warn(tag, 'stem has leading or trailing whitespace');
      for (const [pattern, label] of BANNED_PHRASES) {
        if (pattern.test(stem)) error(tag, 'stem contains banned phrase ' + label);
      }
      for (const [pattern, label] of CONTEXT_POOR_PHRASES) {
        if (pattern.test(stem)) warn(tag, 'context-poor stem: contains ' + label + '; the stem must make sense on its own');
      }
      if (/\b(NOT|EXCEPT)\b/.test(stem)) negativeStems.push(tag);
      const normalised = normaliseStem(stem);
      if (stemOwner.has(normalised)) {
        error(tag, 'same stem as ' + stemOwner.get(normalised));
      } else {
        stemOwner.set(normalised, tag);
        wordSets.push({ tag: tag, words: contentWords(normalised) });
      }
      report.stems.push({ tag: tag, normalised: normalised });
    }

    const trueFalse = Array.isArray(question.options) && question.options.length === 2 &&
      question.options[0] === 'True' && question.options[1] === 'False';
    if (trueFalse) {
      trueFalseCount++;
      if (question.answer === 0) trueFalseTrue++;
      if (typeof question.q === 'string' && question.q.trim().endsWith('?')) warn(tag, 'a True/False stem should be a statement, not a question');
    }
    let optionsOk = Array.isArray(question.options) && (question.options.length === 4 || trueFalse);
    if (!optionsOk) {
      error(tag, 'options must be exactly 4 strings, or exactly ["True", "False"]');
    } else {
      const seenOptions = new Map();
      question.options.forEach(function (option, optionIndex) {
        const letter = LETTERS[optionIndex];
        if (typeof option !== 'string' || !option.trim()) {
          error(tag, 'option ' + letter + ' must be a non-empty string');
          optionsOk = false;
          return;
        }
        if (charLength(option) > MAX_OPTION) error(tag, 'option ' + letter + ' is ' + charLength(option) + ' characters (max ' + MAX_OPTION + ')');
        if (option !== option.trim()) warn(tag, 'option ' + letter + ' has leading or trailing whitespace');
        for (const [pattern, label] of BANNED_PHRASES) {
          if (pattern.test(option)) error(tag, 'option ' + letter + ' contains banned phrase ' + label);
        }
        const folded = option.trim().toLowerCase();
        if (seenOptions.has(folded)) error(tag, 'options ' + seenOptions.get(folded) + ' and ' + letter + ' are the same');
        else seenOptions.set(folded, letter);
      });
    }

    const optionCount = trueFalse ? 2 : 4;
    const answerOk = Number.isInteger(question.answer) && question.answer >= 0 && question.answer < optionCount;
    if (!answerOk) error(tag, 'answer must be an integer 0 to ' + (optionCount - 1) + ' (0-based index into options)');
    else if (!trueFalse) keyCounts[question.answer]++;

    if (typeof question.explain !== 'string' || !question.explain.trim()) {
      error(tag, 'explain must be a non-empty string');
    } else {
      const explainLength = charLength(question.explain.trim());
      if (charLength(question.explain) > MAX_EXPLAIN) error(tag, 'explanation is ' + charLength(question.explain) + ' characters (max ' + MAX_EXPLAIN + ')');
      else if (explainLength < MIN_EXPLAIN) warn(tag, 'explanation is only ' + explainLength + ' characters (aim for ' + MIN_EXPLAIN + ' or more)');
    }

    if (Object.hasOwn(question, 'level') && question.level !== 'easy') {
      error(tag, 'level must be exactly "easy" when present (omit it otherwise)');
    }
    if (question.level === 'easy') easyCount++;

    for (const key of Object.keys(question)) {
      if (!QUESTION_KEYS.includes(key)) warn(tag, 'unknown key "' + key + '"');
    }

    if (optionsOk && answerOk && !trueFalse) {
      keyedQuestions++;
      const lengths = question.options.map(function (option) { return charLength(option.trim()); });
      const keyLength = lengths[question.answer];
      let longestOther = 0;
      for (let i = 0; i < lengths.length; i++) {
        if (i !== question.answer && lengths[i] > longestOther) longestOther = lengths[i];
      }
      const shortest = Math.min(...lengths);
      if (keyLength > longestOther) keyStrictlyLongest++;
      if (keyLength >= longestOther && keyLength > 2.5 * shortest) {
        warn(tag, 'key is the longest option (' + keyLength + ' characters) and more than 2.5x the shortest (' + shortest + '); length gives it away');
      }
    }
  });

  // ---- whole-bank style checks (WARN) ----
  for (let a = 0; a < wordSets.length; a++) {
    for (let b = a + 1; b < wordSets.length; b++) {
      const union = new Set(wordSets[a].words);
      let shared = 0;
      for (const word of wordSets[b].words) {
        if (union.has(word)) shared++;
        else union.add(word);
      }
      if (union.size >= 4 && shared / union.size >= 0.75) {
        warn(wordSets[b].tag, 'stem is nearly the same as ' + wordSets[a].tag);
      }
    }
  }

  // ---- areas: the article's sections, in order; every question belongs to one, grouped in that order ----
  const areaCounts = new Map();
  const hasAreas = Object.prototype.hasOwnProperty.call(bank, 'areas');
  if (hasAreas) {
    const areas = bank.areas;
    if (!Array.isArray(areas) || areas.length === 0) {
      error('bank', 'areas must be a non-empty array of names');
    } else {
      const known = new Map();
      areas.forEach(function (area, i) {
        if (typeof area !== 'string' || !area.trim() || area !== area.trim()) error('bank', 'area ' + (i + 1) + ' must be a non-empty trimmed string');
        else if (charLength(area) > MAX_AREA) error('bank', 'area "' + area + '" is longer than ' + MAX_AREA + ' characters');
        else if (known.has(area)) error('bank', 'area "' + area + '" is listed twice');
        else known.set(area, i);
      });
      let lastIndex = -1;
      let lastArea = null;
      for (const question of questions) {
        const tag = question && typeof question.id === 'string' ? question.id : 'question';
        if (!question || typeof question.area !== 'string' || !known.has(question.area)) {
          error(tag, 'area must be one of the bank\'s areas (got ' + JSON.stringify(question ? question.area : undefined) + ')');
          continue;
        }
        areaCounts.set(question.area, (areaCounts.get(question.area) || 0) + 1);
        const at = known.get(question.area);
        if (at < lastIndex) error(tag, 'questions are not in area order: "' + question.area + '" comes after "' + lastArea + '" (fix with tools/set_areas.mjs)');
        else { lastIndex = at; lastArea = question.area; }
      }
      for (const area of known.keys()) if (!areaCounts.has(area)) error('bank', 'area "' + area + '" has no questions');
    }
  } else {
    if (questions.some(function (question) { return question && Object.prototype.hasOwnProperty.call(question, 'area'); })) error('bank', 'questions have "area" but the bank has no "areas" list');
    if (bookOk && BOOKS_NEEDING_AREAS.includes(bank.book)) error('bank', 'chapters of book "' + bank.book + '" need "areas" (the article\'s sections); set them with tools/set_areas.mjs');
  }

  const topicLabels = Array.from(topicCounts.keys());
  const topicGroups = new Map();
  for (const label of topicLabels) {
    const folded = normaliseTopic(label);
    if (!topicGroups.has(folded)) topicGroups.set(folded, []);
    topicGroups.get(folded).push(label);
  }
  for (const labels of topicGroups.values()) {
    if (labels.length > 1) warn('bank', 'topic labels differ only by case or punctuation: ' + labels.map(function (l) { return '"' + l + '"'; }).join(', '));
  }
  if (negativeStems.length > 3) {
    warn('bank', negativeStems.length + ' stems contain NOT or EXCEPT (max 3): ' + negativeStems.join(', '));
  }

  const enoughToJudge = total >= 10;   // shares mean nothing on a handful of questions
  if (enoughToJudge) {
    if (topicLabels.length < 6 || topicLabels.length > 12) warn('bank', topicLabels.length + ' distinct topics (aim for 6 to 12)');
    const answered = keyCounts[0] + keyCounts[1] + keyCounts[2] + keyCounts[3];
    for (let i = 0; i < 4; i++) {
      const share = answered ? keyCounts[i] / answered : 0;
      if (answered && (share < 0.15 || share > 0.35)) {
        warn('bank', 'key is option ' + LETTERS[i] + ' in ' + percent(keyCounts[i], answered) + '% of questions (keep each position between 15% and 35%)');
      }
    }
    if (keyedQuestions) {
      const longestShare = keyStrictlyLongest / keyedQuestions;
      if (longestShare > 0.4) warn('bank', 'key is the strictly longest option in ' + percent(keyStrictlyLongest, keyedQuestions) + '% of questions (max 40%); length is a giveaway');
      if (longestShare < 0.1) warn('bank', 'key is the strictly longest option in only ' + percent(keyStrictlyLongest, keyedQuestions) + '% of questions (min 10%); "never the longest" is a reverse tell');
    }
    if (easyCount === 0) warn('bank', 'no question is flagged "level": "easy"');
    if (easyCount / total > 0.3) warn('bank', percent(easyCount, total) + '% of questions are easy (max 30%)');
    if (trueFalseCount > 10 && trueFalseCount / total > 0.4) warn('bank', trueFalseCount + ' True/False questions (keep them under 40% of the chapter, like Hello Interview\'s quizzes)');
    if (trueFalseCount >= 4 && (trueFalseTrue === 0 || trueFalseTrue === trueFalseCount)) warn('bank', 'every True/False answer is the same; mix True and False');
  }

  if (text !== canonicalJson(bank)) {
    warn('bank', 'file is not in canonical form (2-space indent, trailing newline); fix with: node tools/format_bank.mjs ' + filePath);
  }

  // ---- summary counts ----
  const answeredTotal = keyCounts[0] + keyCounts[1] + keyCounts[2] + keyCounts[3];
  const topicList = topicLabels.map(function (label) { return label + ' ' + topicCounts.get(label); }).join(' | ');
  const spread = keyCounts.map(function (count, i) { return LETTERS[i] + ' ' + count + ' (' + percent(count, answeredTotal) + '%)'; }).join(', ');
  report.summary.push('Questions: ' + total);
  report.summary.push('Topics: ' + topicLabels.length + (topicList ? ' (' + topicList + ')' : ''));
  if (hasAreas && Array.isArray(bank.areas)) report.summary.push('Areas: ' + bank.areas.length + ' (' + bank.areas.map(function (area) { return area + ' ' + (areaCounts.get(area) || 0); }).join(' | ') + ')');
  report.summary.push('Key positions: ' + spread);
  report.summary.push('Key is the strictly longest option: ' + keyStrictlyLongest + ' of ' + keyedQuestions + ' (' + percent(keyStrictlyLongest, keyedQuestions) + '%)');
  report.summary.push('Easy: ' + easyCount + ' of ' + total + ' (' + percent(easyCount, total) + '%)');
  report.summary.push('True/False: ' + trueFalseCount + ' (' + trueFalseTrue + ' true, ' + (trueFalseCount - trueFalseTrue) + ' false)');
  return report;
}

function printReport(report) {
  console.log('Bank: ' + report.name + (report.heading ? ' - ' + report.heading : ''));
  for (const line of report.errors) console.log('ERROR ' + line);
  for (const line of report.warns) console.log('WARN ' + line);
  for (const line of report.summary) console.log(line);
}

// Checks that only make sense across files: registry sanity and ids / stems reused between banks.
function crossFileChecks(reports, books) {
  const errors = [];
  const warns = [];
  const prefixOwner = new Map();
  for (const key of Object.keys(books)) {
    const entry = books[key] || {};
    for (const field of ['title', 'author', 'short', 'idPrefix']) {
      if (typeof entry[field] !== 'string' || !entry[field]) errors.push('books.json: book "' + key + '" needs a non-empty "' + field + '"');
    }
    if (typeof entry.idPrefix === 'string' && entry.idPrefix) {
      if (prefixOwner.has(entry.idPrefix)) errors.push('books.json: books "' + prefixOwner.get(entry.idPrefix) + '" and "' + key + '" share idPrefix "' + entry.idPrefix + '"');
      else prefixOwner.set(entry.idPrefix, key);
    }
  }
  const idOwner = new Map();
  const stemOwner = new Map();
  for (const report of reports) {
    const idsInFile = new Set(report.ids);
    for (const id of idsInFile) {
      if (idOwner.has(id)) errors.push(id + ': id is used in both ' + idOwner.get(id) + ' and ' + report.name);
      else idOwner.set(id, report.name);
    }
    for (const stem of report.stems) {
      const owner = stemOwner.get(stem.normalised);
      if (owner && owner.name !== report.name) warns.push(stem.tag + ': same stem as ' + owner.tag + ' in ' + owner.name);
      else if (!owner) stemOwner.set(stem.normalised, { tag: stem.tag, name: report.name });
    }
  }
  return { errors: errors, warns: warns };
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  let books;
  try {
    books = loadBooks();
  } catch (err) {
    console.log('ERROR bank: cannot load public/data/books.json: ' + err.message);
    console.log('RESULT: FAIL');
    process.exit(1);
  }

  const paths = opts.all
    ? listBankFiles().map(function (file) { return file.path; })
    : opts.files.map(resolveInputPath);
  const reports = paths.map(function (path) { return validateBank(path, books, opts); });

  let errorCount = 0;
  let warnCount = 0;
  let questionCount = 0;
  const many = opts.all || reports.length > 1;
  for (const report of reports) {
    printReport(report);
    errorCount += report.errors.length;
    warnCount += report.warns.length;
    questionCount += report.count;
    if (many) {
      console.log('Status: ' + (report.errors.length ? 'FAIL' : 'PASS') + ' (' + plural(report.errors.length, 'error') + ', ' + plural(report.warns.length, 'warning') + ')');
      console.log('');
    }
  }

  if (opts.all) {
    const cross = crossFileChecks(reports, books);
    if (!reports.length) cross.errors.push('bank: no <book>-chNN.json files found in public/data');
    console.log('Cross-file checks: ' + plural(reports.length, 'file'));
    for (const line of cross.errors) console.log('ERROR ' + line);
    for (const line of cross.warns) console.log('WARN ' + line);
    errorCount += cross.errors.length;
    warnCount += cross.warns.length;
    console.log('');
  }

  if (many) console.log('Total: ' + plural(reports.length, 'file') + ', ' + plural(questionCount, 'question'));
  console.log('Errors: ' + errorCount + ', warnings: ' + warnCount);
  console.log('RESULT: ' + (errorCount ? 'FAIL' : 'PASS'));
  process.exit(errorCount ? 1 : 0);
}

main();
