"""GET /api/progress: stored states plus the daily statistics in the caller's time zone."""

from datetime import date, timedelta

import pytest

from backend import stats
from helpers import make_attempt, post_attempts


def get_stats(client, time_zone=None):
    if time_zone is None:
        response = client.get("/api/progress")
    else:
        response = client.get("/api/progress", params={"tz": time_zone})
    assert response.status_code == 200
    return response.json()["stats"]


def answer_on(client, iso_times, question_id="c4-07", correct=True):
    """Post one answer per timestamp."""
    batch = []
    for iso_time in iso_times:
        batch.append(make_attempt(question_id, correct, at=iso_time))
    assert post_attempts(client, batch).status_code == 200


# ---------- the response as a whole ----------


def test_empty_database(client, database, set_clock):
    set_clock("2026-12-02T10:00:00.000Z")
    response = client.get("/api/progress")
    assert response.status_code == 200
    assert response.headers["cache-control"] == "no-store"
    assert response.json() == {
        "server_time": "2026-12-02T10:00:00.000Z",
        "progress": [],
        "stats": {"today": {"answered": 0, "correct": 0}, "streak_days": 0, "days": []},
    }


def test_progress_lists_every_stored_question(client, database, set_clock):
    set_clock("2026-12-02T10:00:00.000Z")
    post_attempts(
        client,
        [
            make_attempt("c5-02", False, at="2026-12-02T09:00:00.000Z", chapter=5),
            make_attempt("c4-07", True, at="2026-12-02T09:01:00.000Z"),
            make_attempt("c4-07", True, at="2026-12-02T09:02:00.000Z"),
        ],
    )

    body = client.get("/api/progress").json()

    assert body["progress"] == [
        {
            "question_id": "c4-07", "book": "sdi", "chapter": 4,
            "seen": 2, "correct": 2, "wrong": 0, "streak": 2, "fix_streak": 0, "box": 1,
            "due_at": "2026-12-03T09:01:00.000Z", "in_mistakes": False,
            "last_correct": True, "last_seen_at": "2026-12-02T09:02:00.000Z",
        },
        {
            "question_id": "c5-02", "book": "sdi", "chapter": 5,
            "seen": 1, "correct": 0, "wrong": 1, "streak": 0, "fix_streak": 0, "box": 0,
            "due_at": None, "in_mistakes": True,
            "last_correct": False, "last_seen_at": "2026-12-02T09:00:00.000Z",
        },
    ]
    assert body["stats"]["today"] == {"answered": 3, "correct": 2}
    assert body["stats"]["streak_days"] == 1
    assert body["stats"]["days"] == [{"date": "2026-12-02", "answered": 3, "correct": 2}]


def test_duplicate_answers_are_not_counted_twice_in_stats(client, database, set_clock):
    set_clock("2026-12-02T10:00:00.000Z")
    batch = [make_attempt("c4-07", True, at="2026-12-02T09:00:00.000Z")]
    post_attempts(client, batch)
    post_attempts(client, batch)
    assert get_stats(client)["today"] == {"answered": 1, "correct": 1}


# ---------- time zones ----------


def test_the_day_boundary_follows_the_time_zone(client, database, set_clock):
    set_clock("2026-12-02T04:00:00.000Z")
    # 03:30 UTC on 2 Dec is 19:30 on 1 Dec in Los Angeles and 09:00 on 2 Dec in Kolkata.
    answer_on(client, ["2026-12-02T03:30:00.000Z"])

    utc_stats = get_stats(client, "UTC")
    assert utc_stats["today"] == {"answered": 1, "correct": 1}
    assert utc_stats["days"] == [{"date": "2026-12-02", "answered": 1, "correct": 1}]

    los_angeles = get_stats(client, "America/Los_Angeles")
    assert los_angeles["today"] == {"answered": 1, "correct": 1}
    assert los_angeles["days"] == [{"date": "2026-12-01", "answered": 1, "correct": 1}]

    kolkata = get_stats(client, "Asia/Kolkata")
    assert kolkata["days"] == [{"date": "2026-12-02", "answered": 1, "correct": 1}]


def test_one_utc_day_can_be_two_local_days(client, database, set_clock):
    set_clock("2026-12-02T23:00:00.000Z")
    # Both on 2 Dec in UTC. In Kolkata (UTC+5:30) the second one is already 3 Dec.
    answer_on(client, ["2026-12-02T10:00:00.000Z"], correct=True)
    answer_on(client, ["2026-12-02T20:00:00.000Z"], question_id="c4-08", correct=False)

    assert get_stats(client, "UTC")["days"] == [{"date": "2026-12-02", "answered": 2, "correct": 1}]

    kolkata = get_stats(client, "Asia/Kolkata")
    assert kolkata["days"] == [
        {"date": "2026-12-02", "answered": 1, "correct": 1},
        {"date": "2026-12-03", "answered": 1, "correct": 0},
    ]
    assert kolkata["today"] == {"answered": 1, "correct": 0}
    assert kolkata["streak_days"] == 2


def test_default_time_zone_is_utc(client, database, set_clock):
    set_clock("2026-12-02T04:00:00.000Z")
    answer_on(client, ["2026-12-02T03:30:00.000Z"])
    assert get_stats(client) == get_stats(client, "UTC")


@pytest.mark.parametrize(
    "bad_zone",
    [
        "Mars/Olympus_Mons",              # looks fine, but Postgres does not know it
        "Not_A_Zone",
        "UTC'; DROP TABLE attempts; --",  # characters that are not allowed in a zone name
        "America/Los Angeles",            # a space
        "A" * 65,                         # too long
        "",
    ],
)
def test_unknown_time_zone_falls_back_to_utc(client, database, set_clock, bad_zone):
    set_clock("2026-12-02T04:00:00.000Z")
    answer_on(client, ["2026-12-02T03:30:00.000Z"])
    assert get_stats(client, bad_zone) == get_stats(client, "UTC")
    assert get_stats(client, bad_zone)["days"] == [{"date": "2026-12-02", "answered": 1, "correct": 1}]


# ---------- streak ----------


def test_streak_counts_consecutive_days_ending_today(client, database, set_clock):
    set_clock("2026-12-02T10:00:00.000Z")
    answer_on(client, ["2026-11-29T08:00:00.000Z", "2026-11-30T08:00:00.000Z", "2026-12-01T08:00:00.000Z"])
    answer_on(client, ["2026-12-02T08:00:00.000Z"], question_id="c4-08")
    assert get_stats(client)["streak_days"] == 4


def test_streak_may_end_yesterday_when_nothing_was_answered_today(client, database, set_clock):
    set_clock("2026-12-02T10:00:00.000Z")
    answer_on(client, ["2026-11-29T08:00:00.000Z", "2026-11-30T08:00:00.000Z", "2026-12-01T08:00:00.000Z"])
    current = get_stats(client)
    assert current["streak_days"] == 3
    assert current["today"] == {"answered": 0, "correct": 0}


def test_streak_is_zero_after_a_full_day_without_answers(client, database, set_clock):
    set_clock("2026-12-02T10:00:00.000Z")
    answer_on(client, ["2026-11-29T08:00:00.000Z", "2026-11-30T08:00:00.000Z"])
    assert get_stats(client)["streak_days"] == 0


def test_a_gap_cuts_the_streak(client, database, set_clock):
    set_clock("2026-12-02T10:00:00.000Z")
    # 28 and 29 Nov, nothing on 30 Nov, then 1 and 2 Dec.
    answer_on(
        client,
        ["2026-11-28T08:00:00.000Z", "2026-11-29T08:00:00.000Z", "2026-12-01T08:00:00.000Z", "2026-12-02T08:00:00.000Z"],
    )
    assert get_stats(client)["streak_days"] == 2


def test_streak_can_be_longer_than_the_14_day_window(client, database, set_clock):
    set_clock("2026-12-02T10:00:00.000Z")
    times = []
    day = date(2026, 12, 2)
    for _ in range(30):
        times.append(day.isoformat() + "T08:00:00.000Z")
        day = day - timedelta(days=1)
    answer_on(client, times)
    current = get_stats(client)
    assert current["streak_days"] == 30
    assert len(current["days"]) == 14


def test_streak_depends_on_the_time_zone(client, database, set_clock):
    set_clock("2026-12-02T21:00:00.000Z")
    # Two answers on the same UTC day (2 Dec). In Los Angeles (UTC-8) the first
    # one was given on the evening of 1 Dec and the second at noon on 2 Dec.
    answer_on(client, ["2026-12-02T03:00:00.000Z", "2026-12-02T20:00:00.000Z"])
    assert get_stats(client, "UTC")["streak_days"] == 1
    assert get_stats(client, "America/Los_Angeles")["streak_days"] == 2


def test_local_today_can_be_ahead_of_utc(client, database, set_clock):
    set_clock("2026-12-02T23:30:00.000Z")
    # 23:00 UTC on 2 Dec is already 3 Dec in Kolkata. The last answer in UTC
    # terms was "today"; in Kolkata terms nothing was answered on 2 Dec at all.
    answer_on(client, ["2026-12-01T12:00:00.000Z", "2026-12-02T23:00:00.000Z"])
    assert get_stats(client, "UTC")["streak_days"] == 2
    kolkata = get_stats(client, "Asia/Kolkata")
    assert kolkata["today"] == {"answered": 1, "correct": 1}
    assert kolkata["streak_days"] == 1


# ---------- the 14-day window ----------


def test_days_cover_the_last_14_local_days_in_ascending_order(client, database, set_clock):
    set_clock("2026-12-02T10:00:00.000Z")
    answer_on(
        client,
        [
            "2026-12-02T09:00:00.000Z",   # today
            "2026-11-19T12:00:00.000Z",   # 13 days ago: the oldest day inside the window
            "2026-11-18T23:59:59.999Z",   # 14 days ago: outside
            "2026-10-01T12:00:00.000Z",   # long ago
            "2026-11-25T12:00:00.000Z",
        ],
    )
    answer_on(client, ["2026-11-25T13:00:00.000Z"], question_id="c4-08", correct=False)

    assert get_stats(client)["days"] == [
        {"date": "2026-11-19", "answered": 1, "correct": 1},
        {"date": "2026-11-25", "answered": 2, "correct": 1},
        {"date": "2026-12-02", "answered": 1, "correct": 1},
    ]


# ---------- the pure summary function ----------


def test_summarize_days_ignores_days_after_today():
    """A phone clock a few minutes fast can stamp an answer just after midnight "tomorrow"."""
    today = date(2026, 12, 2)
    summary = stats.summarize_days(
        today,
        {
            date(2026, 12, 3): {"answered": 1, "correct": 1},
            date(2026, 12, 2): {"answered": 4, "correct": 3},
        },
    )
    assert summary == {
        "today": {"answered": 4, "correct": 3},
        "streak_days": 1,
        "days": [{"date": "2026-12-02", "answered": 4, "correct": 3}],
    }


def test_summarize_days_with_no_answers():
    assert stats.summarize_days(date(2026, 12, 2), {}) == {
        "today": {"answered": 0, "correct": 0},
        "streak_days": 0,
        "days": [],
    }


def test_summarize_days_streak_across_a_month_and_year_boundary():
    today = date(2027, 1, 1)
    answers = {}
    for day in [date(2027, 1, 1), date(2026, 12, 31), date(2026, 12, 30)]:
        answers[day] = {"answered": 1, "correct": 0}
    assert stats.summarize_days(today, answers)["streak_days"] == 3
