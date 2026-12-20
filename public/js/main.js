// Entry point: boots the app, owns the router and wires the store, the sync engine and the views.
//
// Routes (hash based, so the iOS back swipe works and a reload stays on the same screen):
//   #/                      home
//   #/chapter/<book>/<n>    one chapter
//   #/sheet/<book>/<n>      read answers
//   #/quiz                  the active session
//   #/results               the finished session
//   #/mistakes              the Mistakes list
//   #/settings              settings
//
// A view is a function (ctx, args) returning
//   { nodes, onKey?, cleanup?, live? }   or   { redirect: '#/...' }
// `live` views are drawn again when the server sends different progress.

import { api } from './api.js';
import { displayNumber, loadData } from './data.js';
import { applyTheme, h, mount } from './dom.js';
import { poolFor } from './progress.js';
import {
  advance,
  buildSession,
  finish,
  goTo,
  nextOffset,
  recordResult,
  remainingPool,
  sanitizeSession,
} from './session.js';
import { createStore, openLocalStorage } from './store.js';
import { createSync } from './sync.js';
import { localDateKey, uuid } from './util.js';
import { chapterView } from './views/chapter.js';
import { homeView } from './views/home.js';
import { mistakesView } from './views/mistakes.js';
import { quizView } from './views/quiz.js';
import { resultsView } from './views/results.js';
import { settingsView } from './views/settings.js';
import { sheetView } from './views/sheet.js';
import { signInView } from './views/signin.js';

const SESSION_CHECK_WAIT_MS = 4000; // how long the first screen waits for GET /api/session
const STALE_AFTER_MS = 60000; // fetch progress again when the app comes back after this long
const MAX_CHOSEN_CHARS = 200;

const ROUTES = {
  home: homeView,
  chapter: chapterView,
  sheet: sheetView,
  quiz: quizView,
  results: resultsView,
  mistakes: mistakesView,
  settings: settingsView,
};

const appRoot = document.getElementById('app');
const store = createStore(openLocalStorage());
applyTheme(store.get('settings').theme);
const sync = createSync({
  api: api,
  store: store,
  dateKey: localDateKey,
  timeZone: deviceTimeZone(),
  onEvent: onSyncEvent,
});

let data = null; // { books, byId, failed } once the question banks are loaded
let dataFailed = false;
let current = { name: 'loading' }; // the view on screen
let drawnWhilePending = false; // the screen was drawn while progressPending() was true
let statusWatchers = [];
let homeScrollY = 0;

function deviceTimeZone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch (error) {
    return 'UTC';
  }
}

// ---------- auth ----------

function needsSignIn() {
  const auth = store.get('auth');
  return Boolean(auth && auth.required && !auth.authenticated);
}

/** Ask the server whether a passcode is needed and whether this device is signed in. */
async function checkSession() {
  const response = await api.getSession();
  const body = response.data;
  if (!response.ok || !body || typeof body.authenticated !== 'boolean') {
    // The API cannot be reached: run from the local cache. The sync engine keeps retrying.
    sync.syncNow();
    return;
  }
  const neededBefore = needsSignIn();
  const required = body.auth_required === true;
  store.set('auth', { required: required, authenticated: body.authenticated || !required });
  if (needsSignIn()) {
    if (data) render();
    return;
  }
  sync.authRestored();
  sync.syncNow();
  // The Sign in screen was showing but is not needed after all (signed in elsewhere, passcode removed).
  if (neededBefore && data) render();
}

async function signIn(passcode) {
  const response = await api.login(passcode);
  if (response.ok && response.data && response.data.ok === true) {
    store.set('auth', { required: true, authenticated: true });
    sync.authRestored();
    sync.syncNow();
    render();
    return { ok: true };
  }
  if (response.status === 429) return { ok: false, error: 'Too many attempts. Try again in 15 minutes.' };
  if (response.status === 401 || response.status === 422) return { ok: false, error: 'Wrong passcode.' };
  return { ok: false, error: "Can't reach the server. Try again." };
}

/** Sign out on the server, then forget everything on this device. */
async function signOut() {
  await sync.flushSoon();
  const response = await api.logout();
  if (!response.ok) return { ok: false, error: "Can't reach the server. Try again." };
  await sync.idle();
  sync.signedOut();
  store.clearAll();
  store.set('auth', { required: true, authenticated: false });
  navigate('#/', { replace: true });
  return { ok: true };
}

// ---------- sessions ----------

function selectedBook() {
  if (!data || data.books.length === 0) return null;
  const wanted = store.get('settings').book;
  const withChapters = data.books.filter((book) => book.chapters.length > 0);
  return data.books.find((book) => book.key === wanted) || withChapters[0] || data.books[0];
}

function findChapter(bookKey, chapterNumber) {
  if (!data) return null;
  const book = data.books.find((candidate) => candidate.key === bookKey);
  if (!book) return null;
  return book.chapters.find((chapter) => chapter.chapter === chapterNumber) || null;
}

/** Every question of a book, or of one chapter of it. */
function questionsIn(bookKey, chapterNumber) {
  if (!data) return [];
  if (chapterNumber !== null) {
    const chapter = findChapter(bookKey, chapterNumber);
    return chapter ? chapter.questions : [];
  }
  const book = data.books.find((candidate) => candidate.key === bookKey);
  if (!book) return [];
  let questions = [];
  for (const chapter of book.chapters) questions = questions.concat(chapter.questions);
  return questions;
}

function sessionTitle(kind, chapterNumber) {
  const names = { new: 'New', all: 'All', review: 'Review', mistakes: 'Mistakes' };
  if (chapterNumber === null) return names[kind];
  return 'Ch ' + chapterNumber + ' · ' + names[kind];
}

// Where each question sits in its book: chapters in course order, then the chapter's own order
// (its areas). Rounds are shown in this order. Built once per load of the question banks.
let rankCache = { data: null, ranks: null };
function questionRank(question) {
  if (rankCache.data !== data) {
    const ranks = new Map();
    if (data) {
      for (const book of data.books) {
        const chapters = book.ordered || book.chapters;
        chapters.forEach((chapter, chapterIndex) => {
          chapter.questions.forEach((entry, questionIndex) => ranks.set(entry.id, chapterIndex * 100000 + questionIndex));
        });
      }
    }
    rankCache = { data: data, ranks: ranks };
  }
  const rank = rankCache.ranks.get(question.id);
  return rank === undefined ? Number.MAX_SAFE_INTEGER : rank;
}

function activeSession() {
  return store.get('session');
}

/**
 * True on a device with no progress cached (new device, after Sign out, storage cleared) that is
 * still waiting for the server's first answer. A session started now would be built from an empty
 * map and ask questions that were answered long ago, so starting waits until the answer is in.
 * With no server in reach the wait ends at once: the app then works from what it has.
 */
function progressPending() {
  return sync.isFirstPullPending() && Object.keys(store.get('progress')).length === 0;
}

/**
 * Start a session. kind: 'new' | 'all' | 'review' | 'mistakes'; chapterNumber null = whole book.
 * `after` is the session just finished when this is a "Next round".
 * Returns false when there is nothing to ask.
 */
function startSession(kind, bookKey, chapterNumber, after) {
  if (progressPending()) return false;
  let pool = poolFor(kind, questionsIn(bookKey, chapterNumber), store.get('progress'), sync.now());
  let offset = 0;
  if (after) {
    pool = remainingPool(after, pool);
    offset = nextOffset(after);
  }
  const session = buildSession({
    id: uuid(),
    kind: kind,
    book: bookKey,
    chapter: chapterNumber,
    title: sessionTitle(kind, chapterNumber === null || !data ? chapterNumber : displayNumber(data.books, bookKey, chapterNumber)),
    pool: pool,
    // "Practice all" and new questions take the whole chapter in one go; the round-size setting applies to review and mistakes.
    roundSize: kind === 'all' || kind === 'new' ? 'all' : store.get('settings').roundSize,
    offset: offset,
    // Shown in course and area order, except Review, which asks the most overdue question first.
    rank: kind === 'review' ? null : questionRank,
    startedAt: new Date(sync.now()).toISOString(),
  });
  if (!session) return false;
  store.set('session', session);
  navigate('#/quiz', { replace: current.name === 'results' || current.name === 'quiz' });
  return true;
}

/** How many questions a "Next round" after this session would have to draw from. */
function nextRoundCount(session) {
  const pool = poolFor(session.kind, questionsIn(session.book, session.chapter), store.get('progress'), sync.now());
  return remainingPool(session, pool).length;
}

function startNextRound() {
  const session = activeSession();
  if (!session) return false;
  return startSession(session.kind, session.book, session.chapter, session);
}

/**
 * Record the answer to the question on screen: update progress locally at once, queue it for
 * the server, and save the session so a reload resumes here. `pick` indexes question.options.
 */
function answer(question, pick, describe) {
  const session = activeSession();
  const isCorrect = pick === question.answer;
  // Cut by code points so an emoji is never split in half.
  const chosen = Array.from(question.options[pick]).slice(0, MAX_CHOSEN_CHARS).join('');
  const attempt = {
    id: uuid(),
    question_id: question.id,
    book: question.book,
    chapter: question.chapter,
    correct: isCorrect,
    chosen: chosen,
    mode: session.mode,
    answered_at: new Date(sync.now()).toISOString(),
  };
  const change = sync.record(attempt);
  const note = describe(change.before, change.after);
  store.set('session', recordResult(session, { correct: isCorrect, chosen: chosen, pick: pick, note: note }));
  sync.flushSoon();
}

/** Go to the next question, or to the results after the last one. */
function nextQuestion() {
  const session = advance(activeSession());
  store.set('session', session);
  if (session.finished) navigate('#/results', { replace: true });
  else render();
}

/** Show question `index` of the round: skip ahead, go back, or jump from the question list. */
function goToQuestion(index) {
  const session = activeSession();
  if (!session) return;
  const moved = goTo(session, index);
  if (moved === session) return;
  store.set('session', moved);
  render();
}

/** End the session now. Nothing answered means nothing to show: just leave. */
function endSession() {
  const session = activeSession();
  if (!session || session.results.length === 0) {
    store.set('session', null);
    navigate('#/', { replace: true });
    return;
  }
  store.set('session', finish(session));
  navigate('#/results', { replace: true });
}

function discardSession() {
  store.set('session', null);
}

async function resetProgress(scope) {
  const outcome = await sync.reset(scope);
  if (outcome.ok) {
    const session = activeSession();
    const touchesSession =
      session && (scope.scope === 'all' || (session.book === scope.book && (session.chapter === null || session.chapter === scope.chapter)));
    if (touchesSession) store.set('session', null);
  }
  return outcome;
}

// ---------- the context handed to every view ----------

const ctx = {
  store: store,
  sync: sync,
  get data() {
    return data;
  },
  // The clock every screen uses: the device's, corrected when it runs ahead of the server's (see sync.js).
  now: () => sync.now(),
  today: () => localDateKey(sync.now()),
  progress: () => store.get('progress'),
  progressPending: progressPending,
  settings: () => store.get('settings'),
  setSetting(name, value) {
    store.set('settings', Object.assign({}, store.get('settings'), { [name]: value }));
    if (name === 'theme') applyTheme(store.get('settings').theme);
  },
  auth: () => store.get('auth'),
  book: selectedBook,
  findChapter: findChapter,
  questionsIn: questionsIn,
  session: activeSession,
  saveSession: (session) => store.set('session', session),
  startSession: startSession,
  startNextRound: startNextRound,
  nextRoundCount: nextRoundCount,
  answer: answer,
  nextQuestion: nextQuestion,
  goToQuestion: goToQuestion,
  endSession: endSession,
  discardSession: discardSession,
  resetProgress: resetProgress,
  signIn: signIn,
  signOut: signOut,
  navigate: navigate,
  reload: () => location.reload(),
  refresh: () => render({ keepScroll: true }),
  /** Call `listener(status)` whenever the sync status changes, until the next screen is drawn. */
  watchStatus(listener) {
    statusWatchers.push(listener);
  },
};

// ---------- router ----------

function parseRoute() {
  const raw = location.hash.replace(/^#\/?/, '');
  let parts = [];
  try {
    parts = raw.split('/').filter((part) => part !== '').map(decodeURIComponent);
  } catch (error) {
    parts = [];
  }
  return { name: parts[0] || 'home', args: parts.slice(1) };
}

function navigate(hash, options) {
  const currentHash = location.hash === '' ? '#/' : location.hash;
  if (currentHash === hash) {
    render();
    return;
  }
  // Both fire "hashchange", which draws the new screen.
  if (options && options.replace) location.replace(hash);
  else location.hash = hash;
}

function messageView(title, text, action) {
  return {
    nodes: [
      h(
        'div',
        { class: 'card empty' },
        h('h1', { class: 'empty-title', text: title }),
        text ? h('p', { class: 'muted', text: text }) : null,
        action || null
      ),
    ],
  };
}

function pickView() {
  if (!data) {
    if (!dataFailed) return { name: 'loading', view: messageView('Loading…', '') };
    const retry = h('button', { type: 'button', class: 'btn primary', text: 'Try again', onclick: () => location.reload() });
    return { name: 'error', view: messageView("Can't load the questions", 'Check your connection.', retry) };
  }

  const route = parseRoute();
  // A sign-in prompt never interrupts a question: answers keep queueing and are sent after sign-in.
  const midQuiz = route.name === 'quiz' && activeSession() && !activeSession().finished;
  if (needsSignIn() && !midQuiz) return { name: 'signin', view: signInView(ctx) };

  const name = Object.prototype.hasOwnProperty.call(ROUTES, route.name) ? route.name : 'home';
  const view = ROUTES[name](ctx, route.args);
  if (view.redirect) return { redirect: view.redirect };
  return { name: name, view: view };
}

function render(options) {
  const keepScroll = Boolean(options && options.keepScroll);
  const scrollY = window.scrollY;
  const previousName = current.name;
  if (previousName === 'home') homeScrollY = scrollY;
  if (current.cleanup) current.cleanup();
  statusWatchers = [];

  const picked = pickView();
  if (picked.redirect) {
    current = { name: 'redirect' };
    navigate(picked.redirect, { replace: true });
    return;
  }

  current = Object.assign({ name: picked.name }, picked.view);
  drawnWhilePending = progressPending();
  document.body.dataset.view = picked.name;
  mount(appRoot, picked.view.nodes);

  let targetY = 0;
  if (keepScroll && previousName === picked.name) targetY = scrollY;
  // Coming back from a chapter: return to the same place in the chapter list.
  else if (picked.name === 'home' && (previousName === 'chapter' || previousName === 'sheet')) targetY = homeScrollY;
  window.scrollTo(0, targetY);
}

// ---------- events ----------

function onSyncEvent(type) {
  if (type === 'status') {
    const status = sync.status();
    for (const listener of statusWatchers.slice()) listener(status);
    // The server's first answer is in (or will not come): the start buttons can be used now.
    if (drawnWhilePending && !progressPending() && current.live) render({ keepScroll: true });
  } else if (type === 'progress') {
    if (current.live) render({ keepScroll: true });
  } else if (type === 'auth') {
    store.set('auth', { required: true, authenticated: false });
    if (current.name !== 'quiz') render();
  }
}

function onVisible() {
  if (needsSignIn()) return;
  if (sync.now() - sync.lastPullAt() > STALE_AFTER_MS) sync.syncNow();
  else sync.flushSoon();
  // Time has passed, so "due" counts may have changed.
  if (current.name === 'home' || current.name === 'chapter') render({ keepScroll: true });
}

function isTypingTarget(target) {
  if (!target || !target.tagName) return false;
  const tag = target.tagName.toLowerCase();
  return tag === 'input' || tag === 'textarea' || tag === 'select';
}

function wireEvents() {
  window.addEventListener('hashchange', () => render());
  window.addEventListener('online', () => {
    if (!needsSignIn()) sync.syncNow();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') sync.flushOnHide();
    else onVisible();
  });
  window.addEventListener('pagehide', () => sync.flushOnHide());
  // iOS only shows :active (pressed) styles when a touch listener exists.
  document.addEventListener('touchstart', () => {}, { passive: true });
  document.addEventListener('keydown', (event) => {
    if (event.metaKey || event.ctrlKey || event.altKey || isTypingTarget(event.target)) return;
    if (current.onKey) current.onKey(event);
  });
}

function registerServiceWorker() {
  const isLocal = location.hostname === 'localhost' || location.hostname === '127.0.0.1';
  if (!('serviceWorker' in navigator) || !(location.protocol === 'https:' || isLocal)) return;
  navigator.serviceWorker.register('/sw.js').catch(() => {
    // Offline support is a bonus; the app works without it.
  });
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function boot() {
  try {
    history.scrollRestoration = 'manual';
  } catch (error) {
    // Not supported: the browser keeps its own behaviour.
  }
  wireEvents();
  render();

  const sessionChecked = checkSession();
  const dataLoaded = loadData().then(
    (loaded) => {
      data = loaded;
    },
    () => {
      dataFailed = true;
    }
  );

  // A device already known to be signed in (or needing no passcode) starts straight from its cache.
  // Otherwise wait a moment for the server, so the home screen does not flash before Sign in.
  const auth = store.get('auth');
  const knownSignedIn = auth !== null && !needsSignIn();
  if (knownSignedIn) await dataLoaded;
  else await Promise.all([dataLoaded, Promise.race([sessionChecked, wait(SESSION_CHECK_WAIT_MS)])]);

  if (data) {
    // Repair a saved session that no longer fits the question bank. When a chapter file did not
    // load, an unknown id may only be missing for now: every id is kept until the bank is whole.
    const bankIsWhole = data.failed.length === 0;
    const saved = store.get('session');
    if (saved !== null) store.set('session', sanitizeSession(saved, (id) => !bankIsWhole || data.byId.has(id)));
  }
  render();
  registerServiceWorker();
}

boot();
