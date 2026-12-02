// One chapter: ways to practise it, the answer sheet, and a reset.

import { h, stackedBar } from '../dom.js';
import { countQuestions } from '../progress.js';
import { confirmAction, topBar } from './common.js';

export function chapterView(ctx, args) {
  const bookKey = args[0];
  const chapterNumber = Number(args[1]);
  const chapter = ctx.findChapter(bookKey, chapterNumber);
  if (!chapter) return { redirect: '#/' };

  const counts = countQuestions(chapter.questions, ctx.progress(), ctx.now());
  // Nothing cached and the server has not answered yet: practice waits for the real progress.
  const pending = ctx.progressPending();
  const message = h('p', { class: 'form-error', role: 'alert' });

  function startButton(label, count, kind, isPrimary) {
    return h(
      'button',
      {
        type: 'button',
        class: 'btn big' + (isPrimary ? ' primary' : ''),
        disabled: count === 0 || pending,
        'data-kind': kind,
        onclick: () => ctx.startSession(kind, bookKey, chapterNumber),
      },
      h('span', { text: label }),
      h('span', { class: 'n', text: String(count) })
    );
  }

  const resetButton = h('button', { type: 'button', class: 'btn ghost danger', text: 'Reset chapter progress' });
  resetButton.addEventListener('click', async () => {
    if (!confirmAction('Erase your progress for chapter ' + chapterNumber + '?')) return;
    resetButton.disabled = true;
    message.textContent = '';
    const outcome = await ctx.resetProgress({ scope: 'chapter', book: bookKey, chapter: chapterNumber });
    if (outcome.ok) {
      ctx.refresh();
      return;
    }
    resetButton.disabled = false;
    message.textContent = outcome.reason === 'offline' ? "Offline. Can't reset right now." : "Couldn't reset. Try again.";
  });

  const newIsPrimary = counts.new > 0;
  return {
    live: true,
    nodes: [
      topBar('#/', 'Home', ''),
      h('div', { class: 'chapter-head' }, h('span', { class: 'num', text: String(chapter.chapter) }), h('h1', { text: chapter.title })),
      stackedBar(counts),
      h(
        'p',
        { class: 'counts-line muted' },
        pending
          ? 'Loading your progress…'
          : counts.mastered + ' mastered · ' + counts.learning + ' learning · ' + counts.mistake + ' mistakes · ' + counts.new + ' new'
      ),
      h(
        'div',
        { class: 'stack' },
        startButton('Practice new', counts.new, 'new', newIsPrimary),
        startButton('Practice all', counts.total, 'all', !newIsPrimary),
        startButton('Review due', counts.due, 'review', false),
        startButton('Mistakes', counts.mistake, 'mistakes', false),
        h('a', { class: 'btn big', href: '#/sheet/' + encodeURIComponent(bookKey) + '/' + chapterNumber }, h('span', { text: 'Read answers' }), h('span', { class: 'n', text: '›' }))
      ),
      h('div', { class: 'footer' }, resetButton),
      message,
    ],
  };
}
