"""Spaced-repetition rules. Pure logic: no database, no clock, no web framework.

public/js/srs.js implements exactly the same transition so the app can update
instantly and work offline. tests/srs_vectors.json holds the test cases both
implementations must pass. If you change a rule here, change it there too.

How a question moves:
- A right answer on a new or due question moves it up one box. A higher box
  means a longer wait before it is due again.
- A right answer before the question is due changes nothing in the schedule.
- A wrong answer sends the question to Mistakes (box 0, no due date).
- A question leaves Mistakes after 2 right answers in a row, restarting in box 1.
"""

from dataclasses import dataclass, replace
from datetime import datetime, timedelta

# Box number -> how many days until the question is due again.
INTERVAL_DAYS = {1: 1, 2: 3, 3: 7, 4: 16, 5: 35}
MAX_BOX = 5
FIX_STREAK_TO_CLEAR = 2


@dataclass(frozen=True)
class QuestionState:
    """What we remember about one question. The defaults describe a never-answered question."""

    seen: int = 0
    correct: int = 0
    wrong: int = 0
    streak: int = 0
    fix_streak: int = 0
    box: int = 0
    due_at: datetime | None = None
    in_mistakes: bool = False
    last_correct: bool | None = None
    last_seen_at: datetime | None = None


def apply_attempt(state: QuestionState, is_correct: bool, answered_at: datetime) -> QuestionState:
    """Return the state after one answer given at `answered_at`. The input is not changed."""
    if not is_correct:
        return replace(
            state,
            seen=state.seen + 1,
            last_seen_at=answered_at,
            last_correct=False,
            wrong=state.wrong + 1,
            streak=0,
            fix_streak=0,
            in_mistakes=True,
            box=0,
            due_at=None,
        )

    box = state.box
    due_at = state.due_at
    in_mistakes = state.in_mistakes
    fix_streak = state.fix_streak

    if in_mistakes:
        # Working a mistake off: it leaves the list after two right answers in a row.
        fix_streak = fix_streak + 1
        if fix_streak >= FIX_STREAK_TO_CLEAR:
            in_mistakes = False
            fix_streak = 0
            box = 1
            due_at = answered_at + timedelta(days=1)
    else:
        is_new_or_due = box == 0 or due_at is None or due_at <= answered_at
        if is_new_or_due:
            box = min(box + 1, MAX_BOX)
            due_at = answered_at + timedelta(days=INTERVAL_DAYS[box])
        # Otherwise it was answered before it was due: the schedule stays as it is.

    return replace(
        state,
        seen=state.seen + 1,
        last_seen_at=answered_at,
        last_correct=True,
        correct=state.correct + 1,
        streak=state.streak + 1,
        fix_streak=fix_streak,
        in_mistakes=in_mistakes,
        box=box,
        due_at=due_at,
    )
