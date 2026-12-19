// Read answers: every question of a chapter with its answer and explanation.
// With "Hide answers" on, each card shows only the question until it is tapped.

import { h, toggleRow } from '../dom.js';
import { statusOf } from '../srs.js';
import { STATUS_LABEL, revealCard, topBar } from './common.js';

export function sheetView(ctx, args) {
  const bookKey = args[0];
  const chapterNumber = Number(args[1]);
  const chapter = ctx.findChapter(bookKey, chapterNumber);
  if (!chapter) return { redirect: '#/' };

  const progress = ctx.progress();
  const now = ctx.now();
  const cards = chapter.questions.map((question, index) => {
    const status = statusOf(progress[question.id], now);
    return revealCard(question, {
      number: index + 1,
      open: true,
      chips: [h('span', { class: 'chip topic', text: question.topic }), h('span', { class: 'chip ' + status, text: STATUS_LABEL[status] })],
    });
  });

  const hideToggle = toggleRow('Hide answers', false, (hide) => {
    for (const card of cards) card.setOpen(!hide);
  });

  return {
    nodes: [
      topBar('#/chapter/' + encodeURIComponent(bookKey) + '/' + chapterNumber, 'Ch ' + chapter.display, 'Read answers'),
      h('h1', { class: 'page-title', text: chapter.title }),
      h('div', { class: 'card slim' }, hideToggle),
      h('div', { class: 'review-list' }, cards),
    ],
    onKey: (event) => {
      if (event.key === 'Escape') ctx.navigate('#/chapter/' + encodeURIComponent(bookKey) + '/' + chapterNumber);
    },
  };
}
