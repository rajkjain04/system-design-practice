// Home: the daily loop (Mistakes, Learn new), a few numbers, and the chapter list.

import { effectiveTheme, h, stackedBar } from '../dom.js';
import { countQuestions, firstChapterWithNew } from '../progress.js';
import { currentId, tally } from '../session.js';
import { viewStats } from '../stats.js';
import { plural } from '../util.js';

/** The small sync indicator. It is a button: tapping it syncs now. */
function syncPill(ctx) {
  const dot = h('i', { class: 'dot' });
  const label = h('span', {});
  const pill = h('button', { type: 'button', class: 'sync-pill', onclick: () => ctx.sync.syncNow() }, dot, label);

  function show(status) {
    let text = 'Synced';
    if (status.state === 'syncing') text = 'Syncing';
    if (status.state === 'offline') text = status.waiting > 0 ? 'Offline · ' + status.waiting + ' waiting' : 'Offline';
    label.textContent = text;
    pill.dataset.state = status.state;
    pill.setAttribute('aria-label', 'Sync status: ' + text + '. Tap to sync now.');
  }
  show(ctx.sync.status());
  ctx.watchStatus(show);
  return pill;
}

/** One line shown when the server refused some answers. Tap to dismiss. */
function syncNotice(ctx) {
  const holder = h('div', { role: 'status' });
  function show(status) {
    holder.textContent = '';
    if (!status.notice) return;
    holder.appendChild(
      h('button', { type: 'button', class: 'notice', onclick: () => ctx.sync.dismissNotice() }, status.notice + ' Tap to hide.')
    );
  }
  show(ctx.sync.status());
  ctx.watchStatus(show);
  return holder;
}

/** One line shown when a chapter file did not load: the chapter is missing from the list below. Tap to load again. */
function dataNotice(ctx) {
  if (ctx.data.failed.length === 0) return null;
  return h('button', { type: 'button', class: 'notice', 'data-notice': 'chapters', onclick: () => ctx.reload() }, "Some chapters didn't load. Tap to retry.");
}

function bookTabs(ctx, books, selected) {
  if (books.length < 2) return null;
  return h(
    'div',
    { class: 'books', role: 'tablist', 'aria-label': 'Book' },
    books.map((book) =>
      h('button', {
        type: 'button',
        role: 'tab',
        class: book.key === selected.key ? 'on' : '',
        'aria-selected': book.key === selected.key ? 'true' : 'false',
        text: book.short,
        onclick: () => {
          ctx.setSetting('book', book.key);
          ctx.refresh();
        },
      })
    )
  );
}

function resumeCard(ctx) {
  const session = ctx.session();
  if (!session || session.finished) return null;
  // Its next question sits in a chapter that did not load: the session waits for the retry.
  if (!ctx.data.byId.has(currentId(session))) return null;
  const score = tally(session);
  return h(
    'div',
    { class: 'card resume' },
    h(
      'div',
      { class: 'resume-text' },
      h('b', { text: session.title }),
      h('span', { class: 'muted', text: 'Unfinished · ' + score.answered + ' of ' + score.total + ' done' })
    ),
    h('button', { type: 'button', class: 'btn primary', text: 'Resume', onclick: () => ctx.navigate('#/quiz') }),
    h('button', {
      type: 'button',
      class: 'btn ghost',
      text: 'Drop',
      'aria-label': 'Drop this session',
      onclick: () => {
        ctx.discardSession();
        ctx.refresh();
      },
    })
  );
}

/** One of the three big daily-loop buttons (a link when it only opens another screen). */
function loopAction(spec) {
  const body = [
    h('span', { class: 'action-text' }, h('span', { class: 'label', text: spec.label }), h('span', { class: 'sub', text: spec.sub })),
    h('span', { class: 'count', text: String(spec.count) }),
  ];
  const className = 'action' + (spec.primary ? ' primary' : '');
  if (spec.href && spec.enabled) return h('a', { class: className, href: spec.href, 'data-action': spec.name }, body);
  return h('button', { type: 'button', class: className, disabled: !spec.enabled, 'data-action': spec.name, onclick: spec.onclick }, body);
}

function chapterRow(chapter, counts) {
  // "Done" = answered at least once. "Mastered" needs several spaced right answers, so it starts at 0.
  const done = counts.total - counts.new;
  let summary = done + '/' + counts.total + ' done';
  if (counts.mastered > 0) summary += ' · ' + counts.mastered + ' mastered';
  if (counts.mistake > 0) summary += ' · ' + plural(counts.mistake, 'mistake');
  return h(
    'a',
    { class: 'card chapter-row', href: '#/chapter/' + encodeURIComponent(chapter.book) + '/' + chapter.chapter },
    h('span', { class: 'num', text: String(chapter.display) }),
    h('span', { class: 'chapter-main' }, h('span', { class: 'chapter-title', text: chapter.title }), stackedBar(counts), h('span', { class: 'counts', text: summary })),
    h('span', { class: 'chevron', 'aria-hidden': 'true', text: '›' })
  );
}

// Which section dropdowns are open, per book: { bookKey: [section titles] }. Kept in localStorage
// on its own key; if storage is unavailable it simply resets on reload.
const OPEN_SECTIONS_KEY = 'sdd.v1.openSections';
const openSectionsMemory = {};

function readOpenSections(bookKey) {
  try {
    const all = JSON.parse(globalThis.localStorage.getItem(OPEN_SECTIONS_KEY) || '{}');
    if (all && Array.isArray(all[bookKey])) return all[bookKey].filter((title) => typeof title === 'string');
  } catch (err) {
    // fall through to memory
  }
  return Array.isArray(openSectionsMemory[bookKey]) ? openSectionsMemory[bookKey] : null;
}

function writeOpenSections(bookKey, titles) {
  openSectionsMemory[bookKey] = titles;
  try {
    const all = JSON.parse(globalThis.localStorage.getItem(OPEN_SECTIONS_KEY) || '{}') || {};
    all[bookKey] = titles;
    globalThis.localStorage.setItem(OPEN_SECTIONS_KEY, JSON.stringify(all));
  } catch (err) {
    // memory copy above is enough
  }
}

function sumCounts(list) {
  const total = { total: 0, new: 0, learning: 0, mastered: 0, mistake: 0, due: 0 };
  for (const counts of list) for (const key of Object.keys(total)) total[key] += counts[key] || 0;
  return total;
}

/** A sectioned book: one dropdown per section, with optional subheadings for its groups. */
function sectionList(book, progress, now, learnNext) {
  let open = readOpenSections(book.key);
  if (open === null) {
    // First visit: open the section holding the next chapter to learn (or the first one).
    const target = learnNext ? learnNext.chapter : book.ordered[0];
    const home = book.sections.find((section) => section.groups.some((group) => group.chapters.includes(target)));
    open = home ? [home.title] : [];
  }

  return h(
    'section',
    { class: 'chapters sections', 'aria-label': 'Chapters' },
    book.sections.map((section) => {
      const rows = [];
      const allCounts = [];
      let chapterCount = 0;
      for (const group of section.groups) {
        if (group.title) rows.push(h('h3', { class: 'group-title', text: group.title }));
        for (const chapter of group.chapters) {
          const counts = countQuestions(chapter.questions, progress, now);
          allCounts.push(counts);
          chapterCount++;
          rows.push(chapterRow(chapter, counts));
        }
      }
      const totals = sumCounts(allCounts);
      const done = totals.total - totals.new;
      let summary = plural(chapterCount, 'chapter') + ' · ' + done + '/' + totals.total + ' done';
      if (totals.mistake > 0) summary += ' · ' + plural(totals.mistake, 'mistake');

      const details = h(
        'details',
        { class: 'section-group', 'data-section': section.title },
        h(
          'summary',
          { class: 'card section-head' },
          h('span', { class: 'section-main' }, h('span', { class: 'section-title', text: section.title }), stackedBar(totals), h('span', { class: 'counts', text: summary })),
          h('span', { class: 'section-chevron', 'aria-hidden': 'true', text: '›' })
        ),
        h('div', { class: 'section-body' }, rows)
      );
      details.open = open.includes(section.title);
      details.addEventListener('toggle', () => {
        const current = new Set(readOpenSections(book.key) || open);
        if (details.open) current.add(section.title);
        else current.delete(section.title);
        open = Array.from(current);
        writeOpenSections(book.key, open);
      });
      return details;
    })
  );
}

/** One tap between light and dark (Settings also offers "System"). */
function themeToggle(ctx) {
  const dark = effectiveTheme(ctx.settings().theme) === 'dark';
  return h('button', {
    type: 'button',
    class: 'theme-toggle',
    text: dark ? '☀' : '☾',
    'aria-label': dark ? 'Switch to light mode' : 'Switch to dark mode',
    onclick: () => {
      ctx.setSetting('theme', dark ? 'light' : 'dark');
      ctx.refresh();
    },
  });
}

export function homeView(ctx) {
  const book = ctx.book();
  const header = h(
    'header',
    { class: 'hero' },
    h('h1', { text: 'System Design Drill' }),
    h('div', { class: 'hero-sub' }, h('span', { class: 'book-line muted', text: book ? book.title : '' }), h('div', { class: 'hero-tools' }, syncPill(ctx), themeToggle(ctx)))
  );

  if (!book || book.chapters.length === 0) {
    return {
      live: true,
      nodes: [header, dataNotice(ctx), h('div', { class: 'card empty' }, h('p', { class: 'muted', text: 'No questions yet.' }))],
    };
  }

  const progress = ctx.progress();
  // Nothing cached and the server has not answered yet: "Learn new" waits for the real progress.
  const pending = ctx.progressPending();
  const now = ctx.now();
  const allQuestions = ctx.questionsIn(book.key, null);
  const totals = countQuestions(allQuestions, progress, now);
  const stats = viewStats(ctx.store.get('stats'), ctx.today());
  const learnNext = firstChapterWithNew(book.ordered || book.chapters, progress);

  // The first step of the loop that has something to do is the highlighted one.
  let primary = 'learn';
  if (totals.mistake > 0) primary = 'mistakes';

  const loop = h(
    'section',
    { class: 'loop', 'aria-label': 'Daily loop' },
    loopAction({
      name: 'mistakes',
      label: 'Mistakes',
      sub: totals.mistake > 0 ? 'Fix what you missed' : 'None right now',
      count: totals.mistake,
      enabled: totals.mistake > 0,
      primary: primary === 'mistakes',
      href: '#/mistakes',
    }),
    loopAction({
      name: 'learn',
      label: 'Learn new',
      sub: pending ? 'Loading your progress…' : learnNext ? 'Ch ' + learnNext.chapter.display + ' · ' + learnNext.chapter.title : 'Every question seen',
      count: learnNext ? learnNext.count : 0,
      enabled: Boolean(learnNext) && !pending,
      primary: primary === 'learn' && Boolean(learnNext),
      onclick: () => ctx.startSession('new', book.key, learnNext.chapter.chapter),
    })
  );

  const statsRow = h(
    'div',
    { class: 'stats' },
    h('div', { class: 'stat' }, h('b', { text: totals.mastered + '/' + totals.total }), h('span', { text: 'Mastered' })),
    h('div', { class: 'stat' }, h('b', { text: String(stats.answered) }), h('span', { text: 'Today' })),
    h('div', { class: 'stat' }, h('b', { text: String(stats.streak) }), h('span', { text: 'Day streak' }))
  );

  const chapters = book.sections
    ? sectionList(book, progress, now, learnNext)
    : h(
        'section',
        { class: 'chapters', 'aria-label': 'Chapters' },
        book.chapters.map((chapter) => chapterRow(chapter, countQuestions(chapter.questions, progress, now)))
      );

  const legend = h(
    'div',
    { class: 'legend' },
    h('span', {}, h('i', { class: 'mastered' }), 'Mastered'),
    h('span', {}, h('i', { class: 'learning' }), 'Right'),
    h('span', {}, h('i', { class: 'mistake' }), 'Mistake'),
    h('span', {}, h('i', { class: 'new' }), 'New')
  );

  return {
    live: true,
    nodes: [
      header,
      syncNotice(ctx),
      dataNotice(ctx),
      bookTabs(ctx, ctx.data.books, book),
      resumeCard(ctx),
      loop,
      statsRow,
      h('h2', { class: 'section', text: 'Chapters' }),
      chapters,
      legend,
      h('div', { class: 'footer' }, h('a', { class: 'btn ghost', href: '#/settings' }, 'Settings')),
    ],
  };
}
