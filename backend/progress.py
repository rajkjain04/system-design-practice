"""Reading and updating the learner's progress in Postgres.

Every function takes an open connection (see db.transaction) and leaves the
commit to the caller, so one HTTP request is exactly one transaction.
"""

from datetime import datetime, timedelta

import psycopg
from psycopg.types.json import Jsonb

from backend import srs, timeutil
from backend.models import AttemptIn

# An answer stamped further in the future than this is treated as "answered now".
MAX_CLOCK_AHEAD = timedelta(minutes=5)

PROGRESS_COLUMNS = (
    "question_id, book, chapter, seen, correct, wrong, streak, fix_streak, box,"
    " due_at, in_mistakes, last_correct, last_seen_at"
)

# The three statements below receive ONE parameter: a JSON list of objects.
# jsonb_to_recordset turns that list into rows, so a batch of 200 answers costs
# the same number of database round trips as a batch of 1.

INSERT_ATTEMPTS_SQL = """
    INSERT INTO attempts (id, question_id, book, chapter, correct, chosen, mode, answered_at)
    SELECT id, question_id, book, chapter, correct, chosen, mode, answered_at
    FROM jsonb_to_recordset(%s) AS new_attempt(
        id uuid, question_id text, book text, chapter int, correct boolean,
        chosen text, mode text, answered_at timestamptz)
    ORDER BY id
    ON CONFLICT (id) DO NOTHING
    RETURNING id
"""

ENSURE_PROGRESS_ROWS_SQL = """
    INSERT INTO question_progress (question_id, book, chapter)
    SELECT question_id, book, chapter
    FROM jsonb_to_recordset(%s) AS new_row(question_id text, book text, chapter int)
    ORDER BY question_id
    ON CONFLICT (question_id) DO NOTHING
"""

SAVE_PROGRESS_SQL = """
    INSERT INTO question_progress
        (question_id, book, chapter, seen, correct, wrong, streak, fix_streak, box,
         due_at, in_mistakes, last_correct, last_seen_at)
    SELECT question_id, book, chapter, seen, correct, wrong, streak, fix_streak, box,
           due_at, in_mistakes, last_correct, last_seen_at
    FROM jsonb_to_recordset(%s) AS new_state(
        question_id text, book text, chapter int, seen int, correct int, wrong int,
        streak int, fix_streak int, box int, due_at timestamptz, in_mistakes boolean,
        last_correct boolean, last_seen_at timestamptz)
    ORDER BY question_id
    ON CONFLICT (question_id) DO UPDATE SET
        book = EXCLUDED.book,
        chapter = EXCLUDED.chapter,
        seen = EXCLUDED.seen,
        correct = EXCLUDED.correct,
        wrong = EXCLUDED.wrong,
        streak = EXCLUDED.streak,
        fix_streak = EXCLUDED.fix_streak,
        box = EXCLUDED.box,
        due_at = EXCLUDED.due_at,
        in_mistakes = EXCLUDED.in_mistakes,
        last_correct = EXCLUDED.last_correct,
        last_seen_at = EXCLUDED.last_seen_at,
        updated_at = now()
"""


def _row_to_json(row: dict) -> dict:
    """Turn a question_progress row into the "question state" JSON of the API."""
    return {
        "question_id": row["question_id"],
        "book": row["book"],
        "chapter": row["chapter"],
        "seen": row["seen"],
        "correct": row["correct"],
        "wrong": row["wrong"],
        "streak": row["streak"],
        "fix_streak": row["fix_streak"],
        "box": row["box"],
        "due_at": timeutil.to_iso_z(row["due_at"]),
        "in_mistakes": row["in_mistakes"],
        "last_correct": row["last_correct"],
        "last_seen_at": timeutil.to_iso_z(row["last_seen_at"]),
    }


def _row_to_state(row: dict) -> srs.QuestionState:
    """Turn a question_progress row into the value the SRS rules work on."""
    return srs.QuestionState(
        seen=row["seen"],
        correct=row["correct"],
        wrong=row["wrong"],
        streak=row["streak"],
        fix_streak=row["fix_streak"],
        box=row["box"],
        due_at=row["due_at"],
        in_mistakes=row["in_mistakes"],
        last_correct=row["last_correct"],
        last_seen_at=row["last_seen_at"],
    )


def _rows_to_json(rows: list[dict]) -> list[dict]:
    states = []
    for row in rows:
        states.append(_row_to_json(row))
    return states


def load_all_progress(connection: psycopg.Connection) -> list[dict]:
    """Every stored question state, as API JSON, ordered by question id."""
    rows = connection.execute(
        "SELECT " + PROGRESS_COLUMNS + " FROM question_progress ORDER BY question_id"
    ).fetchall()
    return _rows_to_json(rows)


def _load_progress_for(connection: psycopg.Connection, question_ids: list[str]) -> list[dict]:
    """The stored state of the given questions, as API JSON."""
    rows = connection.execute(
        "SELECT " + PROGRESS_COLUMNS + " FROM question_progress"
        " WHERE question_id = ANY(%s::text[]) ORDER BY question_id",
        (question_ids,),
    ).fetchall()
    return _rows_to_json(rows)


def _sorted_unique(values: list[str]) -> list[str]:
    """The distinct values, sorted."""
    unique_values = []
    seen_values = set()
    for value in values:
        if value not in seen_values:
            seen_values.add(value)
            unique_values.append(value)
    unique_values.sort()
    return unique_values


def _answered_at_of(attempt: dict) -> datetime:
    """Sort key: the moment an attempt was answered, as the device reported it."""
    return attempt["answered_at"]


def record_attempts(
    connection: psycopg.Connection, attempts: list[AttemptIn], now: datetime
) -> dict:
    """Store a batch of answers and update the progress of the questions they touch.

    Safe to call twice with the same batch (a re-sent answer is recognised by
    its id and ignored) and safe when two batches for the same question arrive
    at the same moment (the progress rows are locked while they are updated).

    Returns {"applied": ..., "duplicates": ..., "progress": [...]}.
    """
    # Step 1: plain dictionaries, oldest first. If the request repeats an id,
    # only its first occurrence is kept. The sort is stable, so answers with
    # the same timestamp keep the order they were sent in.
    prepared_attempts = []
    ids_in_request = set()
    for attempt in attempts:
        attempt_id = str(attempt.id)
        if attempt_id in ids_in_request:
            continue
        ids_in_request.add(attempt_id)
        prepared_attempts.append(
            {
                "id": attempt_id,
                "question_id": attempt.question_id,
                "book": attempt.book,
                "chapter": attempt.chapter,
                "correct": attempt.correct,
                "chosen": attempt.chosen,
                "mode": attempt.mode,
                "answered_at": attempt.answered_at,
            }
        )
    prepared_attempts.sort(key=_answered_at_of)

    # Answers "from the future" are pulled back to now. This comes AFTER the
    # sort on purpose: a phone whose clock runs fast gets only its latest
    # answers pulled back, and that must not move them in front of its earlier ones.
    latest_allowed = now + MAX_CLOCK_AHEAD
    for attempt in prepared_attempts:
        if attempt["answered_at"] > latest_allowed:
            attempt["answered_at"] = now

    # Step 2: store the answers. An id we already have is skipped by the
    # database, and RETURNING tells us which ids were really new.
    attempt_rows = []
    for attempt in prepared_attempts:
        attempt_row = dict(attempt)
        attempt_row["answered_at"] = timeutil.to_iso_z(attempt["answered_at"])
        attempt_rows.append(attempt_row)
    inserted_rows = connection.execute(INSERT_ATTEMPTS_SQL, (Jsonb(attempt_rows),)).fetchall()
    new_ids = set()
    for inserted_row in inserted_rows:
        new_ids.add(str(inserted_row["id"]))

    # Step 3: keep the new answers only. They are still in the order of step 1.
    new_attempts = []
    for attempt in prepared_attempts:
        if attempt["id"] in new_ids:
            new_attempts.append(attempt)

    # Steps 4 to 6: lock the progress rows, apply the rules, save the result.
    if len(new_attempts) > 0:
        _apply_new_attempts(connection, new_attempts)

    # Step 7: report the current state of every question named in the request.
    named_question_ids = []
    for attempt in attempts:
        named_question_ids.append(attempt.question_id)
    return {
        "applied": len(new_attempts),
        "duplicates": len(attempts) - len(new_attempts),
        "progress": _load_progress_for(connection, _sorted_unique(named_question_ids)),
    }


def _apply_new_attempts(connection: psycopg.Connection, new_attempts: list[dict]) -> None:
    """Steps 4 to 6: fold new answers (already in the order to apply them) into the progress rows."""
    affected_ids = []
    for attempt in new_attempts:
        affected_ids.append(attempt["question_id"])
    affected_ids = _sorted_unique(affected_ids)

    # Step 4: make sure every affected question has a row, then lock those rows
    # (always in the same order, so two requests can never wait on each other
    # in a circle). A second request for the same question now waits here until
    # we commit, and then reads our result instead of overwriting it.
    identity_by_question = {}
    for attempt in new_attempts:
        identity_by_question[attempt["question_id"]] = {
            "question_id": attempt["question_id"],
            "book": attempt["book"],
            "chapter": attempt["chapter"],
        }
    identities = []
    for question_id in affected_ids:
        identities.append(identity_by_question[question_id])
    connection.execute(ENSURE_PROGRESS_ROWS_SQL, (Jsonb(identities),))

    locked_rows = connection.execute(
        "SELECT " + PROGRESS_COLUMNS + " FROM question_progress"
        " WHERE question_id = ANY(%s::text[]) ORDER BY question_id FOR UPDATE",
        (affected_ids,),
    ).fetchall()

    # Step 5: apply the SRS rules, one answer at a time. Every affected question
    # has a row by now; should one be missing anyway, it simply starts as new.
    state_by_question = {}
    for question_id in affected_ids:
        state_by_question[question_id] = srs.QuestionState()
    for row in locked_rows:
        state_by_question[row["question_id"]] = _row_to_state(row)
    for attempt in new_attempts:
        question_id = attempt["question_id"]
        state_by_question[question_id] = srs.apply_attempt(
            state_by_question[question_id], attempt["correct"], attempt["answered_at"]
        )

    # Step 6: write the new states back. book and chapter come from the newest answer.
    new_states = []
    for question_id in affected_ids:
        state = state_by_question[question_id]
        identity = identity_by_question[question_id]
        new_states.append(
            {
                "question_id": question_id,
                "book": identity["book"],
                "chapter": identity["chapter"],
                "seen": state.seen,
                "correct": state.correct,
                "wrong": state.wrong,
                "streak": state.streak,
                "fix_streak": state.fix_streak,
                "box": state.box,
                "due_at": timeutil.to_iso_z(state.due_at),
                "in_mistakes": state.in_mistakes,
                "last_correct": state.last_correct,
                "last_seen_at": timeutil.to_iso_z(state.last_seen_at),
            }
        )
    connection.execute(SAVE_PROGRESS_SQL, (Jsonb(new_states),))


def reset_progress(
    connection: psycopg.Connection, scope: str, book: str | None, chapter: int | None
) -> int:
    """Delete progress rows (all, or one chapter) and return how many were deleted.

    The attempts table is left alone: it feeds the statistics and keeps
    already-sent answers from being applied a second time.
    """
    # Keep resets and answer batches apart. This lock waits for batches that
    # are in the middle of updating rows, and makes new batches wait until the
    # reset is committed. Without it a row could vanish between a batch's
    # "make sure the row exists" and "lock the row" steps, and two batches
    # could then end up waiting for each other (a deadlock).
    # Plain reads (GET /api/progress) are not blocked by this lock mode.
    connection.execute("LOCK TABLE question_progress IN EXCLUSIVE MODE")
    if scope == "all":
        cursor = connection.execute("DELETE FROM question_progress")
    else:
        cursor = connection.execute(
            "DELETE FROM question_progress WHERE book = %s AND chapter = %s",
            (book, chapter),
        )
    return cursor.rowcount
