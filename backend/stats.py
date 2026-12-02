"""Daily statistics: answers per day and the day streak.

A "day" is a calendar day in the learner's own time zone, so an answer given
at 11 pm in Los Angeles counts for that evening, not for the next UTC day.
Postgres does the time zone arithmetic (answered_at AT TIME ZONE ...).
"""

import re
from datetime import date, datetime, timedelta

import psycopg

DEFAULT_TIME_ZONE = "UTC"
DAYS_IN_WINDOW = 14
# Letters, digits, underscore, plus, minus and slash: enough for every IANA
# zone name, for example "America/Los_Angeles" or "Etc/GMT+5".
TIME_ZONE_NAME = re.compile(r"[A-Za-z0-9_+/-]{1,64}")

LOCAL_DATE_SQL = "SELECT (%(now)s::timestamptz AT TIME ZONE %(tz)s::text)::date AS today"

ANSWERS_PER_DAY_SQL = """
    SELECT (answered_at AT TIME ZONE %(tz)s::text)::date AS day,
           count(*) AS answered,
           count(*) FILTER (WHERE correct) AS correct
    FROM attempts
    GROUP BY 1
"""


def _local_date(connection: psycopg.Connection, time_zone: str, now: datetime) -> date:
    """Today's calendar date in the given time zone, according to Postgres."""
    row = connection.execute(LOCAL_DATE_SQL, {"now": now, "tz": time_zone}).fetchone()
    return row["today"]


def resolve_time_zone(
    connection: psycopg.Connection, requested: str | None, now: datetime
) -> tuple[str, date]:
    """Pick the time zone to use and return it with today's date in that zone.

    Falls back to UTC when no zone was requested, when the name has odd
    characters, or when Postgres does not know the name.
    """
    if requested is None or TIME_ZONE_NAME.fullmatch(requested) is None:
        return DEFAULT_TIME_ZONE, _local_date(connection, DEFAULT_TIME_ZONE, now)
    try:
        # A failed statement would spoil the whole transaction. The inner
        # "with" is a savepoint, so only this one statement is undone.
        with connection.transaction():
            today = _local_date(connection, requested, now)
        return requested, today
    except psycopg.DataError:
        return DEFAULT_TIME_ZONE, _local_date(connection, DEFAULT_TIME_ZONE, now)


def summarize_days(today: date, answers_by_day: dict[date, dict]) -> dict:
    """Build the "stats" object of GET /api/progress. Pure: no database.

    `answers_by_day` maps a local calendar date to {"answered": n, "correct": m}
    and only contains days with at least one answer.
    """
    # Today's numbers.
    if today in answers_by_day:
        today_counts = answers_by_day[today]
    else:
        today_counts = {"answered": 0, "correct": 0}

    # The last 14 days that have answers, oldest first.
    days = []
    for days_ago in range(DAYS_IN_WINDOW - 1, -1, -1):
        day = today - timedelta(days=days_ago)
        if day in answers_by_day:
            days.append(
                {
                    "date": day.isoformat(),
                    "answered": answers_by_day[day]["answered"],
                    "correct": answers_by_day[day]["correct"],
                }
            )

    # The streak: count back day by day while there are answers. It may end
    # yesterday, so a streak is not shown as lost before today is over.
    if today in answers_by_day:
        day = today
    else:
        day = today - timedelta(days=1)
    streak_days = 0
    while day in answers_by_day:
        streak_days = streak_days + 1
        day = day - timedelta(days=1)

    return {
        "today": {"answered": today_counts["answered"], "correct": today_counts["correct"]},
        "streak_days": streak_days,
        "days": days,
    }


def load_stats(connection: psycopg.Connection, requested_time_zone: str | None, now: datetime) -> dict:
    """Read the attempts table and return the "stats" object for the given time zone."""
    time_zone, today = resolve_time_zone(connection, requested_time_zone, now)
    rows = connection.execute(ANSWERS_PER_DAY_SQL, {"tz": time_zone}).fetchall()
    answers_by_day = {}
    for row in rows:
        answers_by_day[row["day"]] = {"answered": row["answered"], "correct": row["correct"]}
    return summarize_days(today, answers_by_day)
