// The quiz screen: one question at a time.
// THE RULE: a session never re-asks a question. A wrong answer is saved to Mistakes and the
// session simply moves on; nothing is ever put back into the queue.

import { displayNumber } from '../data.js';
import { h } from '../dom.js';
import { currentId, isCurrentAnswered, isLastQuestion, tally, validOrder, withOrder } from '../session.js';
import { describeOutcome } from '../srs.js';
import { isTrueFalse, percent, plural, shuffledIndexes } from '../util.js';

const AUTO_ADVANCE_MS = 1100;
// A tap that comes right after the tap that changed the screen was not meant for what is there
// now: the second half of a double tap, or a tap on Next that lands just after auto-advance.
// So the options take no taps for a moment after a question is drawn, and Next takes none for
// a moment after it appears. Without this such a tap is recorded as a real answer.
const OPTIONS_HOLD_MS = 400;
const NEXT_HOLD_MS = 300;
const FADE_PX = 14; // the height of the fade above the sticky Next bar (.nextbar::before in styles.css)
const OPTION_LETTERS = ['A', 'B', 'C', 'D', 'E', 'F'];

/** The few words under "Correct" / "Not quite" that say what happened to the question. */
function outcomeNote(before, after) {
  const outcome = describeOutcome(before, after);
  if (outcome.kind === 'to_mistakes') return 'Saved to Mistakes.';
  if (outcome.kind === 'one_more') return 'One more right answer clears it.';
  if (outcome.kind === 'cleared') return 'Cleared from Mistakes. Back in ' + plural(outcome.days, 'day') + '.';
  if (outcome.kind === 'scheduled') return 'Back in ' + plural(outcome.days, 'day') + '.';
  return '';
}

function prefersReducedMotion() {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** Scroll just far enough to show the feedback above the sticky Next bar, keeping its top on screen. */
function revealFeedback(feedback, nextBar) {
  const box = feedback.getBoundingClientRect();
  const barHeight = nextBar.getBoundingClientRect().height;
  // The extra FADE_PX keeps the bottom edge of the feedback clear of the fade above the bar.
  const overflow = box.bottom + barHeight + FADE_PX - window.innerHeight;
  if (overflow <= 0) return;
  const roomAbove = Math.max(0, box.top - 12);
  window.scrollBy({ top: Math.min(overflow, roomAbove), behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
}

/**
 * Make `element` ignore taps for `ms`. Meanwhile the class "no-tap" (pointer-events: none in
 * styles.css) lets a tap fall through to the page, and `open` stays false for a click that
 * reaches a handler some other way. Returns { open, timer }.
 */
function holdTaps(element, ms) {
  const hold = { open: false, timer: null };
  element.classList.add('no-tap');
  hold.timer = setTimeout(() => {
    hold.open = true;
    element.classList.remove('no-tap');
  }, ms);
  return hold;
}

export function quizView(ctx) {
  let session = ctx.session();
  if (!session) return { redirect: '#/' };
  if (session.finished) return { redirect: '#/results' };

  const question = ctx.data.byId.get(currentId(session));
  if (!question) {
    // Its chapter did not load this time: the session is kept for when it does.
    if (ctx.data.failed.length > 0) return { redirect: '#/' };
    // The question was removed from the bank: nothing sensible to show.
    ctx.discardSession();
    return { redirect: '#/' };
  }

  // Options are shuffled every time a question is shown; the order is saved so a reload matches.
  // True/False questions always read True, then False.
  let order = validOrder(session, question.options.length);
  if (isTrueFalse(question)) order = [0, 1];
  if (!order) {
    order = shuffledIndexes(question.options.length);
    session = withOrder(session, order);
    ctx.saveSession(session);
  }

  let answered = false;
  let advanced = false;
  let autoTimer = null;

  const score = tally(session);
  const scoreRight = h('span', { class: 'g', text: '✓ ' + score.right });
  const scoreWrong = h('span', { class: 'r', text: '✗ ' + score.wrong });
  const progressFill = h('i', { style: { width: percent(session.pos, session.ids.length) + '%' } });
  const progressBar = h(
    'div',
    { class: 'progress', role: 'progressbar', 'aria-label': 'Questions answered', 'aria-valuemin': '0', 'aria-valuemax': String(session.ids.length), 'aria-valuenow': String(session.pos) },
    progressFill
  );

  const optionButtons = order.map((optionIndex, position) =>
    h(
      'button',
      {
        type: 'button',
        class: 'opt',
        onclick: () => {
          if (optionTaps.open) choose(position);
        },
      },
      h('span', { class: 'key', 'aria-hidden': 'true', text: OPTION_LETTERS[position] || String(position + 1) }),
      h('span', { class: 'opt-text', text: question.options[optionIndex] })
    )
  );

  const optionsBox = h('div', { class: 'options' }, optionButtons);
  const optionTaps = holdTaps(optionsBox, OPTIONS_HOLD_MS);
  let nextTaps = null;

  // The live region exists before the answer, so screen readers announce the feedback.
  const feedbackSlot = h('div', { class: 'feedback-slot', 'aria-live': 'polite' });
  const endSlot = h('div', { class: 'quiz-end' });

  function showFeedback(result, animate) {
    answered = true;
    const pickedPosition = order.indexOf(result.pick);
    optionButtons.forEach((button, position) => {
      button.disabled = true;
      if (order[position] === question.answer) button.classList.add('correct');
      else if (position === pickedPosition) button.classList.add('wrong');
      else button.classList.add('dim');
    });

    const latest = tally(ctx.session());
    scoreRight.textContent = '✓ ' + latest.right;
    scoreWrong.textContent = '✗ ' + latest.wrong;
    progressFill.style.width = percent(latest.answered, latest.total) + '%';
    progressBar.setAttribute('aria-valuenow', String(latest.answered));

    const feedback = h(
      'div',
      { class: 'feedback ' + (result.correct ? 'good' : 'bad') },
      h(
        'p',
        { class: 'verdict' },
        h('b', { text: result.correct ? 'Correct' : 'Not quite' }),
        result.note ? h('span', { class: 'note', text: ' · ' + result.note }) : null
      ),
      result.correct ? null : h('p', { class: 'answer-line' }, h('b', { text: 'Answer: ' }), question.options[question.answer]),
      question.explain ? h('p', { class: 'explain', text: question.explain }) : null
    );
    feedbackSlot.appendChild(feedback);

    const nextButton = h('button', {
      type: 'button',
      class: 'btn primary big next',
      text: isLastQuestion(ctx.session()) ? 'See results' : 'Next',
      onclick: () => {
        if (nextTaps.open) next();
      },
    });
    const nextBar = h('div', { class: 'nextbar' }, nextButton);
    nextTaps = holdTaps(nextBar, NEXT_HOLD_MS);
    endSlot.replaceWith(nextBar);
    nextButton.focus({ preventScroll: true });
    if (animate) revealFeedback(feedback, nextBar);
  }

  function choose(position) {
    if (answered) return;
    ctx.answer(question, order[position], outcomeNote);
    const result = ctx.session().results[session.pos];
    showFeedback(result, true);
    if (result.correct && ctx.settings().autoAdvance) autoTimer = setTimeout(next, AUTO_ADVANCE_MS);
  }

  function next() {
    // Guards against a double fire (a tap plus a key press, or the auto-advance timer).
    if (!answered || advanced) return;
    advanced = true;
    clearTimeout(autoTimer);
    ctx.nextQuestion();
  }

  function onKey(event) {
    // A key held down repeats, and only its first press counts. A held Enter must not "click"
    // the button that has just taken the focus either: Enter on an option would answer it and
    // then press Next, skipping the feedback.
    if (event.repeat) {
      if (event.key === 'Enter') event.preventDefault();
      return;
    }
    const key = event.key.toLowerCase();
    if (key === 'escape') {
      event.preventDefault();
      ctx.endSession();
      return;
    }
    if (!answered) {
      const byKey = { 1: 0, 2: 1, 3: 2, 4: 3, a: 0, b: 1, c: 2, d: 3 };
      if (Object.prototype.hasOwnProperty.call(byKey, key) && byKey[key] < optionButtons.length) {
        event.preventDefault();
        choose(byKey[key]);
      }
      return;
    }
    if (key === 'enter' || key === ' ' || key === 'arrowright') {
      event.preventDefault();
      next();
    }
  }

  const nodes = [
    h(
      'div',
      { class: 'quiz' },
      h(
        'div',
        { class: 'topbar' },
        h('button', { type: 'button', class: 'btn ghost back', text: '✕ End', 'aria-label': 'End session', onclick: () => ctx.endSession() }),
        h('div', { class: 'title', text: session.title }),
        h('div', { class: 'score', 'aria-label': 'Right and wrong so far' }, scoreRight, scoreWrong)
      ),
      progressBar,
      h(
        'div',
        { class: 'card qcard', 'data-qid': question.id },
        h(
          'div',
          { class: 'qmeta' },
          h('span', { class: 'chip topic', text: question.topic }),
          session.multi ? h('span', { class: 'chip', text: 'Ch ' + displayNumber(ctx.data.books, question.book, question.chapter) }) : null,
          h('span', { class: 'count', text: session.pos + 1 + ' / ' + session.ids.length })
        ),
        h('p', { class: 'qtext', text: question.q }),
        optionsBox,
        feedbackSlot
      ),
      endSlot,
      h('p', { class: 'hints', 'aria-hidden': 'true' }, h('kbd', { text: '1' }), '–', h('kbd', { text: '4' }), ' answer · ', h('kbd', { text: 'Enter' }), ' next · ', h('kbd', { text: 'Esc' }), ' end')
    ),
  ];

  // Reloaded while the feedback was showing: show the same feedback again.
  if (isCurrentAnswered(session)) showFeedback(session.results[session.pos], false);

  return {
    nodes: nodes,
    onKey: onKey,
    cleanup: () => {
      clearTimeout(autoTimer);
      clearTimeout(optionTaps.timer);
      if (nextTaps) clearTimeout(nextTaps.timer);
    },
  };
}
