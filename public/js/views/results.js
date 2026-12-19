// Results of the session just finished. Missed questions are listed with their answers;
// they are never retried automatically - they wait in Mistakes.

import { h } from '../dom.js';
import { tally } from '../session.js';
import { percent, plural } from '../util.js';
import { revealCard } from './common.js';

export function resultsView(ctx) {
  const session = ctx.session();
  if (!session) return { redirect: '#/' };
  if (!session.finished) return { redirect: '#/quiz' };

  const score = tally(session);
  const missed = [];
  // In the round's own order (questions may have been answered out of order after skipping).
  const position = new Map(session.ids.map((id, index) => [id, index]));
  const inOrder = session.results.slice().sort((x, y) => position.get(x.id) - position.get(y.id));
  for (const result of inOrder) {
    const question = ctx.data.byId.get(result.id);
    // A question removed from the bank since it was answered is skipped quietly.
    if (!result.correct && question) missed.push({ question: question, chosen: result.chosen });
  }

  const moreInPool = ctx.nextRoundCount(session);
  const stoppedEarly = score.answered < score.total;

  function done() {
    ctx.discardSession();
    ctx.navigate('#/', { replace: true });
  }

  const actions = h(
    'div',
    { class: 'actions' },
    moreInPool > 0 ? h('button', { type: 'button', class: 'btn primary big', text: 'Next round', onclick: () => ctx.startNextRound() }) : null,
    h('button', { type: 'button', class: 'btn big' + (moreInPool > 0 ? '' : ' primary'), text: 'Done', onclick: done })
  );

  let summary = session.title;
  if (stoppedEarly) summary += ' · ' + score.answered + ' of ' + score.total + ' answered';

  return {
    onKey: (event) => {
      if (event.key === 'Escape') done();
    },
    nodes: [
      h(
        'div',
        { class: 'card result-hero' },
        h('div', { class: 'result-score' }, h('b', { text: String(score.right) }), h('span', { text: ' / ' + score.answered })),
        h('div', { class: 'result-pct', text: percent(score.right, score.answered) + '% right' }),
        h('div', { class: 'muted', text: summary }),
        actions
      ),
      missed.length > 0 ? h('h2', { class: 'section', text: 'Missed · ' + missed.length }) : null,
      missed.length > 0 ? h('p', { class: 'muted small-note', text: 'Saved to Mistakes. They will not be asked again in this round.' }) : null,
      missed.length > 0
        ? h(
            'div',
            { class: 'review-list' },
            missed.map((entry) =>
              revealCard(entry.question, {
                fixed: true,
                yourAnswer: entry.chosen,
                chips: [h('span', { class: 'chip topic', text: entry.question.area })],
              })
            )
          )
        : h('p', { class: 'muted center result-note', text: score.answered > 0 ? 'Nothing missed.' : '' }),
      h('div', { class: 'footer center' }, h('a', { class: 'btn ghost', href: '#/mistakes' }, 'Mistakes list ›')),
      // Kept for screen readers: one sentence that sums the round up.
      h('p', { class: 'sr-only', role: 'status', text: 'Round finished: ' + score.right + ' right out of ' + plural(score.answered, 'question') + '.' }),
    ],
  };
}
