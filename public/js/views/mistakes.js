// The Mistakes list: every question last answered wrong, grouped by chapter.
// This is the only place missed questions come back from.

import { h } from '../dom.js';
import { listMistakes } from '../progress.js';
import { FIX_STREAK_TO_CLEAR } from '../srs.js';
import { plural } from '../util.js';
import { revealCard, topBar } from './common.js';

export function mistakesView(ctx) {
  const book = ctx.book();
  const progress = ctx.progress();
  const groups = [];
  let total = 0;
  if (book) {
    for (const chapter of book.chapters) {
      const questions = listMistakes(chapter.questions, progress);
      if (questions.length === 0) continue;
      groups.push({ chapter: chapter, questions: questions });
      total += questions.length;
    }
  }

  if (total === 0) {
    return {
      live: true,
      nodes: [
        topBar('#/', 'Home', 'Mistakes'),
        h('div', { class: 'card empty' }, h('h1', { class: 'empty-title', text: 'No mistakes' }), h('p', { class: 'muted', text: 'Questions you get wrong wait here.' })),
      ],
    };
  }

  function groupSection(group) {
    const chapter = group.chapter;
    return h(
      'section',
      { class: 'group' },
      h(
        'div',
        { class: 'group-head' },
        h('h2', { text: 'Ch ' + chapter.chapter + ' · ' + chapter.title }),
        h('button', {
          type: 'button',
          class: 'btn',
          text: 'Drill ' + group.questions.length,
          'aria-label': 'Drill ' + plural(group.questions.length, 'mistake') + ' from chapter ' + chapter.chapter,
          onclick: () => ctx.startSession('mistakes', book.key, chapter.chapter),
        })
      ),
      h(
        'div',
        { class: 'review-list' },
        group.questions.map((question) => {
          const state = progress[question.id];
          const rightSoFar = state ? state.fix_streak : 0;
          return revealCard(question, {
            chips: [
              h('span', { class: 'chip topic', text: question.topic }),
              h('span', { class: 'chip mistake', text: rightSoFar + ' of ' + FIX_STREAK_TO_CLEAR + ' right' }),
            ],
          });
        })
      )
    );
  }

  return {
    live: true,
    nodes: [
      topBar('#/', 'Home', 'Mistakes'),
      h(
        'div',
        { class: 'card mistakes-hero' },
        h('div', { class: 'mistakes-count' }, h('b', { text: String(total) }), h('span', { class: 'muted', text: total === 1 ? ' question to fix' : ' questions to fix' })),
        h('button', { type: 'button', class: 'btn primary big', text: 'Drill all', onclick: () => ctx.startSession('mistakes', book.key, null) }),
        h('p', { class: 'muted small-note', text: 'A question leaves this list after ' + FIX_STREAK_TO_CLEAR + ' right answers in a row.' })
      ),
      groups.map(groupSection),
    ],
  };
}
