// Pieces shared by several screens.

import { h } from '../dom.js';

export const STATUS_LABEL = { new: 'New', mistake: 'Mistake', due: 'Due', mastered: 'Mastered', learning: 'Learning' };

/** The bar at the top of a screen: a back link, a title, and optionally something on the right. */
export function topBar(backHref, backLabel, title, right) {
  return h(
    'div',
    { class: 'topbar' },
    h('a', { class: 'btn ghost back', href: backHref }, '‹ ' + backLabel),
    h('div', { class: 'title', text: title || '' }),
    right || null
  );
}

/**
 * A question that shows its answer when tapped. Used by Mistakes, Read answers and Results.
 *   options: { number, chips, open, yourAnswer, fixed }
 *   fixed: true shows the answer for good, with nothing to tap (used by Results).
 * Returns the element; call element.setOpen(true|false) to show or hide the answer.
 */
export function revealCard(question, options) {
  const settings = options || {};
  const answerId = 'answer-' + question.id;
  const hint = h('span', { class: 'tap-hint', text: 'Show answer' });
  const answer = h(
    'div',
    { class: 'reveal', id: answerId },
    settings.yourAnswer ? h('div', { class: 'line no' }, h('span', { class: 'mark', text: '✗' }), h('span', { text: settings.yourAnswer })) : null,
    h('div', { class: 'line ok' }, h('span', { class: 'mark', text: '✓' }), h('span', { text: question.options[question.answer] })),
    question.explain ? h('p', { class: 'why', text: question.explain }) : null
  );
  const questionText = (settings.number ? settings.number + '. ' : '') + question.q;
  if (settings.fixed) {
    return h(
      'div',
      { class: 'card review-item static' },
      settings.chips ? h('div', { class: 'chips' }, settings.chips) : null,
      h('div', { class: 'q', text: questionText }),
      answer
    );
  }
  const toggle = h(
    'button',
    { type: 'button', class: 'reveal-toggle', 'aria-controls': answerId },
    settings.chips ? h('span', { class: 'chips' }, settings.chips) : null,
    h('span', { class: 'q', text: questionText }),
    hint
  );
  const card = h('div', { class: 'card review-item' }, toggle, answer);

  card.setOpen = (open) => {
    card.classList.toggle('open', open);
    toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    hint.textContent = open ? 'Hide answer' : 'Show answer';
    answer.hidden = !open;
  };
  toggle.addEventListener('click', () => card.setOpen(!card.classList.contains('open')));
  card.setOpen(Boolean(settings.open));
  return card;
}

/** Ask before something that cannot be undone. Kept as the browser's own dialog: no modal code. */
export function confirmAction(message) {
  return window.confirm(message);
}
