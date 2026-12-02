"""Small helpers for time.

Every instant in this app is UTC with millisecond precision, the same precision
a browser's Date has, so the Python and JavaScript sides always agree.
"""

import re
from datetime import datetime, timezone

# Example: 2026-12-02T10:00:00.000Z   (an offset such as +05:30 is also accepted)
_ISO_TIMESTAMP = re.compile(
    r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,6})?(Z|[+-][0-9]{2}:[0-9]{2})"
)


def truncate_to_milliseconds(moment: datetime) -> datetime:
    """Drop everything below one millisecond."""
    whole_milliseconds = moment.microsecond // 1000
    return moment.replace(microsecond=whole_milliseconds * 1000)


def utc_now() -> datetime:
    """The current time in UTC. Tests replace this function to freeze the clock."""
    return truncate_to_milliseconds(datetime.now(timezone.utc))


def to_iso_z(moment: datetime | None) -> str | None:
    """Format an instant like JavaScript's toISOString(): 2026-12-02T10:00:00.000Z."""
    if moment is None:
        return None
    in_utc = moment.astimezone(timezone.utc)
    milliseconds = in_utc.microsecond // 1000
    return in_utc.strftime("%Y-%m-%dT%H:%M:%S") + ".%03dZ" % milliseconds


def parse_iso_utc(text: object) -> datetime:
    """Parse a strict ISO-8601 timestamp that names its time zone.

    Raises ValueError for anything else: a number, a date without a time, or a
    "naive" timestamp that does not say which time zone it is in.
    """
    if not isinstance(text, str):
        raise ValueError("timestamp must be a string")
    if _ISO_TIMESTAMP.fullmatch(text) is None:
        raise ValueError("timestamp must look like 2026-12-02T10:00:00.000Z")
    try:
        moment = datetime.fromisoformat(text)
        in_utc = moment.astimezone(timezone.utc)
    except (ValueError, OverflowError) as error:
        raise ValueError("timestamp is not a real date and time") from error
    return truncate_to_milliseconds(in_utc)
