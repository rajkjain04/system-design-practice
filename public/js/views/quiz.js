// The quiz screen: one question at a time, with the round's question list (right / wrong marks)
// on the left and its areas (the sections of the source) on the right. On phones both fold into
// a strip of numbers and one line naming the area. Questions can be skipped and revisited with
// the arrow keys or the ‹ › buttons; an answered question shows its answer again.
// THE RULE: a session never re-asks a question. A wrong answer is saved to Mistakes and the
// session simply moves on; nothing is ever put back into the queue.

import { displayNumber } from '../data.js';
import { h } from '../dom.js';
import { currentId, currentResult, isCurrentAnswered, isLastQuestion, resultFor, tally } from '../session.js';
import { describeOutcome } from '../srs.js';
import { percent, plural } from '../util.js';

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

/** 'right' | 'wrong' | 'open' for question `id` in this round. */
function statusOf(session, id) {
  const result = resultFor(session, id);
  if (!result) return 'open';
  return result.correct ? 'right' : 'wrong';
}

const STATUS_WORD = { right: 'right', wrong: 'wrong', open: 'not answered' };
const PAST_WORD = { right: 'right last time', wrong: 'wrong last time' };

/** The question's saved result from earlier rounds: 'right' | 'wrong' | null (never answered). */
function pastOf(progress, id) {
  const state = progress[id];
  if (!state || !state.seen) return null;
  return state.in_mistakes ? 'wrong' : 'right';
}

/** Classes, label and mark for a question in the list or strip: this round's answer, else its past result. */
function trackerLook(session, progress, id, index) {
  const status = statusOf(session, id);
  const past = status === 'open' ? pastOf(progress, id) : null;
  let classes = 'is-' + status;
  if (past) classes += ' was-' + past;
  if (index === session.pos) classes += ' is-current';
  const word = past ? 'not answered this round, ' + PAST_WORD[past] : STATUS_WORD[status];
  const mark = status !== 'open' ? STATUS_MARK[status] : past ? STATUS_MARK[past] : '';
  return { classes: classes, label: 'Question ' + (index + 1) + ', ' + word, mark: mark };
}
const STATUS_MARK = { right: '✓', wrong: '✗', open: '' };

/**
 * The areas of this round in order of first appearance, each with the positions of its questions.
 * A round over several chapters names the chapter too.
 */
function roundAreas(ctx, session) {
  const list = [];
  const byKey = new Map();
  session.ids.forEach((id, index) => {
    const question = ctx.data.byId.get(id);
    const name = question && question.area ? question.area : 'Other';
    const key = question ? question.book + ':' + question.chapter + ':' + name : 'missing';
    let entry = byKey.get(key);
    if (!entry) {
      const label = session.multi && question ? 'Ch ' + displayNumber(ctx.data.books, question.book, question.chapter) + ' · ' + name : name;
      entry = { label: label, indexes: [] };
      byKey.set(key, entry);
      list.push(entry);
    }
    entry.indexes.push(index);
  });
  return list;
}

/** Answered, right and wrong counts for a set of positions in the round. */
function countsAt(session, indexes) {
  let right = 0;
  let wrong = 0;
  for (const index of indexes) {
    const status = statusOf(session, session.ids[index]);
    if (status === 'right') right += 1;
    else if (status === 'wrong') wrong += 1;
  }
  return { right: right, wrong: wrong, answered: right + wrong, total: indexes.length };
}

/** Scroll a list (not the page) so `item` sits in its middle. */
function centerInList(list, item, horizontal) {
  if (!list.isConnected || !item.isConnected) return;
  if (horizontal) list.scrollLeft = item.offsetLeft - (list.clientWidth - item.offsetWidth) / 2;
  else list.scrollTop = item.offsetTop - (list.clientHeight - item.offsetHeight) / 2;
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

  // Options always appear in the bank's own order (which already spreads the answer over A-D),
  // so a question looks the same every time: going back, reloading or practising again.
  const order = question.options.map((option, index) => index);

  let answered = false;
  let advanced = false;
  let moved = false;
  let autoTimer = null;

  const score = tally(session);
  const scoreRight = h('span', { class: 'g', text: '✓ ' + score.right });
  const scoreWrong = h('span', { class: 'r', text: '✗ ' + score.wrong });
  const progressFill = h('i', { style: { width: percent(score.answered, session.ids.length) + '%' } });
  const progressBar = h(
    'div',
    { class: 'progress', role: 'progressbar', 'aria-label': 'Questions answered', 'aria-valuemin': '0', 'aria-valuemax': String(session.ids.length), 'aria-valuenow': String(score.answered) },
    progressFill
  );

  // ---- trackers: the question list (left), the areas (right), and their phone versions ----
  const lastIndex = session.ids.length - 1;
  const areas = roundAreas(ctx, session);
  const areaOfIndex = [];
  areas.forEach((area, areaIndex) => {
    for (const index of area.indexes) areaOfIndex[index] = areaIndex;
  });
  const currentArea = areas[areaOfIndex[session.pos]];

  function jump(index) {
    if (moved || index === session.pos) return;
    moved = true;
    clearTimeout(autoTimer);
    ctx.goToQuestion(index);
  }

  const progress = ctx.progress();
  const listRows = session.ids.map((id, index) => {
    const look = trackerLook(session, progress, id, index);
    return h(
      'button',
      {
        type: 'button',
        class: 'qlist-row ' + look.classes,
        'aria-current': index === session.pos ? 'true' : null,
        'aria-label': look.label,
        onclick: () => jump(index),
      },
      h('span', { class: 'qlist-num', 'aria-hidden': 'true', text: String(index + 1) }),
      h('span', { class: 'qlist-mark', 'aria-hidden': 'true', text: look.mark })
    );
  });
  const listBox = h('div', { class: 'qlist-items' }, listRows);
  const listCount = h('span', { class: 'panel-count', text: score.answered + '/' + session.ids.length });
  const questionList = h(
    'aside',
    { class: 'qlist panel', 'aria-label': 'Questions in this round' },
    h('div', { class: 'panel-title' }, h('span', { text: 'Questions' }), listCount),
    h('p', { class: 'panel-legend' }, 'Filled: this round · outlined: last time'),
    listBox
  );

  const stripDots = session.ids.map((id, index) => {
    const look = trackerLook(session, progress, id, index);
    return h('button', {
      type: 'button',
      class: 'qstrip-dot ' + look.classes,
      'aria-current': index === session.pos ? 'true' : null,
      'aria-label': look.label,
      text: String(index + 1),
      onclick: () => jump(index),
    });
  });
  const strip = h('div', { class: 'qstrip' }, stripDots);

  const areaRows = areas.map((area, areaIndex) => {
    const counts = countsAt(session, area.indexes);
    const isCurrent = area === currentArea;
    // Tapping an area goes to its first unanswered question (or its first one).
    const target = area.indexes.find((index) => statusOf(session, session.ids[index]) === 'open');
    return h(
      'button',
      {
        type: 'button',
        class: 'area-row' + (isCurrent ? ' is-current' : ''),
        'aria-current': isCurrent ? 'true' : null,
        onclick: () => jump(target === undefined ? area.indexes[0] : target),
      },
      h('span', { class: 'area-step', 'aria-hidden': 'true', text: String(areaIndex + 1) }),
      h('span', { class: 'area-name', text: area.label }),
      h('span', { class: 'area-count', text: counts.answered + '/' + counts.total }),
      h(
        'span',
        { class: 'area-bar', 'aria-hidden': 'true' },
        counts.right ? h('i', { class: 'right', style: { width: percent(counts.right, counts.total) + '%' } }) : null,
        counts.wrong ? h('i', { class: 'wrong', style: { width: percent(counts.wrong, counts.total) + '%' } }) : null
      )
    );
  });
  const areasPanel = h(
    'aside',
    { class: 'areas-panel panel', 'aria-label': 'Areas in this round' },
    h('div', { class: 'panel-title' }, h('span', { text: 'Areas' }), h('span', { class: 'panel-count', text: String(areas.length) })),
    h('div', { class: 'areas-items' }, areaRows)
  );

  const currentCounts = countsAt(session, currentArea ? currentArea.indexes : []);
  const areaLineCount = h('span', { class: 'area-count', text: currentCounts.answered + '/' + currentCounts.total });
  const areaLine = currentArea
    ? h(
        'div',
        { class: 'area-line' },
        h('span', { class: 'area-step', text: 'Area ' + (areaOfIndex[session.pos] + 1) + ' of ' + areas.length }),
        h('b', { class: 'area-name', text: currentArea.label }),
        areaLineCount
      )
    : null;

  const prevButton = h('button', {
    type: 'button',
    class: 'qnav-btn qnav-prev',
    text: '‹ Prev',
    'aria-label': 'Previous question',
    disabled: session.pos === 0,
    onclick: () => jump(session.pos - 1),
  });
  const skipButton = h('button', {
    type: 'button',
    class: 'qnav-btn qnav-next',
    text: 'Next ›',
    'aria-label': 'Next question',
    disabled: session.pos === lastIndex,
    onclick: () => jump(session.pos + 1),
  });
  const navRow = h(
    'div',
    { class: 'qnav-row' },
    prevButton,
    h('div', { class: 'qnav-mid' }, strip, h('span', { class: 'qnav-label', text: 'Question ' + (session.pos + 1) + ' of ' + session.ids.length })),
    skipButton
  );

  /** After an answer: mark it in the list, the strip and the areas without redrawing the screen. */
  function markAnswered(correct) {
    const latest = ctx.session();
    const status = correct ? 'right' : 'wrong';
    for (const element of [listRows[session.pos], stripDots[session.pos]]) {
      element.classList.remove('is-open', 'was-right', 'was-wrong');
      element.classList.add('is-' + status);
      element.setAttribute('aria-label', 'Question ' + (session.pos + 1) + ', ' + STATUS_WORD[status]);
    }
    listRows[session.pos].querySelector('.qlist-mark').textContent = STATUS_MARK[status];
    listCount.textContent = tally(latest).answered + '/' + session.ids.length;
    if (currentArea) {
      const areaIndex = areaOfIndex[session.pos];
      const counts = countsAt(latest, currentArea.indexes);
      const row = areaRows[areaIndex];
      row.querySelector('.area-count').textContent = counts.answered + '/' + counts.total;
      const bar = row.querySelector('.area-bar');
      bar.replaceChildren(
        ...[
          counts.right ? h('i', { class: 'right', style: { width: percent(counts.right, counts.total) + '%' } }) : null,
          counts.wrong ? h('i', { class: 'wrong', style: { width: percent(counts.wrong, counts.total) + '%' } }) : null,
        ].filter(Boolean)
      );
      areaLineCount.textContent = counts.answered + '/' + counts.total;
    }
  }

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
    const result = currentResult(ctx.session());
    markAnswered(result.correct);
    showFeedback(result, true);
    if (result.correct && ctx.settings().autoAdvance) autoTimer = setTimeout(next, AUTO_ADVANCE_MS);
  }

  function next() {
    // Guards against a double fire (a tap plus a key press, or the auto-advance timer).
    if (!answered || advanced || moved) return;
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
    // The arrows move through the round, answered or not (skip ahead, go back). On the last
    // question the right arrow does what Next does once it is answered.
    if (key === 'arrowleft') {
      event.preventDefault();
      if (session.pos > 0) jump(session.pos - 1);
      return;
    }
    if (key === 'arrowright') {
      event.preventDefault();
      if (session.pos < lastIndex) jump(session.pos + 1);
      else if (answered) next();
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
    if (key === 'enter' || key === ' ') {
      event.preventDefault();
      next();
    }
  }

  const quiz = h(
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
      navRow,
      areaLine,
      h(
        'div',
        { class: 'card qcard', 'data-qid': question.id },
        h(
          'div',
          { class: 'qmeta' },
          h('span', { class: 'chip topic area-chip', text: question.area }),
          session.multi ? h('span', { class: 'chip', text: 'Ch ' + displayNumber(ctx.data.books, question.book, question.chapter) }) : null,
          h('span', { class: 'count', text: session.pos + 1 + ' / ' + session.ids.length })
        ),
        h('p', { class: 'qtext', text: question.q }),
        optionsBox,
        feedbackSlot
      ),
      endSlot,
      h(
        'p',
        { class: 'hints', 'aria-hidden': 'true' },
        h('kbd', { text: '1' }),
        '–',
        h('kbd', { text: '4' }),
        ' answer · ',
        h('kbd', { text: 'Enter' }),
        ' next · ',
        h('kbd', { text: '←' }),
        h('kbd', { text: '→' }),
        ' skip · ',
        h('kbd', { text: 'Esc' }),
        ' end'
      )
    );
  const nodes = [h('div', { class: 'quiz-layout' }, questionList, quiz, areasPanel)];

  // Keep the question on screen in view in the list and the strip (they scroll on their own).
  requestAnimationFrame(() => {
    centerInList(listBox, listRows[session.pos], false);
    centerInList(strip, stripDots[session.pos], true);
  });

  // An answered question (reloaded, or gone back to): show its answer and feedback again.
  if (isCurrentAnswered(session)) showFeedback(currentResult(session), false);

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
